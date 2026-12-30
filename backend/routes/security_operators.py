"""Who may act on threat detection's findings, and how they prove it (used by routes/security_ops.py).

- Security operator: an admin with `security_operator: true`, granted or removed by another admin
  (PUT /api/admin/users/{id}/security-operator, with a reason; never on yourself). Every security action needs it.
- Strong, recent sign-in: the session's `amr` names a passkey ("hwk") or an authenticator code ("otp") and its
  `auth_time` is within 10 minutes (core.auth.recent_strong_auth). There is no password fallback: without them the
  action is refused (403 {"step_up": "mfa"}), and the console asks for the passkey or code and sends it once more.
- Two-person rule (break-glass): acting on another admin needs a second operator's approval
  (POST /api/operations/security/approvals) naming the target, the action and the operator who will act. It lasts
  10 minutes, is used once, never by the approver, and only while the approver's session it was given in is still
  current (no sign-out or password change since) and the approver is still a usable operator. Expired approvals are
  deleted at the start of every security action.

Inside the action's transaction, after the advisory lock, the actor is re-read under a row lock and everything checked
before is checked again: still an admin and an operator, not locked, held, deleted, archived or suspended, this
session still current (_session_current) and its passkey or authenticator-code sign-in still within 10 minutes. All
security actions take that one advisory lock, so they run one at a time."""
from __future__ import annotations

import contextlib
import time
import uuid
from datetime import datetime, timezone
from typing import Annotated, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, StringConstraints

import docstore
import governance
from core.auth import _epoch, password_version, recent_strong_auth, require_admin
from core import jwt_keys, session_family
from core.db import db

router = APIRouter()

APPROVALS = "security_approvals"
APPROVAL_TTL = 600  # seconds; expires_at is epoch seconds, compared as a number
STEP_UP = {"step_up": "mfa", "detail": "Confirm with your passkey or authenticator code"}
Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
UserAction = Literal["lock", "unlock", "release", "sign-out", "reset-factors"]


def _token(request: Request) -> str:
    return (request.headers.get("authorization") or "")[7:]


def step_up(request: Request) -> Optional[JSONResponse]:
    """None with a recent passkey or authenticator-code sign-in; otherwise the 403 that says so."""
    return None if recent_strong_auth(_token(request)) else JSONResponse(STEP_UP, 403)


def _session_current(user: dict, claims: dict) -> bool:
    """THE session comparison for security actions (the actor's token claims, or the approver session recorded on an
    approval): not ended since it began (iat), same epoch (sv) and same password (pwv) as the user row now."""
    ended = user.get("sessions_valid_from") or 0  # the time cut-off; sv is the session generation counter (#83)
    return not ((ended and claims.get("iat", 0) <= ended) or claims.get("sv") != _epoch(user)
                or (claims.get("pwv") and claims["pwv"] != password_version(user.get("password_hash"))))


def _usable(user: dict, operator: bool = True) -> bool:
    """An admin (and operator) account that can act right now: not locked, held, deleted, archived or suspended."""
    return (user.get("role") == "admin" and (user.get("security_operator") or not operator)
            and not (user.get("security_locked_at") or user.get("deleted_at") or user.get("archived_at"))
            and user.get("active") is not False
            and (user.get("security_hold_until") or "") <= datetime.now(timezone.utc).isoformat())


@contextlib.asynccontextmanager
async def operator_transaction(request: Request, current: dict, *, operator: bool = True):
    """One transaction for the change and its audit record. Under the lock the actor row is re-read FOR UPDATE and
    every earlier check is repeated, the sign-in's freshness too. Yields (actor row, session claims)."""
    await docstore.prepare(db, ["users", APPROVALS, governance.AUDIT_COLLECTION, "security_events"])
    # Expired approvals go first, outside the transaction, so a refusal's rollback doesn't bring them back.
    await db[APPROVALS].delete_many({"expires_at": {"$lte": time.time()}})
    async with docstore.transaction(db):
        await docstore.lock("security:actions")  # ponytail: all security actions one at a time; they are rare
        me = (await db.users.find_locked({"id": current["id"]}) or [None])[0] or {}
        claims = jwt_keys.decode(_token(request))
        if not _usable(me, operator=False) or not _session_current(me, claims):
            raise HTTPException(403, "Your account can no longer do this. Sign in again.")
        if operator and not me.get("security_operator"):
            raise HTTPException(403, "Security operator permission is needed for this.")
        if not recent_strong_auth(_token(request)):  # it may have lapsed while waiting for the lock
            raise HTTPException(403, STEP_UP["detail"])
        yield me, claims


