"""The signed-in dealer's account: push notifications and preferences, and their dealership details."""
from __future__ import annotations

import asyncio
import json
import re
from typing import Dict, Literal, Optional

import docstore
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from models.registration import DealershipUpdate
from pydantic import BaseModel, Field

from core import field_crypto, session_family
from core.auth import SESSION_ENDED, get_current_user, get_user_flexible, is_manager
from core.config import logger
from core.db import db
from core.helpdesk_access import HELPDESK_ROLES
from core.util import now_utc

router = APIRouter()


# Notification preference keys, in the Profile screen's order (dealer portal redesign #211), with their labels.
#
# Per channel (#1130 part E). `channels` lists how the item can reach the dealer; `always` the channels it always uses
# (shown locked). Each key has one main switch, `notification_preferences.<key>`: the push switch, or the email switch
# for an email-only item. An item that goes by push and email has its own email switch too,
# `notification_email.<key>`: until the dealer sets it, email follows the push switch (as before #1130 part E).
# `linked` means one switch for both channels (the weekly summary sends both from one choice). A missing key takes the
# entry's `default` (opted in when it has none); an explicit bool always wins. Older apps read and write only
# `preferences`, which keeps its meaning.
NOTIFICATION_PREF_KEYS = {
    "ownership_ready": {
        "label": "Ownership history ready",
        "description": "When ownership history arrives for a report you ordered or a vehicle you cover.",
        "roles": ["dealer"],
        "channels": ["push"],
    },
    "cover_offer_received": {
        "label": "New cover on my vehicles",
        "description": "When a dealer gives, raises or reduces a cover on your vehicle.",
        "roles": ["dealer"],
        "channels": ["push", "email"],
    },
    # Every push has its own switch (owner, 17 Dec 2026, #1282). The two cover outcomes replace `cover_outcome`, an
    # email-only switch: a dealer who had turned it off keeps those emails off (carry_over_cover_outcome).
    "cover_accepted": {
        "label": "My cover was accepted",
        "description": "When a dealer sells you a car you covered.",
        "roles": ["dealer"],
        "channels": ["push", "email"],
    },
    "cover_lost": {
        "label": "My cover was declined or cancelled",
        "description": "When a dealer declines your cover, or it is cancelled because the car changed.",
        "roles": ["dealer"],
        "channels": ["push", "email"],
    },
    "cover_completed": {
        "label": "Condition added to a car I covered",
        "description": "When a dealer adds the condition and recon of a car you covered before they had seen it.",
        "roles": ["dealer"],
        "channels": ["push", "email"],
    },
    "cover_wanted": {
        "label": "Vehicles waiting for my cover",
        "description": "When a new car matches one of your saved Give cover searches, by push, email or WhatsApp as "
                       "each search is set. Off stops them all.",
        "roles": ["dealer"],
        "channels": ["push", "email"],
        "linked": True,  # one switch for every channel a saved search alerts by (core/saved_searches.PREF)
    },
    "feed_ending": {
        "label": "My car is closing for covers",
        "description": "The day before one of your cars closes for covers.",
        "roles": ["dealer"],
        "channels": ["email"],
    },
    "weekly_summary": {
        "label": "Weekly trading summary",
        "description": "Every Monday, by email and push: last week's cars, covers and deals (your dealership's for managers, your own otherwise).",
        "roles": ["dealer"],
        "default": False,
        "channels": ["push", "email"],
        "linked": True,
    },
    "valuation_declined": {
        "label": "Valuation declined",
        "description": "When TradeApp can't make an offer on one of your cars.",
        "roles": ["dealer"],
        "channels": ["push"],
    },
    "outside_reply": {
        "label": "Outside buyer responded",
        "description": "When a buyer answers your request to confirm a sale outside TradeApp.",
        "roles": ["dealer"],
        "channels": ["push"],
    },
    "noc_alerts": {
        "label": "NOC alerts",
        "description": "When a NOC panel turns red, and when it clears.",
        "roles": ["admin"],
        "channels": ["push", "email"],
    },
    "helpdesk_tickets": {
        "label": "Support tickets",
        "description": "When a ticket arrives, a dealer replies or reopens one, or a ticket is assigned to you.",
        "roles": ["helpdesk_agent", "helpdesk_manager"],
        "channels": ["push"],
    },
}


