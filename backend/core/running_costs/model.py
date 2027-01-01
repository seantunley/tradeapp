"""Price only supported, recent evidence. USD amounts remain unrounded until displayed."""
from __future__ import annotations

from calendar import monthrange
from datetime import datetime, timezone
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from core import config
from core.running_costs import suppliers, tokens

Provider = Literal["neon", "railway", "cloudflare", "aws", "postmark"]
Supplier = Literal["tu_value", "ownership_report", "accident_report", "service_report", "vin_report", "bmw_options",
                   "sms", "market_search"]
Amount = Annotated[float, Field(ge=0, le=1_000_000, allow_inf_nan=False)]
Label = Annotated[str, Field(min_length=1, max_length=50, pattern=r"^[^\x00-\x1f\x7f]+$")]
ORDER = ("neon", "railway", "cloudflare", "aws", "postmark")
RAIL_FEES = {"Hobby": 5, "Pro": 20}  # USD a month for the workspace, each including that much usage (22 December 2026)
NEON_RATES = {"Launch": .106, "Scale": .222}  # USD per compute unit hour, same date. Storage and transfer cost the same.
NEON_TRANSFER_GB = 500  # included per project, not per account
CHECK_HOURS = 36  # no check at all for this long: the daily job isn't running, so nothing it left is trusted
KEEP_DAYS = 7  # a failed check keeps using the last good reading this long
UNREAD = ("failed", "access", "stale")  # no price because a reading is missing, not because the service is gone
RETIRED = ("vercel",)  # Vercel was retired on 16 December 2026 (#1265); settings saved before then may still name it


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, strict=True)


class Extra(Strict):
    name: Label
    usd: Amount


