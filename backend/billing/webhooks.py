"""Lago's webhooks: POST /api/billing/lago/webhook (#872). Registered only while billing is on.

Lago v1.57.0 signs a delivery with HMAC-SHA256 over the exact body it sends, keyed by the organisation's hmac_key,
base64-encoded, in X-Lago-Signature, with X-Lago-Signature-Algorithm "hmac" (Webhook#generate_headers and
#hmac_signature, app/models/webhook.rb:57-86; the body is `payload.to_json`, the same string it signs:
LagoHttpClient::Client#post_with_response, lib/lago_http_client/lago_http_client/client.rb:66-75). X-Lago-Unique-Key is
the delivery's id, kept on a retry. The endpoint is registered with signature_algo "hmac" (dunning.py), and the key
lives only in the host's variables (LAGO_WEBHOOK_HMAC_KEY).

Refused: no key configured, a body over MAX_BYTES, an algorithm other than hmac, a missing or wrong signature, a body
that isn't JSON. Each delivery is processed once: its row in `billing_webhook_deliveries` is keyed by the hash of the
signed body, so a retry and a replay of a captured delivery (whatever its unsigned id says) are both answered 200 and
change nothing. The work is one small transaction (the invoice row and its notices); anything slower runs in the
billing jobs loop. Lago's reply is stored by Lago, so the answer is a few bytes and never echoes the body."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pymongo.errors import DuplicateKeyError

import docstore
from core.db import db
from core.util import now_utc

from billing import config, invoices

logger = logging.getLogger(__name__)
router = APIRouter(tags=["billing"])
DELIVERIES = "billing_webhook_deliveries"
MAX_BYTES = 1024 * 1024  # an invoice with a few hundred lines is well under this
INVOICE_EVENTS = ("invoice.created", "invoice.payment_status_updated", "invoice.payment_overdue", "invoice.voided")


def _no(status: int, detail: str) -> JSONResponse:
    return JSONResponse({"detail": detail}, status_code=status, headers={"Cache-Control": "no-store"})


def signature_ok(body: bytes, signature: str, key: str) -> bool:
    if not key or not signature:
        return False
    expected = base64.b64encode(hmac.new(key.encode(), body, hashlib.sha256).digest()).decode()
    return hmac.compare_digest(expected.encode(), signature.strip().encode())


async def _body(request: Request) -> bytes | None:
    """The body, or None when it is over MAX_BYTES (read no further than that)."""
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > MAX_BYTES:
        return None
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > MAX_BYTES:
            return None
    return bytes(data)


@router.post(config.WEBHOOK_PATH, include_in_schema=False)
async def lago_webhook(request: Request):
    key = config.webhook_key()
    if not key:
        return _no(503, "Not configured.")
    body = await _body(request)
    if body is None:
        return _no(413, "Too large.")
    if request.headers.get("x-lago-signature-algorithm", "").lower() != "hmac" \
            or not signature_ok(body, request.headers.get("x-lago-signature", ""), key):
        return _no(401, "Bad signature.")
    request.state.webhook_verified = True
    try:
        payload = json.loads(body)
        kind = str(payload.get("webhook_type") or "")[:80]
    except (ValueError, AttributeError):
        return _no(400, "Not JSON.")
    digest = hashlib.sha256(body).hexdigest()
    await docstore.prepare(db, (DELIVERIES, *invoices.TABLES))
    seen = False
    async with docstore.transaction(db):  # the delivery and what it changes commit together, or neither does
        try:
            async with docstore.transaction(db):  # a savepoint: a repeat stops here
                await db[DELIVERIES].insert_one({"_id": digest, "id": digest, "type": kind, "at": now_utc(),
                                                 "unique_key": request.headers.get("x-lago-unique-key", "")[:64]})
        except DuplicateKeyError:
            seen = True
        if not seen and kind in INVOICE_EVENTS:
            await invoices.apply(kind, payload.get("invoice"))
    request.state.webhook_duplicate = seen
    return JSONResponse({"ok": True, **({"duplicate": True} if seen else {})}, headers={"Cache-Control": "no-store"})
