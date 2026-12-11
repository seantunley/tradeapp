"""What TradeAPP keeps in Lago: the VAT tax, one billable metric per item, the monthly plan, and a customer and a
subscription for each payer. Every call is an upsert or a "find, then create", so a pass can be repeated.

Lago v1.57.0 (checked in lago-api at that tag):
- POST /customers creates or updates by external_id (Customers::UpsertFromApiService).
- POST /subscriptions with billing_time "calendar" (also Lago's default): the first invoice's subscription fee is the
  days from subscription_at to the period end times the plan's price per day, and a subscription ended mid-period is
  billed for its days up to the end (Fees::SubscriptionService#first_subscription_amount, #terminated_amount; the
  plan is in arrears, pay_in_advance false, which is what that termination rule covers).
- A client's own prices are `plan_overrides` ({amount_cents, charges: [{id, properties: {amount}}]}) on the
  subscription; Lago allows them on a licensed (premium) installation only and answers 403 otherwise. The charge ids
  are those of the plan the subscription is on now (the shared plan, then its own copy once overridden), read from
  GET /subscriptions/:external_id (V1::SubscriptionSerializer includes the plan and its charges).
- DELETE /subscriptions/:external_id terminates (and invoices the days used)."""
from __future__ import annotations

import hashlib
import json

from billing import config, items
from billing.client import Lago, LagoRefused
from billing.clients import sub_id


async def ensure_catalogue(lago: Lago, cat: dict) -> None:
    """The tax, the metrics and the plan, with `cat` (items.current()). Items that are off stay in the plan: nothing is
    sent for them, so they cost nothing there."""
    if await lago.find(f"/taxes/{config.TAX_CODE}", "tax") is None:
        await lago.ok("POST", "/taxes", {"tax": {"name": "VAT", "code": config.TAX_CODE, "rate": config.VAT_PERCENT,
                                                 "description": "Value-added tax", "applied_to_organization": True}})
    metric_ids = {}
    for code, name in items.ITEMS.items():
        m = await lago.find(f"/billable_metrics/{code}", "billable_metric")
        if m is None:
            m = (await lago.ok("POST", "/billable_metrics", {"billable_metric": {
                "name": name, "code": code, "aggregation_type": "count_agg",
                "description": "One for each charge TradeAPP records."}}))["billable_metric"]
        metric_ids[code] = m["lago_id"]
    plan = await lago.find(f"/plans/{config.PLAN_CODE}", "plan")
    have = {c.get("billable_metric_code"): c.get("lago_id") for c in (plan or {}).get("charges") or []}
    charges = []
    for it in cat["items"]:
        charge = {"billable_metric_id": metric_ids[it["code"]], "charge_model": "standard", "invoice_display_name": it["name"],
                  "properties": {"amount": items.amount(it["price_cents"])}}
        if have.get(it["code"]):
            charge["id"] = have[it["code"]]
        charges.append(charge)
    body = {"name": config.SUBSCRIPTION_NAME, "invoice_display_name": config.SUBSCRIPTION_NAME, "code": config.PLAN_CODE,
            "interval": "monthly", "amount_cents": cat["subscription_cents"], "amount_currency": config.CURRENCY,
            "pay_in_advance": False, "charges": charges}
    if plan is None:
        await lago.ok("POST", "/plans", {"plan": body})
    else:
        await lago.ok("PUT", f"/plans/{config.PLAN_CODE}", {"plan": body})


def prices(rec: dict, cat: dict) -> dict:
    """The client's effective prices in cents: its own where it has one, else the catalogue's."""
    own = rec.get("overrides") or {}
    out = {"subscription": own.get("subscription", cat["subscription_cents"])}
    out.update({it["code"]: own.get(it["code"], it["price_cents"]) for it in cat["items"]})
    return out


def uses_own_plan(rec: dict, payer: str) -> bool:
    """True when this client has its own prices, or had (its subscription is then on a copy of the plan, which only a
    full set of prices keeps in step with the catalogue)."""
    return bool(rec.get("overrides")) or bool((rec.get("lago_prices") or {}).get(payer))


async def provision_payer(lago: Lago, rec: dict, payer: dict, cat: dict, since: str) -> str | None:
    """The payer's customer and subscription, and its own prices when it has them. Returns the hash of the prices applied
    (None when the payer is on the shared plan)."""
    pid, sid = payer["id"], sub_id(payer["id"])
    await lago.ok("POST", "/customers", {"customer": payer["customer"]})
    sub = await lago.find(f"/subscriptions/{sid}", "subscription")
    if sub is None:
        sub = (await lago.ok("POST", "/subscriptions", {"subscription": {
            "external_customer_id": pid, "plan_code": config.PLAN_CODE, "external_id": sid,
            "name": config.SUBSCRIPTION_NAME, "billing_time": "calendar", "subscription_at": since}}))["subscription"]
    if not uses_own_plan(rec, pid):
        return None
    effective = prices(rec, cat)
    digest = hashlib.sha256(json.dumps(effective, sort_keys=True).encode()).hexdigest()[:16]
    if digest == (rec.get("lago_prices") or {}).get(pid):
        return digest
    charges = [{"id": c["lago_id"], "billable_metric_id": c.get("lago_billable_metric_id"),
                "charge_model": c.get("charge_model") or "standard",
                "properties": {"amount": items.amount(effective[c["billable_metric_code"]])}}
               for c in (sub.get("plan") or {}).get("charges") or [] if c.get("billable_metric_code") in effective]
    await lago.ok("PUT", f"/subscriptions/{sid}", {"subscription": {"plan_overrides": {
        "amount_cents": effective["subscription"], "charges": charges}}})
    return digest


async def end_payer(lago: Lago, payer_id: str) -> None:
    """Terminate a payer's subscription: Lago invoices the days used. One it no longer has is already ended."""
    try:
        await lago.ok("DELETE", f"/subscriptions/{sub_id(payer_id)}")
    except LagoRefused as e:
        if str(e) != "HTTP 404":
            raise