async def carry_over_cover_outcome() -> None:
    """Once a dealer's choice is copied it is theirs, so this is safe at every start: it only fills email switches
    that aren't set, for dealers who had turned the old `cover_outcome` email off."""
    for key in ("cover_accepted", "cover_lost"):
        await db.users.update_many({"notification_preferences.cover_outcome": False,
                                    f"notification_email.{key}": {"$exists": False}},
                                   {"$set": {f"notification_email.{key}": False}})


def _own_email(key: str) -> bool:
    """An item with a push switch and its own email switch."""
    meta = NOTIFICATION_PREF_KEYS[key]
    return "push" in meta["channels"] and "email" in meta["channels"] and not meta.get("linked")


class RegisterPushBody(BaseModel):
    platform: Literal["ios", "android", "web"]
    device_token: str = Field(..., min_length=1, max_length=4096)  # web: the browser's PushSubscription as JSON


# ============ Push registration ============
@router.post("/register-push", status_code=201)
async def register_push(body: RegisterPushBody, current: dict = Depends(get_current_user)):
    token = body.device_token
    if body.platform == "web":
        import web_push
        try:  # only a real browser push service, stored in one canonical form so re-subscribing finds the same row
            token = json.dumps(web_push.parse_subscription(token), sort_keys=True, separators=(",", ":"))
        except ValueError as e:
            raise HTTPException(422, str(e))
    try:
        import push_direct  # device tokens are stored in Postgres
        fid = (current.get("_session") or {}).get("fid")
        if fid:
            # Register and revoke take the family lock before changing a subscription, so a
            # registration already in flight cannot put a device back after remote sign-out.
            await docstore.prepare(db, ("session_families", "push_tokens", "audit_events"))
            async with docstore.transaction(db):
                rows = await db.session_families.find_locked(
                    {"id": fid, "user_id": current["id"]}, session_family.LIVE_FIELDS)
                if len(rows) != 1 or not session_family.is_live(rows[0]):
                    raise HTTPException(401, SESSION_ENDED)
                secret = await push_direct.register(db, user_id=current["id"], platform=body.platform,
                                                    device_token=token, session_handle=session_family.device_handle(fid))
        else:
            secret = await push_direct.register(db, user_id=current["id"], platform=body.platform, device_token=token)
    except HTTPException:
        raise
    except Exception:
        logger.exception("register-push failed")
        raise HTTPException(503, "Push notifications could not be enabled right now. Please try again later.")
    # device_token: what to keep for unregister/release (web: the canonical form stored here)
    return {"status": "registered", "device_secret": secret, "device_token": token}


@router.get("/push/web-key")
async def web_push_key():
    """The VAPID public key a browser subscribes with (#178); null when web push is switched off."""
    import web_push
    return {"public_key": web_push.public_key()}


class UnregisterPushBody(BaseModel):
    device_token: str = Field(..., min_length=1, max_length=4096)


@router.post("/unregister-push")
async def unregister_push(body: UnregisterPushBody, current: dict = Depends(get_current_user)):
    """Called on logout: stop sending this account's notifications to this device.
    Only removes the token if it is registered to the caller, so nobody can unsubscribe someone else."""
    res = await db.push_tokens.delete_one({"device_token": body.device_token, "user_id": current["id"]})
    return {"status": "unregistered" if res.deleted_count else "not_registered"}


class ReleasePushBody(BaseModel):
    device_token: str = Field(..., min_length=1, max_length=4096)
    device_secret: str = Field(..., min_length=16, max_length=200)


@router.post("/push/release")
async def release_push(body: ReleasePushBody):
    """Logout from a device, without needing a session (which may have expired while the phone was offline): the
    device proves it is the one registered with the secret it was given then (#37 RR-7)."""
    import push_direct
    released = await push_direct.release(db, device_token=body.device_token, device_secret=body.device_secret)
    return {"status": "released" if released else "not_registered"}


