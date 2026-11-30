"""Start-up work: the configuration report, the admin seed and idempotent data migrations (run under a database lock)."""
from __future__ import annotations

import asyncio
import os
import uuid

from core.auth import hash_password
from core.dealerships import _ensure_dealership_for_user

from server import (  # late import: loaded after server is defined
    _read_kredo_specs, ADMIN_EMAIL, ADMIN_PASSWORD, db, KREDO_SPECS_PATH, logger, now_utc,
)


def _report_configuration() -> None:
    """Say at startup which integrations are switched off for lack of settings, so a missing key shows up in the
    System Log instead of as a silent failure later (ARCH-9). The test-only Turnstile bypass is an error if set."""
    groups = {
        "Email (Resend)": ("RESEND_API_KEY", "EMAIL_FROM_ADDRESS"),
        "AI market analysis (OpenAI)": ("OPENAI_API_KEY",),
        "AI vision / OCR (Gemini)": ("GEMINI_API_KEY",),
        "Photo storage (Cloudinary)": ("CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"),
        "Kredo market values and reports": ("KREDO_API_KEY",),
        "Anti-bot check on public forms (Turnstile)": ("TURNSTILE_SECRET",),
        "Android push (FCM)": ("FCM_SERVICE_ACCOUNT_FILE",),
        "iOS push (APNs)": ("APNS_KEY_FILE", "APNS_KEY_ID", "APNS_TEAM_ID"),
    }
    for name, keys in groups.items():
        missing = [k for k in keys if not os.environ.get(k) and not (k == "GEMINI_API_KEY" and os.environ.get("GOOGLE_API_KEY"))]
        if missing:
            logger.warning("%s is switched off: %s not set", name, ", ".join(missing))
    if os.environ.get("TURNSTILE_TEST_BYPASS_TOKEN"):
        logger.error("TURNSTILE_TEST_BYPASS_TOKEN is set: public forms accept a bypass token. Unset it outside tests.")


async def _merge_legacy_password_hash() -> None:
    """One password field (ARCH-6). Nothing reads the legacy `password_hashed` copy, so an account that only had
    it could not sign in: move it to `password_hash`, then remove the duplicate hash everywhere."""
    async for u in db.users.find({"password_hashed": {"$exists": True}}, {"_id": 0, "id": 1, "password_hash": 1, "password_hashed": 1}):
        fix: dict = {"$unset": {"password_hashed": ""}}
        if not u.get("password_hash") and u.get("password_hashed"):
            fix["$set"] = {"password_hash": u["password_hashed"]}
        await db.users.update_one({"id": u["id"]}, fix)


