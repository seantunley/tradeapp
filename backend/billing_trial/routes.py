"""The trial's two endpoints, registered only when the trial is on (install in __init__.py).

    POST /api/billing-trial/lago/webhooks   Lago's webhooks: signed (HMAC), at most MAX_BYTES, kept once per body
    GET  /api/admin/billing-trial/status    admins: the sync's state and stored counts, never a secret, not cached
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, Response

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
async def billing_trial_status(response: Response, current: dict = Depends(require_admin)):
    response.headers["Cache-Control"] = "no-store"
    since = (datetime.now(timezone.utc) - timedelta(days=RECENT_DAYS)).isoformat()
    await docstore.prepare(db, [webhooks.COLL, sync.STATE, sync.REJECTED])  # a count alone doesn't create a table
    reconcile = await db[sync.STATE].find_one({"id": "reconcile"}, {"_id": 0, "at": 1}) or {}
    return {
        "enabled": config.enabled(),
        "allowlist_size": len(config.dealerships()),
        "cursor": await sync.cursor(),
        **sync.STATUS,  # this server's last pass
        **await sync.counters(),  # stored: every server, since the trial started
        "rejected_open": await db[sync.REJECTED].count_documents({"status": "open"}),
        "last_reconciled_at": reconcile.get("at"),
        "recent_webhooks": await db[webhooks.COLL].count_documents({"received_at": {"$gte": since}}),
        "recent_webhooks_days": RECENT_DAYS,
    }
