"""Sends one queued notification (#866): the outbox's "notify.v1" channel (core/notify_outbox.py claims the row,
holds the lease and applies the 30 s deadline; this decides and records the outcome).

Order (design section 9, "The 30 s worker deadline"):
1. A delivery already `sending` means an earlier worker stopped mid-send: it is held `uncertain`, never sent again.
2. Paused, channel off, provider suspended or not configured: the message waits (Defer, no attempt counted).
3. The destination is read again from the user's record; a changed or missing one skips the message (a new address
   never inherits a queued message).
4. The delivery is committed as `sending` (with its attempt number) before the adapter runs.
5. The adapter's typed result decides: accepted, back to queued (transient, before the point of no return),
   deferred with the provider suspended (configuration), failed (refused), or uncertain (held). A deadline, a
   cancellation or any unexpected error is held `uncertain`: only a failure the adapter proves happened before the
   point of no return releases a message for another attempt.
"""
from __future__ import annotations

import asyncio
import html as html_lib
import re
import logging
import uuid
from datetime import datetime, timezone
from typing import Optional

from core import notify_outbox
from core.db import db
from core.notify_outbox import Defer, Failed, Retry
from notifications import catalogue, deliveries, recipients, settings, templates
from notifications.channels.base import ConfigError, Message, NotSubmitted, Refused, Uncertain
from notifications.channels.email import postmark, smtp
from notifications.channels.sms import bulksms

logger = logging.getLogger(__name__)
CHANNEL = "notify.v1"
WAIT_S = 900  # how long a waiting message sleeps before it is looked at again (a fixed setting wakes it sooner)
ADAPTERS = {"postmark": postmark, "smtp": smtp, "bulksms": bulksms}
_SAFE_PATH = re.compile(r"/[A-Za-z0-9/_?=&.-]{0,200}")  # an app screen: no scheme, host or quotes
# An applicant's link kinds: (the grant in core/onboarding, the app page, the fragment's name).
APPLICANT_LINKS = {"draft_resume": ("resume", "/onboarding", "resume"),
                   "application_reply": ("reply", "/application-reply", "token")}


def _expired(row: dict) -> bool:
    return bool(row.get("expires_at")) and row["expires_at"] <= datetime.now(timezone.utc).isoformat()


async def _wait(row: dict, reason: str) -> None:
    if row["status"] != "deferred" or row.get("reason") != reason:  # one history entry per reason, not per sweep
        await deliveries.move(row, "deferred", reason=reason)
    raise Defer(reason, WAIT_S)


async def _destination(row: dict, to: dict):
    dest = await recipients.address(to, row["channel"])
    if not dest or deliveries.fingerprint(row["channel"], dest) != row.get("destination_fp"):
        return None  # changed since it was queued: the new address does not inherit the message
    return dest


async def _template_test(row: dict, data: dict) -> dict:
    """An admin's test of a template's wording (#1130 part D): rendered in the copied event's wording, which the route
    checked, with its sample values. The button, if the event has one, goes to the app's home page (never a set-up
    link or a car); with no app address the test goes without it. The subject says it is a test."""
    from routes import auth
    event, parts = data.get("_event"), data.get("_parts")
    if event not in catalogue.META or row["channel"] not in catalogue.EVENTS[event]["channels"] \
            or not isinstance(parts, dict) or catalogue.lint(event, row["channel"], parts):
        await deliveries.move(row, "skipped", reason="unknown_event")
        raise Failed("unknown_event")
    base = auth.setup_origin()
    sample = {**catalogue.META[event]["sample"], "link": base + "/" if base.startswith("https://") else ""}
    content = catalogue.render(event, row["channel"], sample, parts)
    if row["channel"] == "email":
        content["subject"] = "[Test] " + content["subject"]
    else:
        content["text"] = "[Test] " + content["text"]
    return content


