"""Saved Give cover searches and their alerts (dealer portal redesign #211, step 4c).

A cover agent saves the filters they browse with; when a new car arrives that matches, they are told by the channels
they chose: Push, Email or WhatsApp (owner's decision, 3 December 2026; WhatsApp through the Meta WhatsApp Cloud API
with an approved template, configured by WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_TEMPLATE; until those
are set, WhatsApp alerts are skipped and logged). The matching mirrors the app's filters (mobile/src/redesign/give/
filters.ts): make, body type, gearbox, fuel, condition, mileage for its age, province, year range and the search text.
"""
from __future__ import annotations

import logging
import os
import re
from datetime import datetime, timezone
from typing import Optional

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
    if sub.get("overall_condition"):  # the dealer's own word from Submit (#211)
        return sub["overall_condition"]
    scores = [sub.get(k) for k in ("mechanical_condition", "cosmetic_condition", "interior_condition", "history_condition")]
    scores = [s for s in scores if isinstance(s, (int, float))]
    if not scores:
        return None
    s = round(sum(scores) / len(scores))
    return "Excellent" if s >= 9 else "Very good" if s >= 7 else "Good" if s >= 5 else "Fair" if s >= 3 else "Poor"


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


def matches(sub: dict, f: dict, province: Optional[str]) -> bool:
    year = sub.get("year_registered") or sub.get("year_of_production") or sub.get("year")
    q = (f.get("q") or "").strip().lower()
    text = " ".join(str(x) for x in (year, sub.get("make_name"), sub.get("model_name"), sub.get("derivative_name"),
                                     sub.get("reference"), sub.get("body_type")) if x).lower()
    return ((not q or q in text)
            and (not f.get("make") or sub.get("make_name") in f["make"])
            and (not f.get("body") or sub.get("body_type") == f["body"])
            and (not f.get("trans") or _trans(sub.get("transmission")) == f["trans"])
            and (not f.get("fuel") or _fuel(sub.get("fuel_type")) == f["fuel"])
            and (not f.get("prov") or province == f["prov"])
            and (not f.get("cond") or _condition(sub) == f["cond"])
            and (not f.get("mil") or _band(sub) in f["mil"])
            and (f.get("y0") is None or (year is not None and year >= f["y0"]))
            and (f.get("y1") is None or (year is not None and year <= f["y1"])))


async def _whatsapp(phone: str, name: str, car: str) -> None:
    token, phone_id = os.environ.get("WHATSAPP_TOKEN"), os.environ.get("WHATSAPP_PHONE_NUMBER_ID")
    template = os.environ.get("WHATSAPP_TEMPLATE", "new_match")
    if not (token and phone_id):
        logger.info("WhatsApp alert skipped: WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID not set")
        return
    digits = re.sub(r"\D", "", phone or "")
    if digits.startswith("0"):
        digits = "27" + digits[1:]
    if len(digits) < 10:
        return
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


async def alert_new_car(sub: dict) -> int:
    """Tell everyone whose saved search (alerts on) matches this new car. Never the car's own dealership or group.
    Returns how many people were told."""
    from core.notifications import send_push_gated
    from core.tenancy import dealership_scope
    from core.util import send_email
    dship = await db.dealerships.find_one({"id": sub.get("dealership_id")}, {"_id": 0, "province": 1}) or {}
    car = " ".join(str(sub[k]) for k in ("year_registered", "make_name", "model_name", "derivative_name") if sub.get(k))
    told = 0
    async for s in db.saved_searches.find({"alerts": True}, {"_id": 0}):
        if not matches(sub, s.get("filters") or {}, dship.get("province")):
            continue
        user = await db.users.find_one({"id": s["user_id"], "active": {"$ne": False}}, {"_id": 0})
        if not user or sub.get("dealership_id") in set(await dealership_scope(user) or []):
            continue
        channels = s.get("channels") or ["Push"]
        try:
            if "Push" in channels:
                await send_push_gated([user["id"]], "cover_wanted", {"title": f"New match · {s['name']}", "message": car, "action_url": "/cover"})
            if "Email" in channels and user.get("email"):
                await send_email(to=user["email"], subject=f"New match · {s['name']}",
                                 html=f"<p>A car matching your saved search <b>{s['name']}</b> is waiting for your cover:</p>"
                                      f"<p><b>{car}</b></p><p>Open Give cover in TradeAPP to place your cover.</p>")
            if "WhatsApp" in channels:
                await _whatsapp((user.get("dealer_info") or {}).get("phone", ""), s["name"], car)
            told += 1
        except Exception:
            logger.warning("Saved search alert failed (non-blocking)", exc_info=True)
    return told
