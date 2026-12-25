"""Tenancy: which dealerships' data a user may see and change. The one place this is decided, so every endpoint
answers the same way and wider access (dealer groups) is added here, not in each route.

- TradeAPP admins: every dealership (scope None).
- Regional managers: explicit union of assigned groups, provinces and dealerships, read-only.
- Dealer users: their own dealership.
- Group managers (a dealer user with dealer_group_id): their own dealership plus every dealership in the group.
  They act for one of them at a time (the app's X-Dealership-Id header, checked in attach_group), so records
  they create go to that dealership, or view all of them at once ("all") on list screens.
Cover agents' blind read of other dealerships' submissions is a separate, narrower rule
(core.dealerships._can_access_submission) used only where the response hides the owner and TradeAPP's price."""
from __future__ import annotations

from contextlib import asynccontextmanager
import re
from typing import Optional

from fastapi import HTTPException

from core.dealerships import ALL_REFUSED, _get_user_dealership_id


def live(d: Optional[dict]) -> bool:
    """A dealership that may act: exists, not suspended, archived or deleted."""
    return d is not None and d.get("active") is not False and not d.get("archived_at") and not d.get("deleted_at")


# live() for a dealership's row in SQL, the other way round: switched off, archived or deleted.
OFF_SQL = ("(doc->'active' = 'false'::jsonb OR coalesce(doc->>'archived_at','') NOT IN ('','false')"
           " OR coalesce(doc->>'deleted_at','') NOT IN ('','false'))")
LIVE_FIELDS = {"active": 1, "archived_at": 1, "deleted_at": 1}  # what live() reads


async def off_dealerships(ids: Optional[list] = None) -> set[str]:
    """The dealerships that are switched off, archived or deleted: all of them, or those among `ids`. Nobody there can
    sign in to sell, decline or record an outcome, so their cars leave Give Cover, take no covers and have no shared
    page until the dealership is switched on again (#1499). A dealership without a row is not one of them."""
    from core.db import db
    query = {"id": {"$in": ids}} if ids is not None else {
        "$or": [{"active": False}, {"archived_at": {"$ne": None}}, {"deleted_at": {"$ne": None}}]}
    rows = await db.dealerships.find(query, {"_id": 0, "id": 1, **LIVE_FIELDS}).to_list(None)
    return {d["id"] for d in rows if d.get("id") and not live(d)}


REGIONAL_ROLE = "regional_manager"
REGIONAL_SCOPE_LIMIT = 10000


def is_regional(user: dict) -> bool:
    return user.get("role") == REGIONAL_ROLE


async def regional_scope(user: dict) -> frozenset[str]:
    """Resolve current assignments, without caching across requests or trusting an acting header."""
    from core.db import db
    from core.regional import network_ids
    return await network_ids(db, user)


async def attach_regional(user: dict, acting: Optional[str], writing: bool) -> None:
    # Resolve membership only for business reads or an explicit acting header.
    if acting not in (None, "", "all") and acting not in await dealership_scope(user):
        raise HTTPException(403, "That dealership is outside your assigned scope.")
    user.update(view_all=True, _writing=writing)
    user.pop("dealership_id", None)
    user.pop("home_dealership_id", None)


def has_reporting(user: dict) -> bool:
    return user.get("role") == "dealer" and bool(user.get("reporting_group_id")) and user.get("reporting_mode") in ("province", "direct", "group")


def capabilities(user: dict) -> dict:
    """UI hints only; routes and tenancy remain the authority."""
    admin = user.get("role") == "admin"
    regional = is_regional(user)
    return {"dealer_directory_read": admin or regional or has_reporting(user), "dealer_directory_write": admin,
            "hierarchy_manage": admin, "read_only": regional}


