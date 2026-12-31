"""Cockpit routes for notifications (#866, stage 1): settings, provider credentials, connection check, test message
and the delivery log. Admin only. Every change needs a recent passkey or authenticator sign-in (step-up), compares
the settings revision (409 when another admin saved first) and is audited in the same transaction as the change.

New credentials are checked against the provider (sign-in without sending) before they are saved, so a failed
change leaves the working settings in place. Secrets are write-only: no response returns them.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field

import docstore
import governance
from core import notify_outbox
from core.auth import require_admin
from core.db import db
from routes.security_operators import operator_transaction, step_up
import notifications
from notifications import catalogue, deliveries, dispatch, layout, settings, templates
from routes.auth import setup_origin
from notifications.channels.base import ConfigError, NotSubmitted, SendFailure

router = APIRouter(prefix="/api/admin/notifications")
TESTS_PER_HOUR = 5
IDENTITY = {"smtp": ("host", "port", "security", "username"), "bulksms": ("token_id",),  # where a stored secret may go
            "postmark": ()}  # the host is fixed: a Postmark token can only ever go to Postmark
MESSAGES = {  # admin-only wording for the fixed failure codes
    "server_unreachable": "The server could not be reached. On Railway, outbound mail needs the Pro plan or above.",
    "host_not_found": "That server name could not be found.",
    "host_not_public": "That server name points to a private address, which is not allowed.",
    "tls_failed": "The secure connection failed. Check the server name, port and certificate.",
    "tls_not_offered": "The server does not offer STARTTLS on this port.",
    "auth_failed": "The server refused the sign-in. Check the username and password.",
    "auth_not_offered": "The server does not offer sign-in on this port.",
    "server_refused": "The server refused the connection.",
    "server_busy": "The server is busy. Try again in a few minutes.",
    "account_refused": "The account refused the request (for example no credit, or not allowed).",
    "provider_error": "The provider had an error. Try again in a few minutes.",
    "rate_limited": "The provider is limiting requests. Try again in a few minutes.",
}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


PROVIDER_MESSAGES = {"postmark": {  # the same codes mean something different for an HTTPS API
    "server_unreachable": "Postmark could not be reached. Try again in a few minutes.",
    "auth_failed": "Postmark refused the server token. Copy it again from the server's API Tokens tab.",
    "account_refused": "Postmark refused the request. Check the account in Postmark.",
    "account_pending": "The Postmark account is still pending approval.",
    "sender_refused": "Postmark refused the from address. Verify its domain or sender signature in Postmark.",
    "message_stream_invalid": "That message stream does not exist on this Postmark server, or is not transactional.",
}}


def _fail(e: SendFailure, provider: Optional[str] = None) -> HTTPException:
    text = PROVIDER_MESSAGES.get(provider or "", {}).get(e.code) or MESSAGES.get(e.code, "The check failed.")
    return HTTPException(422, {"code": e.code, "detail": text})


def _keep_choice(doc: dict, changes: dict) -> None:
    """A row from before #1127 has no stored email provider: the choice is worked out from what is installed
    (settings.provider_for). The first change records that choice, so installing, removing or switching a source can
    never move email to the other provider on its own; only an admin's `email_provider` change does."""
    if "channels.email.provider" not in changes and not ((doc.get("channels") or {}).get("email") or {}).get("provider"):
        changes["channels.email.provider"] = settings.provider_for("email", doc)


async def _prepared() -> None:
    await docstore.prepare(db, [settings.COLL, deliveries.COLL, notify_outbox.COLL])


@router.get("/settings")
async def get_settings(current: dict = Depends(require_admin)):
    return settings.view(await settings.load())


class SettingsPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int
    dispatch_paused: Optional[bool] = None
    channels: Optional[dict[Literal["email", "sms"], bool]] = None
    sources: Optional[dict[Literal["postmark", "smtp", "bulksms"], Literal["cockpit", "environment"]]] = None
    email_provider: Optional[Literal["postmark", "smtp"]] = None  # which one sends email; never switched on its own


