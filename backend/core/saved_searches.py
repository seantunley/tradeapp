"""Saved Give cover searches and their alerts (dealer portal redesign #211, step 4c).

A cover agent saves the filters they browse with; when a new car arrives that matches, they are told by the channels
they chose: Push, Email or WhatsApp (owner's decision, 3 December 2026; WhatsApp through the Meta WhatsApp Cloud API
with an approved template, configured by WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_TEMPLATE; until those
are set, WhatsApp alerts are skipped and logged). The matching mirrors the app's filters (mobile/src/redesign/give/
filters.ts): make, body type, gearbox, fuel, condition, mileage for its age, province, year range and the search text.
"""
from __future__ import annotations

from core.car_name import car_name
import logging
import os
import re
from datetime import datetime, timezone
from typing import Optional

from core.auth import WITHOUT_PHOTOS
from core.db import db

logger = logging.getLogger(__name__)
CHANNELS = ("Push", "Email", "WhatsApp")
MAX_PER_USER = 20


def _fuel(v: str) -> str:
    f = (v or "").lower()
    if re.search(r"hybrid|petrol.?electric|diesel.?electric", f):
        return "Hybrid"
    for name in ("Electric", "Diesel", "Petrol"):
        if name.lower() in f:
            return name
    return v or ""


def _trans(v: str) -> str:
    if re.search(r"auto|cvt|dct|dsg", v or "", re.I):
        return "Automatic"
    return "Manual" if re.search(r"manual", v or "", re.I) else (v or "")


def _condition(sub: dict) -> Optional[str]:
    """The word Give Cover shows and filters by (core/cover_browse._condition): the one the dealer picked, else from the
    average of the scores (#1499)."""
    if sub.get("overall_condition") in ("Excellent", "Very good", "Good", "Fair"):
        return sub["overall_condition"]
    scores = [sub.get(k) for k in ("mechanical_condition", "cosmetic_condition", "interior_condition", "history_condition")]
    scores = [s for s in scores if isinstance(s, (int, float)) and not isinstance(s, bool) and 0 <= s <= 10]
    if not scores:
        return None
    s = sum(scores) / len(scores)
    return "Excellent" if s >= 8.5 else "Very good" if s >= 6.5 else "Good" if s >= 4.5 else "Fair" if s >= 2.5 else "Poor"


def _band(sub: dict, now: Optional[datetime] = None) -> int:
    now = now or datetime.now(timezone.utc)
    year = sub.get("year_registered") or sub.get("year_of_production") or sub.get("year")
    km = sub.get("mileage")
    if not year or km is None:
        return 2
    age = max(0.5, now.year + now.month / 12 - 1 / 12 - year)
    for i, per in enumerate((10000, 15000, 20000, 25000)):
        if km < per * age:
            return i
    return 4


def matches(sub: dict, f: dict, province: Optional[str], has_trust_report: bool = False) -> bool:
    year = sub.get("year_registered") or sub.get("year_of_production") or sub.get("year")
    q = (f.get("q") or "").strip().lower()
    text = " ".join(str(x) for x in (year, sub.get("make_name"), sub.get("model_name"), sub.get("derivative_name"),
                                     sub.get("reference"), sub.get("body_type")) if x).lower()
    return ((not q or q in text)
            and (not f.get("make") or sub.get("make_name") in f["make"])
            and (not f.get("body") or sub.get("body_type") == f["body"])
            and (not f.get("trans") or _trans(sub.get("transmission")) == f["trans"])
            and (not f.get("fuel") or _fuel(sub.get("fuel_type")) == f["fuel"])
            and (not f.get("prov") or (sub.get("province") or province) == f["prov"])  # the car's own first (#1558)
            and (not f.get("reports") or (f["reports"] == "with") == has_trust_report)
            and (not f.get("cond") or _condition(sub) == f["cond"])
            and (not f.get("mil") or _band(sub) in f["mil"])
            and (f.get("y0") is None or (year is not None and year >= f["y0"]))
            and (f.get("y1") is None or (year is not None and year <= f["y1"])))


