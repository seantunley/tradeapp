"""Values the application looks records up by and assumes are unique, enforced by the database.

Every collection's app-level `id` (the internal `_id` is the only real key, but the code finds records by
`id` everywhere), plus emails and human references. Partial on string values, so legacy documents without
the field don't block the index. Run scripts/find_duplicates.py first if an index fails to build.
"""
import logging

logger = logging.getLogger(__name__)

UNIQUE_FIELDS = [
    *((c, "id") for c in (
        "users", "dealerships", "submissions", "stock_items", "dealer_invoices", "dealer_payments",
        "deposit_refunds", "vin_report_orders", "report_orders", "reward_redemptions", "reward_ledger",
        "cover_offers", "suppliers", "partner_api_clients", "public_submissions",
    )),
    ("users", "email"),
    ("submissions", "reference"),
    ("dealer_invoices", "reference"),
    ("deposit_refunds", "reference"),
    ("stock_items", "submission_id"),  # one stock item per car: a double-click can't create two (RTE-14)
    ("submissions", "idempotency_key"),  # one submission per submit attempt: a repeat can't bill twice (APP-4)
]


async def ensure_unique_indexes(db) -> list[str]:
    """Create the indexes; returns the ones that could not be built (existing duplicates), which are
    logged as errors rather than stopping the app from starting."""
    failed = []
    for coll, field in UNIQUE_FIELDS:
        try:
            await db[coll].create_index(
                [(field, 1)], unique=True, name=f"uniq_{field}",
                partialFilterExpression={field: {"$type": "string"}},
            )
        except Exception as e:
            failed.append(f"{coll}.{field}")
            logger.error("Unique index on %s.%s not created (run scripts/find_duplicates.py): %s", coll, field, e)
    return failed