@router.patch("/settings")
async def patch_settings(body: SettingsPatch, request: Request, current: dict = Depends(require_admin)):
    if (ask := step_up(request)) is not None:
        return ask
    await _prepared()
    doc = await settings.load()
    changes: dict = {}
    for provider, source in (body.sources or {}).items():
        p = (doc.get("providers") or {}).get(provider) or {}
        if source == "environment" and settings.environment(provider) is None:
            raise HTTPException(422, "The Railway settings for this provider are not a complete set.")
        if source == "cockpit" and not p.get(settings.SECRET[provider] + "_enc"):
            raise HTTPException(422, "No settings are installed in the cockpit for this provider.")
        if settings.source_of(provider, doc) == source:
            continue  # re-saving the same source changes nothing, and never lifts a suspension (only a check does)
        changes[f"providers.{provider}.source"] = source
        changes[f"health.{provider}"] = {"state": "unknown", "code": None, "at": _now()}  # check again after a switch
    trial = {**doc, "providers": {**(doc.get("providers") or {})}}
    for provider, source in (body.sources or {}).items():
        trial["providers"][provider] = {**(trial["providers"].get(provider) or {}), "source": source}
    if body.email_provider is not None and body.email_provider != settings.provider_for("email", doc):
        changes["channels.email.provider"] = body.email_provider
        trial["channels"] = {**(doc.get("channels") or {})}
        trial["channels"]["email"] = {**(trial["channels"].get("email") or {}), "provider": body.email_provider}
    for channel, on in (body.channels or {}).items():
        changes[f"channels.{channel}.enabled"] = on
    for channel in settings.CHANNEL_PROVIDERS:  # a channel that is (or is being switched) on needs a usable provider
        on = (body.channels or {}).get(channel, ((doc.get("channels") or {}).get(channel) or {}).get("enabled"))
        moved = channel in (body.channels or {}) or (channel == "email" and "channels.email.provider" in changes)
        provider = settings.provider_for(channel, trial)
        if on and moved and (settings.active(provider, trial)[0] is None or settings.suspended(provider, trial)):
            raise HTTPException(422, f"Install and check the {channel} settings before switching {channel} on."
                                if channel in (body.channels or {}) else
                                "Install and check that email provider before sending email through it.")
    if body.dispatch_paused is not None:
        changes["dispatch_paused"] = body.dispatch_paused
    if not changes:
        raise HTTPException(422, "Nothing to change.")
    _keep_choice(doc, changes)
    async with operator_transaction(request, current, operator=False):
        if not await settings.write(body.revision, changes, current["id"]):
            raise HTTPException(409, "Someone else changed these settings. Reload and try again.")
        await governance.record("notifications.settings_changed", "Notification settings changed",
                                entity_type="notification_settings", entity_id=settings.ID,
                                details={"changes": {k: v for k, v in changes.items() if not k.startswith("health.")}},
                                must_commit_with_change=True)
    await dispatch.wake_waiting()
    return settings.view(await settings.load())


class SmtpBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int
    host: str = Field(max_length=253)
    port: int
    security: Literal["starttls", "tls"]
    username: str = Field(max_length=254)
    password: Optional[str] = Field(default=None, max_length=1024)
    from_address: str = Field(max_length=320)
    from_name: str = Field(default="TradeApp", max_length=80)
    reply_to: Optional[str] = Field(default=None, max_length=320)
    bounce_address: Optional[str] = Field(default=None, max_length=320)


class PostmarkBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int
    server_token: Optional[str] = Field(default=None, max_length=100)
    from_address: str = Field(max_length=320)
    from_name: str = Field(default="TradeApp", max_length=80)
    reply_to: Optional[str] = Field(default=None, max_length=320)
    message_stream: str = Field(default="outbound", max_length=100)


class BulkSmsBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int
    token_id: str = Field(max_length=128)
    token_secret: Optional[str] = Field(default=None, max_length=256)


async def _install(provider: str, values: dict, secret: Optional[str], revision: int, request: Request, current: dict):
    if (ask := step_up(request)) is not None:
        return ask
    await _prepared()
    doc = await settings.load()
    if revision != int(doc.get("revision") or 0):
        raise HTTPException(409, "Someone else changed these settings. Reload and try again.")
    if not secret:  # "leave blank to keep": only the installed cockpit secret, never a Railway one
        installed, _ = settings.active(provider, doc) if settings.source_of(provider, doc) == "cockpit" else (None, "")
        # Only for the same account on the same server: otherwise the stored secret would be sent to a server (or
        # account) chosen in this request, and could be read there. Changing any of these needs the secret again.
        same = installed is not None and all(
            str(getattr(installed, k)) == str(values.get(k)) for k in IDENTITY[provider])
        secret = getattr(installed, settings.SECRET[provider], None) if same else None
        if not secret:
            raise HTTPException(422, {"code": "secret_required", "detail": "Enter the password, token or token secret."})
    cfg = settings._build(provider, values, secret)
    adapter = dispatch.ADAPTERS[provider]
    bad = adapter.problems(cfg)
    if bad:
        raise HTTPException(422, {"code": bad[0], "codes": bad, "detail": "Some settings are not valid."})
    try:
        await adapter.check(cfg)  # sign-in without sending: a failure leaves the working settings untouched
    except SendFailure as e:
        raise _fail(e, provider) from None
    old = (doc.get("providers") or {}).get(provider) or {}
    generation = int(old.get("generation") or 0) + 1
    stored = {**{k: values.get(k) for k in settings.PUBLIC[provider]}, "source": "cockpit", "generation": generation,
              settings.SECRET[provider] + "_enc": settings.seal(provider, generation, secret),
              "installed_at": _now(), "installed_by": current["id"], "checked_at": _now()}
    changes = {f"providers.{provider}": stored, f"health.{provider}": {"state": "ok", "code": None, "at": _now()}}
    _keep_choice(doc, changes)  # installing a provider never changes which one sends email
    async with operator_transaction(request, current, operator=False):
        if not await settings.write(revision, changes, current["id"]):
            raise HTTPException(409, "Someone else changed these settings. Reload and try again.")
        await governance.record("notifications.credentials_installed", f"{provider} settings installed in the cockpit",
                                entity_type="notification_settings", entity_id=settings.ID,
                                details={"provider": provider, "generation": generation,
                                         **{k: values.get(k) for k in settings.PUBLIC[provider] if k != "token_id"}},
                                must_commit_with_change=True)
    await dispatch.wake_waiting()
    return settings.view(await settings.load())


@router.put("/providers/smtp/credentials")
async def install_smtp(body: SmtpBody, request: Request, current: dict = Depends(require_admin)):
    values = body.model_dump(exclude={"revision", "password"})
    values["host"] = values["host"].strip().lower()
    return await _install("smtp", values, body.password, body.revision, request, current)


@router.put("/providers/postmark/credentials")
async def install_postmark(body: PostmarkBody, request: Request, current: dict = Depends(require_admin)):
    values = body.model_dump(exclude={"revision", "server_token"})
    values["from_address"] = values["from_address"].strip()
    values["message_stream"] = (values.get("message_stream") or "outbound").strip()
    token = body.server_token.strip() if body.server_token else None
    return await _install("postmark", values, token, body.revision, request, current)


@router.put("/providers/bulksms/credentials")
async def install_bulksms(body: BulkSmsBody, request: Request, current: dict = Depends(require_admin)):
    return await _install("bulksms", {"token_id": body.token_id.strip()}, body.token_secret, body.revision, request,
                          current)