async def _seed_and_migrate():
    # Seed admin
    existing_admin = await db.users.find_one({"email": ADMIN_EMAIL.lower()})
    if not existing_admin:
        admin_doc = {
            "id": str(uuid.uuid4()),
            "email": ADMIN_EMAIL.lower(),
            "password_hash": await asyncio.to_thread(hash_password, ADMIN_PASSWORD),
            "role": "admin",
            "dealer_info": {"first_name": "TradeAPP", "last_name": "Admin", "phone": ""},
            "company_info": {"company_name": "TradeAPP", "company_address": ""},
            "created_at": now_utc(),
        }
        await db.users.insert_one(admin_doc)
        logger.info(f"Seeded admin: {ADMIN_EMAIL}")

    await _merge_legacy_password_hash()

    # -------- One-off Dealership migration (2026-07) --------
    # Every legacy dealer user gets its own single-user Dealership. New signups
    # already create their own on register. This is safe to run every startup
    # because it only touches users/subs that don't yet have `dealership_id`.
    # -------- Reward ledger indexes (2026-07) --------
    # Partial unique index guards against concurrent duplicate awards for the
    # same submission (belt-and-braces on top of the app-level idempotency
    # check inside `award_reward_point_for_submission`).
    try:
        await db.reward_ledger.create_index(
            [("sub_id", 1)],
            unique=True,
            partialFilterExpression={"type": "earn", "sub_id": {"$type": "string"}},
            name="uniq_earn_sub_id",
        )
    except Exception as e:
        logger.warning("reward_ledger index create failed (non-blocking): %s", e)
    # Referral-earn idempotency — one bonus point per submission per referrer.
    try:
        await db.reward_ledger.create_index(
            [("sub_id", 1)],
            unique=True,
            partialFilterExpression={"type": "referral_earn", "sub_id": {"$type": "string"}},
            name="uniq_referral_earn_sub_id",
        )
    except Exception as e:
        logger.warning("reward_ledger referral index create failed (non-blocking): %s", e)

    # -------- Public valuation indexes (2026-06) --------
    try:
        from routes.public_valuation import _ensure_indexes as _ensure_public_val_indexes
        await _ensure_public_val_indexes(db)
    except Exception as e:
        logger.warning("public_valuation index bootstrap failed (non-blocking): %s", e)
    # Lifetime referral codes must be unique per dealer. Sparse so
    # admins / legacy users without a code don't fight the index.
    try:
        await db.users.create_index(
            [("referral_code", 1)],
            unique=True,
            sparse=True,
            name="uniq_referral_code",
        )
    except Exception as e:
        logger.warning("users referral_code index create failed (non-blocking): %s", e)
    async for u in db.users.find({"role": "dealer", "dealership_id": {"$in": [None, ""]}}, {"_id": 0}):
        await _ensure_dealership_for_user(u)
    # Back-fill submissions that pre-date the dealership_id field.
    unmigrated = await db.submissions.count_documents({"dealership_id": {"$in": [None, ""]}})
    if unmigrated:
        logger.info("Migrating %d submissions to dealership_id …", unmigrated)
        async for s in db.submissions.find({"dealership_id": {"$in": [None, ""]}}, {"_id": 0, "id": 1, "dealer_id": 1}):
            dealer = await db.users.find_one({"id": s.get("dealer_id")}, {"_id": 0, "dealership_id": 1, "dealer_info": 1})
            if not dealer:
                # Orphaned submission — skip, admin can clean up manually
                continue
            fn = (dealer.get("dealer_info") or {}).get("first_name") or ""
            ln = (dealer.get("dealer_info") or {}).get("last_name") or ""
            jt = (dealer.get("dealer_info") or {}).get("job_title") or ""
            await db.submissions.update_one(
                {"id": s["id"]},
                {"$set": {
                    "dealership_id": dealer.get("dealership_id"),
                    "submitted_by_user_id": s.get("dealer_id"),
                    "submitted_by_name": (fn + " " + ln).strip() or None,
                    "submitted_by_job_title": jt or None,
                }},
            )

    # Seed the flat vehicle_specs collection. Prefer the Kredo flatfile
    # (`vehicle_specs_kredo.json`) when present — it's the real vehicle
    # dictionary. Fall back to the small mock seed otherwise.
    #
    # We tag every inserted row with `spec_source` so we can safely
    # replace the mock seed with the Kredo dataset at startup without
    # touching production dealer submissions.

    kredo_specs_path = KREDO_SPECS_PATH

    # -------------------------------------------------------------
    # Vehicle-spec startup strategy (Aug 2026).
    #
    # `vehicle_specs` is a reference-data collection (~22k rows from a
    # Kredo flat-file). To honour the "no destructive startup"
    # rule the collection is now handled as follows:
    #
    #   • Empty collection      → insert every row from the flat-file
    #                             (first-boot bootstrap; nothing to
    #                             destroy).
    #   • Non-empty collection  → NO-OP. We NEVER call `delete_many`
    #                             on startup. If the operator later
    #                             wants to refresh from a new flat-file
    #                             they run the admin endpoint
    #                             `POST /api/admin/vehicle-specs/reseed`
    #                             (documented in ADMIN_API.md).
    #
    # This means redeploys are always idempotent — the flat-file is
    # only touched when the collection is genuinely empty.
    # -------------------------------------------------------------

    async def _bootstrap_from_kredo() -> None:
        """First-boot bootstrap only — assumes an EMPTY collection."""
        rows = _read_kredo_specs()
        for r in rows:
            r["id"] = str(uuid.uuid4())
            r["spec_source"] = "kredo"
        # Batched insert — 22k rows in one call is fine, but chunk to keep
        # the wire payload sensible.
        BATCH = 2000
        for i in range(0, len(rows), BATCH):
            await db.vehicle_specs.insert_many(rows[i:i + BATCH])
        logger.info(f"Bootstrap-seeded {len(rows)} vehicle_specs rows from Kredo flatfile")

    try:
        total = await db.vehicle_specs.count_documents({})
        if kredo_specs_path.exists():
            if total == 0:
                # Empty collection → safe bootstrap. No delete required.
                await _bootstrap_from_kredo()
            else:
                logger.info(
                    "vehicle_specs already populated (%s rows) — skipping startup seed. "
                    "Use POST /api/admin/vehicle-specs/reseed to refresh from the flatfile.",
                    total,
                )
        elif total == 0:
            from vehicle_specs_seed import expand_specs
            rows = expand_specs()
            if rows:
                for r in rows:
                    r["id"] = str(uuid.uuid4())
                    r["spec_source"] = "mock"
                await db.vehicle_specs.insert_many(rows)
                logger.info(f"Seeded {len(rows)} mock vehicle spec rows")
    except Exception as e:
        logger.warning(f"vehicle_specs seed failed: {e}")
