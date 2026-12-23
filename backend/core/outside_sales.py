"""Outside sales (#991). The submission remains authoritative. No guest credentials or contacts on it.

The same collection also holds external covers (#1478): what an outside dealer agreed to pay for a car whose deal is
still open. Such a row has `kind: "cover"`, its own id and the car in `submission_id`; a sale's row has the car's id and
neither field. Both use one request: the emailed link, the SMS code and a single reply."""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import re
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException

import docstore
from core import field_crypto, notify_outbox, tenancy
from core.auth import is_manager
from core.car_fields import car_fields, TITLE
from core.db import db

COLLECTIONS = ("outside_contacts", "outside_sales", "outside_limits", "outside_blocks",
               "submissions", "dealerships", "users", "notify_outbox")
FIELDS = car_fields(*TITLE, "vin", "deal.done", "deal.sold", "deal.buyer.kind", "deal.sale_price_zar",
                    "deal.sold_at", "deal.purchased_at", "deal.updated_at", "deleted_at", "archived_at")
# What a cover's request is checked against: the car, and that its deal is still open (core.deals.deal_open).
COVER_FIELDS = car_fields(*TITLE, "vin", "status", "retracted", "resubmit_in_progress", "created_at", "submitted_at",
                          "priced_at", "declined_at", "cover_relisted_at", "feed_days", "cover_revision", "deal.done",
                          "deal.sold", "deal.buyer.kind", "deleted_at", "archived_at")
CHANNEL = "outside_purchase"
logger = logging.getLogger(__name__)
REASONS = ("Better price", "Existing relationship", "No suitable cover", "Faster transaction",
           "Location", "Other")


def now():
    return datetime.now(timezone.utc)


def key():
    return os.getenv("OUTSIDE_CONFIRMATION_SECRET", "").encode()


def origin():
    url = os.getenv("OUTSIDE_CONFIRMATION_ORIGIN", "").rstrip("/")
    return url if re.fullmatch(r"https://[a-zA-Z0-9.-]+", url) else ""


def enabled():
    """Configured here: the guest page's address, its key and the switch. Sending also needs ready()."""
    return bool(origin() and len(key()) >= 32 and os.getenv("OUTSIDE_CONFIRMATION_ENABLED") == "true")


async def channels():
    """One settings read: the email channel's (provider, settings) when both email and SMS can send now through the
    providers an admin set up in Notifications (email by Postmark or SMTP, SMS by BulkSMS), else None. A request needs
    both: the email carries the link, the SMS the code."""
    import notifications
    from notifications import settings
    if not (enabled() and notifications.enabled()):
        return None
    doc = await settings.load()
    email = notifications.usable("email", doc)
    return email if email and notifications.usable("sms", doc) else None


async def ready():
    """Configured, and both channels can send now. Until SMS is set up, no request can be sent and sales are saved
    without one."""
    return await channels() is not None


async def send(channel, to, text, *, subject="", html_body=None, ref="", use=None):
    """One message now, to an address that is not a TradeAPP account, through the channel's current provider.
    Returns "accepted", "uncertain" (the provider may have it: never resent), "refused" or "retry". The notification
    queue isn't used: it would hold a live link or code. Failures follow the dispatcher's rules (base.py). `use`: the
    (provider, settings) the caller already resolved from its own settings read; without it one read decides whether
    to send and what with (#1277 review), so a provider paused or suspended meanwhile is never used."""
    import notifications
    from notifications import dispatch, settings
    from notifications.channels.base import ConfigError, Message, NotSubmitted, Refused, Uncertain
    if use is None:
        use = notifications.usable(channel, await settings.load()) if notifications.enabled() else None
    if use is None:
        return "retry"
    provider, cfg = use
    try:
        await dispatch.ADAPTERS[provider].send(cfg, Message(delivery_id=ref, to=to, text=text, subject=subject,
                                                           html=html_body))
    except (NotSubmitted, ConfigError) as e:
        if isinstance(e, ConfigError):
            try:  # the provider took nothing: that outcome stands even if recording its health fails
                if await settings.record_health(provider, "needs_attention", e.code):
                    await dispatch.alert(provider, e.code)
            except Exception:  # noqa: BLE001  # silent-ok: logged; the next send records it again
                logger.exception("outside sales: %s health couldn't be recorded", provider)
        return "retry"
    except Refused:
        return "refused"
    except Uncertain:
        return "uncertain"
    except Exception:  # noqa: BLE001 - unknown means it may have been sent  # silent-ok: logged, never resent
        logger.exception("outside sales: unexpected %s error for %s", channel, ref)
        return "uncertain"
    return "accepted"


