"""Start-up work: the configuration report, the admin seed and idempotent data migrations (run under a database lock)."""
from __future__ import annotations

import docstore
from docstore.runtime import TX_COLLECTIONS

import asyncio
import os
import uuid

from core.auth import hash_password
from core.dealerships import IdentityUnreadable, _ensure_dealership_for_user

from core.config import ADMIN_EMAIL, ADMIN_PASSWORD, IS_PRODUCTION, KREDO_SPECS_PATH, logger
from core.db import db
from core.util import _read_kredo_specs, now_utc
from core import weekly_summary  # imported with the app, so it shares the app's db (and tests can repoint it)


def _report_configuration() -> None:
    """Say at startup which integrations are switched off for lack of settings, so a missing key shows up in the
    System Log instead of as a silent failure later (ARCH-9). The test-only Turnstile bypass is an error if set."""
    from core.config import APP_ECONOMY_MODE
    if APP_ECONOMY_MODE:
        logger.warning("DEVELOPMENT ECONOMY MODE ENABLED: primary background probes disabled. Disable "
                       "APP_ECONOMY_MODE before commercial launch.")
    from core.config import IS_PRODUCTION
    if IS_PRODUCTION and not (os.environ.get("APP_BASE_URL") or "").strip():
        logger.error("APP_BASE_URL is not set: password-reset e-mails will not be sent (the link is never built "
                     "from the request in production).")
    groups = {
        "AI market analysis (OpenAI)": ("OPENAI_API_KEY",),
        "AI vision / OCR (Gemini)": ("GEMINI_API_KEY",),
        "Kredo market values and reports": ("KREDO_API_KEY",),
        "Factory options reports (OutVIN)": ("OUTVIN_USERNAME", "OUTVIN_PASSWORD"),
        "Anti-bot check on public forms (Turnstile)": ("TURNSTILE_SECRET",),
        "Android push (FCM)": ("FCM_SERVICE_ACCOUNT_FILE",),
        "iOS push (APNs)": ("APNS_KEY_FILE", "APNS_KEY_ID", "APNS_TEAM_ID"),
        "Web push to browsers (VAPID)": ("WEB_PUSH_VAPID_PRIVATE_KEY", "WEB_PUSH_CONTACT"),
    }
    for name, keys in groups.items():
        missing = [k for k in keys if not os.environ.get(k) and not (k == "GEMINI_API_KEY" and os.environ.get("GOOGLE_API_KEY"))]
        if missing:
            logger.warning("%s is switched off: %s not set", name, ", ".join(missing))
    from core import storage
    if why := storage.configuration_problem():
        logger.error("File storage: %s (#148)", why)
    else:
        logger.info("File storage: %s (#148)", "private R2 bucket" if storage.MEDIA_STORE == "r2" else "Postgres")
    if os.environ.get("TURNSTILE_TEST_BYPASS_TOKEN"):
        logger.error("TURNSTILE_TEST_BYPASS_TOKEN is set: public forms accept a bypass token. Unset it outside tests.")


CATALOGUE_MARKER = {"_id": "vehicle_specs"}
OBSERVED = {"observed_rows": "", "observed_digest": "", "unverified_reason": "", "checked_at": ""}


def _trusted(m: dict) -> bool:
    """A marker that records a complete load: verified, or from before the flag existed with its digest."""
    return m.get("verified", bool(m.get("digest"))) is True


def _picking_blocked(m: dict) -> bool:
    """Whether catalogue-picked writes are refused. Production fails closed on anything but a trusted marker
    (#37 RR-26); elsewhere only an explicit verified=false blocks, so the development mock catalogue works."""
    return (not _trusted(m)) if IS_PRODUCTION else m.get("verified") is False


async def catalogue_status() -> dict:
    """Whether the loaded vehicle catalogue is the one last loaded completely, from the database marker, so every
    server answers the same, including after another server's reload. Read by the readiness check (HA-03). Uses the
    same rule as the write gate, so it shows exactly when catalogue-picked writes are blocked (#37 RR-32)."""
    m = await db.catalogue_versions.find_one(CATALOGUE_MARKER, {"_id": 0}) or {}
    trusted = _trusted(m)
    return {"verified": trusted, "picking_blocked": _picking_blocked(m), "rows": m.get("rows"), "source": m.get("source"),
            "reason": None if trusted else (m.get("unverified_reason")
                                            or ("no catalogue has been loaded completely" if not m
                                                else "the version marker records no complete load"))}