def _whatsapp_number(user: dict) -> str:
    """The number WhatsApp sends to, with its country code; "" when the dealer has no usable one."""
    digits = re.sub(r"\D", "", (user.get("dealer_info") or {}).get("phone") or "")
    if digits.startswith("0"):
        digits = "27" + digits[1:]
    return digits if len(digits) >= 10 else ""


def _whatsapp_account() -> tuple:
    return os.environ.get("WHATSAPP_TOKEN"), os.environ.get("WHATSAPP_PHONE_NUMBER_ID")


def whatsapp_off(user: dict) -> Optional[str]:
    """Why WhatsApp can't reach this dealer, in the words they are shown; None when it can (#1613). The same two checks
    a WhatsApp alert is skipped by, so the app never offers, or shows as on, a channel that sends nothing."""
    if not all(_whatsapp_account()):
        return "WhatsApp alerts aren't available yet."
    if not _whatsapp_number(user):
        return "WhatsApp needs a mobile number on your account. Contact TradeApp support to add one."
    return None


async def _whatsapp(user: dict, name: str, car: str) -> bool:
    """True once sent, or when there is nothing to send to (WhatsApp not set up, no usable number); False to retry."""
    if off := whatsapp_off(user):
        logger.info("WhatsApp alert skipped: %s", off)
        return True
    (token, phone_id), digits = _whatsapp_account(), _whatsapp_number(user)
    template = os.environ.get("WHATSAPP_TEMPLATE", "new_match")
    import httpx
    async with httpx.AsyncClient(timeout=10) as client:
        r = await client.post(
            f"https://graph.facebook.com/v21.0/{phone_id}/messages",
            headers={"Authorization": f"Bearer {token}"},
            json={"messaging_product": "whatsapp", "to": digits, "type": "template",
                  "template": {"name": template, "language": {"code": "en"},
                               "components": [{"type": "body", "parameters": [{"type": "text", "text": name},
                                                                              {"type": "text", "text": car}]}]}})
    if r.status_code >= 300:
        logger.warning("WhatsApp alert failed: HTTP %s", r.status_code)
        return r.status_code < 500 and r.status_code != 429  # a refused message won't succeed on retry
    return True


# ─── Alerts, through core/notify_outbox (review of #220, #235) ──
# A new car queues one "saved_search_scan" row in the transaction that inserts it (routes/submissions.py), and one more
# with its first stored Trust Report, for the searches that ask for one (core/stored_documents.py, #1499). The worker
# runs the scan, which queues one row per dealer per channel (keyed car:dealer:channel, so several matching searches
# send one alert). Each of those re-checks, just before it is sent, that the dealer may still see the car: a live,
# unlocked cover agent at a live dealership, outside the car's own dealership or group, who hasn't turned these
# alerts off. A failure on one channel never holds up another.
# An edited car is scanned too (#1499): the new version may match other searches now. In the keys a car is its first
# version, the same in every later one, so nobody is alerted twice about it.
PREF = "cover_wanted"  # "Vehicles waiting for my cover" in Profile; on unless the dealer turns it off


def channels_of(search: dict) -> list:
    """The channels a search alerts by. A search saved before channels existed has none stored and means Push; an
    empty list the dealer chose means no alerts at all (#235)."""
    chosen = search.get("channels")
    return list(chosen) if isinstance(chosen, list) else ["Push"]


def _car_title(sub: dict) -> str:
    return car_name(sub.get("year_registered"), sub.get("make_name"), sub.get("model_name"), sub.get("derivative_name")) \
        or sub.get("reference") or "A vehicle"