async def _link(row: dict, kind: str, to: dict, dest: str, data: dict) -> str:
    """The button's address, made now so the queue never holds a live link.
    "password_setup": a single-use set-up grant for the recipient's account (routes/auth.issue_setup_link), valid as
    long as the welcome email (catalogue.WELCOME_LINK_S). Issuing it revokes any earlier unused one, so a retry
    before the provider took the message leaves only the newest link working. An account that no longer waits for
    set-up (password already set or reset, email changed, switched off) gets no email at all."""
    from routes import auth
    base = auth.setup_origin()
    if not base.startswith("https://"):
        await _wait(row, "no_app_url")  # waits until APP_BASE_URL is set; expires with the message
    if kind == "app":  # a screen in the app; the path came from the server, never from a request
        path = str(data.get("path") or "")
        if not _SAFE_PATH.fullmatch(path):
            await deliveries.move(row, "skipped", reason="unknown_event")
            raise Failed("bad_path")
        return base + path
    if kind in APPLICANT_LINKS and to.get("application"):
        # An applicant's one-time link (#724, #727): its secret is made now and only its hash kept on the application.
        from core import onboarding
        grant = await onboarding.issue_link(to["application"], dest, APPLICANT_LINKS[kind][0],
                                            str(data.get("request") or ""), row["id"])
        if not grant:
            await deliveries.move(row, "skipped", reason="no_longer_needed")
            raise Failed("skipped: no_longer_needed")
        # In the fragment, which a browser never sends to a server, so no log or proxy sees it.
        return f"{base}{APPLICANT_LINKS[kind][1]}#{APPLICANT_LINKS[kind][2]}={grant}"
    if kind != "password_setup" or not to.get("user"):
        await deliveries.move(row, "skipped", reason="unknown_event")
        raise Failed("unknown_event")
    token = await auth.issue_setup_link(to["user"], dest, catalogue.WELCOME_LINK_S)
    if not token:
        await deliveries.move(row, "skipped", reason="setup_not_pending")
        raise Failed("skipped: setup_not_pending")
    return f"{base}/reset-password?token={token}"


class _Unavailable(Exception):
    """Email can't go now: the layer is off, sending is paused, email is switched off, or the provider is suspended
    or not set up."""


def plain_text(body: str) -> str:
    """The text part when a caller gives none: a link keeps its address ("Set your password (https://...)"), tags go
    and entities are decoded, so the text copy works as well as the HTML one."""
    def link(m: re.Match) -> str:
        label = re.sub(r"<[^>]+>", "", m.group(2)).strip()
        return f"{label} ({m.group(1)})" if label and label != m.group(1) else m.group(1)
    body = re.sub(r"<a\s[^>]*?href=\"([^\"]*)\"[^>]*>(.*?)</a>", link, body, flags=re.I | re.S)
    return html_lib.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", body))).strip()


async def _prepare(to: str, subject: str, html: str, text: Optional[str]):
    """(provider, its settings, the settings row, the message). Raises _Unavailable, or whatever reading the
    settings raised. The same checks a queued message passes, so the cockpit's switches cover every email."""
    from notifications import enabled  # the package imports this module: read at send time, not import time
    if not enabled():
        raise _Unavailable()
    doc = await settings.load()
    provider = settings.provider_for("email", doc)
    if doc.get("dispatch_paused") or not ((doc.get("channels") or {}).get("email") or {}).get("enabled") \
            or settings.suspended(provider, doc):
        raise _Unavailable()
    cfg, _ = settings.active(provider, doc)
    if cfg is None:
        raise _Unavailable()
    message = Message(delivery_id="direct-" + uuid.uuid4().hex, to=to, text=text or plain_text(html),
                      subject=subject, html=html)
    return provider, cfg, doc, message


async def _submit(provider: str, cfg, doc: dict, message: Message) -> None:
    """The adapter's send, with its typed failure raised as is. A configuration error suspends the provider and
    alerts once, as for a queued message. From here on the provider may have the message (notify_outbox.may_have_sent)."""
    notify_outbox.may_have_sent()
    try:
        await ADAPTERS[provider].send(cfg, message)
    except ConfigError as e:
        try:
            if await settings.record_health(provider, "needs_attention", e.code):
                await alert(provider, e.code)
        except Exception:  # noqa: BLE001 - the send already failed; that is what the caller hears  # silent-ok: logged here
            logger.exception("notifications: %s could not be marked as needing attention", provider)
        raise
    if ((doc.get("health") or {}).get(provider) or {}).get("state") != "ok":
        try:
            await settings.record_health(provider, "ok")
        except Exception:  # noqa: BLE001 - the email went; only the health mark is late  # silent-ok: logged here
            logger.warning("notifications: %s's health could not be marked ok", provider)


