"""Creates the trial's billable metrics and its no-charge plan in Lago. Safe to run again: what exists is left as is.

    cd backend && LAGO_API_URL=... LAGO_API_KEY=... python -m billing_trial.setup_lago

Reads LAGO_API_URL and LAGO_API_KEY from the environment and prints only names and statuses. The plan is monthly, in
ZAR, with amount_cents 0 and a zero-priced standard charge per metric (so Lago shows usage per metric). No prices."""
from __future__ import annotations

import asyncio
import sys

from billing_trial import config
from billing_trial.client import Lago, LagoError

PLAN = {"name": "TradeAPP trial (no charge)", "code": config.PLAN_CODE, "interval": "monthly", "amount_cents": 0,
        "amount_currency": "ZAR", "pay_in_advance": False,
        "description": "Usage trial (#328). No charges: billing rules are undecided (#47)."}


async def _find(lago: Lago, path: str, root: str) -> dict | None:
    r = await lago.request("GET", path)
    if r.status_code == 404:
        return None
    if r.status_code != 200:
        raise LagoError(f"HTTP {r.status_code}")
    return r.json()[root]


async def setup(lago: Lago) -> None:
    metric_ids = []
    for code in sorted(m["code"] for m in config.MAPPING.values()):
        metric = await _find(lago, f"/billable_metrics/{code}", "billable_metric")
        status = "exists"
        if metric is None:
            metric = (await lago.ok("POST", "/billable_metrics", {"billable_metric": {
                "name": code.replace("_", " ").capitalize(), "code": code, "aggregation_type": "count_agg",
                "description": "Counted by the TradeAPP billing trial (#328)."}}))["billable_metric"]
            status = "created"
        metric_ids.append(metric["lago_id"])
        print(f"billable metric {code}: {status}")
    if await _find(lago, f"/plans/{config.PLAN_CODE}", "plan") is not None:
        print(f"plan {config.PLAN_CODE}: exists (left unchanged)")
        return
    charges = [{"billable_metric_id": i, "charge_model": "standard", "properties": {"amount": "0"}} for i in metric_ids]
    await lago.ok("POST", "/plans", {"plan": {**PLAN, "charges": charges}})
    print(f"plan {config.PLAN_CODE}: created")


async def main() -> int:
    if not config.api_url() or not config.api_key():
        print("Set LAGO_API_URL and LAGO_API_KEY first.")
        return 2
    try:
        async with Lago(config.api_url(), config.api_key()) as lago:
            await setup(lago)
    except LagoError as e:
        print(f"Lago refused or could not be reached: {e}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