def person_name(user):
    info = user.get("dealer_info") or {}
    return " ".join(f"{info.get('first_name') or ''} {info.get('last_name') or ''}".split())[:80]


def digest(purpose, value):
    return hmac.new(key(), (purpose + ":" + value).encode(), hashlib.sha256).hexdigest()


def seal(data, context):
    return field_crypto.seal(json.dumps(data), context)


def read(doc, field):
    raw = field_crypto.reveal(doc.get(field), field + "/" + doc["id"])
    if not raw:
        raise HTTPException(503, "The contact is temporarily unavailable.")
    return json.loads(raw)


def tenant(user):
    if user.get("role") != "dealer" or not is_manager(user):
        raise HTTPException(403, "Only dealership managers can manage external buyers.")
    if user.get("view_all") or not user.get("dealership_id"):
        raise HTTPException(400, "Choose one dealership first.")
    return user["dealership_id"]


async def recheck(user):
    # The user row is locked by write_guard.
    fresh = await db.users.find_one({"id": user["id"]}, {"role": 1, "is_manager": 1, "is_pricing_agent": 1})
    if not fresh or fresh.get("role") != "dealer" or not is_manager(fresh):
        raise HTTPException(403, "Manager access required.")


def active(deal):
    return (deal.get("done") is True and deal.get("sold") is True
            and (deal.get("buyer") or {}).get("kind") == "outside")


def vehicle(sub):
    return " ".join(str(sub.get(k) or "") for k in ("year", "make_name", "model_name")).strip()


def binding(sub, deal):
    # Deliberately exclude My Offer, recon, notes and general updated_at.
    fields = [sub.get(k) for k in ("id", "dealership_id", "vin", "year", "make_name", "model_name")]
    fields += [deal.get("sale_price_zar"), deal.get("sold_at"), deal.get("purchased_at"), active(deal)]
    return hashlib.sha256(json.dumps(fields, default=str).encode()).hexdigest()


def is_cover(row):
    return row.get("kind") == "cover"


def car_id(row):
    """The car a sale or an external cover belongs to."""
    return row["submission_id"] if is_cover(row) else row["id"]


def cover_open(sub):
    """External covers are added, changed and confirmed only while the car's deal is open."""
    from core.deals import deal_open
    return bool(sub) and not sub.get("deleted_at") and not sub.get("archived_at") and deal_open(sub)


def cover_binding(sub, amount):
    # cover_revision moves with every change that cancels TradeAPP covers (#873): a reply never outlives the car it was for.
    fields = [sub.get(k) for k in ("id", "dealership_id", "vin", "year", "make_name", "model_name")]
    fields += [sub.get("cover_revision") or 0, amount]
    return hashlib.sha256(json.dumps(fields, default=str).encode()).hexdigest()


def state(row):
    if row and row["state"] == "pending" and row["expires"] <= now().isoformat():
        return "expired"
    return row["state"] if row else "unrequested"


async def quota(limits):
    """Rolling daily windows. Caller is in a transaction. Only hashed destinations and addresses."""
    stamp = now()
    for name, limit in sorted(limits):
        identity = digest("quota", name)
        await docstore.lock("outside-quota:" + identity)
        row = await db.outside_limits.find_one({"_id": identity})
        cutoff = (stamp - timedelta(days=1)).isoformat()
        recent = [t for t in (row or {}).get("times", []) if t > cutoff]
        if len(recent) >= limit:
            raise HTTPException(429, "Too many requests. Please try again later.")
        await db.outside_limits.update_one({"_id": identity}, {"$set": {"times": recent + [stamp.isoformat()]}}, upsert=True)


async def purge_limits():
    """Remove dormant keys only when every attempt has left the rolling window."""
    cutoff = (now() - timedelta(days=1)).isoformat()
    await db.outside_limits.delete_many({"times": {"$not": {"$gt": cutoff}}})


def contact_fingerprint(owner, person, secret):
    """What tells that a buyer is already in this dealership's list. Keyed, so the row never shows the contact."""
    return hmac.new(secret, (owner + "/" + person["email"] + "/" + person["mobile"]).encode(), hashlib.sha256).hexdigest()


