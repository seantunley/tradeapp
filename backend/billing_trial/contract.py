"""The trial's no-charge contract, checked against Lago itself (lago-api v1.57.0 serializers) on every pass, before
anything is set up or sent. Any mismatch raises Refused and nothing is sent: the trial must never be able to charge
anyone, whatever was changed by hand in Lago.

- The API key belongs to the trial organisation (LAGO_TRIAL_ORGANIZATION_ID).
- The plan charges nothing: amount 0, one zero-priced standard charge per trial metric and nothing else (no fixed
  charges, minimum commitment, usage thresholds, filters or taxes).
- Each trial customer (external id `trial-<dealership id>`) has no email (Lago's invoice mailer has no one to send to)
  and no payment provider (nothing can be collected and no dunning can start).
- Each trial subscription belongs to that customer, is active on that plan, and its current usage comes to 0.

These are checks at a point in time: they can't stop someone changing Lago by hand between two passes. That is why the
trial runs in its own Lago organisation with no payment provider connected (docs/billing/lago-trial.md).
"""
from __future__ import annotations

from decimal import Decimal, InvalidOperation
from urllib.parse import quote

from billing_trial import config
from billing_trial.client import Lago


class Refused(Exception):
    """The Lago configuration breaks the contract. The message names what, never a secret or a body."""


def _zero(value) -> bool:
    try:
        return Decimal(str(value)) == 0
    except (InvalidOperation, ValueError):
        return False


def plan_problems(plan: dict) -> list[str]:
    problems = []
    if plan.get("amount_cents") != 0:
        problems.append("plan amount is not 0")
    if plan.get("amount_currency") != "ZAR":
        problems.append("plan currency is not ZAR")
    if plan.get("minimum_commitment"):
        problems.append("plan has a minimum commitment")
    for key in ("fixed_charges", "usage_thresholds", "applicable_usage_thresholds", "taxes"):
        if plan.get(key):
            problems.append(f"plan has {key}")
    charges = plan.get("charges")
    if not isinstance(charges, list):
        return problems + ["plan charges not shown"]
    if sorted(str(c.get("billable_metric_code")) for c in charges) != config.METRIC_CODES:
        problems.append("plan charges are not exactly the trial metrics")
    for c in charges:
        if (c.get("charge_model") != "standard" or not _zero((c.get("properties") or {}).get("amount"))
                or not _zero(c.get("min_amount_cents") or 0) or c.get("filters") or c.get("taxes")):
            problems.append(f"charge {c.get('billable_metric_code')} is not zero-priced")
    return problems


async def check_lago(lago: Lago) -> None:
    """The organisation and the plan: before any customer is set up."""
    org = (await lago.ok("GET", "/organizations")).get("organization") or {}
    if not config.organization_id() or org.get("lago_id") != config.organization_id():
        raise Refused("the API key is not the trial organisation's")
    problems = plan_problems((await lago.ok("GET", f"/plans/{config.PLAN_CODE}")).get("plan") or {})
    if problems:
        raise Refused("; ".join(problems))


def check_customer(customer: dict, customer_id: str) -> None:
    if customer.get("external_id") != customer_id:
        raise Refused(f"customer {customer_id} is not the one asked for")
    if customer.get("email"):
        raise Refused(f"customer {customer_id} has an email address")
    if (customer.get("billing_configuration") or {}).get("payment_provider"):
        raise Refused(f"customer {customer_id} has a payment provider")


def check_subscription(sub: dict, customer_id: str, subscription_id: str) -> None:
    if sub.get("external_id") != subscription_id or sub.get("external_customer_id") != customer_id:
        raise Refused(f"subscription {subscription_id} is not the trial customer's")
    if sub.get("plan_code") != config.PLAN_CODE or sub.get("plan_amount_cents") != 0:
        raise Refused(f"subscription {subscription_id} is not on the no-charge plan")
    if sub.get("status") != "active":
        raise Refused(f"subscription {subscription_id} is not active")


async def preflight(lago: Lago, customer_id: str, subscription_id: str) -> None:
    """Before a dealership is set up, nothing is changed: whatever Lago already has under the trial's ids must meet
    the contract as it is."""
    customer = await lago.find(f"/customers/{quote(customer_id, safe='')}", "customer")
    if customer is not None:
        check_customer(customer, customer_id)
    sub = await lago.find(f"/subscriptions/{quote(subscription_id, safe='')}", "subscription")
    if sub is not None:
        check_subscription(sub, customer_id, subscription_id)


async def check_dealership(lago: Lago, customer_id: str, subscription_id: str) -> None:
    """One trial customer and its subscription, as Lago has them now: before any of its usage is sent."""
    cid, sid = quote(customer_id, safe=""), quote(subscription_id, safe="")
    check_customer((await lago.ok("GET", f"/customers/{cid}")).get("customer") or {}, customer_id)
    check_subscription((await lago.ok("GET", f"/subscriptions/{sid}")).get("subscription") or {}, customer_id,
                       subscription_id)
    usage = (await lago.ok("GET", f"/customers/{cid}/current_usage?external_subscription_id={sid}")
             ).get("customer_usage") or {}
    if not (_zero(usage.get("amount_cents", 1)) and _zero(usage.get("total_amount_cents", 1))):
        raise Refused(f"subscription {subscription_id} has a non-zero amount")