@router.get("/push/events/{event_id}")
async def push_event(event_id: str, current: dict = Depends(get_current_user)):
    """The details behind a notification, for its recipient only: a notification delivered late, or to a phone now
    signed in as someone else, shows nothing (#37 RR-7). Anything not marked `personal` is trading news: it shows only
    while the recipient still reaches its dealership, as in the alert centre, and nothing when the dealership is
    missing, as in an event stored before the field existed (review of #1288)."""
    import push_direct
    from core.tenancy import dealership_scope
    ev = await db[push_direct.EVENTS].find_one({"id": event_id}, {"_id": 0})
    if not ev or current["id"] not in (ev.get("user_ids") or []):
        raise HTTPException(404, "Notification not found")
    data = ev.get("data") or {}
    audience = data.get("audience")
    if audience:  # a manager's weekly totals: only while they still have that same view (review of #1288)
        from core.weekly_summary import scope_of
        if scope_of(current) != (audience.get("kind"), audience.get("ids")):
            raise HTTPException(404, "Notification not found")
    elif data.get("personal") is not True:
        scope, about = await dealership_scope(current), data.get("dealership_id")
        if not about or (scope is not None and about not in scope):
            raise HTTPException(404, "Notification not found")
    return {"title": data.get("title"), "message": data.get("message") or data.get("body"),
            "action_url": data.get("action_url") or data.get("deeplink")}


@router.get("/notifications/preferences")
async def get_notification_preferences(current: dict = Depends(get_current_user)):
    """The caller's notification choices. `preferences` has every catalogue key (its main switch: push, or email for
    an email-only item); `email` has the separate email switch of each item that has one. Missing keys take the
    catalogue default (opted in unless it says otherwise), and an unset email switch follows the main one. The
    client renders the list from `catalog` without knowing the taxonomy."""
    return {**_view(current), "catalog": _items(current)}


def _items(user: dict) -> dict:
    """The dealers' catalogue, plus what this role alone gets (administrators: the NOC alerts, #1468). Help desk staff
    get only their own (#1562)."""
    role = user.get("role")
    return {k: meta for k, meta in NOTIFICATION_PREF_KEYS.items()
            if role in meta["roles"] or ("dealer" in meta["roles"] and role not in HELPDESK_ROLES)}


def _view(user: dict) -> dict:
    items, stored = _items(user), user.get("notification_preferences") or {}
    main = {k: stored[k] if isinstance(stored.get(k), bool) else meta.get("default", True) for k, meta in items.items()}
    email = user.get("notification_email") or {}
    own = [k for k in items if _own_email(k)]
    # `email_follows`: the email switches not set yet, which move with the push switch (PR 1140 review). The app
    # shows them following, and changes them with the push switch until the dealer sets one.
    return {"preferences": main,
            "email": {k: email[k] if isinstance(email.get(k), bool) else main[k] for k in own},
            "email_follows": {k: not isinstance(email.get(k), bool) for k in own}}


class NotificationPreferencesUpdate(BaseModel):
    preferences: Dict[str, bool] = Field(default_factory=dict)
    email: Dict[str, bool] = Field(default_factory=dict)  # the separate email switches (#1130 part E)


@router.put("/notifications/preferences")
async def update_notification_preferences(
    body: NotificationPreferencesUpdate,
    current: dict = Depends(get_current_user),
):
    """Change the caller's notification preferences: only the keys sent, each set on its own (review of #228), so
    two saves at once can't undo each other and stored keys this client doesn't know about are kept. Keys outside
    the catalogue (or, under `email`, without their own email switch) and non-bool values are ignored. Returns every
    key as it now stands."""
    clean = {f"notification_preferences.{k}": v for k, v in (body.preferences or {}).items()
             if k in NOTIFICATION_PREF_KEYS and isinstance(v, bool)}
    clean.update({f"notification_email.{k}": v for k, v in (body.email or {}).items()
                  if k in NOTIFICATION_PREF_KEYS and _own_email(k) and isinstance(v, bool)})
    if clean:
        await db.users.update_one({"id": current["id"]}, {"$set": clean})
    fresh = await db.users.find_one({"id": current["id"]}, {"_id": 0, "role": 1, "notification_preferences": 1,
                                                            "notification_email": 1}) or {}
    return _view(fresh)


