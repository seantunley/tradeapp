"""Passkeys (WebAuthn, via py_webauthn): register passkeys on a signed-in account and sign in with one alone
(discoverable credentials, so no e-mail is typed). Options go to the browser as JSON; each challenge stays on the
server (core.mfa) and is used once. User verification (PIN, fingerprint, face) is required both times, and the
signature counter must move forward when the authenticator keeps one."""
from __future__ import annotations

import asyncio
import json
import logging
import uuid
from datetime import datetime, timezone

import docstore
import governance
from fastapi import HTTPException
from pymongo.errors import DuplicateKeyError
from webauthn import (generate_authentication_options, generate_registration_options, options_to_json,
                      verify_authentication_response, verify_registration_response)
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url
from webauthn.helpers.exceptions import WebAuthnException
from webauthn.helpers.structs import (AuthenticatorSelectionCriteria, PublicKeyCredentialDescriptor,
                                      ResidentKeyRequirement, UserVerificationRequirement)

from core import config, mfa, scale_store
from core.auth import WITHOUT_PHOTOS, session_key
from core.db import db

logger = logging.getLogger("passkeys")

RP_NAME = "TradeApp"
TTL = 180  # seconds to finish the browser prompt
TIMEOUT_MS = 120_000
MAX_PER_USER = 20
REQUIRED = UserVerificationRequirement.REQUIRED


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


async def registration_options(user: dict, sid: str) -> dict:
    """Options for a new passkey; only the session `sid` (one that confirmed it's them recently) can finish it."""
    mine = await db.passkeys.find({"user_id": user["id"]}, {"_id": 0, "credential_id": 1}).to_list(MAX_PER_USER + 1)
    if len(mine) >= MAX_PER_USER:
        raise HTTPException(400, f"You can have up to {MAX_PER_USER} passkeys. Remove one first.")
    info = user.get("dealer_info") or {}
    opts = generate_registration_options(
        rp_id=config.WEBAUTHN_RP_ID, rp_name=RP_NAME, user_id=user["id"].encode(), user_name=user["email"],
        user_display_name=f"{info.get('first_name', '')} {info.get('last_name', '')}".strip() or user["email"],
        timeout=TIMEOUT_MS,
        authenticator_selection=AuthenticatorSelectionCriteria(resident_key=ResidentKeyRequirement.REQUIRED,
                                                               user_verification=REQUIRED),
        exclude_credentials=[PublicKeyCredentialDescriptor(id=base64url_to_bytes(p["credential_id"])) for p in mine])
    token = await mfa.new_challenge("passkey_register", TTL, user_id=user["id"], owner=sid,
                                    challenge=bytes_to_base64url(opts.challenge))
    return {"challenge_id": token, "options": json.loads(options_to_json(opts))}


async def register(user: dict, claims: dict, challenge_id: str, credential: dict, name: str) -> dict:
    """Adds the passkey, with its audit entry, holding the user's row (mfa.hold): the session that started it
    (`claims`) must still be live, so a sign-out, reset, suspension or promotion racing it wins."""
    ch = await mfa.take_challenge(challenge_id, "passkey_register")
    if not ch or ch.get("user_id") != user["id"] or ch.get("owner") != session_key(claims):
        raise HTTPException(400, "This passkey request has expired. Try again.")
    try:
        v = verify_registration_response(
            credential=credential, expected_challenge=base64url_to_bytes(ch["challenge"]),
            expected_rp_id=config.WEBAUTHN_RP_ID, expected_origin=config.WEBAUTHN_ORIGINS,
            require_user_verification=True)
    except (WebAuthnException, ValueError, KeyError, TypeError) as e:  # anything malformed is a 400, not a 500
        logger.info("Passkey registration refused (%s)", type(e).__name__)  # the library's text stays in the log (#369)
        raise HTTPException(400, "The passkey couldn't be verified. Try again.")
    doc = {"id": str(uuid.uuid4()), "user_id": user["id"], "credential_id": bytes_to_base64url(v.credential_id),
           "public_key": bytes_to_base64url(v.credential_public_key), "sign_count": v.sign_count,
           "name": (name or "").strip()[:60] or "Passkey", "backed_up": v.credential_backed_up,
           "transports": [t for t in (credential.get("response") or {}).get("transports") or [] if isinstance(t, str)][:6],
           "created_at": _now(), "last_used_at": None}
    await docstore.prepare(db, mfa.COLLECTIONS)
    try:  # the unique index on credential_id is created once (mfa._ready, run by registration_options)
        async with docstore.transaction(db):
            await mfa.hold(user["id"], claims)
            await db.passkeys.insert_one(doc)
            await governance.record("auth.passkey_added", f"Passkey added: {doc['name']}", entity_type="users",
                                    entity_id=user["id"], details={"passkey_id": doc["id"]})
    except DuplicateKeyError:
        raise HTTPException(409, "This passkey is already registered.")
    return public(doc)


def public(p: dict) -> dict:
    return {k: p.get(k) for k in ("id", "name", "created_at", "last_used_at", "backed_up")}


async def authentication_options(*, join_transaction: bool = False) -> dict:
    opts = generate_authentication_options(rp_id=config.WEBAUTHN_RP_ID, timeout=TIMEOUT_MS, user_verification=REQUIRED)
    token = await mfa.new_challenge("passkey_signin", TTL, join_transaction=join_transaction,
                                    challenge=bytes_to_base64url(opts.challenge))
    return {"challenge_id": token, "options": json.loads(options_to_json(opts))}