async def _covered_before(sub: dict) -> set:
    """Who gave a cover on an earlier version of the car: they were told about the edit when their cover was cancelled."""
    earlier, prev = [], sub.get("replaces_id")
    while prev and prev not in earlier:
        earlier.append(prev)
        prev = (await db.submissions.find_one({"id": prev}, {"_id": 0, "replaces_id": 1}) or {}).get("replaces_id")
    if not earlier:
        return set()
    return {c.get("agent_user_id") for c in await db.cover_offers.find(
        {"submission_id": {"$in": earlier}}, {"_id": 0, "agent_user_id": 1}).to_list(None)}


async def may_receive(user: Optional[dict], sub: dict) -> bool:
    """May this dealer be sent a message about this car right now? Allowed to see it, and their switch is on."""
    from core.notifications import filter_recipients_by_pref
    return await may_see(user, sub) and bool(await filter_recipients_by_pref([user["id"]], PREF))


async def may_see(user: Optional[dict], sub: dict) -> bool:
    """May this dealer hear about this car at all, switch aside? This decides the alert centre (#449): the switch stops
    the push, the email and the WhatsApp, never the alert (review of #1288)."""
    from core.auth import is_cover_agent
    from core.tenancy import attach_group, dealership_scope, live
    if not user or user.get("role") != "dealer" or not live(user) or user.get("security_locked_at"):
        return False
    if (user.get("security_hold_until") or "") > datetime.now(timezone.utc).isoformat() or not is_cover_agent(user):
        return False
    if not live(await db.dealerships.find_one({"id": user.get("dealership_id")}, {"_id": 0})):
        return False
    if user.get("dealer_group_id"):
        await attach_group(user, None)  # the group's live dealerships, as for a request
    return sub.get("dealership_id") not in set(await dealership_scope(user) or [])


async def queue_alerts(sub_id: str, reported: bool = False) -> int:
    """The scan: for each dealer whose saved search (alerts on) matches this car, keep an alert in their alert centre
    and queue a message per channel if their switch is on. Returns how many messages. `reported`: the car has just had
    its first Trust Report, so only the searches that ask for one are run; a dealer already told isn't told again."""
    from core import alerts, notify_outbox
    from core.deals import open_for_cover
    from core.notifications import filter_recipients_by_pref
    from core.stored_documents import submissions_with_trust_report
    from core.tenancy import LIVE_FIELDS, live
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "photos": 0})
    if not sub or not open_for_cover(sub):
        return 0
    dship = await db.dealerships.find_one({"id": sub.get("dealership_id")}, {"_id": 0, "province": 1, **LIVE_FIELDS}) or {}
    if not live(dship):  # switched off since: its cars take no covers
        return 0
    queued = 0
    car = sub.get("original_id") or sub_id  # its first version: the same car however often it is edited
    key, link = f"search:{car}", f"/cover/{sub_id}"
    told: set = set()  # alerted about an earlier version: that alert opens this one now, and nothing is sent again
    covered = await _covered_before(sub)
    with_report = None
    async for s in db.saved_searches.find({"alerts": True, **({"filters.reports": "with"} if reported else {})}, {"_id": 0}):
        filters = s.get("filters") or {}
        if filters.get("reports") and with_report is None:
            with_report = bool(await submissions_with_trust_report([sub_id]))
        if not matches(sub, filters, dship.get("province"), bool(with_report)):
            continue
        user = await db.users.find_one({"id": s["user_id"]}, WITHOUT_PHOTOS)
        if s["user_id"] in told or not await may_see(user, sub):
            continue
        if car != sub_id and (await alerts.moved(user["id"], key, link) or user["id"] in covered):
            told.add(user["id"])
            continue
        # Opens the matching car itself, not the whole feed (review of #1288). The news is the dealer's own (their
        # search), so it is filed under their home dealership: moving away from it ends the alert too.
        await alerts.record([user["id"]], {"title": f"New match · {s['name']}", "message": _car_title(sub),
                                           "action_url": link, "kind": "match",
                                           "dealership_id": user.get("dealership_id")}, key=key)
        if not await filter_recipients_by_pref([user["id"]], PREF):
            continue  # switched off: the alert stays, no message
        for channel in dict.fromkeys(channels_of(s)):
            if channel in CHANNELS and await notify_outbox.enqueue(
                    f"saved-search:{car}:{user['id']}:{channel}", f"search_{channel.lower()}", user["id"],
                    {"sub_id": sub_id, "search": s["name"], "dealership_id": user.get("dealership_id")}):
                queued += 1
    return queued