async def require_verified_catalogue(feature: str) -> None:
    """Gate a write that takes data from the catalogue (#37 RR-20): refused while the catalogue is flagged
    unverified, so wrong or missing catalogue data can't be stored. Reads the shared marker each time, so a reload
    on any server lifts it everywhere at once. In production it fails closed (#37 RR-26): only a marker recording a
    complete load (verified, or from before the flag existed with its digest) allows it, so a missing or unknown
    marker gates too. Elsewhere only an explicit verified=false gates, so the development mock catalogue works."""
    m = await db.catalogue_versions.find_one(CATALOGUE_MARKER, {"_id": 0, "verified": 1, "digest": 1}) or {}
    if _picking_blocked(m):
        from fastapi import HTTPException
        raise HTTPException(503, f"{feature} is unavailable while the vehicle catalogue is being verified. Use manual "
                                 "entry instead, or try again later.")


async def verify_catalogue() -> None:
    """Check the loaded Kredo catalogue against its version marker (row count and content digest), at start-up.

    The marker's rows, digest and source always describe the last complete, trusted load; a check never replaces
    them. What a failed check saw is stored beside them (observed_*), with verified=false (#37 RR-14).
    - Matches the trusted digest: verified.
    - Differs, but the bundled file is what the marker recorded: reloaded from it, atomically (a repair).
    - No marker (loaded before markers existed, e.g. imported from Emergent): adopted when it equals the bundled
      file. Otherwise it may be a newer catalogue uploaded there, so it is never replaced automatically; it is
      flagged unverified and reported as an error at every start until an admin reloads it.
    A normal start reads no rows: every trusted load also records db_checksum (count + checksum computed inside
    Postgres, tied to the digest), and while it still matches, the catalogue is the trusted one. Only when it doesn't
    (first start after it was added, or a real change) are the rows read and digested as above.

    One REPEATABLE READ transaction under the reload lock (#543 review): the marker, the rows, their digest and the
    checksum recorded all come from one snapshot, so a recorded checksum describes exactly the rows validated, and a
    row changed meanwhile is caught by the next start. A reload waits for the check, and the check waits for a reload
    and then starts afresh (docstore.transaction(lock=...)). Should anything still commit after the snapshot (a
    reload in the instant between the snapshot and the lock, or a direct write), the check's writes fail to serialize
    (compare-and-set) and it runs again; a check that writes nothing has only read one consistent, trusted state."""
    import asyncpg
    from pymongo.errors import DuplicateKeyError
    for attempt in range(3):
        try:
            # Transaction-scoped lock, its first statement: a busy lock is waited for and the transaction started
            # afresh, so the snapshot includes a reload that held it (safe behind a transaction-mode pooler).
            async with docstore.transaction(db, isolation="repeatable_read", lock=CATALOGUE_LOCK):
                return await _verify_catalogue_snapshot()
        except (asyncpg.exceptions.SerializationError, asyncpg.exceptions.DeadlockDetectedError, DuplicateKeyError):
            if attempt == 2:
                raise
            logger.info("Vehicle catalogue changed during its start-up check; checking again")


CATALOGUE_LOCK = "vehicle-specs-reload"  # the lock every catalogue reload holds (routes.vehicles._replace_kredo_specs)


