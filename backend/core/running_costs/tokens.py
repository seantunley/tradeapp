"""Meter SDK responses, never user text. The context follows one async call, including its SDK tasks."""
import asyncio
import contextlib
import contextvars
import logging
import math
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
PURPOSES = ("market_analysis", "tyre_estimate", "vehicle_insights", "ad_blurb", "licence_disc", "inspection_conditions",
            "inspection_photo", "inspection_live", "recon_research", "recon_photo")
# Standard web search tool, USD 10 per 1,000 calls plus tokens, reviewed 20 December 2026.
SEARCH_USD = .01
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
        if row["purpose"] == "recon_research":
            row["web_search_calls"] = count(obj, "web_search_calls", True)
    except Exception:  # silent-ok: incompatible usage is counted as a metering gap
        row["counts"] = None


def safe_model(name):
    from services.chatgpt_protocol import MODELS
    allowed = [*TEXT, "gpt-live-1.1", "gpt-live-1.2", "gemini-3.8-flash", *(m for m, _ in MODELS)]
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
        enqueue(row, datetime.now(timezone.utc))


def live_duration(obj):
    """Provider terminal counters only; never infer usage from elapsed wall time."""
    def seconds(name):
        value = get(obj, name)
        if type(value) not in (int, float) or not math.isfinite(value) or not 0 <= value <= 7200:
            raise ValueError()
        return value
    total = seconds("seconds")
    if get(obj, "active_seconds") is None and get(obj, "paused_seconds") is None:
        # Without a breakdown, keep the duration but do not infer the price.
        return {"seconds": total, "active_seconds": None, "paused_seconds": None}
    active, paused = seconds("active_seconds"), seconds("paused_seconds")
    if abs(total - active - paused) > 1:
        raise ValueError()
    return {"seconds": total, "active_seconds": active, "paused_seconds": paused}


def record_live(model, obj, *, video_seconds=0):
    from core.running_costs import store
    if not store.owner_id():
        return
    try:
        duration = live_duration(obj)
        # Camera transitions are server-timed estimates, never a substitute for provider usage.
        duration["estimated_video_seconds"] = min(duration["seconds"], video_seconds) if video_seconds is not None else None
    except (ValueError, TypeError, OverflowError):
        duration = None
    enqueue({"provider": "openai_api", "model": safe_model(model), "purpose": "inspection_live",
             "counts": None, "duration": duration}, datetime.now(timezone.utc))


# One bounded buffer per API worker. No database wait while the caller holds an AI slot.
_pending = []
_writer = None


def enqueue(row, now):
    global _writer
    if len(_pending) >= 4096:
        log.warning("Token buffer full. Usage totals may be incomplete.")
        return
    _pending.append((row, now))
    if _writer is None or _writer.done():
        # Do not inherit the request's docstore transaction, actor or credentials.
        _writer = asyncio.create_task(drain(), context=contextvars.Context(), name="cost-token-flush")


async def drain():
    while _pending:
        await asyncio.sleep(.25)
        batch = _pending[:]
        _pending.clear()
        try:
            async with asyncio.timeout(5):
                await persist(batch)
        except Exception:  # silent-ok: an uncertain commit cannot safely be replayed
            log.warning("Token batch unavailable. Usage totals may be incomplete.")


async def flush():
    if _writer and not _writer.done():
        await asyncio.shield(_writer)


def accumulate(book, row, now):
    book["last"] = max(book.get("last", ""), now.isoformat())
    if "supplier" in row:
        from core.running_costs import suppliers
        suppliers.add(book, row, now)
        return
    labels = {k: row[k] for k in ("provider", "model", "purpose")}
    counts = row["counts"]
    long = bool(counts and
                sum(counts[k] for k in ("input", "cached", "write5", "write60")) > 100000)
    key = "/".join(labels.values()) + ("/long" if long else "")
    entry = book["groups"].setdefault(key, {**labels, "long": long, "calls": 0, "missing": 0,
                                            **dict.fromkeys(COUNTS, 0)})
    entry["calls"] += 1
    if row["purpose"] == "recon_research":
        entry["web_search_calls"] = entry.get("web_search_calls", 0) + row.get("web_search_calls", 0)
    if row["purpose"] == "inspection_live":
        duration = row.get("duration")
        entry.setdefault("seconds", 0)
        entry.setdefault("active_seconds", 0)
        entry.setdefault("paused_seconds", 0)
        entry.setdefault("unclassified_seconds", 0)
        if duration is None:
            entry["missing"] += 1
        else:
            entry["seconds"] += duration["seconds"]
            video = duration.get("estimated_video_seconds", 0)
            if video is None:
                entry["video_unknown"] = entry.get("video_unknown", 0) + 1
            elif video:
                entry["estimated_video_seconds"] = entry.get("estimated_video_seconds", 0) + video
            if duration["active_seconds"] is None:
                entry["unclassified_seconds"] += duration["seconds"]
            else:
                entry["active_seconds"] += duration["active_seconds"]
                entry["paused_seconds"] += duration["paused_seconds"]
    elif counts is None:
        entry["missing"] += 1
    else:
        for k in COUNTS:
            entry[k] += counts[k]


