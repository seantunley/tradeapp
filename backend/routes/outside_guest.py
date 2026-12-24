"""Isolated, one-purchase guest session. Never issues or accepts TradeApp login tokens."""
from __future__ import annotations

import hmac
import os
from datetime import timedelta
from pathlib import Path
import re
import secrets
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import FileResponse, HTMLResponse
from pydantic import BaseModel, ConfigDict, Field

import docstore
import governance
from core import field_crypto, live_changes, outside_sales as sales, notify_outbox
from core.db import db

router = APIRouter(prefix="/outside-guest")
COOKIE = "__Host-outside"
PAGE = Path(__file__).with_name("outside_guest.html").read_text(encoding="utf-8")
GONE = "This request is unavailable. Ask the seller for a new link."
SMS_LIMIT = 3
SMS_EXHAUSTED = "No attempts left. Ask the seller for a new link."


@router.get("/fonts/antonio-latin.woff2", include_in_schema=False)
async def guest_heading():
    return FileResponse(Path(__file__).with_name("outside_fonts") / "antonio-latin.woff2", media_type="font/woff2")


@router.get("/fonts/schibsted-grotesk-latin.woff2", include_in_schema=False)
async def guest_body():
    return FileResponse(Path(__file__).with_name("outside_fonts") / "schibsted-grotesk-latin.woff2", media_type="font/woff2")