@router.delete("/providers/{provider}/credentials")
async def remove_credentials(provider: Literal["postmark", "smtp", "bulksms"], revision: int, request: Request,
                             current: dict = Depends(require_admin)):
    if (ask := step_up(request)) is not None:
        return ask
    await _prepared()
    doc = await settings.load()
    generation = int(((doc.get("providers") or {}).get(provider) or {}).get("generation") or 0)
    channel = settings.PROVIDERS[provider]
    changes = {f"providers.{provider}": {"source": "removed", "generation": generation},
               f"health.{provider}": {"state": "unknown", "code": None, "at": _now()}}
    if settings.provider_for(channel, doc) == provider:  # removing the provider in use pauses its channel
        changes[f"channels.{channel}.enabled"] = False
    _keep_choice(doc, changes)  # the removed provider stays the choice (email off) until an admin switches
    async with operator_transaction(request, current, operator=False):
        if not await settings.write(revision, changes, current["id"]):
            raise HTTPException(409, "Someone else changed these settings. Reload and try again.")
        await governance.record("notifications.credentials_removed", f"{provider} settings removed",
                                entity_type="notification_settings", entity_id=settings.ID,
                                details={"provider": provider}, must_commit_with_change=True)
    return settings.view(await settings.load())


@router.post("/providers/{provider}/check")
async def check_provider(provider: Literal["postmark", "smtp", "bulksms"], request: Request, current: dict = Depends(require_admin)):
    if (ask := step_up(request)) is not None:
        return ask
    await _prepared()
    doc = await settings.load()
    cfg, state = settings.active(provider, doc)
    if cfg is None:
        raise HTTPException(422, {"code": state, "detail": "No usable settings are installed for this provider."})
    was_suspended = settings.suspended(provider, doc)
    try:
        await dispatch.ADAPTERS[provider].check(cfg)
    except ConfigError as e:
        if await settings.record_health(provider, "needs_attention", e.code, checked=True):
            await dispatch.alert(provider, e.code)
        raise _fail(e, provider) from None
    except NotSubmitted as e:
        if not was_suspended:  # unreachable is not a settings fault; a suspension stays until a check passes
            await settings.record_health(provider, "unreachable", e.code, checked=True)
        raise _fail(e, provider) from None
    await settings.record_health(provider, "ok", checked=True)
    await governance.record("notifications.provider_checked", f"{provider} connection checked",
                            entity_type="notification_settings", entity_id=settings.ID, details={"provider": provider})
    if was_suspended:
        await dispatch.wake_waiting()
    return settings.view(await settings.load())


class TestBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: uuid.UUID


TEST_EVENTS = ("admin_test", "template_test")  # one budget of TESTS_PER_HOUR for both kinds of test (PR 1139 review)


async def _test_slot(admin_id: str, key: str) -> bool:
    """Inside the caller's transaction: one admin's tests, of either kind, queue behind one lock, so the count and the
    insert can't be raced (#866 review). True when this request_id was already queued (the same click again);
    429 when the admin has used the hour's tests, whichever screen they came from."""
    await docstore.lock(f"notifications:test:{admin_id}")
    if await db[deliveries.COLL].find_one({"id": key}, {"_id": 0, "id": 1}):
        return True
    since = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
    recent = await db[deliveries.COLL].count_documents(
        {"event": {"$in": list(TEST_EVENTS)}, "requested_by": admin_id, "created_at": {"$gt": since}})
    if recent >= TESTS_PER_HOUR:
        raise HTTPException(429, "Five test messages an hour. Try again later.")
    return False


