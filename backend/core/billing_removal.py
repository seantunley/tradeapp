"""Billing removed (owner, 3 Dec 2026): it will be redesigned on a third-party platform. Once per database (a marker
in `migrations`), this deletes billing's records: its own tables, the billing-only rows in report_orders, and the
billing fields on other records. Reports, submissions, covers and dealership details are kept."""
from __future__ import annotations

import logging

from core.util import now_utc

log = logging.getLogger(__name__)
MARKER = "billing_removed_v1"

# Tables that held only billing: invoices, payments, refunds, the invoice ledger, finance approvers, the issuer
# block printed on invoices, and the monthly scheduler's markers.
TABLES = ("dealer_invoices", "dealer_payments", "deposit_refunds", "invoice_allocations", "invoice_ledger_findings",
          "invoice_ledger_approvals", "finance_approver_changes", "company_settings", "billing_scheduler")
# Fields billing kept on records that stay.
FIELDS = {
    "submissions": ("billing_charge_cents", "billing_accepted_at", "billable"),
    "vin_report_orders": ("billing_charge_cents", "billed", "late_resolution"),
    "report_orders": ("billing_charge_cents", "billed", "vat_inclusive"),
    "cover_offers": ("billing_charge_cents",),
    "dealerships": ("wallet_balance_cents", "wallet_credits_cents", "wallet_usage_cents", "wallet_refunds_cents",
                    "wallet_updated_at", "pay_in_arrears"),
    "users": ("agreement_accepted_at", "finance_approver"),
}


async def remove_billing_data(db) -> None:
    if await db.migrations.find_one({"_id": MARKER}):
        return
    for name in TABLES:
        await db.drop_collection(name)
    await db.counters.delete_many({"_id": {"$in": ["inv_seq", "ref_seq"]}})  # invoice and refund numbers
    # Rows that were only charges: a cover's fee, an advertising booking, and the copy of each VIN report kept for
    # the billing views (the report itself stays in vin_report_orders).
    await db.report_orders.delete_many({"$or": [{"type": {"$in": ["cover_offer", "advertising"]}},
                                                {"vin_report_order_id": {"$exists": True}}]})
    # A CarTrust report that arrived late was held unshown until accounts decided; with no charging it is delivered.
    await db.vin_report_orders.update_many({"status": "late_held"}, {"$set": {"status": "completed"}, "$unset": {"error": ""}})
    for coll, fields in FIELDS.items():
        await db[coll].update_many({"$or": [{f: {"$exists": True}} for f in fields]},
                                   {"$unset": {f: "" for f in fields}})
    await db.migrations.insert_one({"_id": MARKER, "at": now_utc()})
    log.warning("Billing records removed (tables, charge rows and billing fields); see core/billing_removal.py.")
