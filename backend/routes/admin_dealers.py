"""Admin management of dealer accounts and dealerships: listing, editing, archiving and suspension."""
from __future__ import annotations

import asyncio
import re
import secrets
import uuid
from typing import Optional

import docstore
import trash
from billing import clients as billing_clients
from billing import config as billing_config
from fastapi import APIRouter, Depends, HTTPException, Request
from models.registration import AdminInviteUserRequest, DealershipCreate, DealershipUpdate
from pydantic import BaseModel, ConfigDict, EmailStr, Field
from pymongo.errors import DuplicateKeyError
from services.referral import allocate_unique_code
from services.sa_id import validate_sa_id

from core import business_events
from core import field_crypto, live_changes, login_guard, notify_outbox
from core.auth import end_sessions, hash_password, is_cover_agent, is_manager, require_admin, validate_new_password
from core.keyrings import Unreadable
from core.tenancy import live, recheck_admin
from core.config import logger
from core.db import db
from core.media_execution import images as image_pool
from core.read_pair import read_pair
from core.storage import store_image
from core.util import now_utc
from routes.security_operators import step_up
from routes.submission_edits import close_covers_of

router = APIRouter()


class DealerEditRequest(BaseModel):
    first_name: Optional[str] = None
    last_name: Optional[str] = None
    phone: Optional[str] = None
    # Free-text job title (e.g. "Sales Manager"). Empty string clears it.
    job_title: Optional[str] = None
    email: Optional[EmailStr] = None
    company_name: Optional[str] = None
    company_address: Optional[str] = None


class DealerPasswordReset(BaseModel):
    new_password: Optional[str] = None  # empty: the server generates a strong one and returns it once
    # The admin the app asked for (#252): a reset sent after the device's session changed hands is refused unchanged.
    expected_actor_id: Optional[str] = Field(default=None, max_length=100)


class DealerActiveToggle(BaseModel):
    active: bool