@router.get("/", response_class=HTMLResponse, include_in_schema=False)
async def landing():
    nonce = secrets.token_urlsafe(22)
    policy = (f"default-src 'none'; script-src 'nonce-{nonce}'; style-src 'nonce-{nonce}'; "
              "connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
    return HTMLResponse(PAGE.replace("NONCE_VALUE", nonce), headers={
        "Content-Security-Policy": policy, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})


class Guest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    token: str = Field("", max_length=140)
    code: str = Field("", max_length=6)
    price: int | None = Field(None, gt=0, le=10**12)
    authorised: bool = False
    reason: Literal["wrong_vehicle", "denied", "unauthorised", "incorrect_details", "price"] | None = None


def session(response, rid, stage):
    flow = secrets.token_hex(16)
    material = ".".join([rid, stage, str(int(sales.now().timestamp()) + 600), flow, secrets.token_hex(24)])
    cookie = material + "." + sales.digest("cookie", material)
    response.set_cookie(COOKIE, cookie, secure=True, httponly=True, samesite="strict", max_age=600, path="/")
    return flow


def credentials(request, stage):
    raw = request.cookies.get(COOKIE, "")
    parts = raw.split(".")
    if (not raw.isascii() or len(parts) != 6 or parts[1] != stage or not parts[2].isdigit()
            or len(parts[2]) > 12 or int(parts[2]) <= sales.now().timestamp()
            or parts[3] != request.headers.get("x-outside-flow")
            or not hmac.compare_digest(parts[-1], sales.digest("cookie", ".".join(parts[:-1])))):
        raise HTTPException(410, GONE)
    return parts[0], parts[3]


def signup():
    base = os.getenv("APP_BASE_URL", "").rstrip("/")
    if os.getenv("OUTSIDE_REGISTRATION_ENABLED") == "true" and re.fullmatch(r"https://[a-zA-Z0-9.-]+", base):
        return base + "/onboarding"
    return None


@router.post("/{step}")
async def guest(step: Literal["exchange", "sms", "verify", "answer", "stop"], body: Guest,
                request: Request, response: Response):
    response.headers["Cache-Control"] = "no-store"
    if not sales.enabled() or request.headers.get("origin") != sales.origin() or \
            request.headers.get("content-type", "").split(";")[0] != "application/json":
        raise HTTPException(403, GONE)
    if step == "exchange":
        if not re.fullmatch(r"[0-9a-f]{64}\.[0-9a-f]{64}", body.token):
            raise HTTPException(410, GONE)
        rid, flow = body.token[:64], ""
    else:
        rid, flow = credentials(request, "verified" if step == "answer" else "pre")

    selector = {"request_id": rid, "active": True, "state": "pending"}
    head = await db.outside_sales.find_one(selector, {"id": 1, "kind": 1, "submission_id": 1})
    if not head:
        raise HTTPException(410, GONE)
    await docstore.prepare(db, sales.COLLECTIONS)
    async with docstore.transaction(db):
        await docstore.lock("cover-state:" + sales.car_id(head))
        row = await db.outside_sales.find_one({**selector, "_id": head["id"]})
        if not row or sales.state(row) != "pending":
            raise HTTPException(410, GONE)
        access = row["access"]
        if step == "exchange" and not hmac.compare_digest(body.token, sales.invite_token(row)):
            raise HTTPException(410, GONE)
        # A verified session blocks link reuse only while its ten-minute cookie can still answer.
        if access.get("verified") and access.get("verified_until", "") <= sales.now().isoformat():
            access.pop("verified")
            access.pop("verified_until", None)
        if bool(access.get("verified")) != (step == "answer"):
            raise HTTPException(410, GONE)
        if step == "answer":
            # Serialise a final decision with vehicle identity corrections outside the cover lock.
            await db.submissions.find_locked({"id": sales.car_id(row)}, {"id": 1})
        live = await sales.current(row)
        if not live:
            raise HTTPException(410, GONE)
        sub, dealership = live
        person = sales.read(row, "buyer_enc")
        seller = dealership.get("name") or "The selling dealer"
        cover = sales.is_cover(row)
        who = {"cover": True, "by": sales.asked_by(row, seller)} if cover else {}
        stamp = sales.now()
        result = {}
        change = {}
        # The version guard also covers a simultaneous directory edit/withdrawal.
        if step == "exchange":
            result = {"seller": seller, "ending": person["mobile"][-4:], "flow": session(response, rid, "pre"), **who}
            change = {"opened_at": row.get("opened_at") or stamp.isoformat(), "access": access}
        elif step == "stop":
            # The link alone proves access to email only. A sender cannot suppress an unrelated mobile.
            dest = sales.suppression_key(person["email"], field_crypto.KEYS[0])
            # `key`: which key made this code, so the key check can say how many need an earlier one (S10 of #1499).
            await db.outside_blocks.update_one({"_id": dest}, {"$set": {
                "since": stamp.isoformat(), "key": field_crypto._kid(field_crypto.KEYS[0])}}, upsert=True)
            change = {"state": "withdrawn", "access": {}, "delivery": "stopped", "reason": "unexpected"}
            response.delete_cookie(COOKIE, secure=True, httponly=True, samesite="strict")
        elif step == "sms":
            if access.get("count", 0) >= SMS_LIMIT:
                raise HTTPException(429, SMS_EXHAUSTED)
            if access.get("next", "") > stamp.isoformat():
                raise HTTPException(429, "Please wait a minute before requesting another code.")
            await sales.quota([("sms/" + person["mobile"], 9), ("sms-ip/" + governance.request_limit_ip(request), 40),
                               ("sms-seller/" + row["tenant"], 100), ("sms-global", 1000)])
            code = f"{secrets.randbelow(1_000_000):06d}"
            access.update(count=access.get("count", 0) + 1, flow=flow,
                          otp=sales.digest("otp", rid + flow + code),
                          until=(stamp + timedelta(minutes=5)).isoformat(),
                          next=(stamp + timedelta(seconds=60)).isoformat())
            change = {"access": access}
        elif step == "verify":
            if access.get("flow") != flow or access.get("until", "") <= stamp.isoformat():
                raise HTTPException(400, "Request a new code on this device.")
            if not hmac.compare_digest(access["otp"], sales.digest("otp", rid + flow + body.code)):
                # Commit the failed attempt before returning an error.
                access["failures"] = access.get("failures", 0) + 1
                change = ({"state": "withdrawn", "reason": "locked", "access": {}}
                          if access["failures"] >= 5 else {"access": access})
            else:
                verified = session(response, rid, "verified")
                remaining = {k: access[k] for k in ("count", "next", "failures") if k in access}
                remaining.update(verified=verified, verified_until=(stamp + timedelta(minutes=10)).isoformat())
                change = {"access": remaining, "verified_at": stamp.isoformat()}
                vin = str(sub.get("vin") or "")
                result = {"flow": verified, "buyer": person["name"], "seller": seller,
                          "vehicle": row["vehicle"], "date": row["sold_at"],
                          "vin": vin[-4:] if len(vin) == 17 else None}
                if cover:  # they confirm the seller's figure, so it is shown; a sale's price is typed unseen
                    result.update(who, amount=row["amount"])
        else:
            if access["verified"] != flow:
                raise HTTPException(410, GONE)
            if not body.reason and (not body.authorised or body.price is None):
                raise HTTPException(400, "Enter the agreed price and confirm your authority.")
            matched = not body.reason and row["amount"] == body.price
            change = {"state": "matched" if matched else "review", "access": {}, "answered": stamp.isoformat(),
                      "reason": None if matched else (body.reason or "price"), "declaration": 1 if not body.reason else None}
            result = {"matched": matched, "register": None}
            if matched and (url := signup()):
                # Only a buyer who chooses the link AND starts a new application redeems this capability.
                grant = secrets.token_hex(32)
                change.update(grant_hash=sales.digest("application", grant),
                              grant_until=(stamp + timedelta(minutes=10)).isoformat())
                result["register"] = url + "#purchase=" + grant
            response.delete_cookie(COOKIE, secure=True, httponly=True, samesite="strict")
            await notify_outbox.enqueue("outside-reply:" + rid, "push", [row["actor"]],
                {"title": "External cover" if cover else "Outside sale",
                 "body": "An outside dealer replied about their cover. Open TradeApp to see it." if cover
                         else "A buyer responded. Open TradeApp to review the sale.",
                 "action_url": "/vehicle/" + sales.car_id(row), "kind": "outside", "pref": "outside_reply",
                 "dealership_id": row["tenant"]})
        if "state" in change:
            change["revision"] = secrets.token_hex(16)
        if cover and step == "answer":  # an open car page rechecks its covers, once this is committed (#1478)
            owner = {f"d:{row['tenant']}"}
            docstore.after_commit(lambda: live_changes.bump(owner))
        updated = await db.outside_sales.update_one({**selector, "_id": row["id"], "revision": row["revision"]},
                                                   {"$set": change})
        if not updated.matched_count:
            raise HTTPException(410, GONE)

    if step == "sms":
        if await sales.send("sms", person["mobile"], f"TradeApp {'cover' if cover else 'purchase'} confirmation code {code}. "
                            "Expires in 5 minutes. Never share this code. Ignore if unexpected.",
                            ref=rid) not in ("accepted", "uncertain"):
            left = SMS_LIMIT - access["count"]
            retry = (f"{left} attempt{'s' if left != 1 else ''} left. Wait a minute and try again."
                     if left else SMS_EXHAUSTED)
            raise HTTPException(503, f"We couldn’t send the code. {retry}")
    if step == "verify" and not result:
        raise HTTPException(400, "Incorrect code. After five incorrect attempts the request closes.")
    return result
