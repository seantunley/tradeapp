"""Every uniqueness rule the application relies on, enforced by the database, in one place.

Every collection's app-level `id` (the code finds records by `id` everywhere), emails and human references,
plus the record and points rules: one cover per agent per car, one order per report type per car, one reward
per submission. Partial on string values, so legacy documents without the field don't block an index. These are
required: start-up refuses to complete if one can't be built (see server.seed_data), because without them
duplicates become possible. Fix existing
duplicates with scripts/find_duplicates.py and scripts/fix_duplicate_references.py.
"""
import contextlib
import logging

import docstore

logger = logging.getLogger(__name__)

UNIQUE_FIELDS = [
    *((c, "id") for c in (
        "users", "dealerships", "submissions", "stock_items", "vin_report_orders", "report_orders", "reward_redemptions", "reward_ledger",
        "cover_offers", "suppliers", "partner_api_clients", "public_submissions", "notify_outbox",
        "cover_outcomes", "dealer_rating_events", "dealer_scores",
    )),
    ("users", "email"),
    ("submissions", "reference"),
    ("stock_items", "submission_id"),  # one stock item per car: a double-click can't create two (RTE-14)
    ("submissions", "idempotency_key"),  # one submission per submit attempt: a repeat can't create two (APP-4)
    ("push_tokens", "device_token"),  # one binding per device: concurrent first registrations can't duplicate (#37 RR-21)
    ("market_searches", "id"),  # one saved search per car and site (services.market_listings, #345)
    # Dealer rating (core/dealer_rating.py): a cover is taken once, a scored fact is stored once (so recording
    # it may be retried), a dealership has one score snapshot and an outcome one ruling state.
    ("cover_outcomes", "cover_offer_id"),
    ("dealer_rating_events", "event_key"),
    ("dealer_scores", "dealership_id"),
    ("dealer_rating_rulings", "outcome_id"),  # one ruling state per outcome: its current revision (#195 review)
]


_STRING = {"$type": "string"}
# (collection, keys, name, partial filter or None for sparse)
UNIQUE_RULES = [
    ("cover_offers", [("submission_id", 1), ("agent_user_id", 1)], "uniq_cover_per_agent", {"submission_id": _STRING}),
    *(("report_orders", [("submission_id", 1)], f"uniq_report_{t}", {"type": t, "submission_id": _STRING})
      for t in ("bmw_options", "mb_options", "outvin_spec", "landrover_osh", "porsche_vin", "ferrari_vin")),
    ("reward_ledger", [("sub_id", 1)], "uniq_earn_sub_id", {"type": "earn", "sub_id": _STRING}),
    ("reward_ledger", [("sub_id", 1)], "uniq_referral_earn_sub_id", {"type": "referral_earn", "sub_id": _STRING}),
    ("users", [("referral_code", 1)], "uniq_referral_code", "sparse"),
    # one voucher request per redeem attempt: a retry with the same Idempotency-Key can't create a second (#243)
    ("reward_redemptions", [("user_id", 1), ("idempotency_key", 1)], "uniq_redeem_idempotency_key", {"idempotency_key": _STRING}),
    # one stored PDF per version number per car, kind and audience (core/stored_documents, #383)
    ("stored_documents", [("submission_id", 1), ("kind", 1), ("audience", 1), ("version", 1)], "uniq_stored_doc_version",
     {"submission_id": _STRING}),
    # one record per advert in the vehicle market database, however often it is read (#345)
    ("market_listings", [("source", 1), ("listing_id", 1)], "uniq_market_listing", {"listing_id": _STRING}),
]


async def ensure_unique_indexes(db, migrate: set[str] | None = None) -> list[str]:
    """Create every required index; returns the ones that could not be built (usually existing duplicates).

    Before that, a data migration brings older rows in line with the rules. `migrate` limits them to those
    collections: the importer passes the ones it imports, so it never changes rows outside its backup (#37 RR-25).
    Index creation itself changes no rows."""
    failed = []
    if migrate is None or "push_tokens" in migrate:
        # A device can only belong to one account: duplicate bindings (possible before the rule existed) keep the
        # most recently registered one. Housekeeping rows, re-created at the app's next launch.
        seen: set = set()
        async for row in db.push_tokens.find({}, {"_id": 1, "device_token": 1}).sort("updated_at", -1):
            if row.get("device_token") in seen:
                await db.push_tokens.delete_one({"_id": row["_id"]})
            seen.add(row.get("device_token"))
    specs = [(coll, [(field, 1)], f"uniq_{field}", {field: _STRING}) for coll, field in UNIQUE_FIELDS] + UNIQUE_RULES
    for coll, keys, name, partial in specs:
        extra = {"sparse": True} if partial == "sparse" else {"partialFilterExpression": partial} if partial else {}
        try:
            # Inside a transaction (the importer's cut-over) each index gets a savepoint, so one that can't be built
            # doesn't abort the rest and only the real failures are reported.
            async with (docstore.transaction(db) if docstore._TX_CONN.get() is not None else contextlib.nullcontext()):
                await db[coll].create_index(keys, unique=True, name=name, **extra)
        except Exception as e:
            failed.append(f"{coll}.{name}")
            logger.error("Required unique index %s on %s not created: %s", name, coll, e)
    return failed