class DealerMove(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dealership_id: str = Field(min_length=1, max_length=100, pattern=r"^[^\x00]*$")
    # Where the admin's page showed this person: a move decided on an old page is refused, never applied over a newer one.
    from_dealership_id: Optional[str] = Field(default=None, max_length=100, pattern=r"^[^\x00]*$")


class DealerPhotoUpload(BaseModel):
    profile_pic: Optional[str] = None   # base64 data URL, empty string clears
    cover_photo: Optional[str] = None   # base64 data URL, empty string clears


# ============ Admin dealership management ============
_USER_VIEW = {"_id": 0, "password_hash": 0, "sa_id_number": 0, "sa_id_number_enc": 0,
              "dealer_info.id_number": 0, "dealer_info.id_number_enc": 0}


@router.get("/admin/dealerships")
async def admin_list_dealerships(dealership_id: Optional[str] = None, brief: bool = False,
                                  current: dict = Depends(require_admin)):
    """List every dealership with its user and submission counts."""
    query = {"id": dealership_id} if dealership_id else {}
    fields = {"_id": 0, "id": 1, "name": 1, "address": 1, "active": 1}
    if not brief:
        fields.update({k: 1 for k in ("address_lines", "province", "accounts_contact", "company_reg_no",
                                      "vat_no", "created_at", "bank_account_no_last4", "archived_at")})
    dships = await db.dealerships.find(query, fields).sort("created_at", -1).to_list(None)
    if brief:
        return {"dealerships": dships}
    ids = [d["id"] for d in dships]
    tallies, user_counts = await read_pair(db, lambda: _submission_tallies("dealership_id", ids),
                                           lambda: _counts(db.users, "dealership_id", ids, dealers=True))
    for d in dships:
        d["user_count"] = user_counts.get(d["id"], 0)
        d["submission_count"] = tallies.get(d["id"], 0)
        field_crypto.present(d, "bank_account_no")  # SEC-03: masked, never the sealed value
    return {"dealerships": dships}


async def _counts(collection, key: str, ids: list[str], *, dealers: bool = False) -> dict:
    if not ids:
        return {}
    if key not in ("dealer_id", "dealership_id"):
        raise ValueError("Unknown grouping key")
    role = "AND doc->>'role' = 'dealer'" if dealers else ""
    sql = f"""SELECT wanted.id, tally.n FROM unnest($1::text[]) AS wanted(id)
              CROSS JOIN LATERAL (SELECT count(*) AS n FROM {collection._tbl}
                                  WHERE (doc->>'{key}') COLLATE "C" = wanted.id {role}) AS tally"""
    async with docstore._acquire(await collection._conn_pool()) as conn:
        return {r["id"]: r["n"] for r in await conn.fetch(sql, ids)}


async def _submission_tallies(key, ids):
    return await _counts(db.submissions, key, ids)


def canonical_dealership_name(name: str) -> str:
    """The stored form of a dealership name: outer spaces trimmed, inner runs of spaces made one."""
    return " ".join((name or "").split())


async def claim_dealership_name(name: str, exclude_id: Optional[str] = None) -> Optional[dict]:
    """Inside a transaction: take the canonical name's lock and return a dealership already using that name, or None.
    Names compare ignoring case and spacing, so "Race  Motors" and "race motors" are one name, including names stored
    with odd spacing before names were made canonical. Admin creation, rename and application acceptance call this, so
    none of them can take a name another holds: the second waits for the first to commit and then sees it (#724
    review). Legacy per-user dealerships made by core.dealerships._ensure_dealership_for_user are outside it."""
    words = canonical_dealership_name(name).split(" ")
    await docstore.lock("dealership-name:" + " ".join(words).lower())
    query = {"name": {"$regex": "^\\s*" + "\\s+".join(re.escape(w) for w in words) + "\\s*$", "$options": "i"}}
    if exclude_id:
        query["id"] = {"$ne": exclude_id}
    return await db.dealerships.find_one(query, {"_id": 0, "id": 1, "name": 1, "active": 1, "archived_at": 1, "deleted_at": 1})


@router.post("/admin/dealerships")
async def admin_create_dealership(
    payload: DealershipCreate,
    current: dict = Depends(require_admin),
):
    """Create a brand-new empty dealership. The admin can then attach users
    to it via POST /api/admin/dealerships/{id}/users. Name must be unique
    (case-insensitive) to avoid accidental duplicates from the UI."""
    name = canonical_dealership_name(payload.name)  # stored canonical, as acceptance stores it (#724 review)
    if not name:
        raise HTTPException(400, "Dealership name is required.")
    dealership_id = str(uuid.uuid4())
    doc = {
        "id": dealership_id,
        "name": name,
        "address": payload.address_lines.joined() if payload.address_lines else (payload.address or "").strip(),
        **({"address_lines": payload.address_lines.cleaned()} if payload.address_lines else {}),
        **({"province": payload.province} if payload.province else {}),
        "company_reg_no": (payload.company_reg_no or None),
        "vat_no": (payload.vat_no or None),
        "active": bool(payload.active),
        "accounts_contact": {
            "name": (payload.accounts_contact_name or "").strip() or None,
            "phone": (payload.accounts_contact_phone or "").strip() or None,
            "email": (payload.accounts_contact_email or "").strip() or None,
        },
        "created_at": now_utc(),
        "created_by_admin_id": current["id"],
    }
    async with business_events.change():  # the change and its named event are recorded together, or neither is (#282)
        # The name check under its lock, in the insert's transaction: no other create or rename can take it meanwhile.
        if dup := await claim_dealership_name(name):
            raise HTTPException(409, f"A dealership named '{dup['name']}' already exists.")
        await db.dealerships.insert_one(doc)
        await business_events.emit("dealership.created", f"Dealership {doc.get('name')} created", "dealerships", doc.get("id"),
                                   dealership_id=doc.get("id"))
    logger.info("Admin %s created dealership %s (%r)", current.get("id"), dealership_id, name)
    doc.pop("_id", None)
    # Return a payload consistent with the list endpoint so the client can
    # optimistically prepend the row without a re-fetch.
    doc["user_count"] = 0
    doc["submission_count"] = 0
    return {"dealership": doc}


@router.get("/admin/dealerships/{dealership_id}")
async def admin_get_dealership(dealership_id: str, current: dict = Depends(require_admin)):
    d = await db.dealerships.find_one({"id": dealership_id}, {"_id": 0})
    if not d:
        raise HTTPException(404, "Dealership not found")
    field_crypto.present(d, "bank_account_no")
    users = await db.users.find(
        {"dealership_id": dealership_id},
        _USER_VIEW,
    ).sort("created_at", 1).limit(200).to_text_page()
    for u in users:
        u["active"] = u.get("active", True)
    d["users"] = users
    await business_events.viewed("viewed.user_details", f"Opened a dealership's details, with its {len(users)} user(s)",
                                 "dealerships", dealership_id, dealership_id=dealership_id)
    d["submission_count"] = await db.submissions.count_documents({"dealership_id": dealership_id})
    return {"dealership": d}


@router.patch("/admin/dealerships/{dealership_id}")
async def admin_update_dealership(
    dealership_id: str,
    payload: DealershipUpdate,
    current: dict = Depends(require_admin),
):
    d = await db.dealerships.find_one({"id": dealership_id})
    if not d:
        raise HTTPException(404, "Dealership not found")
    updates = {k: v for k, v in payload.dict(exclude_none=True).items()}
    if not updates:
        raise HTTPException(400, "No fields to update")
    if payload.address_lines is not None:  # the lines, and the one-line address every reader uses (#834)
        updates["address_lines"], updates["address"] = payload.address_lines.cleaned(), payload.address_lines.joined()
    # An older caller's one-line address replaces the lines too: lines kept beside it would be stale (#837 review).
    stale_lines = {"address_lines": ""} if payload.address is not None and payload.address_lines is None else {}
    for field in ("company_reg_no", "vat_no", "province"):  # emptied ("") clears it; null still means "not changed" (#1499)
        if field in updates:
            updates[field] = updates[field].strip() or None
    # Fold accounts_contact_* fields into a nested `accounts_contact`
    # subdocument so downstream consumers (billing PDFs, list rows,
    # dealer-profile screen) can read the block with a single lookup.
    contact_updates = {}
    for src, dst in (
        ("accounts_contact_name", "name"),
        ("accounts_contact_phone", "phone"),
        ("accounts_contact_email", "email"),
    ):
        if src in updates:
            contact_updates[dst] = (updates.pop(src) or "").strip() or None
    if contact_updates:
        existing_contact = (d.get("accounts_contact") or {})
        existing_contact.update(contact_updates)
        updates["accounts_contact"] = existing_contact
    match, unset = await field_crypto.bank_change(db, dealership_id, updates, stored=d)
    unset.update(stale_lines)
    updates["updated_at"] = now_utc()
    billed = bool(contact_updates) or any(k in updates and updates[k] != d.get(k) for k in ("name", "address", "vat_no"))
    await docstore.prepare(db, ("dealerships", "users", *([billing_clients.COLL] if billing_config.enabled() else [])))
    async with business_events.change():  # waits for, and is seen by, a dealer's write in flight (tenancy.write_guard)
        await docstore.lock("dealership-write:" + dealership_id)
        await recheck_admin(current)  # the dealership lock, then the admin row: the order write_guard takes
        if "name" in updates:  # a rename takes the new name's lock too, after the dealership's (#724 review)
            updates["name"] = canonical_dealership_name(updates["name"])
            if not updates["name"]:
                raise HTTPException(400, "Dealership name is required.")
            if dup := await claim_dealership_name(updates["name"], exclude_id=dealership_id):
                raise HTTPException(409, f"A dealership named '{dup['name']}' already exists.")
        changed = await db.dealerships.update_one(match, {"$set": updates, **({"$unset": unset} if unset else {})})
        if not changed.matched_count:
            raise HTTPException(409, "The dealership changed. Reload it and try again.")
        if billed:  # its billing customer carries these, also one that was emptied (#1499)
            await billing_clients.details_changed(f"dlr-{dealership_id}")
        # If the admin toggled `active`, cascade to every user in the dealership so a single switch disables or
        # enables the whole team. Archived users aren't touched: archive is stricter and opt-in. Re-enabling only
        # restores users this switch disabled (DEAL-13..20).
        if updates.get("active") is True:
            await db.users.update_many(
                {"dealership_id": dealership_id, "disabled_by_dealership": True},
                {"$set": {"active": True}, "$unset": {"disabled_by_dealership": ""}},
            )
        elif updates.get("active") is False:
            await db.users.update_many(
                {"dealership_id": dealership_id, "archived_at": {"$in": [None, ""]}, "active": {"$ne": False}},
                end_sessions({"$set": {"active": False, "disabled_by_dealership": True}}),
            )
        if "active" in updates:  # its cars leave Give Cover, or come back: open lists hear of it (#1499)
            docstore.after_commit(lambda: live_changes.bump({"queue"}))
        fresh = await db.dealerships.find_one({"id": dealership_id}, {"_id": 0})
        # in the transaction: the change and its named event are recorded together, or neither is (#282)
        await business_events.emit("dealership.changed", f"Dealership {(fresh or {}).get('name') or dealership_id} changed",
                                   "dealerships", dealership_id, dealership_id=dealership_id, active=(fresh or {}).get("active"))
    return {"dealership": field_crypto.present(fresh, "bank_account_no")}


@router.post("/admin/dealerships/{dealership_id}/users")
async def admin_add_user_to_dealership(
    dealership_id: str,
    payload: AdminInviteUserRequest,
    request: Request,
    current: dict = Depends(require_admin),
):
    """Admin adds a new user to an existing dealership. Needs a fresh second factor (#1459)."""
    if (ask := step_up(request)) is not None:
        return ask
    d = await db.dealerships.find_one({"id": dealership_id})
    if not d:
        raise HTTPException(404, "Dealership not found")
    existing = await db.users.find_one({"email": payload.email.lower()})
    if existing:
        raise HTTPException(409, "Email already registered")
    await validate_new_password(payload.password)

    # SA ID: optional (#834); when given, 13 digits + valid date of birth + Luhn checksum.
    sa_id_clean = ""
    if (payload.sa_id_number or "").strip():
        ok, msg = validate_sa_id(payload.sa_id_number)
        if not ok:
            raise HTTPException(400, msg)
        sa_id_clean = "".join(ch for ch in payload.sa_id_number if ch.isdigit())

    # Referred-by lookup — if the admin keyed a code from another dealer's
    # share link, look up the referrer so we can persist the link. We only
    # accept lifetime codes attached to an *active* dealer.
    referred_by_user_id: Optional[str] = None
    referred_by_code_clean: Optional[str] = None
    if payload.referred_by_code:
        code = payload.referred_by_code.strip().upper()
        if code:
            referrer = await db.users.find_one(
                {"referral_code": code, "role": "dealer"}, {"_id": 0, "id": 1}
            )
            if not referrer:
                raise HTTPException(400, f"Referral code '{code}' does not match any dealer.")
            referred_by_user_id = referrer["id"]
            referred_by_code_clean = code

    # Lifetime referral code for the new user.
    async def _code_exists(c: str) -> bool:
        return (await db.users.count_documents({"referral_code": c})) > 0

    referral_code = await allocate_unique_code(_code_exists)

    user_id = str(uuid.uuid4())
    user_doc = {
        "id": user_id,
        "email": payload.email.lower(),
        "password_hash": await asyncio.to_thread(hash_password, payload.password),
        "role": "dealer",
        "active": payload.active,
        "archived_at": None,
        "dealer_info": payload.dealer_info.dict(),
        "sa_id_number_enc": field_crypto.seal_record(
            sa_id_clean, "users", {"id": user_id, "dealership_id": dealership_id}, "sa_id_number") if sa_id_clean else None,
        "referral_code": referral_code,
        "referred_by_user_id": referred_by_user_id,
        "referred_by_code": referred_by_code_clean,
        "company_info": {
            "company_name": d.get("name") or "",
            "company_address": d.get("address") or "",
            "company_reg_no": d.get("company_reg_no"),
            "vat_no": d.get("vat_no"),
        },
        "dealership_id": dealership_id,
        "created_at": now_utc(),
        "created_by_admin_id": current["id"],
    }
    try:
        async with business_events.change():  # the user and its named event are recorded together, or neither is (#282)
            await db.users.insert_one(user_doc)
            await business_events.emit("user.created", f"User created in dealership {dealership_id} as {user_doc.get('role')}",
                                       "users", user_doc.get("id"), dealership_id=dealership_id, role=user_doc.get("role"))
    except DuplicateKeyError:  # created at the same moment by another request (unique email index)
        raise HTTPException(400, "Email already registered")
    user_doc.pop("password_hash", None)
    user_doc.pop("sa_id_number_enc", None)
    user_doc.pop("_id", None)
    return {"user": user_doc}


@router.get("/admin/dealers")
async def admin_list_dealers(
    include_archived: bool = False,
    dealership_id: Optional[str] = None,
    current: dict = Depends(require_admin),
    group_choices: bool = False,
):
    query: dict = {"role": "dealer"}
    if dealership_id:
        query["dealership_id"] = dealership_id
    if not include_archived:
        # Hide archived dealers from the default list (they still exist in the DB).
        query["archived_at"] = None
    if group_choices:
        # The group editor only searches emails. Keep the list's role and ordering, and always exclude
        # archived candidates, even if the full list's archival option was also supplied.
        choices = await db.users.find({**query, "archived_at": None},
                                      {"_id": 0, "id": 1, "email": 1}).sort("created_at", -1).to_list(None)
        return {"dealers": choices}
    dealers = await db.users.find(
        query,
        {"_id": 0, "id": 1, "email": 1, "active": 1, "created_at": 1, "archived_at": 1,
         "dealer_info.first_name": 1, "dealer_info.last_name": 1, "dealer_info.phone": 1, "dealer_info.job_title": 1,
         "company_info.company_name": 1, "company_info.company_address": 1, "dealer_group_id": 1, "dealership_id": 1,
         "is_manager": 1, "is_pricing_agent": 1, "is_cover_agent": 1, "referred_by_user_id": 1},
    ).sort("created_at", -1).to_list(None)
    if not dealers:
        return {"dealers": []}
    from core import user_photos
    ids = [d["id"] for d in dealers]
    ds_ids = list({d.get("dealership_id") for d in dealers if d.get("dealership_id")})
    # Removal depends on the user's entire history, including other dealerships.
    tallies, (ds_docs, manifests) = await read_pair(db, lambda: _submission_tallies("dealer_id", ids), lambda: docstore.read_together(
        db, [("dealerships", {"id": {"$in": ds_ids}}), (user_photos.COLL, {"id": {"$in": ids}})],
        projections=[{"_id": 0, "id": 1, "name": 1, "address": 1, "active": 1},
                     {"_id": 0, "id": 1, **{f: 1 for f in user_photos.FIELDS}}]))
    for d in dealers:
        d["active"] = d.get("active", True)
        d["archived_at"] = d.get("archived_at")
        d["submission_count"] = tallies.get(d["id"], 0)
    # Enrich with the dealership doc (name + active) so the frontend can group
    # rows without needing a second call.
    ds_map = {ds["id"]: ds for ds in ds_docs}
    for d in dealers:
        ds = ds_map.get(d.get("dealership_id") or "")
        d["dealership"] = ds  # {id, name, active, ...} or None
    # Whether a dealer has pictures (the list shows an icon); the pictures live in the photo store (#585) and the
    # photo editor reads them from GET /admin/dealers/{id}.
    with_pics = {m["id"] for m in manifests if any(m.get(f) for f in user_photos.FIELDS)}
    for d in dealers:
        d["has_photos"] = bool(d["id"] in with_pics or d.get("profile_pic") or d.get("cover_photo"))

    # Enrich with "referred_by" — a small subset of the referrer's user doc
    # (name + dealership) so the admin cockpit can display "Referred by …"
    # under each dealer card. Single bulk lookup keeps this O(dealers).
    rb_ids = list({d.get("referred_by_user_id") for d in dealers if d.get("referred_by_user_id")})
    rb_map: dict = {}
    if rb_ids:
        rb_docs = await db.users.find(
            {"id": {"$in": rb_ids}},
            {"_id": 0, "id": 1, "dealer_info": 1, "dealership_id": 1, "referral_code": 1},
        ).to_list(len(rb_ids))
        other_ids = {u.get("dealership_id") for u in rb_docs} - ds_map.keys() - {None, ""}
        if other_ids:
            async for other in db.dealerships.find({"id": {"$in": list(other_ids)}}, {"_id": 0, "id": 1, "name": 1}):
                ds_map[other["id"]] = other
        for u in rb_docs:
            info = u.get("dealer_info") or {}
            first = (info.get("first_name") or "").strip()
            last = (info.get("last_name") or "").strip()
            name = (first + " " + last).strip() or "a TradeApp dealer"
            rb_dship_name = None
            if u.get("dealership_id") and u["dealership_id"] in ds_map:
                rb_dship_name = ds_map[u["dealership_id"]].get("name")
            rb_map[u["id"]] = {
                "name": name,
                "dealership": rb_dship_name,
                "code": u.get("referral_code"),
            }
    for d in dealers:
        rb_id = d.get("referred_by_user_id")
        d["referred_by"] = rb_map.get(rb_id) if rb_id else None

    # Reward balances — single ledger scan so this stays O(ledger) not O(dealers·ledger). Not while the rewards
    # module is off (#440): no points are shown then.
    from core.config import rewards_enabled
    if not rewards_enabled():
        return {"dealers": dealers}
    ledger = db.reward_ledger
    sql = f"""
        SELECT (doc->>'user_id') COLLATE "C" AS uid, sum((doc->>'delta')::bigint) AS balance,
            sum(greatest((doc->>'delta')::bigint, 0)) FILTER (WHERE doc->>'type' IN ('earn','adjust')) AS earned
        FROM {ledger._tbl} WHERE (doc->>'user_id') COLLATE "C" = ANY($1::text[]) GROUP BY 1
    """
    async with docstore._acquire(await ledger._conn_pool()) as conn:
        rewards = {r["uid"]: r for r in await conn.fetch(sql, [d["id"] for d in dealers])}
    for d in dealers:
        totals = rewards.get(d["id"], {})
        d["reward_balance"] = max(0, int(totals.get("balance") or 0))
        d["reward_lifetime_earned"] = int(totals.get("earned") or 0)
    return {"dealers": dealers}


@router.patch("/admin/dealers/{dealer_id}")
async def admin_edit_dealer(
    dealer_id: str,
    payload: DealerEditRequest,
    request: Request,
    current: dict = Depends(require_admin),
):
    user = await db.users.find_one({"id": dealer_id})
    if not user or user.get("role") != "dealer":
        raise HTTPException(404, "Dealer not found")

    updates: dict = {}
    if payload.first_name is not None:
        updates["dealer_info.first_name"] = payload.first_name
    if payload.last_name is not None:
        updates["dealer_info.last_name"] = payload.last_name
    if payload.phone is not None:
        updates["dealer_info.phone"] = payload.phone
    if payload.job_title is not None:
        # Store the trimmed value, or `None` to clear the field entirely.
        updates["dealer_info.job_title"] = (payload.job_title or "").strip() or None
    if payload.email is not None:
        new_email = payload.email.lower()
        if new_email != user["email"]:
            # Whoever holds the sign-in address can reset the password, so changing it is held to the same check as
            # an admin's password reset. The other details save without it.
            if (ask := step_up(request)) is not None:
                return ask
            existing = await db.users.find_one({"email": new_email, "id": {"$ne": dealer_id}})
            if existing:
                raise HTTPException(409, "Email is already registered to another user")
            updates["email"] = new_email
    if payload.company_name is not None:
        updates["company_info.company_name"] = payload.company_name
    if payload.company_address is not None:
        updates["company_info.company_address"] = payload.company_address

    if not updates:
        raise HTTPException(400, "No fields provided to update")

    async with business_events.change():  # the change and its named event are recorded together, or neither is (#282)
        await db.users.update_one({"id": dealer_id}, {"$set": updates})
        fresh = await db.users.find_one({"id": dealer_id}, _USER_VIEW)
        await business_events.emit("user.changed", "User details changed: " + ", ".join(sorted(updates)), "users", dealer_id,
                                   dealership_id=(fresh or {}).get("dealership_id"), fields=sorted(updates))
    return {"dealer": fresh}


@router.post("/admin/dealers/{dealer_id}/password")
async def admin_reset_dealer_password(
    dealer_id: str,
    payload: DealerPasswordReset,
    request: Request,
    current: dict = Depends(require_admin),
):
    if payload.expected_actor_id and payload.expected_actor_id != current["id"]:
        raise HTTPException(409, "This reset was asked for by another account, so nothing was changed.")
    if (ask := step_up(request)) is not None:
        return ask
    user = await db.users.find_one({"id": dealer_id})
    if not user or user.get("role") != "dealer":
        raise HTTPException(404, "Dealer not found")
    new_password = payload.new_password or secrets.token_urlsafe(12)  # 16 characters, 96 random bits
    if payload.new_password:
        await validate_new_password(new_password)
    new_hash = await asyncio.to_thread(hash_password, new_password)
    await docstore.prepare(db, ("users",))
    async with business_events.change():  # the change and its named event are recorded together, or neither is (#282)
        # The checks above took time (breach lookup, hashing). Under the rows' locks, as they are now: this admin's
        # session still current and the account still an admin (recheck_admin), then the target still a dealer.
        # A sign-out, demotion or lock of the admin, or a change of the target, either committed before and is seen
        # here, or waits for this reset to commit.
        await recheck_admin(current)
        target = (await db.users.find_locked({"id": dealer_id}) or [None])[0]
        if not target or target.get("role") != "dealer":
            raise HTTPException(409, "This account changed while the password was being reset, so nothing was changed.")
        await db.users.update_one({"id": dealer_id}, end_sessions({"$set": {"password_hash": new_hash},
                                                                    "$unset": {"password_setup": ""}}))  # ends a welcome set-up (#1130)
        await business_events.emit("admin.dealer_password_reset", "An admin reset a dealer's password; their sessions ended",
                                   "users", dealer_id, dealership_id=target.get("dealership_id"),
                                   generated=not payload.new_password)
    await login_guard.clear(user["email"])
    return {"status": "password_reset", **({} if payload.new_password else {"password": new_password})}


@router.post("/admin/dealers/{dealer_id}/active")
async def admin_toggle_dealer_active(
    dealer_id: str,
    payload: DealerActiveToggle,
    current: dict = Depends(require_admin),
):
    user = await db.users.find_one({"id": dealer_id})
    if not user or user.get("role") != "dealer":
        raise HTTPException(404, "Dealer not found")
    # Suspending ends every session; reactivating doesn't revive them (a fresh sign-in is needed).
    # Their own switch replaces the dealership's: switching the dealership on again leaves this choice alone (#1499).
    change = {"$set": {"active": bool(payload.active)}, "$unset": {"disabled_by_dealership": ""}}
    async with business_events.change():  # the change and its named event are recorded together, or neither is (#282)
        await db.users.update_one({"id": dealer_id}, change if payload.active else end_sessions(change))
        await business_events.emit("user.activated" if payload.active else "user.deactivated",
                                   "User allowed to sign in" if payload.active else "User stopped from signing in; sessions ended",
                                   "users", dealer_id, dealership_id=user.get("dealership_id"))
    return {"active": bool(payload.active)}


@router.post("/admin/dealers/{dealer_id}/photos")
async def admin_upload_dealer_photos(
    dealer_id: str,
    payload: DealerPhotoUpload,
    current: dict = Depends(require_admin),
):
    """Admin uploads/updates a dealer's profile picture and/or cover photo.

    Photos are base64 data-URLs (data:image/jpeg;base64,...). Pass an empty
    string ("") to clear a photo. Omitted fields are left unchanged.
    """
    user = await db.users.find_one({"id": dealer_id})
    if not user or user.get("role") != "dealer":
        raise HTTPException(404, "Dealer not found")
    # A new picture must be a whole image before anything changes (#587 review): the stored original is what the way
    # back restores and certifies, so a damaged upload never replaces a good one.
    from core import user_photos as _pictures
    for name, value in (("profile picture", payload.profile_pic), ("cover photo", payload.cover_photo)):
        if value and not await image_pool.run(_pictures._image_ok, value):
            raise HTTPException(422, f"The {name} isn't a picture that can be used. Upload a JPEG, PNG, WebP or GIF.")
    updates: dict = {}
    folder = f"fourbuy/dealers/{dealer_id}"
    if payload.profile_pic is not None:
        if not payload.profile_pic:
            updates["profile_pic"] = None
        else:
            updates["profile_pic"] = await asyncio.to_thread(store_image, 
                payload.profile_pic, folder=folder, public_id="profile_pic",
            )
    if payload.cover_photo is not None:
        if not payload.cover_photo:
            updates["cover_photo"] = None
        else:
            updates["cover_photo"] = await asyncio.to_thread(store_image, 
                payload.cover_photo, folder=folder, public_id="cover_photo",
            )
    if not updates:
        raise HTTPException(400, "Provide profile_pic and/or cover_photo")
    # Kept in the photo store, not on the user's record (#585): with their display copies, in one transaction with
    # the record losing any copy it still held.
    from core import user_photos
    await docstore.prepare(db, ["users", user_photos.COLL, "photo_blobs"])
    from core import photo_store
    async with docstore.transaction(db):
        # The dealer's row locked first (#587 review): a delete at the same moment either finishes before (then this is
        # refused, so no manifest is left without its person) or waits and takes these pictures to the trash with them.
        if not await db.users.find_locked({"id": dealer_id, "role": "dealer"}):
            raise HTTPException(404, "Dealer not found")
        await user_photos.save(dealer_id, **updates)
        # On the record too in the compatible phase of the cutover (photo_store.off_record unset, #552 review).
        await db.users.update_one({"id": dealer_id}, {"$unset": {f: "" for f in updates}} if photo_store.off_record()
                                  else {"$set": updates})
    fresh = await user_photos.with_originals(await db.users.find_one({"id": dealer_id}, _USER_VIEW))
    return {"dealer": fresh}


@router.get("/admin/dealers/{dealer_id}")
async def admin_get_dealer(dealer_id: str, current: dict = Depends(require_admin)):
    user = await db.users.find_one({"id": dealer_id}, _USER_VIEW)
    if not user or user.get("role") != "dealer":
        raise HTTPException(404, "Dealer not found")
    await business_events.viewed("viewed.user_details", "Opened a dealer's details", "users", dealer_id,
                                 dealership_id=user.get("dealership_id"))
    from core import user_photos
    return {"dealer": await user_photos.with_originals(user)}  # the photo editor shows them as uploaded (#585)


# What the Accounts person page shows of one dealer (#1086). Trimmed inside Postgres: no photos, no ID numbers.
_SUMMARY_VIEW = {"_id": 0, "id": 1, "role": 1, "email": 1, "active": 1, "created_at": 1, "archived_at": 1,
                 "dealer_info.first_name": 1, "dealer_info.last_name": 1, "dealer_info.phone": 1,
                 "dealer_info.job_title": 1, "company_info.company_name": 1, "company_info.company_address": 1,
                 "dealer_group_id": 1, "dealership_id": 1, "is_manager": 1, "is_pricing_agent": 1, "is_cover_agent": 1}


@router.get("/admin/dealers/{dealer_id}/summary")
async def admin_dealer_summary(dealer_id: str, current: dict = Depends(require_admin)):
    """One dealer for the Accounts person page (#1086): the fields of one row of GET /admin/dealers, read by id.

    Replaces reading the person's whole dealership roster (capped at 2,000, newest first) to show one person, so an
    older person in a large dealership can still be managed. Cost: one row read with a trimmed projection, one indexed
    count of their submissions, one dealership row and one photo-manifest row; no photo payload, no referrer lookup
    and no reward ledger scan."""
    user = await db.users.find_one({"id": dealer_id}, _SUMMARY_VIEW)
    if not user or user.pop("role", None) != "dealer":
        raise HTTPException(404, "Dealer not found")
    from core import user_photos
    ds_id = user.get("dealership_id")
    tallies, ds, manifest = await asyncio.gather(
        _submission_tallies("dealer_id", [dealer_id]),  # lifetime, every dealership (as the list counts it)
        db.dealerships.find_one({"id": ds_id, "deleted_at": None}, {"_id": 0, "id": 1, "name": 1, "address": 1, "active": 1})
        if ds_id else asyncio.sleep(0, None),
        db[user_photos.COLL].find_one({"id": dealer_id}, {"_id": 0, **{f: 1 for f in user_photos.FIELDS}}),
    )
    user["active"] = user.get("active", True)
    user["archived_at"] = user.get("archived_at")
    user["submission_count"] = tallies.get(dealer_id, 0)
    user["dealership"] = ds
    user["has_photos"] = any((manifest or {}).get(f) for f in user_photos.FIELDS)
    await business_events.viewed("viewed.user_details", "Opened a dealer's details", "users", dealer_id,
                                 dealership_id=ds_id)
    return {"dealer": user}


@router.delete("/admin/dealers/{dealer_id}")
async def admin_delete_dealer(dealer_id: str, current: dict = Depends(require_admin)):
    """Hard-delete a dealer.

    Only permitted when the dealer has ZERO submissions. If any submissions
    exist, the API returns 409 and instructs the caller to use the archive
    endpoint instead — this keeps the dealer's submission history. Any covers
    they still have open close, and each car's owner is told (#1499).
    """
    user = await db.users.find_one({"id": dealer_id})
    if not user:
        raise HTTPException(404, "Dealer not found")
    if user["role"] != "dealer":
        raise HTTPException(400, "Can only remove dealer accounts")
    sub_count = await db.submissions.count_documents({"dealer_id": dealer_id})
    if sub_count > 0:
        raise HTTPException(
            409,
            f"Dealer has {sub_count} submission(s). Archive them instead to keep their history.",
        )
    # Their pictures go to the trash with them (trash.move_to_trash, #585): the table exists before the transaction.
    await docstore.prepare(db, ("users", "trash", "user_media", "cover_offers", "submissions", notify_outbox.COLL))
    async with business_events.change():  # the change and its named event are recorded together, or neither is (#282)
        entry = await trash.move_to_trash(db, "users", {"id": dealer_id}, label=f"Dealer user {user.get('email')}",
                                          reason="Removed by an admin")
        await close_covers_of(dealer_id)
        await business_events.emit("user.deleted", "User moved to the trash by an admin", "users", dealer_id,
                                   dealership_id=user.get("dealership_id"), trash_id=entry and entry["id"])
    return {"status": "deleted", "trash_id": entry and entry["id"]}


@router.post("/admin/dealers/{dealer_id}/archive")
async def admin_archive_dealer(dealer_id: str, current: dict = Depends(require_admin)):
    """Soft-delete a dealer: hide from lists, block login, PRESERVE all data. Any covers they still have open close, and
    each car's owner is told, as when the account is deleted (#1499)."""
    user = await db.users.find_one({"id": dealer_id})
    if not user or user.get("role") != "dealer":
        raise HTTPException(404, "Dealer not found")
    ts = now_utc()
    sub_count = await db.submissions.count_documents({"dealer_id": dealer_id})
    await docstore.prepare(db, ("users", "cover_offers", "submissions", notify_outbox.COLL))
    async with business_events.change():  # the change and its named event are recorded together, or neither is (#282)
        await db.users.update_one(
            {"id": dealer_id},
            end_sessions({"$set": {"archived_at": ts, "active": False}}),
        )
        await close_covers_of(dealer_id)
        await business_events.emit("user.archived", f"User archived; {sub_count} submission(s) kept", "users", dealer_id,
                                   dealership_id=user.get("dealership_id"))
    return {"status": "archived", "archived_at": ts, "submissions_preserved": sub_count}


@router.post("/admin/dealers/{dealer_id}/restore")
async def admin_restore_dealer(dealer_id: str, current: dict = Depends(require_admin)):
    """Restore an archived dealer back to the active list. Covers that closed with the archive stay closed: their owners
    were told so. One an outcome had settled follows that outcome again (#1499)."""
    user = await db.users.find_one({"id": dealer_id})
    if not user or user.get("role") != "dealer":
        raise HTTPException(404, "Dealer not found")
    if not user.get("archived_at"):
        raise HTTPException(400, "Dealer is not archived")
    # Back to active, unless their whole dealership is suspended (it is then restored with the dealership).
    dship = await db.dealerships.find_one({"id": user.get("dealership_id")}, {"_id": 0, "active": 1}) or {}
    suspended = dship.get("active") is False
    async with business_events.change():  # the change and its named event are recorded together, or neither is (#282)
        await db.users.update_one(
            {"id": dealer_id},
            {"$set": {"archived_at": None, "active": not suspended, **({"disabled_by_dealership": True} if suspended else {})}},
        )
        await db.cover_offers.update_many({"agent_user_id": dealer_id, "account_removed": True}, {"$unset": {"account_removed": ""}})
        await business_events.emit("user.restored", "Archived user restored", "users", dealer_id,
                                   dealership_id=user.get("dealership_id"), active=not suspended)
    return {"status": "restored", "active": not suspended}


_MOVE_SITE = {"_id": 0, "id": 1, "name": 1, "address": 1, "company_reg_no": 1, "vat_no": 1, "active": 1, "archived_at": 1,
              "deleted_at": 1}
_MOVE_PERSON = {"_id": 0, "id": 1, "role": 1, "dealership_id": 1, "dealer_group_id": 1, "reporting_group_id": 1,
                "archived_at": 1, "deleted_at": 1, "disabled_by_dealership": 1, "is_manager": 1, "is_cover_agent": 1,
                "is_pricing_agent": 1, "sa_id_number_enc": 1, "dealer_info.id_number_enc": 1}
_MOVED_MEANWHILE = "This person's account changed meanwhile, so they were not moved. Reload and try again."
_HAS_COVERS = ("This person has given covers for their dealership, and those must stay with it, so this account can't be moved. "
               "Instead, change the email on this account, archive it, and add them as a new person at the other dealership.")


@router.post("/admin/dealers/{dealer_id}/move")
async def admin_move_dealer(dealer_id: str, payload: DealerMove, request: Request, current: dict = Depends(require_admin)):
    """Move a person to another dealership (#1612). Needs a fresh second factor. Nothing of the old dealership goes with
    them: they are signed out everywhere, Manager and Give Cover are switched off, a group or reporting link whose
    group doesn't hold the new dealership is removed, and their saved drafts go to the trash. Their valuations, stock
    and reports stay with the old dealership, which is what every read of them asks for.

    Refused when they have given a cover for any other dealership: a cover is found by its agent alone, on every cover
    screen, and is unique per agent and car, so it would follow them and could be overwritten from the new dealership.

    Locks, in the order every writer of these rows takes (tenancy.recheck_reach, and dealer_groups before them): the
    groups, both dealerships' write locks, both dealership rows, the two account rows. A dealer's write under way
    either commits first, or finds the account changed and is refused."""
    if (ask := step_up(request)) is not None:
        return ask
    await docstore.prepare(db, ("dealer_groups", "submissions", "photo_blobs", trash.TRASH))
    async with business_events.change("users", "dealerships", "cover_offers", "submission_drafts", "stock_items", "vin_report_orders"):
        seen = await db.users.find_one({"id": dealer_id}, _MOVE_PERSON) or {}
        if seen.get("role") != "dealer":
            raise HTTPException(404, "Dealer not found")
        old, new = seen.get("dealership_id") or None, payload.dealership_id
        if old != (payload.from_dealership_id or None):
            raise HTTPException(409, _MOVED_MEANWHILE)
        if old == new:
            raise HTTPException(400, "This person is already at that dealership.")
        links = {k: seen.get(k) for k in ("dealer_group_id", "reporting_group_id")}
        for group_id in sorted({g for g in links.values() if g}):
            await docstore.lock(f"dealer-group:{group_id}")
        sites = sorted({new, old} - {None})
        for site_id in sites:
            await docstore.lock("dealership-write:" + site_id)
        rows = {i: (await db.dealerships.find_locked({"id": i}, _MOVE_SITE) or [None])[0] for i in sites}
        for user_id in sorted([current["id"], dealer_id]):
            await db.users.find_locked({"id": user_id}, {"_id": 0, "id": 1})
        await recheck_admin(current)
        person = await db.users.find_one({"id": dealer_id}, _MOVE_PERSON) or {}
        if person.get("role") != "dealer" or (person.get("dealership_id") or None) != old or any(person.get(k) != v for k, v in links.items()):
            raise HTTPException(409, _MOVED_MEANWHILE)
        if person.get("archived_at") or person.get("deleted_at"):
            raise HTTPException(409, "This person is archived. Restore them first, then move them.")
        site = rows[new]
        if not live(site):
            raise HTTPException(409, "That dealership is switched off, archived or gone. Choose another.")
        if await db.cover_offers.find_one({"agent_user_id": dealer_id, "agent_dealership_id": {"$ne": new}}, {"_id": 0, "id": 1}):
            raise HTTPException(409, _HAS_COVERS)
        try:  # the ID number is sealed to the person at their dealership (#363): opened there, sealed for the new one
            resealed = field_crypto.rebind("users", person, {"id": dealer_id, "dealership_id": new})
        except Unreadable:
            logger.error("dealers: a stored identity value failed verification; user %s was not moved", dealer_id)
            raise HTTPException(409, "This person's stored ID number can't be read, so they were not moved. Ask TradeApp's "
                                     "engineers to check the record.") from None
        gone = {}
        for link, group_id in links.items():
            group = await db.dealer_groups.find_one({"id": group_id, "deleted_at": None, "archived_at": None},
                                                    {"_id": 0, "dealership_ids": 1}) if group_id else None
            if group_id and new not in ((group or {}).get("dealership_ids") or []):
                gone[link] = ""
        if "reporting_group_id" in gone:
            gone.update(reporting_mode="", managed_dealership_ids="", managed_provinces="")
        suspended_with_site = person.get("disabled_by_dealership") is True
        await db.users.update_one({"id": dealer_id}, end_sessions({
            "$set": {**resealed, "dealership_id": new, "is_manager": False, "is_cover_agent": False, "is_pricing_agent": False,
                     "company_info": {"company_name": site.get("name") or "", "company_address": site.get("address") or "",
                                      "company_reg_no": site.get("company_reg_no"), "vat_no": site.get("vat_no")},
                     **({"active": True} if suspended_with_site else {})},  # the old dealership's switch, not theirs
            "$unset": {"disabled_by_dealership": "", **gone},
            "$inc": {"scope_version": 1}}))  # a reporting change decided on an old page is refused
        if old:  # rows from before dealerships belong to whoever made them (tenancy.owns): name the dealership they were made at
            for coll, owner in (("submissions", "dealer_id"), ("stock_items", "dealer_id"), ("vin_report_orders", "user_id")):
                await db[coll].update_many({owner: dealer_id, "dealership_id": {"$in": [None, ""]}}, {"$set": {"dealership_id": old}})
            # A draft they discarded there names no dealership in the trash: now it does, for a restore (trash.restore).
            await db[trash.TRASH].update_many({"collection": "submission_drafts", "deleted_by.id": dealer_id,
                                               "dealership_id": {"$in": [None, ""]}}, {"$set": {"dealership_id": old}})
        drafts = await trash.move_to_trash(db, "submission_drafts", {"dealer_id": dealer_id}, dealership_id=old,
                                           label="Saved drafts of a person who changed dealership",
                                           reason="Moved to another dealership by an admin", drop=("loaded_location",))
        removed = sorted(k for k in links if k in gone)
        await business_events.emit("user.moved", "User moved to another dealership; signed out, permissions switched off",
                                   "users", dealer_id, dealership_id=new, from_dealership_id=old, links_removed=removed,
                                   was_manager=is_manager(person), was_cover_agent=is_cover_agent(person),
                                   drafts_trash_id=drafts and drafts["id"])
    return {"status": "moved", "dealership": {"id": new, "name": site.get("name") or ""}, "links_removed": removed,
            "drafts_trashed": (drafts or {}).get("counts", {}).get("submission_drafts", 0)}