# Explicitly allow only reviewed regional business reads and own-account security operations.
REGIONAL_REQUESTS = frozenset({
    ("POST", "/api/auth/regional-sign-out"),
    ("GET", "/api/auth/session"), ("POST", "/api/auth/renew"), ("POST", "/api/auth/logout"),
    ("GET", "/api/auth/me"), ("GET", "/api/auth/mfa"), ("GET", "/api/auth/passkeys"),
    ("GET", "/api/auth/devices"), ("POST", "/api/auth/access"),
    ("POST", "/api/auth/step-up"), ("POST", "/api/auth/change-password"),
    ("POST", "/api/auth/mfa/totp/setup"), ("POST", "/api/auth/mfa/totp/confirm"),
    ("DELETE", "/api/auth/mfa/totp"),
    ("POST", "/api/auth/passkeys/register/options"), ("POST", "/api/auth/passkeys/register/verify"),
    ("GET", "/api/admin/dealer-directory"), ("GET", "/api/admin/dealer-directory/hierarchy"),
    ("GET", "/api/admin/dealer-directory/team"), ("GET", "/api/admin/dealer-directory/analytics"),
    ("GET", "/api/admin/dealer-directory/cars"), ("GET", "/api/admin/dealer-directory/car"), ("GET", "/api/admin/dealer-directory/car-photos"),
})
# A car's main photo, by a signed link from /dealer-directory/car (#1054). The photo route checks the scope again.
_CAR_PHOTO = re.compile(r"/api/submissions/[^/]+/photos/[0-9a-f]{16,64}")


def is_car_photo(path: Optional[str]) -> bool:
    return bool(path and _CAR_PHOTO.fullmatch(path))


def check_regional_request(user: dict, method: Optional[str], path: Optional[str]) -> None:
    if not is_regional(user):
        return
    if (method, path) in REGIONAL_REQUESTS:
        return
    if method == "DELETE" and path and path.startswith(("/api/auth/passkeys/", "/api/auth/devices/")) and len(path.split("/")) == 5:
        return
    raise HTTPException(403, "Regional Manager access is read-only and limited to the regional workspace.")


async def dealership_scope(user: dict) -> Optional[frozenset[str]]:
    """None means every dealership. Otherwise the dealerships this user acts for (possibly none)."""
    if user.get("role") == "admin":
        return None
    if is_regional(user):
        return await regional_scope(user)
    if user.get("dealership_ids"):
        return frozenset(user["dealership_ids"])
    own = await _get_user_dealership_id(user)
    return frozenset([own]) if own else frozenset()


async def visible_dealerships(user: dict):
    """The `dealership_id` value for a list query: the acting dealership, or all of a group manager's dealerships
    when they view them together. Admins are handled by the caller (no filter)."""
    if is_regional(user):
        return {"$in": sorted(await dealership_scope(user))}
    if user.get("view_all") and user.get("dealership_ids"):
        return {"$in": list(user["dealership_ids"])}
    return await _get_user_dealership_id(user)


async def attach_group(user: dict, acting: Optional[str], writing: bool = False) -> None:
    """For a group manager: the group's live dealerships, and the one this request acts for. Called for every
    request by core.auth, so removing someone from a group, or a dealership from a group, or suspending, archiving
    or deleting a dealership, applies at once. A group that no longer exists gives no reach at all. A request that
    changes data may only touch the dealership it acts for (see owns)."""
    import docstore
    from core.db import db
    home = user.get("dealership_id")
    groups, rows = await docstore.read_together(db, [
        ("dealer_groups", {"id": user["dealer_group_id"]}), ("dealerships", {"id": docstore.Via(0, "dealership_ids")})],
        projections=[{"_id": 0, "dealership_ids": 1, "name": 1},
                     {"_id": 0, "id": 1, "active": 1, "archived_at": 1, "deleted_at": 1, "name": 1, "province": 1}])
    group = groups[0] if groups else None
    if not group:  # removed group (or a stale id): an ordinary dealer again
        if acting and acting not in ("all", home):
            raise HTTPException(403, "That dealership is not one of yours.")
        return
    others = [d for d in group.get("dealership_ids") or [] if d and d != home]
    ok = {d["id"] for d in rows if live(d)}
    ids = list(dict.fromkeys([d for d in [home, *others] if d and (d == home or d in ok)]))
    user.update(dealership_ids=ids, home_dealership_id=home, dealer_group_name=group.get("name"), _writing=writing,
                _group_dealerships={d["id"]: d for d in rows})  # this request's own read, for the session view
    if acting == "all":
        user["view_all"] = True
    elif acting and acting != home:
        if acting not in ids:
            raise HTTPException(403, "That dealership is not one of yours.")
        user["dealership_id"] = acting