# ============ The alert centre (#449) ============
@router.get("/alerts")
async def list_alerts(before: Optional[str] = Query(None, max_length=200), current: dict = Depends(get_current_user)):
    """The caller's alerts about the dealerships they reach now, newest first, 30 at a time, and the unread count.
    `next` is the cursor for the following page (`before`), or null on the last one."""
    from core import alerts
    from core.read_pair import read_pair
    from core.tenancy import dealership_scope
    scope = await dealership_scope(current)  # one lookup for the request
    (items, nxt), unread = await read_pair(db, lambda: alerts.page(current["id"], scope, before),
                                           lambda: alerts.unread(current["id"], scope))
    return {"items": items, "unread": unread, "next": nxt}


@router.get("/alerts/unread")
async def unread_alerts(current: dict = Depends(get_current_user)):
    """One count, for the badge: read when the app opens, comes back to the front, or receives a push."""
    from core import alerts
    from core.tenancy import dealership_scope
    return {"unread": await alerts.unread(current["id"], await dealership_scope(current))}


class AlertsRead(BaseModel):
    ids: Optional[list[str]] = Field(None, max_length=100)  # none: every unread alert


@router.post("/alerts/read")
async def read_alerts(body: AlertsRead, current: dict = Depends(get_current_user)):
    """Mark the given alerts read (at most 100), or every unread one; only the caller's own. Returns the unread count."""
    from core import alerts
    from core.tenancy import dealership_scope
    scope = await dealership_scope(current)
    await alerts.mark_read(current["id"], scope, body.ids)
    return {"unread": await alerts.unread(current["id"], scope)}


# ============ The dealer's dealership ============
# What the company details form shows. The record also holds admins' notes, documents and contacts (#1510).
_OWN_DETAILS = ("id", "name", "address", "province", "company_reg_no", "vat_no", "contact_person", "contact_email",
                "contact_phone", "website", "bank_name", "bank_account_holder", "bank_account_no", "bank_branch_code",
                "bank_account_type", "bank_swift", "invoice_notes")
# Printed on what the dealership is paid by or billed with: a manager's to change, like the bank details (#1510).
_ON_INVOICES = {"address", "contact_email", "invoice_notes"}


def _own_details(d: dict) -> dict:
    d = field_crypto.present(d, "bank_account_no")
    return {"dealership": {k: d.get(k) for k in _OWN_DETAILS}}


@router.get("/my-dealership")
async def get_my_dealership(current: dict = Depends(get_current_user)):
    """Return the currently-signed-in user's dealership record so the
    Profile screen can pre-fill the Company Invoice Details form.

    Admins do not have a dealership — they get a 404 here (they should
    use `/admin/dealerships/{id}` instead).
    """
    dealership_id = current.get("dealership_id")
    if not dealership_id:
        raise HTTPException(404, "Current user has no dealership.")
    d = await db.dealerships.find_one({"id": dealership_id}, {"_id": 0})
    if not d:
        raise HTTPException(404, "Dealership not found.")
    return _own_details(d)


