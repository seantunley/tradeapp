"""Meter SDK responses, never user text. The context follows one async call, including its SDK tasks."""
import asyncio
import contextlib
import contextvars
import logging
import re
from datetime import datetime, timezone

import docstore

# USD per million, standard tier. Uncached input, cache read, output, five-minute write, one-hour write.
TEXT = {
    "gpt-5.2": (1.75, .175, 14, 0, 0),
    "claude-opus-5-5": (4, .20, 20, 5, 8),
    "claude-sonnet-5-5": (2, .10, 10, 2.5, 4),
    "claude-haiku-5-5": (.10, .01, .50, .125, .20),
}
COUNTS = ("input", "cached", "output", "write5", "write60")
PURPOSES = ("market_analysis", "tyre_estimate", "vehicle_insights", "ad_blurb", "licence_disc")
_current = contextvars.ContextVar("cost_capture", default=None)
log = logging.getLogger(__name__)


def get(obj, key, default=None):
    return obj.get(key, default) if isinstance(obj, dict) else getattr(obj, key, default)


def count(obj, key, required=False):
    n = get(obj, key)
    if n is None and not required:
        return 0
    if type(n) is not int or not 0 <= n < 100_000_000:
        raise ValueError()
    return n


def usage(provider, obj):
    write5 = write60 = 0
    if provider == "gemini":
        inputs = count(obj, "prompt_token_count", True)
        cached = count(obj, "cached_content_token_count")
        output = count(obj, "candidates_token_count", True) + count(obj, "thoughts_token_count")
    elif provider == "anthropic_api":
        inputs = count(obj, "input_tokens", True)
        output = count(obj, "output_tokens", True)
        cached = count(obj, "cache_read_input_tokens")
        creation = get(obj, "cache_creation")
        write60 = count(creation, "ephemeral_1h_input_tokens")
        write5 = count(obj, "cache_creation_input_tokens") - write60
        inputs += cached  # Anthropic reports cache reads separately from regular input.
    else:
        a, b = ("prompt_tokens", "completion_tokens") if provider == "openai_api" else ("input_tokens", "output_tokens")
        inputs, output = count(obj, a, True), count(obj, b, True)
        cached = count(get(obj, a + "_details"), "cached_tokens")
    if inputs < cached or write5 < 0 or not inputs + output + write5 + write60:
        raise ValueError()
    return dict(zip(COUNTS, (inputs - cached, cached, output, write5, write60)))


def observe(obj, answered):
    """Copy numbers before fulfilment checks: refused and truncated answers can still incur charges."""
    row = _current.get()
    if row is None:
        return
    try:
        if isinstance(answered, str) and answered:
            row["model"] = safe_model(answered)
        row["counts"] = usage(row["provider"], obj)
    except Exception:  # silent-ok: incompatible usage is counted as a metering gap
        row["counts"] = None


def safe_model(name):
    from services.chatgpt_protocol import MODELS
    allowed = [*TEXT, "gemini-3.8-flash", *(m for m, _ in MODELS)]
    for model in allowed:
        if isinstance(name, str) and re.fullmatch(re.escape(model) + r"(?:-\d{4}-?\d{2}-?\d{2})?", name):
            return model
    return "other"


@contextlib.asynccontextmanager
async def capture(provider, model, purpose):
    from core.running_costs import store
    if not store.owner_id():
        yield
        return
    row = {"provider": provider, "model": safe_model(model),
           "purpose": purpose if purpose in PURPOSES else "other", "counts": None}
    token = _current.set(row)
    try:
        yield
    finally:
        _current.reset(token)
        try:
            async with asyncio.timeout(.8):
                await persist(row, datetime.now(timezone.utc))
        except Exception:  # silent-ok: preserve the supplier result, flag lost accounting independently
            log.warning("Cost meter unavailable. Token totals may be incomplete.")


async def persist(row, now):
    from core.running_costs import store
    # Separate from owner settings so a call cannot overwrite a concurrent budget edit or a provider refresh.
    async with docstore.transaction(store.db, lock=store.identity() + "-tokens"):
        book = await store.read("-tokens")
        month = now.strftime("%Y-%m")
        if book.get("month") != month:
            book = {"month": month, "start": now.date().isoformat(), "groups": {}}
        labels = {k: row[k] for k in ("provider", "model", "purpose")}
        counts = row["counts"]
        long = bool(counts and
                    sum(counts[k] for k in ("input", "cached", "write5", "write60")) > 100000)
        key = "/".join(labels.values()) + ("/long" if long else "")
        entry = book["groups"].setdefault(key, {**labels, "long": long, "calls": 0, "missing": 0,
                                                **dict.fromkeys(COUNTS, 0)})
        entry["calls"] += 1
        if counts is None:
            entry["missing"] += 1
        else:
            for k in COUNTS:
                entry[k] += counts[k]
        book["last"] = now.isoformat()
        await store.write(book, "-tokens")


def prices(model, month, long=False):
    if model == "gemini-3.8-flash":
        return (.75, .075, 3.75, 0, 0) if month < "2027-01" else (1.5, .15, 7.5, 0, 0)
    if model == "claude-haiku-5-5" and long:
        return (.50, .05, 2.50, .625, 1)
    return TEXT.get(model)


def price(entry, rates):
    return sum(entry[k] * amount for k, amount in zip(COUNTS, rates)) / 1_000_000


def summary(book, now, prefs, days):
    """Use measured token volumes as proxies. Do not assume cache hits when changing provider."""
    month = now.strftime("%Y-%m")
    if book.get("month") != month:
        return {"groups": [], "monthly": None, "production": None, "missing": 0}
    groups, missing = [], 0
    elapsed = now.day - int(book["start"][-2:]) + 1
    for entry in book["groups"].values():
        model = entry["model"]
        rates = prices(model, month, entry["long"])
        sub = entry["provider"] == "chatgpt"
        observed = entry["calls"] > entry["missing"]
        actual = (0. if sub else price(entry, rates) if rates else None) if observed else None
        if entry["provider"] == "gemini" or (not sub and model == prefs.production_model):
            production = actual
        else:
            rates_to = prices(prefs.production_model, month, entry["long"])
            inputs = sum(entry[k] for k in ("input", "cached", "write5", "write60"))
            production = (inputs * rates_to[0] + entry["output"] * rates_to[2]) / 1e6 if observed else None
        groups.append({**entry, "actual": actual, "production": production, "rates": None if sub else rates})
        missing += entry["missing"]
    def projection(field):
        values = [g[field] for g in groups if g[field] is not None]
        return sum(values) * days / elapsed if values else None
    api = projection("production")
    return {"groups": groups, "start": book["start"], "last": book["last"], "elapsed": elapsed,
            "monthly": projection("actual"), "production": api * prefs.volume if api is not None else None,
            "missing": missing}