async def _verify_catalogue_snapshot() -> None:
    """verify_catalogue's decision and writes, inside its transaction."""
    from routes.vehicles import KREDO, _replace_kredo_specs, catalogue_checksum, catalogue_digest
    marker = await db.catalogue_versions.find_one(CATALOGUE_MARKER)
    if (marker and marker.get("digest") and marker.get("db_checksum")
            and marker["db_checksum"] == await catalogue_checksum(marker["digest"])):
        if marker.get("verified") is False:  # back to the trusted catalogue (e.g. repaired by hand)
            await db.catalogue_versions.update_one(CATALOGUE_MARKER, {"$set": {"verified": True}, "$unset": OBSERVED})
        return
    loaded = await db.vehicle_specs.find(KREDO, {"_id": 0}).to_list(None)
    digest = catalogue_digest(loaded)
    if marker and marker.get("digest") == digest and marker.get("rows") == len(loaded):
        # Verified the slow way: record db_checksum (same snapshot as the rows) so the next start is cheap.
        await db.catalogue_versions.update_one(CATALOGUE_MARKER, {"$set": {
            "verified": True, "db_checksum": await catalogue_checksum(digest)}, "$unset": OBSERVED})
        return
    bundled = []
    if KREDO_SPECS_PATH.exists():
        bundled = _read_kredo_specs()
        for r in bundled:
            r["spec_source"] = "kredo"
    bundled_digest = catalogue_digest(bundled) if bundled else None
    if marker is None and digest == bundled_digest:
        await db.catalogue_versions.update_one(CATALOGUE_MARKER, {"$set": {
            "rows": len(loaded), "digest": digest, "db_checksum": await catalogue_checksum(digest),
            "source": "bundled file (adopted at start-up)", "verified": True, "loaded_at": now_utc()}}, upsert=True)
        return
    if marker and marker.get("digest") == bundled_digest:
        _, inserted, _ = await _replace_kredo_specs(bundled)
        logger.warning("Vehicle catalogue did not match its version marker (%s rows loaded, %s recorded); reloaded "
                       "%s rows from the bundled file.", len(loaded), marker.get("rows"), inserted)
        return
    reason = ("no version marker and it differs from the bundled file" if marker is None
              else "it does not match its version marker and the bundled file is a different catalogue")
    await db.catalogue_versions.update_one(CATALOGUE_MARKER, {"$set": {
        "verified": False, "observed_rows": len(loaded), "observed_digest": digest, "unverified_reason": reason,
        "checked_at": now_utc()}}, upsert=True)
    logger.error("Vehicle catalogue is unverified (%s rows; %s). Reload it with POST /api/admin/vehicle-specs/reseed "
                 "or upload the correct file.", len(loaded), reason)


async def _merge_legacy_password_hash() -> None:
    """One password field (ARCH-6). Nothing reads the legacy `password_hashed` copy, so an account that only had
    it could not sign in: move it to `password_hash`, then remove the duplicate hash everywhere."""
    async for u in db.users.find({"password_hashed": {"$exists": True}}, {"_id": 0, "id": 1, "password_hash": 1, "password_hashed": 1}):
        fix: dict = {"$unset": {"password_hashed": ""}}
        if not u.get("password_hash") and u.get("password_hashed"):
            fix["$set"] = {"password_hash": u["password_hashed"]}
        await db.users.update_one({"id": u["id"]}, fix)


async def _first_security_operator() -> None:
    """Only another admin can grant the security operator permission, and the app seeds a single admin, so a new
    server would have no way to get its first operator. Grant it to the seeded admin, once: only while no admin has
    ever had the permission set (granted or removed). After that, removing the last operator stays removed."""
    if await db.users.find_one({"role": "admin", "security_operator": {"$exists": True}}, {"_id": 0, "id": 1}):
        return
    admin = await db.users.find_one({"email": ADMIN_EMAIL.lower(), "role": "admin"}, {"_id": 0, "id": 1})
    if not admin:
        return
    await db.users.update_one({"id": admin["id"]}, {"$set": {
        "security_operator": True, "security_operator_by": "bootstrap", "security_operator_at": now_utc()}})
    import governance
    await governance.record("security.operator_granted", "Security operator granted to the seeded admin (first operator)",
                            entity_type="users", entity_id=admin["id"], db=db,
                            details={"reason": "No admin had the permission; only another admin can grant it."})
    logger.warning("Security operator granted to the seeded admin: this server had none (first operator).")


_BACKGROUND: set = set()  # strong references, so a running start-up task isn't garbage-collected


def _start_report_seal() -> None:
    """Ownership reports stored before #466 are sealed in the background (services/cartrust_store: bounded batches
    from a checkpoint; resumes on the next start). Start-up doesn't wait for it."""
    from core.config import APP_ENV
    from services.cartrust_store import seal_stored_reports
    if APP_ENV == "test":  # tests run the bounded step (migrate_step) themselves; no runner in the background
        return

    task = asyncio.create_task(seal_stored_reports(db), name="cartrust-seal")
    _BACKGROUND.add(task)
    task.add_done_callback(_BACKGROUND.discard)