@router.post("/providers/{provider}/test")
async def send_test(provider: Literal["postmark", "smtp", "bulksms"], body: TestBody, request: Request,
                    current: dict = Depends(require_admin)):
    """One fixed message to the admin's own address or number, through this provider. A repeated request_id is the
    same message (a double click sends once)."""
    if (ask := step_up(request)) is not None:
        return ask
    await _prepared()
    await docstore.prepare(db, ["users"])
    channel = settings.PROVIDERS[provider]
    key = f"admin_test:{channel}:{body.request_id}"
    me = await db.users.find_one({"id": current["id"]}, {"_id": 0, "dealer_info": 1})
    pinned = settings.identity(provider, await settings.load())  # the test proves these settings, not later ones
    try:
        async with docstore.transaction(db):
            if await _test_slot(current["id"], key):
                return {"delivery_id": key}  # the same click again: the same message, not another one
            delivery_id = await notifications.notify(
                "admin_test", user_id=current["id"], channel=channel, key=key, actor_id=current["id"], pinned=pinned,
                provider=provider,
                data={"name": ((me or {}).get("dealer_info") or {}).get("first_name") or "there"})
    except notifications.NotSendable:
        raise HTTPException(422, "Your account has no email address." if channel == "email"
                            else "Your profile has no mobile number. Add it under your name at the bottom of the menu.") from None
    await governance.record("notifications.test_requested", f"Test {channel} message requested",
                            entity_type="notification_deliveries", entity_id=delivery_id, details={"provider": provider})
    notify_outbox.kick()
    return {"delivery_id": delivery_id}


@router.get("/deliveries")
async def list_deliveries(channel: Optional[Literal["email", "sms"]] = None,
                          status: Optional[Literal[deliveries.STATES]] = None,  # type: ignore[valid-type]
                          event: Optional[str] = Query(default=None, max_length=64), cursor: Optional[str] = None,
                          current: dict = Depends(require_admin)):
    try:
        return await deliveries.page({"channel": channel, "status": status, "event": event}, cursor)
    except ValueError:
        raise HTTPException(422, "That page link has expired. Start from the first page.") from None


@router.get("/deliveries/{delivery_id}")
async def get_delivery(delivery_id: str, current: dict = Depends(require_admin)):
    row = await deliveries.get(delivery_id)
    if row is None:
        raise HTTPException(404, "Not found")
    row.pop("requested_by", None)
    row.pop("destination_fp", None)
    row.pop("destination_kid", None)
    return row


# ---------------------------------------------------------------------------------------------------------------------
# Templates (#1130 part D): an admin edits the wording of an event inside the fixed layout, previews it, sends a test
# to themselves and publishes it. Reads need no step-up (nothing secret); every change does, compares the template's
# revision and is audited in the same transaction. Previews are rendered here, so the screen shows exactly what is sent.

class TemplateParts(BaseModel):
    model_config = ConfigDict(extra="forbid")
    subject: Optional[str] = Field(default=None, max_length=1000)
    heading: Optional[str] = Field(default=None, max_length=1000)
    text: Optional[str] = Field(default=None, max_length=10000)
    button: Optional[str] = Field(default=None, max_length=1000)

    def given(self) -> dict:
        return {k: v for k, v in self.model_dump().items() if v is not None}


class DraftBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int
    parts: TemplateParts


class TemplateRevision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int


class RestoreBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int
    version: int = Field(ge=0)  # 0: the standard wording from the code


class PreviewBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    parts: Optional[TemplateParts] = None  # none: the published wording


class TemplateTestBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: uuid.UUID
    parts: TemplateParts


def _template(event: str, channel: str) -> None:
    if not catalogue.editable(event) or channel not in catalogue.EVENTS[event]["channels"]:
        raise HTTPException(404, "There is no such template.")


def _parts(event: str, channel: str, given: dict) -> dict:
    """The full set of editable parts: what was sent, the code's wording for the rest."""
    return {**templates.standard(event, channel), **templates.clean(event, channel, given)}


def _checked(event: str, channel: str, parts: dict) -> dict:
    problems = catalogue.lint(event, channel, parts)
    if problems:
        raise HTTPException(422, {"code": "wording", "detail": problems[0], "problems": problems})
    return parts


def _sample(event: str, channel: str, parts: dict) -> dict:
    data = dict(catalogue.META[event]["sample"])
    if catalogue.EVENTS[event].get("link"):
        data["link"] = (setup_origin() or "https://app.tradeapp.co.za") + "/"
    sample = catalogue.render(event, channel, data, parts)
    if channel == "email":
        sample["html"] = layout.preview(sample["html"])
    return sample