async def use_approval(actor_id: str, approver_id: Optional[str], target_id: str, action: str) -> str:
    """Inside operator_transaction: consume, under lock, an unexpired, unused approval given to THIS actor for exactly
    this target and action, while the approver is still a usable operator in the same session it was given in."""
    if not approver_id:
        raise HTTPException(409, "That is an admin account: a second security operator must approve this first.")
    if approver_id == actor_id:
        raise HTTPException(409, "You can't approve your own action; a second security operator must.")
    now = time.time()
    found = await db[APPROVALS].find_locked({"approver_id": approver_id, "actor_id": actor_id, "target_id": target_id,
                                             "action": action, "used_at": None, "expires_at": {"$gt": now}})
    approver = (await db.users.find_locked({"id": approver_id}) or [None])[0] or {}
    if _usable(approver):
        for approval in found:  # an earlier one may belong to a sign-in that has ended since
            given_in = approval["approver_session"]
            if _session_current(approver, given_in) and await _signed_in(given_in):
                await db[APPROVALS].update_one({"id": approval["id"]}, {"$set": {"used_at": now, "used_by": actor_id}})
                return approval["id"]
    raise HTTPException(409, "No current approval from that operator for you to do this (approvals last 10 "
                             "minutes and end if the approver signs out or changes password).")


async def _signed_in(session: dict) -> bool:
    """The sign-in an approval was given in hasn't ended: not signed out, revoked or idle past its limit. One without
    a sign-in id is an approval stored before this was kept, or a local token without one: the other checks decide."""
    fid = session.get("fid")
    return not fid or session_family.is_live(await db.session_families.find_one({"id": fid}, session_family.LIVE_FIELDS))


class OperatorBody(BaseModel):
    enabled: bool
    reason: Reason


@router.put("/api/admin/users/{user_id}/security-operator")
async def set_security_operator(user_id: str, body: OperatorBody, request: Request, current: dict = Depends(require_admin)):
    if user_id == current["id"]:
        raise HTTPException(400, "You can't change your own security operator permission; another admin must.")
    if (ask := step_up(request)) is not None:
        return ask
    async with operator_transaction(request, current, operator=False):
        target = (await db.users.find_locked({"id": user_id}) or [None])[0]
        if not target:
            raise HTTPException(404, "User not found")
        if body.enabled and target.get("role") != "admin":
            raise HTTPException(409, "Only an admin can be a security operator.")
        if not body.enabled and target.get("security_operator"):  # never leave the server with none (#152)
            others = await db.users.find({"role": "admin", "security_operator": True, "id": {"$ne": user_id}},
                                         {"_id": 0}).to_list(500)
            if not any(_usable(o) for o in others):
                raise HTTPException(409, "That is the last security operator. Grant the permission to another admin first.")
        await db.users.update_one({"id": user_id}, {"$set": {
            "security_operator": body.enabled, "security_operator_by": current["id"],
            "security_operator_at": datetime.now(timezone.utc).isoformat()}})
        await governance.record(f"security.operator_{'granted' if body.enabled else 'removed'}",
                                f"Security operator {'granted to' if body.enabled else 'removed from'} {target.get('email')}",
                                entity_type="users", entity_id=user_id, details={"reason": body.reason})
    return {"ok": True, "user_id": user_id, "security_operator": body.enabled}


class ApprovalBody(BaseModel):
    target_id: str
    action: UserAction
    actor_id: str  # the operator who will carry the action out
    reason: Reason


@router.post("/api/operations/security/approvals")
async def approve(body: ApprovalBody, request: Request, current: dict = Depends(require_admin)):
    """A second operator's approval for one operator to take one action on one admin account, valid 10 minutes, used
    once, and bound to this session of the approver's (a sign-out or password change cancels it)."""
    if body.target_id == current["id"]:
        raise HTTPException(400, "You can't approve an action on your own account.")
    if body.actor_id == current["id"]:
        raise HTTPException(400, "You can't approve your own action; name the operator who will act.")
    if (ask := step_up(request)) is not None:
        return ask
    now = time.time()
    async with operator_transaction(request, current) as (me, claims):
        if not await db.users.find_one({"id": body.target_id}, {"_id": 0, "id": 1}):
            raise HTTPException(404, "User not found")
        doc = {"id": uuid.uuid4().hex, "target_id": body.target_id, "action": body.action, "actor_id": body.actor_id,
               "approver_id": current["id"], "reason": body.reason, "at": now, "expires_at": now + APPROVAL_TTL,
               "used_at": None, "approver_session": {"iat": claims.get("iat", now), "sv": _epoch(me),
                                                     "pwv": password_version(me.get("password_hash")),
                                                     "fid": claims.get("fid")}}
        await db[APPROVALS].insert_one(dict(doc))
        await governance.record("security.approval", f"Security: approved {body.action} on {body.target_id}",
                                entity_type="users", entity_id=body.target_id,
                                details={"reason": body.reason, "approval_id": doc["id"], "actor_id": body.actor_id})
    return {"approval_id": doc["id"], "actor_id": body.actor_id,
            "expires_at": datetime.fromtimestamp(doc["expires_at"], timezone.utc).isoformat()}
