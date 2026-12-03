"""Every uniqueness rule the application relies on, enforced by the database, in one place.

Every collection's app-level `id` (the code finds records by `id` everywhere), emails and human references,
plus the money and points rules: one invoice per dealership per period, one cover per agent per car, one order
per report type per car, one reward per submission. Partial on string values, so legacy documents without the
field don't block an index. These are required: start-up refuses to complete if one can't be built (see
server.seed_data), because without them double charges and duplicate invoices become possible. Fix existing
duplicates with scripts/find_duplicates.py and scripts/fix_duplicate_references.py.
"""
import contextlib
import logging

import docstore

logger = logging.getLogger(__name__)

UNIQUE_FIELDS = [
    *((c, "id") for c in (
        "users", "dealerships", "submissions", "stock_items", "dealer_invoices", "dealer_payments",
        "deposit_refunds", "vin_report_orders", "report_orders", "reward_redemptions", "reward_ledger",
        "cover_offers", "suppliers", "partner_api_clients", "public_submissions",
        "cover_outcomes", "dealer_rating_events", "dealer_scores",
    )),
    ("users", "email"),
    ("submissions", "reference"),
    ("dealer_invoices", "reference"),
    ("deposit_refunds", "reference"),
    ("stock_items", "submission_id"),  # one stock item per car: a double-click can't create two (RTE-14)
    ("submissions", "idempotency_key"),  # one submission per submit attempt: a repeat can't bill twice (APP-4)
    ("dealer_payments", "idempotency_key"),  # one payment per recording attempt (R32-3)
    ("deposit_refunds", "idempotency_key"),  # one refund per recording attempt (#37 RR-10)
    ("invoice_allocations", "charge_key"),  # each charge billed on at most one invoice, ever (#37 RR-2)
    ("push_tokens", "device_token"),  # one binding per device: concurrent first registrations can't duplicate (#37 RR-21)
    # Dealer rating (core/dealer_rating.py): a cover is taken once, a scored fact is stored once (so recording
    # it may be retried), and a dealership has one score snapshot.
    ("cover_outcomes", "cover_offer_id"),
    ("dealer_rating_events", "event_key"),
    ("dealer_scores", "dealership_id"),
]


# Fields that must always be strings, enforced by a CHECK constraint: an exact text look-up on their unique index is
# then complete (no array or other value the index can't see). The invoice ledger's charge key, looked up for every
# charge by reconciliation (#37 RR-27).
STRING_ONLY = [("invoice_allocations", "charge_key")]


def string_only_constraint(field: str) -> str:
    return f"{field}_is_string"


async def _ensure_string_only(db, coll: str, field: str) -> None:
    c = db[coll]
    pool = await c._conn_pool()
    name = string_only_constraint(field)
    async with docstore._acquire(pool) as conn:
        if not await conn.fetchval("SELECT 1 FROM pg_constraint WHERE conrelid = $1::regclass AND conname = $2", c._tbl, name):
            await conn.execute(f"ALTER TABLE {c._tbl} ADD CONSTRAINT \"{name}\" CHECK (jsonb_typeof(doc -> '{field}') = 'string')")


_STRING = {"$type": "string"}
# (collection, keys, name, partial filter or None for sparse)
UNIQUE_RULES = [
    # One invoice per dealership, period and supplement number (0 = the regular invoice; 1, 2, ... carry charges
    # that reached an already-invoiced period late).
    ("dealer_invoices", [("dealership_id", 1), ("period_start", 1), ("supplement", 1)], "uniq_invoice_period_supplement", None),
    ("cover_offers", [("submission_id", 1), ("agent_user_id", 1)], "uniq_cover_per_agent", {"submission_id": _STRING}),
    *(("report_orders", [("submission_id", 1)], f"uniq_report_{t}", {"type": t, "submission_id": _STRING})
      for t in ("bmw_options", "mb_options", "outvin_spec", "landrover_osh", "porsche_vin", "ferrari_vin")),
    ("reward_ledger", [("sub_id", 1)], "uniq_earn_sub_id", {"type": "earn", "sub_id": _STRING}),
    ("reward_ledger", [("sub_id", 1)], "uniq_referral_earn_sub_id", {"type": "referral_earn", "sub_id": _STRING}),
    ("users", [("referral_code", 1)], "uniq_referral_code", "sparse"),
    # One ledger finding per charge: two findings can never be resolved to the same charge (#37 RR-30).
    ("invoice_ledger_findings", [("resolution.charge_key", 1)], "uniq_finding_charge", {"resolution.charge_key": _STRING}),
]


async def ensure_unique_indexes(db, migrate: set[str] | None = None) -> list[str]:
    """Create every required index; returns the ones that could not be built (usually existing duplicates).

    Before that, two data migrations bring older rows in line with the rules. `migrate` limits them to those
    collections: the importer passes the ones it imports, so it never changes rows outside its backup (#37 RR-25).
    Index creation itself changes no rows."""
    failed = []
    if migrate is None or "dealer_invoices" in migrate:
        # Invoices issued before supplements existed are the regular invoice (0); the old two-field rule is replaced.
        await db.dealer_invoices.update_many({"supplement": {"$exists": False}}, {"$set": {"supplement": 0}})
        await db.dealer_invoices.drop_index("uniq_invoice_period")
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
    for coll, field in STRING_ONLY:
        try:
            async with (docstore.transaction(db) if docstore._TX_CONN.get() is not None else contextlib.nullcontext()):
                await _ensure_string_only(db, coll, field)
        except Exception as e:
            failed.append(f"{coll}.{string_only_constraint(field)}")
            logger.error("Required constraint %s on %s not created: %s", string_only_constraint(field), coll, e)
    return failed
