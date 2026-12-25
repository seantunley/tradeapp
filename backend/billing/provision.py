"""What TradeAPP keeps in Lago: the VAT tax, one billable metric per item, and for each payer a customer, its own plan
and a subscription on that plan. Every call is an upsert or a "find, then create", so a pass can be repeated.

Lago v1.57.0 (checked in lago-api at that tag):
- POST /customers creates or updates by external_id (Customers::UpsertFromApiService).
- A plan is `tradeapp_monthly__<payer id>` and holds that payer's effective prices (its own over the catalogue's): the
  monthly amount and one standard charge per item. Plans are found by code (GET /plans/:code), created (POST /plans) or
  changed (PUT /plans/:code, charges matched by `id`). Plan overrides are not used: Lago answers 403 to them unless it
  is a licensed (premium) installation (Subscriptions::CreateService, UpdateService, Plans::OverrideService).
- POST /subscriptions with billing_time "calendar" (also Lago's default): the first invoice's subscription fee is the
  days from subscription_at to the period end times the plan's price per day, and a subscription ended mid-period is
  billed for its days up to the end (Fees::SubscriptionService#first_subscription_amount, #terminated_amount; the
  plan is in arrears, pay_in_advance false, which is what that termination rule covers).
- DELETE /subscriptions/:external_id terminates (and invoices the days used)."""
from __future__ import annotations

import hashlib
import json

from billing import config, items
from billing.client import Lago, LagoRefused
from billing.clients import sub_id


async def ensure_catalogue(lago: Lago, cat: dict) -> dict:
    """The tax and the metrics. Returns the metrics' Lago ids by item code, which a payer's plan needs."""
    if await lago.find(f"/taxes/{config.TAX_CODE}", "tax") is None:
        await lago.ok("POST", "/taxes", {"tax": {"name": "VAT", "code": config.TAX_CODE, "rate": config.VAT_PERCENT,
                                                 "description": "Value-added tax", "applied_to_organization": True}})
    metric_ids = {}
    for code, name in items.ITEMS.items():
        m = await lago.find(f"/billable_metrics/{code}", "billable_metric")
        if m is None:
            m = (await lago.ok("POST", "/billable_metrics", {"billable_metric": {
                "name": name, "code": code, "aggregation_type": "count_agg",
                "description": "One for each charge TradeApp records."}}))["billable_metric"]
        metric_ids[code] = m["lago_id"]
    return metric_ids


def prices(rec: dict, cat: dict) -> dict:
    """The client's effective prices in cents: its own where it has one, else the catalogue's."""
    own = rec.get("overrides") or {}
    out = {"subscription": own.get("subscription", cat["subscription_cents"])}
    out.update({it["code"]: own.get(it["code"], it["price_cents"]) for it in cat["items"]})
    return out


async def ensure_plan(lago: Lago, payer: str, effective: dict, metric_ids: dict) -> None:
    """The payer's plan, with `effective` prices: created, or changed in place (items that are off stay in it: nothing is
    sent for them, so they cost nothing)."""
    code = config.plan_code(payer)
    plan = await lago.find(f"/plans/{code}", "plan")
    have = {c.get("billable_metric_code"): c.get("lago_id") for c in (plan or {}).get("charges") or []}
    charges = []
    for item, name in items.ITEMS.items():
        charge = {"billable_metric_id": metric_ids[item], "charge_model": "standard", "invoice_display_name": name,
                  "properties": {"amount": items.amount(effective[item])}}
        if have.get(item):
            charge["id"] = have[item]
        charges.append(charge)
    body = {"name": f"{config.SUBSCRIPTION_NAME} ({payer})", "invoice_display_name": config.SUBSCRIPTION_NAME, "code": code,
            "interval": "monthly", "amount_cents": effective["subscription"], "amount_currency": config.CURRENCY,
            "pay_in_advance": False, "charges": charges}
    if plan is None:
        await lago.ok("POST", "/plans", {"plan": body})
    else:
        await lago.ok("PUT", f"/plans/{code}", {"plan": body})


async def provision_payer(lago: Lago, rec: dict, payer: dict, cat: dict, since: str) -> str:
    """The payer's customer, plan (when its prices differ from the stored ones) and subscription. Returns the hash of the
    prices its plan has."""
    pid, sid = payer["id"], sub_id(payer["id"])
    effective = prices(rec, cat)
    digest = hashlib.sha256(json.dumps(effective, sort_keys=True).encode()).hexdigest()[:16]
    if digest != (rec.get("lago_prices") or {}).get(pid):
        await ensure_plan(lago, pid, effective, cat["metric_ids"])
    await lago.ok("POST", "/customers", {"customer": payer["customer"]})
    if await lago.find(f"/subscriptions/{sid}", "subscription") is None:
        await lago.ok("POST", "/subscriptions", {"subscription": {
            "external_customer_id": pid, "plan_code": config.plan_code(pid), "external_id": sid,
            "name": config.SUBSCRIPTION_NAME, "billing_time": "calendar", "subscription_at": since}})
    return digest


async def end_payer(lago: Lago, payer_id: str) -> str | None:
    """Terminate a payer's subscription: Lago invoices the days used. Returns Lago's termination time, or None when it
    had no subscription to end (already ended: its time isn't known here)."""
    try:
        sub = (await lago.ok("DELETE", f"/subscriptions/{sub_id(payer_id)}")).get("subscription")
    except LagoRefused as e:
        if str(e) != "HTTP 404":
            raise
        return None
    at = sub.get("terminated_at") if isinstance(sub, dict) else None
    return at if isinstance(at, str) else None