async def email_ready() -> bool:
    """For a caller that must know before it commits (a regional invitation). False when email can't go or its
    settings can't be read."""
    try:
        await _prepare("", "", "", "")
        return True
    except _Unavailable:
        return False
    except Exception as e:  # noqa: BLE001 - the caller answers 503  # silent-ok: logged here
        logger.warning("notifications: the email settings could not be read (%s)", type(e).__name__)
        return False


async def send_email_now(*, to: str, subject: str, html: str, text: Optional[str] = None) -> bool:
    """One email outside the queue (a password reset, an invitation, a notice to support) through the provider chosen
    in the cockpit. True when the provider took it. False when it can't go, its settings can't be read or the
    provider didn't take it; never raises. Logs only a fixed reason, never the recipient or the provider's text. Not
    in the delivery log: its caller keeps its own record."""
    try:
        provider, cfg, doc, message = await _prepare(to, subject, html, text)
    except _Unavailable:
        logger.warning("notifications: an email was not sent (email is off, paused, suspended or not set up)")
        return False
    except Exception as e:  # noqa: BLE001 - the caller gets False  # silent-ok: logged here
        logger.warning("notifications: an email was not sent; its settings could not be read (%s)", type(e).__name__)
        return False
    try:
        await _submit(provider, cfg, doc, message)
        return True
    except Exception as e:  # noqa: BLE001 - a typed failure's fixed code, never the provider's text  # silent-ok: logged here; the caller gets False
        logger.warning("notifications: an email via %s was not sent (%s)", provider,
                       getattr(e, "code", type(e).__name__))
        return False


async def send_email_queued(*, to: str, subject: str, html: str, text: Optional[str] = None) -> bool:
    """For the older outbox's email senders (outbox email, saved-search matches, weekly summaries): the provider's
    outcome in the outbox's terms.
    - Not sent (email unavailable, settings unreadable, NotSubmitted, or a configuration error, which also suspends
      the provider): Retry. The row gives up after its attempts (about three hours) rather than going out days late.
    - Refused for good: Failed.
    - Maybe taken (Uncertain; and, through may_have_sent, the worker deadline or any unexpected error once the adapter
      has started): held as failed, never sent again."""
    try:
        provider, cfg, doc, message = await _prepare(to, subject, html, text)
    except _Unavailable:
        raise Retry("email_unavailable") from None
    except Exception as e:  # noqa: BLE001 - nothing was submitted: safe to try again
        raise Retry(f"email_settings_unreadable: {type(e).__name__}") from None
    try:
        await _submit(provider, cfg, doc, message)
    except (NotSubmitted, ConfigError) as e:
        raise Retry(e.code) from None
    except Refused as e:
        raise Failed(e.code) from None
    except Uncertain as e:
        raise Failed(f"held: {e.code}") from None
    return True


async def alert(provider: str, code: str) -> None:
    """Once per suspension: an error in the system log (picked up by the log scans) and an audit event. Never through
    the notification layer itself, which is what just failed."""
    import governance
    logger.error("notifications: %s suspended (%s); messages wait until the settings are corrected and checked",
                 provider, code)
    await governance.record("notifications.provider_suspended", f"{provider} paused: {code}",
                            entity_type="notification_settings", entity_id=settings.ID,
                            details={"provider": provider, "code": code})