@router.get("/templates")
async def list_templates(current: dict = Depends(require_admin)):
    """Every template an admin can edit, in the order of the screen's list, with its state."""
    states = await templates.summaries()
    out = []
    for event, meta in catalogue.META.items():
        for channel in catalogue.EVENTS[event]["channels"]:
            row = states.get(templates.row_id(event, channel)) or {}
            out.append({"event": event, "channel": channel, "group": meta["group"], "label": meta["label"],
                        "when": meta["when"], "revision": int(row.get("revision") or 0),
                        "draft_saved_at": (row.get("draft") or {}).get("saved_at"),
                        "published_version": (row.get("published") or {}).get("version"),
                        "published_at": (row.get("published") or {}).get("published_at")})
    return {"templates": out}


@router.get("/templates/{event}/{channel}")
async def get_template(event: str, channel: Literal["email", "sms"], current: dict = Depends(require_admin)):
    _template(event, channel)
    state = await templates.get(event, channel)
    spec = catalogue.EVENTS[event]
    return {"event": event, "channel": channel, **{k: catalogue.META[event][k] for k in ("group", "label", "when")},
            "variables": list(spec.get("variables", ())), "has_button": bool(spec.get("link")),
            "editable": list(catalogue.parts_for(event, channel)), "notice": catalogue.notice(event),
            "limits": {p: (catalogue.SMS_LIMIT if channel == "sms" else catalogue.LIMITS[p])
                       for p in catalogue.EDITABLE[channel]},
            "footer": spec[channel].get("footer", ""),
            "standard": templates.standard(event, channel), **state}


@router.post("/templates/{event}/{channel}/preview")
async def preview_template(event: str, channel: Literal["email", "sms"], body: PreviewBody,
                           current: dict = Depends(require_admin)):
    """The message as it would be sent, filled with sample values, and what would stop it being published."""
    _template(event, channel)
    if body.parts is None:
        parts = await templates.published(event, channel) or templates.standard(event, channel)
    else:
        parts = _parts(event, channel, body.parts.given())
    problems = catalogue.lint(event, channel, parts)
    if problems:
        return {"problems": problems, "rendered": None}
    return {"problems": [], "rendered": _sample(event, channel, parts)}


async def _template_change(request: Request, current: dict, event: str, channel: str, revision: int, changes: dict,
                           audit: str, summary: str, details: dict) -> dict:
    await _prepared()
    async with operator_transaction(request, current, operator=False):
        if not await templates.write(event, channel, revision, changes):
            raise HTTPException(409, "Someone else changed this template. Reload it and try again.")
        await governance.record(audit, summary, entity_type="notification_settings",
                                entity_id=templates.row_id(event, channel),
                                details={"event": event, "channel": channel, **details}, must_commit_with_change=True)
    templates.forget(event, channel)
    return await get_template(event, channel, current)


@router.put("/templates/{event}/{channel}/draft")
async def save_draft(event: str, channel: Literal["email", "sms"], body: DraftBody, request: Request,
                     current: dict = Depends(require_admin)):
    """Save the wording being worked on. Nothing sent changes until it is published."""
    if (ask := step_up(request)) is not None:
        return ask
    _template(event, channel)
    parts = _checked(event, channel, _parts(event, channel, body.parts.given()))
    return await _template_change(request, current, event, channel, body.revision,
                                  {"draft": {"parts": parts, "saved_at": _now(), "saved_by": current["id"]}},
                                  "notifications.template_draft_saved", "Notification template draft saved", {})


@router.delete("/templates/{event}/{channel}/draft")
async def discard_draft(event: str, channel: Literal["email", "sms"], revision: int, request: Request,
                        current: dict = Depends(require_admin)):
    if (ask := step_up(request)) is not None:
        return ask
    _template(event, channel)
    return await _template_change(request, current, event, channel, revision, {"draft": None},
                                  "notifications.template_draft_discarded", "Notification template draft discarded", {})