@router.patch("/my-dealership")
async def patch_my_dealership(
    payload: DealershipUpdate,
    current: dict = Depends(get_current_user),
):
    """Dealer self-serves updates to their own dealership's invoice
    details (banking, contact, website, notes).

    Guardrails: dealers cannot rename their dealership, change its
    `active` flag, or edit VAT / company-reg numbers via this endpoint
    — those touch billing identity and stay admin-only through
    `PATCH /admin/dealerships/{id}`. This restriction is applied by
    ignoring those keys silently instead of erroring, so the mobile
    form can still send the whole shape without special-casing.

    A group manager viewing all their dealerships names none, so the change is refused (400) rather than landing on
    their home dealership (review of #228): they choose the dealership first.
    """
    if current.get("view_all"):
        raise HTTPException(400, "Choose one dealership before changing its details.")
    dealership_id = current.get("dealership_id")
    if not dealership_id:
        raise HTTPException(404, "Current user has no dealership.")

    editable_fields = {
        "contact_person", "contact_email", "contact_phone", "website",
        "bank_name", "bank_account_holder", "bank_account_no",
        "bank_branch_code", "bank_account_type", "bank_swift",
        "invoice_notes", "address",
    }
    incoming = payload.dict(exclude_none=True)
    updates = {k: v for k, v in incoming.items() if k in editable_fields}
    if not updates:
        raise HTTPException(400, "No editable fields supplied.")
    # Where money is paid is a manager's decision (#159): managers sign in with a second factor, other users
    # don't, so a borrowed or stolen staff session can't redirect a refund or a payment. The form sends every
    # field, so a bank field only counts when its value differs from what is stored.
    managers = {k for k in updates if k.startswith("bank_") or k in _ON_INVOICES}
    if managers and not is_manager(current):
        record = await db.dealerships.find_one({"id": dealership_id}, {"_id": 0}) or {}
        stored = field_crypto.present(record, "bank_account_no")
        if any((updates[k] or "") != (stored.get(k) or "") for k in managers):
            raise HTTPException(403, "Only a manager at your dealership can change the bank details, address, email or invoice notes.")
        updates = {k: v for k, v in updates.items() if k not in managers}
        if not updates:
            return _own_details(record)
    match, unset = await field_crypto.bank_change(db, dealership_id, updates)
    if "address" in updates:
        # A changed one-line address replaces the lines the admin form shows, as in admin_update_dealership (#1612).
        # This form sends every field, so an unchanged address keeps them.
        stored = await db.dealerships.find_one({"id": dealership_id}, {"_id": 0, "address": 1}) or {}
        if (updates["address"] or "") != (stored.get("address") or ""):
            unset["address_lines"] = ""
    updates["updated_at"] = now_utc()

    result = await db.dealerships.update_one(
        match, {"$set": updates, **({"$unset": unset} if unset else {})}
    )
    if result.matched_count == 0:
        if "bank_account_no_enc" in match and await db.dealerships.find_one({"id": dealership_id}, {"id": 1}):
            raise HTTPException(409, "The bank details changed. Reload them and try again.")
        raise HTTPException(404, "Dealership not found.")
    return _own_details(await db.dealerships.find_one({"id": dealership_id}, {"_id": 0}))


@router.get("/my-dealership/invoice-details.pdf")
async def my_dealership_invoice_details_pdf(
    current: dict = Depends(get_user_flexible),
):
    """Generate a clean, UN-BRANDED PDF summarising the dealership's
    invoice-issuing details so the dealer can attach it to
    correspondence with suppliers / customers.

    IMPORTANT: no TradeAPP branding, no logo, no marketing footer —
    the user explicitly asked for a supplier-safe document that
    represents ONLY their own company. Anything TradeAPP-ish would
    defeat the purpose.

    Accepts both `Authorization: Bearer <jwt>` (in-app fetch) and
    `?access_token=<jwt>` (native WebBrowser opening the URL directly).
    """
    dealership_id = current.get("dealership_id")
    if not dealership_id:
        raise HTTPException(404, "Current user has no dealership.")
    d = await db.dealerships.find_one({"id": dealership_id}, {"_id": 0})
    if not d:
        raise HTTPException(404, "Dealership not found.")

    try:
        pdf_bytes = await asyncio.to_thread(_build_dealership_invoice_details_pdf, d)
    except field_crypto.Unreadable:
        raise HTTPException(503, "Bank details could not be verified. Please contact support.") from None
    # Letters and digits only: a header can't carry a curly apostrophe or a long dash (#1499). The app names its own copy.
    filename = re.sub(r"[^A-Za-z0-9]+", "_", d.get("name") or "").strip("_") or "company"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'inline; filename="{filename}_invoice_details.pdf"',
            "Cache-Control": "no-store",
        },
    )