def suppression_key(address, secret):
    return hmac.new(secret, ("outside-stop:" + address).encode(), hashlib.sha256).hexdigest()


async def blocked(person):
    # Independent of invitation secret rotation. Retain previous field keys through a rotation.
    ids = [suppression_key(person["email"], k) for k in field_crypto.KEYS]
    return bool(await db.outside_blocks.find_one({"_id": {"$in": ids}}, {"_id": 1}))


async def issue(row, user):
    if not await ready():
        raise HTTPException(503, "Confirmation is unavailable. Save without sending.")
    person = read(row, "buyer_enc")
    own_phone = re.sub(r"\D", "", str((user.get("dealer_info") or {}).get("phone") or ""))[-9:]
    if (await blocked(person) or person["email"].casefold() == (user.get("email") or "").casefold()
            or own_phone == person["mobile"][-9:]):
        raise HTTPException(400, "This contact cannot receive a request. Save without sending.")
    await quota([("sale/" + row["id"], 2), ("tenant/" + row["tenant"], 60), ("user/" + user["id"], 30),
                 ("email/" + person["email"], 6), ("phone/" + person["mobile"], 6)])
    request_id = secrets.token_hex(32)
    stamp = now()
    row.update(reason=None, opened_at=None, verified_at=None, request_id=request_id, state="pending", delivery="queued", sending_at=None, issued=stamp.isoformat(),
               expires=(stamp + timedelta(hours=48)).isoformat(), access={}, actor=user["id"])
    await notify_outbox.enqueue("outside:" + request_id, CHANNEL, row["id"], {"request_id": request_id})


async def current(row):
    """Check against the live record even on edits made through older or administrative paths."""
    sub = await db.submissions.find_one({"id": car_id(row), "dealership_id": row["tenant"]},
                                        COVER_FIELDS if is_cover(row) else FIELDS)
    dealer = await db.dealerships.find_one({"id": row["tenant"]},
        {"name": 1, "active": 1, "archived_at": 1, "deleted_at": 1})
    if not sub or sub.get("deleted_at") or sub.get("archived_at") or not tenancy.live(dealer):
        return None
    if is_cover(row):
        if not cover_open(sub) or cover_binding(sub, row["amount"]) != row["binding"]:
            return None
    elif binding(sub, sub.get("deal") or {}) != row["binding"]:
        return None
    contact = await db.outside_contacts.find_one({"tenant": row["tenant"], "id": row["contact_id"],
        "version": row["contact_version"], "active": True}, {"id": 1})
    if not contact or await blocked(read(row, "buyer_enc")):
        return None
    return sub, dealer


def history(old, user):
    """Keep corrections on the private record without retaining old contacts, links or SMS data."""
    if not old:
        return []
    previous = {k: old.get(k) for k in ("amount", "contact_id", "contact_version", "sale_reason", "actor",
                                         "state", "reason", "issued", "answered", "declaration", "sold_at")}
    return [*old.get("history", []), dict(previous, changed_by=user["id"], changed_at=now().isoformat())]


async def end_cover_requests(sub_id, user_id):
    """An outcome ends the car's open cover requests for good: reopening the deal never revives a link or a verified
    session. The caller holds the car's cover lock and transaction. A reply already given stays."""
    rows = await db.outside_sales.find({"submission_id": sub_id, "kind": "cover", "active": True, "state": "pending"}).to_list(None)
    for row in rows:
        await db.outside_sales.update_one({"_id": row["id"]}, {"$set": {
            "state": "withdrawn", "delivery": "stopped", "access": {}, "opened_at": None, "verified_at": None,
            "revision": secrets.token_hex(16), "history": history(row, {"id": user_id})}})


