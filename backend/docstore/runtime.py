"""Checked, DML-only connections to an owner-prepared database (#365, #642). No repair or fallback."""
from __future__ import annotations

import os

# Every collection written inside a docstore.transaction (tests_docstore/tx_inventory.py finds them; a test keeps
# this list complete). Their tables are created here at start-up, so no request creates one under load (#105).
TX_COLLECTIONS = [
    "helpdesk_tickets", "helpdesk_events", "helpdesk_images",
    "recon_costs", "recon_research", "suppliers",
    "outside_contacts", "outside_sales", "outside_limits", "outside_blocks",
    "access_requests", "ai_result_claims", "ai_usage", "audit_events", "audit_seal_checkpoint", "cartrust_callback_deliveries", "cartrust_unmatched_callbacks",
    "catalogue_previews", "catalogue_settings", "catalogue_versions", "cover_declines", "cover_offers", "cover_preferences", "cover_vehicle_views", "dealer_groups", "dealerships", "log_scan_pending", "login_failures", "login_lock_notices",
    "market_estimate_history", "market_listings", "market_snapshots",
    "migrations", "notify_outbox", "operations_settings", "partner_api_clients", "passkeys", "password_resets", "photo_blobs", "photo_uploads", "push_tokens", "r2_copies", "report_ai_jobs", "report_orders", "reward_ledger", "reward_redemptions", "saved_cars", "saved_searches", "scan_event_quota",
    "scan_events", "scan_links", "security_approvals", "security_events", "session_families", "stored_documents", "submission_media", "submissions", "support_feedback_quota", "system_logs", "trash", "user_media", "user_mfa", "users", "vehicle_specs", "vin_report_orders",
    "billing_webhook_deliveries", "billing_invoice_pdfs",  # Lago notices, in the same transaction as the invoice they change (#872)
    # #1479: a credit debit commits with its charge; a paid credit invoice adds its credits and closes its request
    "billing_charges", "billing_credits", "billing_credit_ledger", "billing_credit_requests",
    "billing_state",  # #1615: reversing a payment, and an admin's lift, change what the daily run did for an invoice
    "billing_clients",  # #1499: a dealership or group change marks its billing record for the next sync
    "advertising_slots", "submission_drafts",  # stage 2 of the photo store (#590, #592): their rows name photo bytes
    "alerts",  # #449: kept with the push notice it records, in the same transaction
    "notification_deliveries", "notification_settings",  # #866: written with their outbox row and their audit event
    "stock_items",  # #1117: a stock sale, transfer or untransfer and an edit that trashes the row hold the car's lock
    "outvin_vin_cache", "partner_api_rate",  # #1459: a partner lookup claims its VIN under a lock
]

# Non-transactional and dynamically selected collections also need to exist before a restricted server starts.
# This is an allowlist. Unrelated tables in the same schema must never be included in a blanket GRANT.
COLLECTIONS = frozenset(TX_COLLECTIONS) | {
    "ai_settings", "audit_findings", "audit_seals", "auth_challenges", "catalogue_settings", "counters",
    "log_scan_known_errors", "log_scan_state", "market_searches", "partner_api_calls",
    "public_submissions", "public_valuation_ocr_ratelimit", "share_links",
    "public_valuation_ratelimit", "push_events", "tu_lookup_log",
    "billing_charges", "billing_clients", "billing_holds", "billing_invoices", "billing_items",
    "billing_payments", "billing_settings",
}
AUDIT = frozenset(("audit_events", "audit_seals", "audit_seal_checkpoint", "tradeapp_audit_bypass"))


class MigrationNeeded(RuntimeError):
    """The owner job has not prepared what this build needs. The message names only schema objects (tables, indexes),
    never a connection or a credential, so the pre-deploy job may print it (#1103)."""


def app_role() -> str:
    name = os.environ.get("AUDIT_APP_ROLE", "").strip()
    if not name or name.upper() in ("PUBLIC", "CURRENT_USER", "SESSION_USER") or len(name.encode()) > 63:
        raise RuntimeError("AUDIT_APP_ROLE must name a dedicated login")
    return name