class Preferences(Strict):
    # Last reference rate, editable. No live currency or card conversion is implied.
    fx: float = Field(default=17.5836, gt=0, le=10000, allow_inf_nan=False)
    budget: Amount | None = None
    overrides: dict[Provider, Amount] = Field(default_factory=dict)
    plans: dict[Literal["aws", "cloudflare", "postmark"], Label] = Field(default_factory=dict)
    extras: list[Extra] = Field(default_factory=list, max_length=20)
    neon_rate: Amount = NEON_RATES["Launch"]
    trial_usd: Amount | None = None
    production_model: Literal["gpt-5.2", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"] = "gpt-5.2"
    supplier_prices: dict[Supplier, Amount] = Field(default_factory=dict)  # ZAR for each answered call, before VAT
    volume: float = Field(default=1, gt=0, le=10000, allow_inf_nan=False)
    subscription: Amount | None = None


def commercial():
    return config.IS_PRODUCTION and config.APP_STAGE == "production"


def effective(values):
    if isinstance(values, dict):  # stored settings: drop what only the retired Vercel row used (#1265)
        values = {k: v for k, v in values.items() if k not in ("pro_fee", "pro_credit")}
        if isinstance(values.get("overrides"), dict):
            values["overrides"] = {k: v for k, v in values["overrides"].items() if k not in RETIRED}
    prefs = Preferences.model_validate(values)
    if commercial():
        prefs.subscription = None
    return prefs


class Change(Strict):
    revision: int = Field(ge=0, le=2**31 - 1)
    preferences: Preferences


def estimate(key, data, prefs, days):
    if key == "railway" and data["plan"] in RAIL_FEES:
        return max(RAIL_FEES[data["plan"]], data["app"] * days / 7)
    if key == "neon" and data["plan"] in NEON_RATES:
        # The editable rate starts at Launch's price. Once the owner has changed it, it applies whatever the plan.
        edited = prefs.neon_rate != NEON_RATES["Launch"]
        rate = prefs.neon_rate if edited else NEON_RATES[data["plan"]]
        usd = 0.
        for project in data["projects"]:
            storage = project["root_branch_bytes_month"] + project.get("child_branch_bytes_month", 0)
            usd += (project["compute_unit_seconds"] / 3600 * rate +
                    (storage * .35 + project.get("instant_restore_bytes_month", 0) * .20 +
                     project.get("snapshot_storage_bytes_month", 0) * .09) / 1e9) * days / 7
            usd += max(0., project.get("public_network_transfer_bytes", 0) * days / 7e9 - NEON_TRANSFER_GB) * .09
        return usd
    if key == "aws":
        return data["usage"] * days / 7
    return None


def _hours(now, at):
    return (now - datetime.fromisoformat(at)).total_seconds() / 3600


def merge(before, results, now):
    """Today's checks over the stored readings. A failed check keeps the last good reading and says so. A service that
    is no longer set up keeps nothing."""
    stored = {key: value for key, value in before.items() if key in ORDER}
    for key, value in results.items():
        old = before.get(key, {})
        if value["state"] in ("failed", "access") and old.get("data"):
            stored[key] = {**old, "problem": value["state"], "problem_at": now.isoformat()}
        else:
            stored[key] = {**value, "at": now.isoformat()}
    return stored


def reading_state(reading, now):
    state, problem = reading["state"], reading.get("problem")
    if state != "ok":
        return state
    if _hours(now, reading.get("problem_at") or reading["at"]) > CHECK_HOURS:
        return "stale"
    if problem:
        return "kept" if _hours(now, reading["at"]) <= KEEP_DAYS * 24 else problem
    return "ok"


def snapshot(readings, prefs, now, meter=None):
    days = monthrange(now.year, now.month)[1]
    rows = []
    trial = prefs.trial_usd
    for key in ORDER:
        reading = readings.get(key, {"state": "pending"})
        data = reading.get("data", {})
        state = reading_state(reading, now)
        priced = state in ("ok", "kept")
        base = estimate(key, data, prefs, days) if priced else None
        if (key == "railway" and trial is None and priced and data.get("trial") is not None
                and data["plan"] in RAIL_FEES):
            # The plan's minimum and included usage apply once, even when both projects run.
            trial = max(RAIL_FEES[data["plan"]], (data["app"] + data["trial"]) * days / 7) - base
        rows.append({"key": key, "state": state, "at": reading.get("at"), "data": data,
                     "problem_at": reading.get("problem_at"),
                     "plan": prefs.plans.get(key, data.get("plan")), "base": base,
                     "usd": prefs.overrides.get(key, base), "manual": key in prefs.overrides})
    total = sum(x["usd"] or 0 for x in rows) + sum(extra.usd for extra in prefs.extras)
    ai = tokens.summary(meter or {}, now, prefs, days)
    ai["subscription"] = prefs.subscription
    return {"rows": rows, "days": days, "total": total, "trial": trial, "month": now.strftime("%Y-%m"), "ai": ai,
            "suppliers": suppliers.summary(meter or {}, now, prefs, days),
            "missing": sum(x["usd"] is None for x in rows)}


def _suppliers(view):
    return {"suppliers": view["monthly"], "supplier_gaps": view["unpriced"]}


def close_month(book, meter):
    """Update only the AI and supplier parts. Keep the archived cloud figures, and price the calls as that month did: at
    the supplier prices and exchange rate saved with it, not today's. A month closes again for each late call, and for each
    pass or change of settings until the next month's first call."""
    month = meter["month"]
    year, number = map(int, month.split("-"))
    days = monthrange(year, number)[1]
    end = datetime(year, number, days, 23, 59, 59, tzinfo=timezone.utc)
    prefs = effective(book.get("preferences", {}))
    history = book.setdefault("history", {})
    entry = history.setdefault(month, {"missing": len(ORDER), "trial": None, "total": 0,
                                       "fx": prefs.fx, "at": end.isoformat(), "subscription": prefs.subscription})
    prefs.fx = entry["fx"]
    prefs.supplier_prices = entry.setdefault("supplier_prices", prefs.supplier_prices)
    prefs.production_model = entry.get("production_model", prefs.production_model)
    prefs.volume = entry.get("volume", prefs.volume)
    ai = tokens.summary(meter, end, prefs, days)
    entry.update(**_suppliers(suppliers.summary(meter, end, prefs, days)), ai=ai["monthly"], production=ai["production"],
                 partial=bool(ai["missing"] or any(row["actual"] is None or row["production"] is None
                                                  for row in ai["groups"])))
    book["history"] = dict(sorted(history.items())[-12:])


def _cloud(view, entry, prefs):
    """The month's cloud figures. A service that can't be read any more keeps the amount this month last had for it,
    so a failure at the end of a month never rewrites that month's total as if the service cost nothing."""
    before = entry.get("cloud", {})
    amounts, trial = {}, view["trial"]
    for row in view["rows"]:
        amounts[row["key"]] = before.get(row["key"]) if row["usd"] is None and row["state"] in UNREAD else row["usd"]
        if row["key"] == "railway" and trial is None and row["state"] in UNREAD:
            trial = entry.get("trial")
    return {"cloud": amounts, "trial": trial, "missing": sum(v is None for v in amounts.values()),
            "total": sum(v or 0 for v in amounts.values()) + sum(extra.usd for extra in prefs.extras)}


def record_month(book, now, meter):
    if meter and meter["month"] < now.strftime("%Y-%m"):
        close_month(book, meter)
    prefs = effective(book.get("preferences", {}))
    view = snapshot(book.get("readings", {}), prefs, now, meter)
    history = book.setdefault("history", {})
    history[view["month"]] = _cloud(view, history.get(view["month"], {}), prefs)
    ai = view["ai"]
    history[view["month"]].update(**_suppliers(view["suppliers"]), supplier_prices=prefs.supplier_prices, fx=prefs.fx,
                                  at=now.isoformat(), ai=ai["monthly"], production=ai["production"],
                                  production_model=prefs.production_model, volume=prefs.volume,
                                  subscription=prefs.subscription, partial=bool(ai["missing"] or any(
                                      row["actual"] is None or row["production"] is None for row in ai["groups"])))
    book["history"] = dict(sorted(history.items())[-12:])
