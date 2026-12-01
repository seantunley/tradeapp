"""Sign-in limits (SEC-01). Failed sign-ins are rows in `login_failures` (e-mail, address, time), held in the
database so every server sees the same counts. An e-mail address is locked for a while after repeated failures,
whether or not it has an account, so a lock reveals nothing about who is registered. An address is capped too, so
guessing spread across many e-mails is limited. A successful sign-in or password reset clears the e-mail's count."""
from __future__ import annotations

import os
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException

from core.config import logger
from core.db import db

WINDOW = timedelta(minutes=15)
MAX_PER_EMAIL = 5  # failures per e-mail within WINDOW before it is locked
MAX_PER_IP = 20  # failures per address within WINDOW
LOCKED = "Too many sign-in attempts. Try again in 15 minutes, or reset your password."


async def _failures(**match) -> int:
    since = datetime.now(timezone.utc) - WINDOW
    return await db.login_failures.count_documents({**match, "at": {"$gte": since}})


async def check(email: str, ip: str) -> None:
    """Before the password is checked, so a locked e-mail can't be guessed at all."""
    if await _failures(email=email) >= MAX_PER_EMAIL or await _failures(ip=ip) >= MAX_PER_IP:
        raise HTTPException(429, LOCKED)


async def failed(email: str, ip: str, user: dict | None) -> None:
    await db.login_failures.create_index("at", expireAfterSeconds=int(WINDOW.total_seconds()) * 2)
    await db.login_failures.insert_one({"email": email, "ip": ip, "at": datetime.now(timezone.utc)})
    if user and await _failures(email=email) == MAX_PER_EMAIL:
        import governance
        await governance.record("auth.locked", "Sign-in locked after repeated failures", entity_type="users",
                                entity_id=user.get("id"), details={"email": email, "ip": ip})
        await _tell_owner(email)


async def clear(email: str) -> None:
    await db.login_failures.delete_many({"email": email})


async def _tell_owner(email: str) -> None:
    from email_direct import resend_configured, send_via_resend
    if not resend_configured():
        return
    html = ("<p>Someone tried to sign in to your TradeAPP account with the wrong password several times, so sign-in "
            "is paused for 15 minutes.</p><p>If this was you, wait and try again, or reset your password. If it "
            "wasn't, reset your password now and tell TradeAPP.</p>")
    try:
        await send_via_resend(to=email, subject="TradeAPP sign-in paused", html=html,
                              from_name=(os.environ.get("EMAIL_FROM_NAME") or "TradeAPP").strip())
    except Exception:
        logger.warning("login_guard: lock notice e-mail failed", exc_info=True)
