"""Price only supported, recent evidence. USD amounts remain unrounded until displayed."""
from __future__ import annotations

from calendar import monthrange
from datetime import datetime, timezone
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from core import config
from core.running_costs import tokens

Provider = Literal["neon", "railway", "cloudflare", "aws", "postmark"]
Amount = Annotated[float, Field(ge=0, le=1_000_000, allow_inf_nan=False)]
Label = Annotated[str, Field(min_length=1, max_length=50, pattern=r"^[^\x00-\x1f\x7f]+$")]
ORDER = ("neon", "railway", "cloudflare", "aws", "postmark")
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
    neon_rate: Amount = .106
    trial_usd: Amount | None = None
    production_model: Literal["gpt-5.2", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"] = "gpt-5.2"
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
    if key == "railway" and data["plan"] == "Hobby":
        return max(5, data["app"] * days / 7)
    if key == "neon" and data["plan"] == "Launch":
        usd = 0.
        for project in data["projects"]:
            storage = project["root_branch_bytes_month"] + project.get("child_branch_bytes_month", 0)
            usd += (project["compute_unit_seconds"] / 3600 * prefs.neon_rate +
                    (storage * .35 + project.get("instant_restore_bytes_month", 0) * .20 +
                     project.get("snapshot_storage_bytes_month", 0) * .09) / 1e9) * days / 7
        transfer = sum(p.get("public_network_transfer_bytes", 0) for p in data["projects"])
        usd += max(0., transfer * days / 7e9 - 500) * .09
        return usd
    if key == "aws":
        return data["usage"] * days / 7
    return None


def snapshot(readings, prefs, now, meter=None):
    days = monthrange(now.year, now.month)[1]
    rows = []
    trial = prefs.trial_usd
    for key in ORDER:
        reading = readings.get(key, {"state": "pending"})
        data = reading.get("data", {})
        state = reading["state"]
        if state == "ok" and (now - datetime.fromisoformat(reading["at"])).total_seconds() > 36 * 3600:
            state = "stale"
        base = estimate(key, data, prefs, days) if state == "ok" else None
        if (key == "railway" and trial is None and state == "ok" and data.get("trial") is not None
                and data["plan"] == "Hobby"):
            # The Hobby minimum and included usage apply once, even when both projects run.
            trial = max(5, (data["app"] + data["trial"]) * days / 7) - base
        rows.append({"key": key, "state": state, "at": reading.get("at"), "data": data,
                     "plan": prefs.plans.get(key, data.get("plan")), "base": base,
                     "usd": prefs.overrides.get(key, base), "manual": key in prefs.overrides})
    total = sum(x["usd"] or 0 for x in rows) + sum(extra.usd for extra in prefs.extras)
    ai = tokens.summary(meter or {}, now, prefs, days)
    ai["subscription"] = prefs.subscription
    return {"rows": rows, "days": days, "total": total, "trial": trial, "month": now.strftime("%Y-%m"), "ai": ai,
            "missing": sum(x["usd"] is None for x in rows)}


def close_month(book, meter):
    """Update only the AI part. Keep the archived cloud figures and exchange rate."""
    month = meter["month"]
    year, number = map(int, month.split("-"))
    days = monthrange(year, number)[1]
    end = datetime(year, number, days, 23, 59, 59, tzinfo=timezone.utc)
    prefs = effective(book.get("preferences", {}))
    history = book.setdefault("history", {})
    entry = history.setdefault(month, {"missing": len(ORDER), "trial": None, "total": 0,
                                       "fx": prefs.fx, "at": end.isoformat(), "subscription": prefs.subscription})
    prefs.production_model = entry.get("production_model", prefs.production_model)
    prefs.volume = entry.get("volume", prefs.volume)
    ai = tokens.summary(meter, end, prefs, days)
    entry.update(ai=ai["monthly"], production=ai["production"],
                 partial=bool(ai["missing"] or any(row["actual"] is None or row["production"] is None
                                                  for row in ai["groups"])))
    book["history"] = dict(sorted(history.items())[-12:])


def record_month(book, now, meter):
    if meter and meter["month"] < now.strftime("%Y-%m"):
        close_month(book, meter)
    prefs = effective(book.get("preferences", {}))
    view = snapshot(book.get("readings", {}), prefs, now, meter)
    history = book.setdefault("history", {})
    history[view["month"]] = {k: view[k] for k in ("total", "trial", "missing")}
    ai = view["ai"]
    history[view["month"]].update(fx=prefs.fx, at=now.isoformat(), ai=ai["monthly"], production=ai["production"],
                                  production_model=prefs.production_model, volume=prefs.volume,
                                  subscription=prefs.subscription, partial=bool(ai["missing"] or any(
                                      row["actual"] is None or row["production"] is None for row in ai["groups"])))
    book["history"] = dict(sorted(history.items())[-12:])