async def check_role(conn, *, owner: bool = False) -> None:
    """Use a dedicated login with direct grants. Reject privileged session users, even with SET ROLE."""
    role = app_role()
    result = await conn.fetchrow(
        "SELECT r.rolname = current_user AND current_user = session_user AS direct, "
        "r.rolname <> current_user AND r.rolname <> session_user AS separate, "
        "r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls "
        "OR has_database_privilege(r.oid, current_database(), 'CREATE') "
        "OR EXISTS (SELECT FROM pg_auth_members m WHERE m.member = r.oid) "
        "OR EXISTS (SELECT FROM pg_namespace n WHERE n.nspname !~ '^pg_(temp|toast_temp)_' "
        "AND has_schema_privilege(r.oid, n.oid, 'CREATE'))) AS restricted "
        "FROM pg_roles r WHERE r.rolname = $1", role)
    if not result or not result["restricted"] or not result["separate" if owner else "direct"]:
        raise RuntimeError("AUDIT_APP_ROLE must be a separate, unprivileged login with direct grants and no schema rights")


async def inspect_schema(db, conn) -> None:
    """Preflight once per pool, before any startup writes. No per-request introspection."""
    import docstore

    await check_role(conn)
    if not await conn.fetchval(
            "SELECT has_schema_privilege($1::text, 'USAGE') AND has_schema_privilege('docstore_internal', 'USAGE')",
            db._schema):
        raise MigrationNeeded("Runtime schema access is incomplete. Run the owner migration.")
    rows = await conn.fetch(
        "SELECT c.relname, array_agg(a.attname::text) AS cols, "
        "has_table_privilege(c.oid, 'SELECT') AND has_table_privilege(c.oid, 'INSERT') AND "
        "NOT pg_has_role(current_user, c.relowner, 'MEMBER') AND NOT has_table_privilege(c.oid, 'TRIGGER,TRUNCATE') AND "
        "has_sequence_privilege(pg_get_serial_sequence(c.oid::regclass::text, 'seq'), 'USAGE') AND "
        "NOT has_sequence_privilege(pg_get_serial_sequence(c.oid::regclass::text, 'seq'), 'UPDATE') AND "
        "(c.relname = ANY($3::text[]) OR (has_table_privilege(c.oid, 'DELETE') AND has_table_privilege(c.oid, 'UPDATE'))) AS ok "
        "FROM pg_class c JOIN pg_namespace n ON c.relnamespace = n.oid JOIN pg_attribute a ON a.attrelid = c.oid "
        "WHERE n.nspname = $1 AND c.relname = ANY($2::text[]) AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped "
        "GROUP BY c.oid", db._schema, sorted(COLLECTIONS), sorted(AUDIT))
    ready = {r["relname"] for r in rows if r["ok"] and {"seq", "_id", "raw", "doc", "raw_only"} <= set(r["cols"])
             and (r["relname"] not in docstore.COMMIT_ORDERED or "txid" in r["cols"])}
    if missing := COLLECTIONS - ready:
        raise MigrationNeeded("Run the owner migration for missing tables or grants: " + ", ".join(sorted(missing)))
    for name in docstore.LIGHT:  # reads name this column without looking again (#1459)
        if not await docstore._light_ready(conn, name, db[name]._tbl):
            raise MigrationNeeded("The light copy is missing or built differently on " + name + ". Run the owner migration.")
    for name in docstore.COMMIT_ORDERED:
        if not await docstore._txid_stamped(conn, db[name]._tbl):
            raise MigrationNeeded("Transaction stamp is missing on " + name + ". Run the owner migration.")
    # Legacy cleanup includes table drops. This mode targets an already initialised database.
    if not await conn.fetchval(f"SELECT EXISTS (SELECT FROM {db.migrations._tbl} WHERE _id = $1)",
                               docstore.values._key("billing_removed_v1")):
        raise RuntimeError("The original database initialization has not finished. Complete it before role separation.")