def _start_photo_move() -> None:
    """Photos still on submission records move to core/photo_store, with display copies and any missing list thumbnail
    (#160), in the background. Idempotent; resumes on the next start."""
    from core.config import APP_ENV
    from core import photo_store
    if APP_ENV == "test":  # tests run photo_store.move_existing themselves
        return
    if not photo_store.flag_set():  # the compatible phase of the cutover (#552 review): photos stay on records
        logger.info("Photo move paused: PHOTOS_OFF_RECORD is not set (compatible phase, #546)")
        return

    async def run():
        try:
            if not await photo_store.cutover_confirmed():  # drained, backed up, rehearsed: scripts/photos_cutover.py
                logger.warning("Photo move waiting: PHOTOS_OFF_RECORD is set but the cutover isn't confirmed (#552)")
                return
            from core import user_photos
            await user_photos.move_existing()  # people's pictures first (#585); the car move then sweeps
            await photo_store.move_existing()
            await photo_store.refresh_list_photos()  # #1275: once, cars whose list photo was made from Front
        except Exception:
            logger.exception("Photo move stopped; it resumes on the next start (#546)")
    task = asyncio.create_task(run(), name="photo-move")
    _BACKGROUND.add(task)
    task.add_done_callback(_BACKGROUND.discard)


async def _start_submit_keys() -> None:
    """Once per database (#1499): cars kept under the key as their form sent it are kept under their draft's. Again ten
    minutes later, for a car the server before this one still took while it was being replaced. Until both are through,
    a car is also looked for under its form's key (`submission_builder.kept_as_sent`), and none is saved before the server
    this one replaces has stopped (`outgoing_left`). In the background; a server stopped before that starts over."""
    from core.config import APP_ENV
    if APP_ENV == "test":  # tests call keep_by_draft themselves
        return
    from services import submission_builder
    if not await submission_builder.older_keys_left():
        return
    if await db.submissions.find_one({}, {"_id": 0, "id": 1}):  # a new database had no server before this one
        submission_builder.outgoing_s = submission_builder.OUTGOING_S  # before this server is ready for requests

    async def run():
        import governance
        try:
            with governance.system_actor("submit-keys"):
                first = await submission_builder.keep_by_draft()
                await asyncio.sleep(600)
                last = await submission_builder.keep_by_draft()
                await db.migrations.insert_one({"id": submission_builder.BY_DRAFT, "at": now_utc(),
                                                "cars": first["cars"] + last["cars"], "twice": last["twice"]})
        except Exception:
            logger.exception("Submit keys: stopped; it starts over on the next start (#1499)")
    task = asyncio.create_task(run(), name="submit-keys")
    _BACKGROUND.add(task)
    task.add_done_callback(_BACKGROUND.discard)


def _start_r2_sweep() -> None:
    """Stored PDFs in R2 that no row names (pruned versions, cars purged from the trash) are deleted, in the
    background, when R2 is configured (#148). Photos are swept by the photo move above."""
    from core.config import APP_ENV
    from core import storage, stored_documents
    if APP_ENV == "test" or storage.documents() is None:  # tests call sweep_r2 themselves
        return

    async def run():
        try:
            await stored_documents.sweep_r2()
        except Exception:
            logger.exception("Stored PDF sweep in R2 stopped; it runs again on the next start (#148)")
    task = asyncio.create_task(run(), name="r2-sweep")
    _BACKGROUND.add(task)
    task.add_done_callback(_BACKGROUND.discard)