async def in_scope(user: dict, record: dict) -> bool:
    """Is this record one of the user's dealerships at all (the whole group, reading or writing)? For rules such as
    "a group never covers its own cars"; changing a record is decided by owns()."""
    scope = await dealership_scope(user)
    return scope is None or (bool(record.get("dealership_id")) and record["dealership_id"] in scope)


async def owns(user: dict, record: dict, write: Optional[bool] = None) -> bool:
    """May this user act on this record as its dealership? Rows from before dealerships existed carry only the
    submitting user's id, so they belong to that user alone.

    write: does the caller change anything (a write, a charge, a vendor lookup)? By default a request that isn't
    GET/HEAD/OPTIONS is a write; a read with a side effect passes write=True for that side effect."""
    if is_regional(user):
        if user.get("_writing") if write is None else write:
            return False
        return await in_scope(user, record)
    scope = await dealership_scope(user)
    if scope is None:
        return True
    if (user.get("_writing") if write is None else write) and user.get("dealership_ids"):
        # A group manager changes only the dealership they act for, so a record or audit entry can never
        # land on a different dealership from the record it concerns. "All" names no dealership: no change at all.
        if user.get("view_all"):
            return False
        scope = frozenset([user.get("dealership_id")])
    if record.get("dealership_id"):
        return record["dealership_id"] in scope
    return bool(record.get("dealer_id")) and record.get("dealer_id") == user.get("id")


async def _locked_self(user: dict) -> dict:
    """Inside a transaction: the acting user's row, locked until it commits, if the account and this session are
    still good (live, not security-locked or on hold; the session not ended or issued under another password)."""
    from datetime import datetime, timezone

    from core.auth import _epoch, password_version
    from core.db import db
    me = (await db.users.find_locked({"id": user.get("id")}) or [None])[0]
    if not me or not live(me) or me.get("security_locked_at"):
        raise HTTPException(403, "Your account is no longer active.")
    if (me.get("security_hold_until") or "") > datetime.now(timezone.utc).isoformat():
        raise HTTPException(429, "Unusual activity was detected on this account. Please try again in 15 minutes.")
    session = user.get("_session") or {}
    ended = me.get("sessions_valid_from") or 0  # the time cut-off; sv is the session generation counter (#83)
    if (ended and session.get("iat", 0) <= ended) or session.get("sv") != _epoch(me) \
            or (session.get("pwv") and session["pwv"] != password_version(me.get("password_hash"))):
        raise HTTPException(401, "You were signed out. Please sign in again.")
    return me


async def recheck_admin(user: dict) -> None:
    """Inside an admin's dealership write: the same account and session checks as a dealer's write (write_guard), on
    the locked row, and the role as stored now must be admin. A demoted, locked or signed-out admin's request already
    under way can't suspend a dealership."""
    if (await _locked_self(user)).get("role") != "admin":
        raise HTTPException(403, "Admin access required")


