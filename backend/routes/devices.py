"""Own active sign-ins. A device label is an untrusted display hint, never a credential."""
from __future__ import annotations

import docstore
import governance
from fastapi import APIRouter, Depends, HTTPException, Query, Response

from core import live_changes, mfa, session_family
from core.auth import SECOND_FACTORS, STEP_UP, TEST_AMR, current_session, recent_session, role_requires_mfa, test_session_ok
from core.db import db
from core.session_family import device_handle

router = APIRouter()
_PAGE = 25
_FIELDS = {"_id": 0, "id": 1, "created_at": 1, "last_renewed_at": 1, "device_label": 1,
           "generation": 1, "amr": 1, "deadline": 1, "revoked_at": 1}


def _active(row: dict, user: dict, claims: dict) -> bool:
    if not session_family.is_live(row) or not row.get("id"):
        return False
    # Older families predate the generation field. Their most recent issuance
    # must still be later than the last account-wide sign-out.
    issued = row.get("last_renewed_at") or row.get("created_at") or 0
    if row.get("generation", claims["sv"]) != claims["sv"] or issued <= (user.get("sessions_valid_from") or 0):
        return False
    methods = set(row.get("amr") or [])
    if TEST_AMR in methods:
        return test_session_ok({"amr": methods, "iat": issued}, user.get("email"))
    return not role_requires_mfa(user) or bool(methods & SECOND_FACTORS)


def _rows(user_id: str):
    return db.session_families.find(
        {"user_id": user_id, "revoked_at": None, "deadline": {"$gte": session_family._now()}}, _FIELDS
    ).sort([("created_at", -1), ("id", 1)])


@router.get("/auth/devices")
async def my_devices(response: Response, offset: int = Query(0, ge=0), session: tuple = Depends(current_session)):
    """One entry per live sign-in. Renewals and tabs sharing it stay together."""
    response.headers["Cache-Control"] = "private, no-store"
    user, claims = session
    items = []
    async for row in _rows(user["id"]):
        if not _active(row, user, claims):
            continue
        if offset:
            offset -= 1
            continue
        if len(items) == _PAGE:
            return {"devices": items, "more": True}
        items.append({"id": device_handle(row["id"]), "label": row.get("device_label") or "Other device",
                      "current": row["id"] == claims.get("fid"), "started_at": row["created_at"],
                      "renewed_at": row.get("last_renewed_at") or None})
    return {"devices": items, "more": False}


@router.delete("/auth/devices/{device_id}")
async def end_device(device_id: str, response: Response, session: tuple = Depends(recent_session)):
    """Revoke just one other live sign-in. Require fresh authentication under the owner lock."""
    response.headers["Cache-Control"] = "private, no-store"
    user, claims = session
    uid = user["id"]
    if not claims.get("fid"):
        raise HTTPException(403, "Sign in again before managing devices.")
    if device_id == device_handle(claims["fid"]):
        raise HTTPException(409, "Use Sign out to end this session.")
    missing = "That sign-in is no longer available."
    # Resolve a non-credential handle only within this account, before taking locks.
    async for row in _rows(uid):
        if device_handle(row["id"]) == device_id:
            fid = row["id"]
            break
    else:
        raise HTTPException(404, missing)
    await docstore.prepare(db, (*mfa.COLLECTIONS, "push_tokens"))
    async with docstore.transaction(db):
        owner = await mfa.hold(uid, claims, omit_pictures=True)
        if role_requires_mfa(owner) and not SECOND_FACTORS.intersection(claims.get("amr") or ()):
            if not any(await mfa.factors(uid)):
                raise HTTPException(403, "Add a passkey or authenticator app before managing devices.")
            raise HTTPException(428, STEP_UP)
        target = {"id": fid, "user_id": uid}
        rows = await db.session_families.find_locked(target, _FIELDS)
        if len(rows) != 1 or not _active(rows[0], owner, claims):
            raise HTTPException(404, missing)
        await recent_session(session)  # a wait for the target lock must not extend step-up
        await db.session_families.update_one(target, {"$set": {
            "revoked_at": session_family._now(), "revoked_reason": "device_sign_out"}})
        await session_family.detach_push(uid, fid)
        await governance.record("auth.device_signed_out", "Signed out another device", entity_type="users",
                                entity_id=uid, details={"device_id": device_id}, db=db, must_commit_with_change=True)
        docstore.after_commit(lambda: live_changes.forget([uid]))
    return {"ok": True}