async def _seed_and_migrate():
    await docstore.prepare(db, TX_COLLECTIONS)
    await db.recon_research.create_index("purge_at", expireAfterSeconds=0)
    # Once per database: billing was removed (owner, 3 Dec 2026; it returns on a third-party platform), so its
    # records are deleted.
    from core.billing_removal import remove_billing_data
    await remove_billing_data(db)
    from routes.account import carry_over_cover_outcome
    await carry_over_cover_outcome()  # #1282: the old cover-outcome email choice moves to its two new switches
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
    from routes import cartrust_reports
    cartrust_reports.start_ownership_rederive(_BACKGROUND)  # #467: stored ownership reports derived again, in the background
    from core.auth import load_mfa_test_since
    await load_mfa_test_since()  # MFA_TEST_OFF: sessions it allows count from when it was last turned on
    await _first_security_operator()
    from core import field_crypto
    await field_crypto.migrate(db)  # SEC-03: seals ID and bank account numbers still stored plain
    _start_report_seal()  # #466: ownership reports stored before sealing: sealed, links removed, in the background
    import governance
    await governance.scrub_history(db)  # SEC-03: and redacts them from older audit entries
    from core import photo_store
    await photo_store.load_cutover()  # #552: writes go off-record only once the cutover is recorded
    from services import cartrust_files
    await cartrust_files.load_cutover()  # #588: and supplier PDFs, once it is recorded by a build whose sweep knows them
    _start_photo_move()  # #546: photos off the records, display copies, missing thumbnails; in the background
    _start_r2_sweep()  # #148: stored PDFs in R2 that no row names any more deleted; in the background
    await _start_submit_keys()  # #1499: cars kept under the key as their form sent it, once; in the background
    weekly_summary.start(_BACKGROUND)  # #211: Monday's weekly trading summary, for those who switched it on
    from routes import scan_links
    scan_links.start(_BACKGROUND)  # #238: expired scan links (and their discs) deleted every few minutes
    from routes import scan_events
    scan_events.start(_BACKGROUND)  # #261: scan events past their keeping time deleted hourly
    from core import make_popularity
    make_popularity.start(db, _BACKGROUND)
    from core import deals
    deals.start(_BACKGROUND)  # #1499: cars whose time is over and that have no outcome are closed, daily
    from notifications import deliveries as notification_deliveries
    notification_deliveries.start(_BACKGROUND)  # #866: the delivery log past its 180 days, daily

    # -------- One-off Dealership migration (2026-07) --------
    # Every legacy dealer user gets its own single-user Dealership. New signups
    # already create their own on register. This is safe to run every startup
    # because it only touches users/subs that don't yet have `dealership_id`.
    # Reward and referral-code uniqueness: see unique_indexes.py (required at start-up).

    # -------- Public valuation indexes (2026-06) --------
    try:
        from routes.public_valuation import _ensure_indexes as _ensure_public_val_indexes
        await _ensure_public_val_indexes(db)
    except Exception as e:
        logger.warning("public_valuation index bootstrap failed (non-blocking): %s", e)
    async for u in db.users.find({"role": "dealer", "dealership_id": {"$in": [None, ""]}}, {"_id": 0}):
        try:
            await _ensure_dealership_for_user(u)
        except IdentityUnreadable:  # silent-ok: logged inside; the user stays unlinked until staff repair the record
            continue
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
        from routes.vehicles import catalogue_checksum, catalogue_digest
        rows = _read_kredo_specs()
        for r in rows:
            r["id"] = str(uuid.uuid4())
            r["spec_source"] = "kredo"
        # One transaction with its version marker: a crash part-way leaves the collection empty (so the next
        # start seeds it again), never half-loaded (R32-11).
        async with docstore.transaction(db):
            for i in range(0, len(rows), 2000):
                await db.vehicle_specs.insert_many(rows[i:i + 2000])
            digest = catalogue_digest(rows)
            await db.catalogue_versions.update_one(
                {"_id": "vehicle_specs"},
                {"$set": {"rows": len(rows), "digest": digest, "db_checksum": await catalogue_checksum(digest),
                          "source": "bundled file", "verified": True, "loaded_at": now_utc()}, "$unset": OBSERVED},
                upsert=True,
            )
        logger.info(f"Bootstrap-seeded {len(rows)} vehicle_specs rows from Kredo flatfile")

    try:
        total = await db.vehicle_specs.count_documents({})
        if kredo_specs_path.exists():
            if total == 0:
                # Empty collection → safe bootstrap. No delete required.
                await _bootstrap_from_kredo()
            else:
                await verify_catalogue()
        elif total == 0:
            from vehicle_specs_seed import expand_specs
            rows = expand_specs()
            if rows:
                for r in rows:
                    r["id"] = str(uuid.uuid4())
                    r["spec_source"] = "mock"
                await db.vehicle_specs.insert_many(rows)
                logger.info(f"Seeded {len(rows)} mock vehicle spec rows")
    except Exception:  # the marker still says what was last loaded completely; catalogue_status() reports it
        logger.exception("Vehicle catalogue seed or check failed at start-up")