async def sync(sub, prev, deal, payload, user):
    """Inside the existing sale transaction, before settlement. All financial changes invalidate evidence."""
    details = payload.get("outside")
    if "outside" not in payload and not active(prev):
        return
    old = await db.outside_sales.find_one({"_id": sub["id"]})
    if old and old.get("tenant") != sub.get("dealership_id"):
        raise HTTPException(409, "This vehicle changed dealerships. Check the sale first.")
    linked = old and old.get("active")
    if "outside" not in payload:
        if linked and (not active(deal) or binding(sub, prev) != binding(sub, deal)):
            if old["revision"] != payload.get("expected_outside_revision"):
                raise HTTPException(409, "The buyer status changed. Review the outside sale again.")
            await db.outside_sales.update_one({"_id": sub["id"]},
                {"$set": {"state": "withdrawn", "active": False, "access": {}, "revision": secrets.token_hex(16),
                          "history": history(old, user), "grant_hash": None}})
        return
    if not isinstance(details, dict) or not active(deal) or not deal.get("sale_price_zar") or \
            not isinstance(details.get("send"), bool):
        raise HTTPException(400, "Record a sold outside vehicle and its agreed price first.")
    if "sale_price_zar" in payload and type(payload["sale_price_zar"]) is not int:
        raise HTTPException(400, "Enter the agreed price in whole rand.")
    owner = tenant(user)
    if sub.get("dealership_id") != owner or sub.get("deleted_at") or sub.get("archived_at"):
        raise HTTPException(403, "Choose an active vehicle from your dealership.")
    if "expected_version" not in details or details["expected_version"] != prev.get("updated_at"):
        raise HTTPException(409, "The outcome changed. Refresh and check it again.")
    if details.get("expected_revision") != (old["revision"] if linked else None):
        raise HTTPException(409, "The buyer status changed. Review the outside sale again.")
    if details.get("reason") not in REASONS:
        raise HTTPException(400, "Choose why the vehicle sold outside TradeApp.")
    cid = details.get("contact_id")
    contact = None
    if cid is not None:
        if not isinstance(cid, str) or not isinstance(details.get("contact_version"), str):
            raise HTTPException(400, "Select a buyer.")
        contact = await db.outside_contacts.find_one({"tenant": owner, "id": cid, "active": True,
                                                      "version": details["contact_version"]})
        if not contact:
            raise HTTPException(409, "The selected contact is unavailable or changed. Choose again.")
    elif details["send"] or (linked and old.get("contact_id")):
        raise HTTPException(400, "Select a buyer.")
    if linked and contact and old["state"] in ("matched", "review") and old["binding"] == binding(sub, deal) \
            and old["contact_id"] == cid and old["contact_version"] == contact["version"]:
        raise HTTPException(409, "This buyer already responded. Check the sale and correct the details first.")
    best = None
    if not active(prev):
        best = await db.cover_offers.find_one({"submission_id": sub["id"], "status": {"$in": ["active", None]}},
                                             {"price_zar": 1}, sort=[("price_zar", -1)])
    sold_at = deal.get("sold_at") or deal.get("purchased_at") or prev.get("updated_at") or now().isoformat()
    buyer = read(contact, "contact_enc") if contact else None
    row = dict(id=sub["id"], tenant=owner, actor=user["id"], contact_id=cid, contact_version=contact and contact["version"],
               sale_reason=details["reason"], history=history(old, user) if linked else (old or {}).get("history", []),
               opened_at=None, verified_at=None, grant_hash=None, grant_until=None, application_id=None, converted_at=None,
               buyer_enc=seal(buyer, "buyer_enc/" + sub["id"]) if buyer else None, state="unrequested", delivery=None,
               sold_at=sold_at, vehicle=vehicle(sub), amount=deal["sale_price_zar"], active=True,
               best=(old.get("best") if old and old.get("active") else (best or {}).get("price_zar")),
               binding=binding(sub, deal), revision=secrets.token_hex(16), access={}, request_id=None,
               answered=None, reason=None, issued=None, expires=None, declaration=None)
    if details.get("send") is True:
        await issue(row, user)
    await db.outside_sales.update_one({"_id": sub["id"]}, {"$set": row}, upsert=True)


async def prefill(grant, application_id):
    """One-use handoff into an ordinary application. Caller holds the draft transaction."""
    if not enabled() or os.getenv("OUTSIDE_REGISTRATION_ENABLED") != "true":
        return None
    query = {"grant_hash": digest("application", grant), "grant_until": {"$gt": now().isoformat()},
             "state": "matched", "active": True}
    rows = await db.outside_sales.find_locked(query)
    if not rows or not await current(rows[0]):
        return None
    row = rows[0]
    person = read(row, "buyer_enc")
    await db.outside_sales.update_one({"_id": row["id"]}, {"$set": {"grant_hash": None,
                                                                     "application_id": application_id}})
    return {"dealership": person["name"], "email": person["email"], "mobile": person["mobile"]}