def _build_dealership_invoice_details_pdf(d: dict) -> bytes:
    """Render the un-branded Company Invoice Details PDF.

    Layout is deliberately plain — a business-card style header with
    the company name, then two-column key/value tables for Company
    Details, Contact Details, and Banking Details. Every section is
    rendered ONLY if it has at least one populated field, so the
    document never shows a wall of blank rows.
    """
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.lib import colors as rl_colors
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle
    from io import BytesIO
    from xml.sax.saxutils import escape

    # The dealer's own document: the full account number, opened only here (SEC-03).
    sealed = d.get("bank_account_no_enc")
    if sealed is None and (d.get("bank_account_no_last4") or d.get("bank_account_no")):
        raise field_crypto.Unreadable()
    d = {**d, "bank_account_no": field_crypto.reveal_record(sealed, "dealerships", d, "bank_account_no")
         if sealed is not None else None}

    def _v(*keys: str) -> str:
        """First non-empty stringified value from the doc for any of the
        keys, or the empty string. Prevents "None" from bleeding into
        the PDF for freshly-created dealerships."""
        for k in keys:
            v = d.get(k)
            if v is None:
                continue
            s = str(v).strip()
            if s:
                return s
        return ""

    def _t(*keys: str) -> str:
        """The same value for a Paragraph, whose text is markup: "<" and "&" as typed, and its line breaks (#1499)."""
        return escape(_v(*keys)).replace("\n", "<br/>")

    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=A4,
        leftMargin=22 * mm, rightMargin=22 * mm,
        topMargin=24 * mm, bottomMargin=22 * mm,
        title=f"{_v('name') or 'Company'} — Invoice Details",
        author=_v("name") or "Company",
    )
    styles = getSampleStyleSheet()

    ink = rl_colors.HexColor("#111111")
    subtle = rl_colors.HexColor("#666666")
    rule = rl_colors.HexColor("#E4E4E7")

    style_company = ParagraphStyle(
        "company", parent=styles["Title"], fontName="Helvetica-Bold",
        fontSize=22, textColor=ink, alignment=0, spaceAfter=2,
    )
    style_sub = ParagraphStyle(
        "sub", parent=styles["Normal"], fontName="Helvetica",
        fontSize=10, textColor=subtle, alignment=0, spaceAfter=10,
    )
    style_section = ParagraphStyle(
        "section", parent=styles["Heading2"], fontName="Helvetica-Bold",
        fontSize=11, textColor=ink, alignment=0, spaceBefore=14,
        spaceAfter=6, letterSpacing=1,
    )
    style_body = ParagraphStyle(
        "body", parent=styles["Normal"], fontName="Helvetica",
        fontSize=10, textColor=ink, leading=13,
    )
    style_muted = ParagraphStyle(
        "muted", parent=styles["Normal"], fontName="Helvetica-Oblique",
        fontSize=9, textColor=subtle, leading=12,
    )

    story = []

    # ---- Header block: company name + optional strapline --------------
    story.append(Paragraph(_t("name") or "Company", style_company))

    # Strapline: use the first non-empty of website / contact_email so the
    # top of the sheet always has SOMETHING to identify the dealership by.
    strapline_bits = []
    if _v("website"):        strapline_bits.append(_t("website"))
    if _v("contact_email"):  strapline_bits.append(_t("contact_email"))
    if _v("contact_phone"):  strapline_bits.append(_t("contact_phone"))
    if strapline_bits:
        story.append(Paragraph("  ·  ".join(strapline_bits), style_sub))

    # Divider rule so the header feels grounded.
    story.append(Spacer(1, 4))
    rule_tbl = Table([[""]], colWidths=[166 * mm], rowHeights=[0.6])
    rule_tbl.setStyle(TableStyle([("LINEBELOW", (0, 0), (-1, -1), 0.6, rule)]))
    story.append(rule_tbl)
    story.append(Spacer(1, 6))

    # ---- Section: Company details -------------------------------------
    company_rows: list[list[str]] = []
    if _v("company_reg_no"):
        company_rows.append(["Company Registration No.", _v("company_reg_no")])
    if _v("vat_no"):
        company_rows.append(["VAT Number", _v("vat_no")])
    if _v("address"):
        # Address may be multi-line — render as a Paragraph so line-breaks show.
        company_rows.append(["Business Address", Paragraph(_t("address"), style_body)])
    if company_rows:
        story.append(Paragraph("COMPANY DETAILS", style_section))
        tbl = Table(company_rows, colWidths=[55 * mm, 111 * mm])
        tbl.setStyle(TableStyle([
            ("FONT",         (0, 0), (0, -1), "Helvetica-Bold", 10),
            ("FONT",         (1, 0), (1, -1), "Helvetica",       10),
            ("TEXTCOLOR",    (0, 0), (0, -1), subtle),
            ("TEXTCOLOR",    (1, 0), (1, -1), ink),
            ("VALIGN",       (0, 0), (-1, -1), "TOP"),
            ("LINEBELOW",    (0, 0), (-1, -1), 0.3, rule),
            ("BOTTOMPADDING",(0, 0), (-1, -1), 6),
            ("TOPPADDING",   (0, 0), (-1, -1), 6),
        ]))
        story.append(tbl)

    # ---- Section: Contact details -------------------------------------
    contact_rows: list[list[str]] = []
    if _v("contact_person"): contact_rows.append(["Contact Person", _v("contact_person")])
    if _v("contact_email"):  contact_rows.append(["Email",          _v("contact_email")])
    if _v("contact_phone"):  contact_rows.append(["Phone",          _v("contact_phone")])
    if _v("website"):        contact_rows.append(["Website",        _v("website")])
    if contact_rows:
        story.append(Paragraph("CONTACT DETAILS", style_section))
        tbl = Table(contact_rows, colWidths=[55 * mm, 111 * mm])
        tbl.setStyle(TableStyle([
            ("FONT",         (0, 0), (0, -1), "Helvetica-Bold", 10),
            ("FONT",         (1, 0), (1, -1), "Helvetica",       10),
            ("TEXTCOLOR",    (0, 0), (0, -1), subtle),
            ("TEXTCOLOR",    (1, 0), (1, -1), ink),
            ("VALIGN",       (0, 0), (-1, -1), "TOP"),
            ("LINEBELOW",    (0, 0), (-1, -1), 0.3, rule),
            ("BOTTOMPADDING",(0, 0), (-1, -1), 6),
            ("TOPPADDING",   (0, 0), (-1, -1), 6),
        ]))
        story.append(tbl)

    # ---- Section: Banking details -------------------------------------
    banking_rows: list[list[str]] = []
    if _v("bank_name"):            banking_rows.append(["Bank",              _v("bank_name")])
    if _v("bank_account_holder"):  banking_rows.append(["Account Holder",    _v("bank_account_holder")])
    if _v("bank_account_no"):      banking_rows.append(["Account Number",    _v("bank_account_no")])
    if _v("bank_branch_code"):     banking_rows.append(["Branch Code",       _v("bank_branch_code")])
    if _v("bank_account_type"):    banking_rows.append(["Account Type",      _v("bank_account_type")])
    if _v("bank_swift"):           banking_rows.append(["SWIFT / BIC",       _v("bank_swift")])
    if banking_rows:
        story.append(Paragraph("BANKING DETAILS", style_section))
        tbl = Table(banking_rows, colWidths=[55 * mm, 111 * mm])
        tbl.setStyle(TableStyle([
            ("FONT",         (0, 0), (0, -1), "Helvetica-Bold", 10),
            ("FONT",         (1, 0), (1, -1), "Helvetica",       10),
            ("TEXTCOLOR",    (0, 0), (0, -1), subtle),
            ("TEXTCOLOR",    (1, 0), (1, -1), ink),
            ("VALIGN",       (0, 0), (-1, -1), "TOP"),
            ("LINEBELOW",    (0, 0), (-1, -1), 0.3, rule),
            ("BOTTOMPADDING",(0, 0), (-1, -1), 6),
            ("TOPPADDING",   (0, 0), (-1, -1), 6),
        ]))
        story.append(tbl)

    # ---- Optional notes ------------------------------------------------
    if _v("invoice_notes"):
        story.append(Paragraph("NOTES", style_section))
        story.append(Paragraph(_t("invoice_notes"), style_body))

    # If nothing at all was populated (fresh dealership), leave a gentle
    # hint so the empty PDF isn't confusing.
    if not (company_rows or contact_rows or banking_rows or _v("invoice_notes")):
        story.append(Paragraph(
            "No invoice details captured yet. Add them under Profile → "
            "Company Invoice Details to populate this sheet.",
            style_muted,
        ))

    doc.build(story)
    return buf.getvalue()