async def recheck_reach(user: dict, dealership_id: Optional[str]) -> None:
    """Inside a dealer's write transaction (write_guard): may this session still act for this dealership?
    No dealership passes only for a user whose role, read here under lock, is admin: a stale "admin" in the session
    is never trusted, and a dealer without a dealership is refused (400), not let through. A group manager may act
    only for the dealership they act for now (user["dealership_id"], set by attach_group).

    Sign-in read the account, its group and dealerships when the request started. Here every row that can revoke
    that is read again FOR UPDATE: the user (sign-out, password change or reset, MFA change, suspension, archive,
    deletion, security lock or hold, group membership), the dealership written to and the user's home dealership
    (suspension, archive), and the group (its dealerships, its deletion). Every revocation, whichever route makes it,
    writes one of these rows, so it either committed before this check and is seen, or waits for the row lock until
    the write has committed. One protocol, no per-route lock to forget. The session itself is checked as on
    every request: ended (the session generation sv, or the sessions_valid_from cut-off) or issued under another
    password (pwv) refuses; a session without sv is refused. An MFA change ends sessions, so it is caught here too.

    Lock order, the one every writer of these rows uses (dealer writes here, sign-in and factor changes in
    core.mfa.hold, a dealership suspension): the dealerships one by one sorted by id, then the user row, then the
    group (after the dealership-write lock write_guard took first). Rows taken in one order by everyone can't wait on
    each other in a cycle. The user's home dealership is read before it is locked; if the account changed between
    that read and the user's lock, the write is refused (409) rather than checked against the wrong dealership."""
    from core.db import db
    if is_regional(user):
        raise HTTPException(403, "Regional Manager access is read-only.")
    if user.get("view_all"):
        raise HTTPException(400, ALL_REFUSED)
    seen = await db.users.find_one({"id": user.get("id")}, {"_id": 0, "role": 1, "dealership_id": 1}) or {}
    home = seen.get("dealership_id")
    ids = [] if seen.get("role") == "admin" else sorted({dealership_id, home} - {None})
    rows = {i: (await db.dealerships.find_locked({"id": i}) or [None])[0] for i in ids}
    me = await _locked_self(user)
    if (me.get("role"), me.get("dealership_id")) != (seen.get("role"), home):
        raise HTTPException(409, "Your account changed while this was being saved. Try again.")
    if me.get("role") == "admin":  # the role as it is now, not as the session says
        return
    if is_regional(me):
        raise HTTPException(403, "Regional Manager access is read-only.")
    if not dealership_id:
        raise HTTPException(400, "Your account has no dealership. Please contact TradeApp.")
    if (me.get("dealer_group_id") or user.get("dealership_ids")) and dealership_id != user.get("dealership_id"):
        raise HTTPException(403, "You can only act for the dealership you have chosen.")
    if not live(rows.get(dealership_id)):
        raise HTTPException(403, "That dealership is suspended or no longer exists.")
    if home and not live(rows.get(home)):
        raise HTTPException(403, "Your dealership is suspended. Please contact TradeApp.")
    if dealership_id == home:
        return
    gid = me.get("dealer_group_id")
    group = (await db.dealer_groups.find_locked({"id": gid}) or [None])[0] if gid else None
    if not group or dealership_id not in (group.get("dealership_ids") or []):
        raise HTTPException(403, "That dealership is not one of yours.")


# Read or written inside write_guard: the rows recheck_reach locks, plus what the guarded writes insert.
WRITE_COLLECTIONS = ("users", "dealer_groups", "dealerships", "submissions", "vin_report_orders", "report_orders",
                     "cover_offers", "audit_events")  # the trail: named events commit inside the guard (#326)


@asynccontextmanager
async def write_guard(dealership_id: Optional[str], user: dict):
    """A dealer's write for a dealership (a submission, a cover, a report order): one write per dealership at a time,
    in a transaction in which the session's right to act for that dealership is checked again on locked rows
    (recheck_reach), so a sign-out, suspension or group change made meanwhile is seen. The caller writes inside the
    block. No dealership is allowed only for a user who is an admin as read there, under lock."""
    import docstore
    from core.db import db
    await docstore.prepare(db, WRITE_COLLECTIONS)  # before the transaction takes its connection (#37 RR-22)
    async with docstore.transaction(db):
        if dealership_id:
            await docstore.lock("dealership-write:" + dealership_id)
        await recheck_reach(user, dealership_id)
        yield


async def require_owner(user: dict, record: dict, message: str = "Not authorized") -> None:
    if not await owns(user, record):
        raise HTTPException(403, message)