async def record_conversion(application):
    # Never infer a referral merely from a matching address or a click.
    query = {"application_id": application["id"], "active": True, "state": "matched"}
    row = await db.outside_sales.find_one(query, {"id": 1, "buyer_enc": 1})
    if row and read(row, "buyer_enc")["email"] == application["email"].casefold():
        await db.outside_sales.update_one(query, {"$set": {"converted_at": now().isoformat()}})


def asked_by(row, seller):
    """Who the outside dealer is told recorded their cover: "Sean Nel at Bayview Motors"."""
    return f"{row['actor_name']} at {seller}" if row.get("actor_name") else seller


def invite_token(row):
    # Deterministic MAC for safe provider retries. The random request ID alone cannot grant access.
    return row["request_id"] + "." + digest("invite", row["request_id"] + row["revision"])


async def deliver(sub_id, payload):
    """The invitation email, at most once. A claim (`sending_at`) is written before the provider call and cleared
    only when the provider proved it took nothing ("retry"). A claim found still set means an earlier try was cut off
    after it may have reached the provider (a crash, a timeout, a failed status write): it counts as sent and is never
    repeated (#1277 review). Everything that can fail without sending (the settings read, both channels, the
    buyer's address) is resolved before the claim, so a claim is only ever taken right before the provider call. A
    refusal is final: it stays Failed. The link itself is never queued; it is made here from the record."""
    request_id = payload["request_id"]
    query = {"_id": sub_id, "request_id": request_id, "state": "pending", "active": True}
    row = await db.outside_sales.find_one(query)
    if not row or state(row) != "pending" or row["delivery"] in ("accepted", "failed"):
        return True
    if row.get("sending_at"):
        logger.warning("outside sales: invitation %s was interrupted mid-send; treated as sent, not repeated", request_id)
        await db.outside_sales.update_one(query, {"$set": {"delivery": "accepted"}})
        return True
    live = await current(row) if enabled() else None
    if not live:
        await db.outside_sales.update_one(query, {"$set": {"delivery": "stopped", "state": "withdrawn", "access": {}, "revision": secrets.token_hex(16)}})
        return True
    from notifications import layout

    seller = live[1].get("name") or "The selling dealership"
    link = origin() + "/api/outside-guest/#" + invite_token(row)
    details = (f"{seller} has asked you to confirm a vehicle purchase. You don’t need an account "
               "and no payment is required.\n\nReview the request within 48 hours. If you weren’t expecting it, "
               "you can report it and stop future requests on the review page. Never share a security code.")
    footer = "TradeApp uses your response to record the sale and for aggregate reporting."
    button = ("Review purchase", link)
    title, category = "Please confirm a vehicle purchase", "Sales"
    if is_cover(row):
        details = (f"{asked_by(row, seller)} says you have agreed to cover a vehicle. Please check the vehicle and the "
                   "amount, and confirm that you will cover it. You don’t need an account and no payment is required."
                   "\n\nReview the request within 48 hours. If you weren’t expecting it, "
                   "you can report it and stop future requests on the review page. Never share a security code.")
        footer = "TradeApp uses your response to record the cover and for aggregate reporting."
        button, title, category = ("Review cover", link), "Please confirm your cover", "Covers"
    body = layout.wrap(heading=title, category=category,
                       body_html=layout.paragraphs(details), button=button, footer=footer, fallback=False)
    text = layout.signed(details, button=button, footer=footer)
    use = await channels()  # one settings read for both channels; it raises before any claim if it fails
    if use is None:  # held: email or SMS can't send now (paused, switched off, suspended, not set up)
        await db.outside_sales.update_one(query, {"$set": {"delivery": "retrying"}})
        return False
    to = read(row, "buyer_enc")["email"]
    claim = await db.outside_sales.update_one({**query, "sending_at": None}, {"$set": {"sending_at": now().isoformat()}})
    if not claim.modified_count:
        return True  # another worker claimed it, or the request changed: that one decides
    outcome = await send("email", to, text, subject=title, html_body=body,
                         ref=request_id, use=use)
    # The dealer sees sent or failed; a send the provider may have taken counts as sent and is never repeated.
    delivery = {"retry": "retrying", "refused": "failed"}.get(outcome, "accepted")
    await db.outside_sales.update_one(query, {"$set": {"delivery": delivery,
                                                       **({"sending_at": None} if outcome == "retry" else {})}})
    return outcome != "retry"


notify_outbox.SENDERS[CHANNEL] = deliver