async def handle(to, payload: dict) -> bool:
    row = await deliveries.get(payload.get("delivery_id") or "")
    if row is None:
        raise Failed("delivery_missing")
    if row["status"] == "accepted":
        return True  # accepted before the outbox row was marked: done, not sent twice
    if row["status"] in deliveries.FINAL:
        raise Failed(f"held: {row['status']}" if row["status"] == "uncertain" else row["status"])
    if row["status"] == "sending":
        await deliveries.move(row, "uncertain", reason="worker_lost")
        raise Failed("held: worker_lost")
    if _expired(row):
        await deliveries.move(row, "expired", reason="expired")
        raise Failed("expired")

    doc = await settings.load()
    # A pinned test goes through the provider it was queued for (it proves those settings); anything else through the
    # channel's provider now, so switching provider moves waiting messages with it.
    pinned_to = row.get("provider") if row.get("pinned") else None
    provider = pinned_to if pinned_to in settings.CHANNEL_PROVIDERS[row["channel"]] \
        else settings.provider_for(row["channel"], doc)
    spec = catalogue.EVENTS.get(row["event"])
    if spec is None:
        await deliveries.move(row, "skipped", reason="unknown_event")
        raise Failed("unknown_event")
    if doc.get("dispatch_paused"):
        await _wait(row, "paused")
    if not spec.get("required") and not ((doc.get("channels") or {}).get(row["channel"]) or {}).get("enabled"):
        await _wait(row, "channel_off")
    if settings.suspended(provider, doc):
        # This message's own try suspended the provider: it keeps that real failure while the same provider stays
        # suspended for it, so the log doesn't turn a failed send back into plain Waiting (#1277 review).
        code = ((doc.get("health") or {}).get(provider) or {}).get("code")
        if row["status"] == "deferred" and row.get("provider") == provider and code and row.get("reason") == code:
            raise Defer(code, WAIT_S)
        await _wait(row, "needs_attention")
    cfg, state = settings.active(provider, doc)
    if cfg is None:
        await _wait(row, state)
    if row.get("pinned") and row["pinned"] != settings.identity(provider, doc):
        await deliveries.move(row, "skipped", reason="settings_changed")  # a test proves only the settings it was for
        raise Failed("skipped: settings_changed")

    if spec.get("pref") and (to or {}).get("user"):
        from notifications import wants  # the package imports this module: read at send time, not import time
        if not await wants(row["event"], to["user"]):
            await deliveries.move(row, "skipped", reason="switched_off_by_user")
            raise Failed("skipped: switched_off_by_user")
    # Trading news is about one dealership: the recipient must still reach it now (review of PR 1138). A trading event
    # queued without that binding (an older row, a bug) is never sent.
    if spec.get("scoped") and not (to or {}).get("dealership"):
        await deliveries.move(row, "skipped", reason="no_scope")
        raise Failed("skipped: no_scope")
    if (to or {}).get("dealership") and not await recipients.reaches(to.get("user"), to["dealership"]):
        await deliveries.move(row, "skipped", reason="recipient_moved")
        raise Failed("skipped: recipient_moved")
    fresh = {}
    if spec.get("recheck") == "feed_ending":  # still true now? sold, relisted or already out of the feed: not sent
        from notifications import feed_ending
        fresh = await feed_ending.still_due(payload.get("data") or {}, to or {})
        if fresh is None:
            await deliveries.move(row, "skipped", reason="no_longer_needed")
            raise Failed("skipped: no_longer_needed")
    dest = await _destination(row, to)
    if dest is None:
        await deliveries.move(row, "skipped", reason="destination_changed")
        raise Failed("skipped: destination_changed")
    data = {**(payload.get("data") or {}), **fresh}  # values read again at send time win over the queued ones
    if row["event"] == "template_test":  # an admin's own test of a draft: that event's wording, sample values
        content = await _template_test(row, data)
    else:
        if spec.get("link"):
            data["link"] = await _link(row, spec["link"], to or {}, dest, data)
        if spec.get("secret") == "email_code":  # made now, so the queue never holds a working code (#727)
            from core import onboarding
            code = (to or {}).get("application") and await onboarding.issue_code(
                to["application"], dest, str(data.get("request") or ""), row["id"])
            if not code:
                await deliveries.move(row, "skipped", reason="no_longer_needed")
                raise Failed("skipped: no_longer_needed")
            data["code"] = code
        # An admin's published wording (#1130 part D), read when the message goes, else the code's.
        content = catalogue.render(row["event"], row["channel"], data,
                                   await templates.published(row["event"], row["channel"]))
    message = Message(delivery_id=row["id"], to=dest, text=content["text"], subject=content.get("subject", ""),
                      html=content.get("html"))

    # The outbox's attempt number for this try (#1038); outside the worker (a direct call) the next one.
    sending = await deliveries.move(row, "sending", provider=provider,  # the log names the provider actually used
                                    attempt=notify_outbox.attempt() or int(row.get("attempts") or 0) + 1)
    if sending is None:
        raise Retry("changed_meanwhile")
    try:
        outcome = await ADAPTERS[provider].send(cfg, message)
    except NotSubmitted as e:
        if int(sending.get("attempts") or 0) >= notify_outbox.MAX_ATTEMPTS:  # the last try: the log says so too
            await deliveries.move(sending, "dead", reason=e.code)
            logger.error("notifications: %s gave up after %d attempts (%s)", row["id"], sending["attempts"], e.code)
            raise Failed(f"dead: {e.code}") from None
        await deliveries.move(sending, "queued", reason=e.code)
        raise Retry(e.code) from None
    except ConfigError as e:
        await deliveries.move(sending, "deferred", reason=e.code)
        if await settings.record_health(provider, "needs_attention", e.code):
            await alert(provider, e.code)
        raise Defer(e.code, WAIT_S) from None
    except Refused as e:
        await deliveries.move(sending, "failed", reason=e.code)
        raise Failed(e.code) from None
    except Uncertain as e:
        await deliveries.move(sending, "uncertain", reason=e.code)
        raise Failed(f"held: {e.code}") from None
    except asyncio.CancelledError:  # the worker deadline: the send thread may still finish, so never retried
        await asyncio.shield(deliveries.move(sending, "uncertain", reason="deadline"))
        raise
    except Exception:  # noqa: BLE001 - unknown means it may have been sent  # silent-ok: recorded as held and logged
        logger.exception("notifications: unexpected error sending %s; held for an admin", row["id"])
        await deliveries.move(sending, "uncertain", reason="unexpected")
        raise Failed("held: unexpected") from None
    await deliveries.move(sending, "accepted", provider_message_id=outcome.provider_message_id, units=outcome.units)
    if ((doc.get("health") or {}).get(provider) or {}).get("state") != "ok":
        await settings.record_health(provider, "ok")
    return True


