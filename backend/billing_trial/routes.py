"""The trial's two endpoints, registered only when the trial is on (install in __init__.py).

    POST /api/billing-trial/lago/webhooks   Lago's webhooks: signed (HMAC), at most MAX_BYTES, kept once per key
    GET  /api/admin/billing-trial/status    admins: the sync's state, never a secret
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request

import docstore
from core.auth import require_admin
from core.db import db

from billing_trial import config, sync, webhooks

router = APIRouter(prefix="/api", tags=["billing-trial"])
RECENT_DAYS = 7


@router.post("/billing-trial/lago/webhooks")
async def lago_webhook(request: Request):
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > webhooks.MAX_BYTES:
        raise HTTPException(413, "Too large")
    body = b""
    async for chunk in request.stream():
        body += chunk
        if len(body) > webhooks.MAX_BYTES:
            raise HTTPException(413, "Too large")
    if not webhooks.signature_ok(body, request.headers.get("x-lago-signature", ""),
                                 request.headers.get("x-lago-signature-algorithm", "")):
        raise HTTPException(401, "Signature verification failed")
    key = request.headers.get("x-lago-unique-key", "").strip()
    if not key or len(key) > 100:
        raise HTTPException(400, "Missing X-Lago-Unique-Key")
    try:
        doc = webhooks.summary(body, key)
    except ValueError:
        raise HTTPException(400, "Invalid JSON body") from None
    stored = await webhooks.store(doc)
    return {"ok": True, "duplicate": not stored}


@router.get("/admin/billing-trial/status")
async def billing_trial_status(current: dict = Depends(require_admin)):
    since = (datetime.now(timezone.utc) - timedelta(days=RECENT_DAYS)).isoformat()
    await docstore.prepare(db, [webhooks.COLL, sync.STATE])  # a count alone doesn't create a collection's table
    return {
        "enabled": config.enabled(),
        "allowlist_size": len(config.dealerships()),
        "cursor": await sync.cursor(),
        **sync.STATUS,
        "recent_webhooks": await db[webhooks.COLL].count_documents({"received_at": {"$gte": since}}),
        "recent_webhooks_days": RECENT_DAYS,
    }