async def _spent(digest: str, *, mark: bool = False) -> bool:
    """Deny-only hint. Redis holds neither the bearer nor a WebAuthn challenge or identity.
    Never rely on a cache miss, a timeout or a restored snapshot to allow a sign-in.
    """
    try:
        async with asyncio.timeout(0.025):
            key = scale_store.key("passkey:spent:" + digest)
            client = scale_store.redis_client()
            if mark:
                return bool(await client.set(key, "1", ex=TTL))
            return bool(await client.exists(key))
    except Exception:
        return False  # silent-ok: the one-shot database delete remains mandatory


async def _take_signin(challenge_id: str, shared: bool):
    """Consume exactly one anonymous sign-in challenge. Never touch enrolment or MFA tickets."""
    live = mfa._live(challenge_id, "passkey_signin")
    # Overlap the denial probe with connection checkout and BEGIN. Never spawn a
    # task in a transaction or remember an uncommitted delete in shared state.
    probe = asyncio.create_task(_spent(live["id"])) if shared else None
    try:
        challenges = db.auth_challenges
        async with challenges._write_scope(False) as conn:
            if probe and await probe:
                return None
            rows = await conn.fetch(f"""
                DELETE FROM {challenges._tbl}
                WHERE doc @> jsonb_build_object('id', $1::text, 'kind', 'passkey_signin')
                  AND (doc #>> '{{expires_at,$date}}')::timestamptz > $2
                RETURNING raw""", live["id"], mfa._now())
            if not rows:
                return None
            docs = [docstore._load(row["raw"]) for row in rows]
            await challenges._record(conn, "delete", [(doc, None) for doc in docs])
            if len(docs) != 1 or not docstore._match(docs[0], mfa._live(challenge_id, "passkey_signin")):
                return None
            return docs[0]
    finally:
        if probe and not probe.done():
            probe.cancel()
            await asyncio.gather(probe, return_exceptions=True)


async def _credential_owner(credential_id: str):
    """Read a credential and its owner together. The client-supplied handle never selects the user."""
    if not credential_id or "\x00" in credential_id:
        return None, None
    async with docstore.read_connection(db, ("passkeys", "users")) as reader:
        args = [credential_id]
        account = docstore._read_col(WITHOUT_PHOTOS, {"id": True}, None, args, db.users._flags_tbl)
        row = await reader.fetchrow(f"""
            SELECT p.raw AS credential, u.raw AS account
            FROM (SELECT raw, doc->'user_id' AS owner FROM {db.passkeys._tbl}
                  WHERE doc @> jsonb_build_object('credential_id', $1::text)
                  ORDER BY seq + 0 LIMIT 1) p
            LEFT JOIN LATERAL (
                SELECT {account} FROM {db.users._tbl}
                WHERE jsonb_typeof(p.owner) = 'string' AND doc @> jsonb_build_object('id', p.owner)
                ORDER BY seq + 0 LIMIT 1
            ) u ON true""", *args)
    if not row:
        return None, None
    pk = docstore._load(row["credential"])
    if pk.get("credential_id") != credential_id or not isinstance(pk.get("user_id"), str):
        return None, None
    user = docstore._load(row["account"]) if row["account"] else None
    if not user or user.get("id") != pk["user_id"]:
        return pk, None
    return pk, docstore._project(user, WITHOUT_PHOTOS)


async def authenticate(challenge_id: str, credential: dict) -> tuple[dict, str]:
    """The user the passkey belongs to (read before the passkey is checked, so its session epoch and password are
    the ones the sign-in is bound to) and the passkey's id, or 400/401. Raises before any session can be issued."""
    shared = scale_store.enabled() and docstore._TX_CONN.get() is None
    ch = await _take_signin(challenge_id, shared)
    if not ch:
        raise HTTPException(400, "This passkey request has expired. Try again.")
    read = _credential_owner(str(credential.get("id") or ""))
    if shared:
        (pk, user), _ = await asyncio.gather(read, _spent(ch["id"], mark=True))
    else:
        pk, user = await read
    if not pk:
        raise HTTPException(401, "This passkey isn't registered with TradeApp. Sign in with your password.")
    resp = credential.get("response")
    handle = resp.get("userHandle") if isinstance(resp, dict) else None
    if handle and handle != bytes_to_base64url(pk["user_id"].encode()):
        raise HTTPException(401, "This passkey doesn't match its account.")
    if not user:
        raise HTTPException(401, "This passkey isn't registered with TradeApp.")
    try:
        v = verify_authentication_response(
            credential=credential, expected_challenge=base64url_to_bytes(ch["challenge"]),
            expected_rp_id=config.WEBAUTHN_RP_ID, expected_origin=config.WEBAUTHN_ORIGINS,
            credential_public_key=base64url_to_bytes(pk["public_key"]),
            credential_current_sign_count=pk.get("sign_count") or 0, require_user_verification=True)
    except (WebAuthnException, ValueError, KeyError, TypeError) as e:
        await governance.record("auth.passkey_failed", "Passkey sign-in refused", entity_type="users",
                                entity_id=pk["user_id"], details={"passkey_id": pk["id"], "reason": str(e)[:200]})
        raise HTTPException(401, "The passkey couldn't be verified.")
    # Counter moved on from exactly what was checked: a cloned key racing the real one can't both pass.
    moved = await db.passkeys.update_one({"id": pk["id"], "sign_count": pk.get("sign_count") or 0},
                                         {"$set": {"sign_count": v.new_sign_count, "last_used_at": _now()}})
    if moved.modified_count != 1:
        raise HTTPException(401, "The passkey couldn't be verified.")
    return user, pk["id"]