async def wake_waiting() -> int:
    """After settings are fixed or switched on: waiting messages are looked at now, not at their next WAIT_S."""
    now = datetime.now(timezone.utc).isoformat()
    res = await db[notify_outbox.COLL].update_many({"channel": CHANNEL, "status": "pending", "next_at": {"$gt": now}},
                                                   {"$set": {"next_at": now}})
    if res.modified_count:
        notify_outbox.kick()
    return res.modified_count


async def gave_up(outbox_row: dict, error: str) -> None:
    """The outbox gave up on a message (#1038), for example after tries that stopped before `sending`: its delivery is
    closed too, so the log never shows a message waiting that will not be sent. Waiting means `dead`; a delivery
    caught mid-send is held `uncertain`, since it may have gone. A closed delivery is left as it is. `outbox_row`
    carries the count the last try ended on, so both records end on the same number."""
    row = await deliveries.get((outbox_row.get("payload") or {}).get("delivery_id") or "")
    if row is None or row["status"] in deliveries.FINAL:
        return
    attempt = int(outbox_row.get("attempts") or 0) or None
    if row["status"] == "sending":
        moved = await deliveries.move(row, "uncertain", reason="worker_lost", attempt=attempt)
    else:
        moved = await deliveries.move(row, "dead", reason="outbox_gave_up", attempt=attempt)
    if moved is None:  # changed meanwhile: the support email about the outbox row is then the only signal
        logger.error("notifications: %s could not be closed after the outbox gave up (%s)", row["id"], error)
        return
    logger.error("notifications: %s closed after the outbox gave up (%s)", row["id"], error)


notify_outbox.SENDERS[CHANNEL] = handle  # registered on import, on every worker (server.py imports the package)
notify_outbox.ON_DEAD[CHANNEL] = gave_up