async def _still_wanted(user_id: str, sub: dict, channel: str) -> Optional[str]:
    """The name of a search of theirs that, as it stands now, has alerts on, picks this channel and matches the car;
    None if they deleted it, turned its alerts off or dropped the channel since the alert was queued (#235)."""
    from core.stored_documents import submissions_with_trust_report
    dship = await db.dealerships.find_one({"id": sub.get("dealership_id")}, {"_id": 0, "province": 1}) or {}
    with_report = None
    async for s in db.saved_searches.find({"user_id": user_id, "alerts": True}, {"_id": 0}).sort("created_at", 1):
        if channel not in [c.lower() for c in channels_of(s)]:
            continue
        filters = s.get("filters") or {}
        if filters.get("reports") and with_report is None:
            with_report = bool(await submissions_with_trust_report([sub["id"]]))
        if matches(sub, filters, dship.get("province"), bool(with_report)):
            return s["name"]
    return None


async def _deliver(channel: str, user_id, payload: dict) -> bool:
    import html
    from core import notify_outbox
    from core.deals import open_for_cover
    from core.tenancy import off_dealerships
    sub = await db.submissions.find_one({"id": payload["sub_id"]}, {"_id": 0, "photos": 0})
    if sub and sub.get("resubmit_in_progress"):
        raise notify_outbox.Retry("the car is being edited")
    while sub and sub.get("replaced_by_id"):  # edited since: this is the car's one message, about it as it is now
        sub = await db.submissions.find_one({"id": sub["replaced_by_id"]}, {"_id": 0, "photos": 0})
    user = await db.users.find_one({"id": user_id}, WITHOUT_PHOTOS)
    # Checked again at every attempt: the car still open for cover, the dealer still allowed, and still asking.
    if not sub or not open_for_cover(sub) or await off_dealerships([sub.get("dealership_id")]) or not await may_receive(user, sub):
        return True  # no longer theirs to hear about: nothing to send, nothing to retry
    name = await _still_wanted(user["id"], sub, channel)
    if not name:
        return True
    car = _car_title(sub)
    if channel == "push":
        import push_direct
        data = {"title": f"New match · {name}", "message": car, "action_url": f"/cover/{sub['id']}",
                "kind": "match",  # the alert was kept at the scan
                # Filed, like the alert, under the home dealership at the scan; a row queued without it sends nothing.
                "dealership_id": payload.get("dealership_id")}
        result = await push_direct.send(db, [user["id"]], data, tokens=payload.get("tokens"))
        if result and result.get("retry"):
            raise notify_outbox.Retry(f"{len(result['retry'])} device(s) to try again", {**payload, "tokens": result["retry"]})
        return True
    if channel == "email":
        if not user.get("email"):
            return True
        from core.util import send_email
        return await send_email(to=user["email"], subject=f"New match · {name}"[:120],
                                html=f"<p>A car matching your saved search <b>{html.escape(name)}</b> is waiting for your cover:</p>"
                                     f"<p><b>{html.escape(car)}</b></p><p>Open Give cover in TradeApp to place your cover.</p>",
                                queued=True)
    return await _whatsapp(user, name, car)


def _register() -> None:
    from core import notify_outbox

    async def scan(to, payload):
        await queue_alerts(str(to), reported=bool((payload or {}).get("reported")))
        return True
    notify_outbox.SENDERS["saved_search_scan"] = scan
    for ch in ("push", "email", "whatsapp"):
        notify_outbox.SENDERS[f"search_{ch}"] = (lambda c: lambda to, p: _deliver(c, to, p))(ch)


_register()