@router.post("/templates/{event}/{channel}/publish")
async def publish_template(event: str, channel: Literal["email", "sms"], body: TemplateRevision, request: Request,
                           current: dict = Depends(require_admin)):
    """The saved draft becomes the wording every message of this event uses, from the next one sent."""
    if (ask := step_up(request)) is not None:
        return ask
    _template(event, channel)
    state = await templates.get(event, channel)
    if state["revision"] != body.revision:
        raise HTTPException(409, "Someone else changed this template. Reload it and try again.")
    if not state["draft"]:
        raise HTTPException(422, "Save a draft before publishing.")
    parts = _checked(event, channel, _parts(event, channel, state["draft"]["parts"]))
    old = state["published"]
    version = int((old or {}).get("version") or 0) + 1
    new = {"parts": parts, "version": version, "published_at": _now(), "published_by": current["id"]}
    versions = ([old] if old else []) + state["versions"]
    return await _template_change(request, current, event, channel, body.revision,
                                  {"published": new, "draft": None, "versions": versions[:templates.VERSIONS_KEPT]},
                                  "notifications.template_published", "Notification template published",
                                  {"version": version, "parts": parts})


@router.post("/templates/{event}/{channel}/restore")
async def restore_template(event: str, channel: Literal["email", "sms"], body: RestoreBody, request: Request,
                           current: dict = Depends(require_admin)):
    """Copy an earlier published wording (or, with version 0, the standard wording) into the draft, to publish."""
    if (ask := step_up(request)) is not None:
        return ask
    _template(event, channel)
    state = await templates.get(event, channel)
    if body.version == 0:
        parts = templates.standard(event, channel)
    else:
        found = [v for v in [state["published"], *state["versions"]] if v and v.get("version") == body.version]
        if not found:
            raise HTTPException(404, "That version is no longer kept.")
        parts = found[0]["parts"]
    return await _template_change(request, current, event, channel, body.revision,
                                  {"draft": {"parts": parts, "saved_at": _now(), "saved_by": current["id"],
                                             "restored_from": body.version}},
                                  "notifications.template_draft_saved", "Notification template draft restored",
                                  {"restored_from": body.version})


@router.post("/templates/{event}/{channel}/test")
async def test_template(event: str, channel: Literal["email", "sms"], body: TemplateTestBody, request: Request,
                        current: dict = Depends(require_admin)):
    """The wording on screen, filled with sample values, to the admin's own address or number. Counts against the
    same five tests an hour as the provider test. A repeated request_id is the same message."""
    if (ask := step_up(request)) is not None:
        return ask
    _template(event, channel)
    parts = _checked(event, channel, _parts(event, channel, body.parts.given()))
    await _prepared()
    await docstore.prepare(db, ["users"])
    key = f"template_test:{channel}:{body.request_id}"
    doc = await settings.load()
    provider = settings.provider_for(channel, doc)
    try:
        async with docstore.transaction(db):
            if await _test_slot(current["id"], key):
                return {"delivery_id": key}
            delivery_id = await notifications.notify(
                "template_test", user_id=current["id"], channel=channel, key=key, actor_id=current["id"],
                pinned=settings.identity(provider, doc), provider=provider,
                data={**catalogue.META[event]["sample"], "_event": event, "_parts": parts, "path": "/"})
    except notifications.NotSendable:
        raise HTTPException(422, "Your account has no email address." if channel == "email"
                            else "Your profile has no mobile number. Add it under your name at the bottom of the menu.") from None
    await governance.record("notifications.test_requested", f"Test of the {event} {channel} wording requested",
                            entity_type="notification_deliveries", entity_id=delivery_id,
                            details={"provider": provider, "event": event})
    notify_outbox.kick()
    return {"delivery_id": delivery_id}