async def persist(batch):
    from core.running_costs import store
    from core.running_costs.model import close_month
    # One lock order across daily collection, preference edits and month-end closure.
    async with docstore.transaction(store.db, lock=store.identity()):
        book = await store.read("-tokens")
        history = None
        for row, now in batch:
            month = now.strftime("%Y-%m")
            if book.get("month", "") < month:
                previous = None
                if book:
                    history = history or await store.read()
                    book.pop("previous", None)
                    close_month(history, book)
                    previous = book
                start = month + "-01" if previous else now.date().isoformat()
                book = {"month": month, "start": start, "groups": {}, "previous": previous,
                        **({"suppliers": {}, "suppliers_from": start} if previous and "suppliers" in previous else {})}
            if month == book["month"]:
                accumulate(book, row, now)
            elif (book.get("previous") or {}).get("month") == month:
                # A replica can flush a December batch after another replica starts January.
                accumulate(book["previous"], row, now)
                history = history or await store.read()
                close_month(history, book["previous"])
            else:
                log.warning("Late token batch outside retained period.")
        if history is not None:
            await store.write(history)
        await store.write(book, "-tokens")


def prices(model, month, long=False):
    if model == "gemini-3.8-flash":
        return (.75, .075, 3.75, 0, 0) if month < "2027-01" else (1.5, .15, 7.5, 0, 0)
    if model == "claude-haiku-5-5" and long:
        return (.50, .05, 2.50, .625, 1)
    return TEXT.get(model)


def price(entry, rates):
    return sum(entry[k] * amount for k, amount in zip(COUNTS, rates)) / 1_000_000


def elapsed_days(start, now):
    """Hours, not calendar days: counting today as a whole day made every forecast too low until the day was over.
    Never under one day, so the first calls of a month aren't multiplied by hundreds."""
    since = datetime.fromisoformat(start).replace(tzinfo=timezone.utc)
    return max(1., round((now - since).total_seconds() / 3600) / 24)


def summary(book, now, prefs, days):
    """Use measured token volumes as proxies. Do not assume cache hits when changing provider."""
    month = now.strftime("%Y-%m")
    if book.get("month") != month:
        return {"groups": [], "monthly": None, "production": None, "missing": 0}
    groups, missing = [], 0
    elapsed = elapsed_days(book["start"], now)
    for entry in book["groups"].values():
        model = entry["model"]
        if entry["purpose"] == "inspection_live":
            # GPT-Live 1.2 camera adds USD 0.02/min while sharing (2026-12-30).
            # Total-only reports are conservatively priced at the active rate.
            voice_rates = (.05, .02) if model in ("gpt-live-1.2", "gpt-live-1.1") else None
            observed = entry["calls"] > entry["missing"]
            actual = ((entry["active_seconds"] + entry["unclassified_seconds"]) * voice_rates[0]
                      + entry["paused_seconds"] * voice_rates[1]) / 60 if voice_rates and observed else None
            # The production text-model selector does not replace this voice model.
            if actual is not None and model == "gpt-live-1.2":
                actual += entry.get("estimated_video_seconds", 0) * .02 / 60
            groups.append({**entry, "actual": actual, "production": actual, "rates": None,
                           "voice_rates": voice_rates})
            missing += entry["missing"]
            missing += entry.get("video_unknown", 0)
            continue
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
        if entry["purpose"] == "recon_research":
            fee = entry.get("web_search_calls", 0) * SEARCH_USD
            actual = actual + fee if actual is not None else None
            production = production + fee if production is not None else None
        groups.append({**entry, "actual": actual, "production": production, "rates": None if sub else rates})
        missing += entry["missing"]
    def projection(field):
        values = [g[field] for g in groups if g[field] is not None]
        return sum(values) * days / elapsed if values else None
    api = projection("production")
    return {"groups": groups, "start": book["start"], "last": book["last"], "elapsed": elapsed,
            "monthly": projection("actual"), "production": api * prefs.volume if api is not None else None,
            "missing": missing}
