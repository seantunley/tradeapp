"""Outvin multi-make VIN datacard client (outvin.com).

Vendor: outvin.com — professional VIN decoder covering 30+ makes (same
operator family as bimmer.work / mb.vin / mbtools). Auth is HTTP Basic
with the dealership's Outvin login credentials (email + password).

Endpoint (v1.0.3):
    GET https://www.outvin.com/api/v1/vehicle/{VIN}
    Authorization: Basic base64(email:password)

Response envelope::

    {
      "available_requests": 14,     # remaining quota — we log this on every call
      "data": {
        "vehicle": {
          "vin": "…",
          "make": {"id": 3, "make": "Mercedes-Benz", "brandCode": "mercedes-benz"},
          "stream_map": {
            "production_date": {stream_result: "2023-12-01", translation:{translation_en:"Production date"}, ...},
            "model_name":      {stream_result: {"20678": {"description": "Mercedes-AMG C 43 4MATIC Sedan", ...}}, ...},
            "series":          {stream_result: {"…": {"description":"…"}}},
            "generation":      {…},
            "body_type":       {…},
            "type_code":       {stream_result: "42DT", …},   # scalar
            "engine_code":     {stream_result: "B58D", …},
            "system_power":    {stream_result: 285, …},
            "fuel_type":       {…},
            "displacement":    {stream_result: "2.00", …},
            "drive_type":      {…},
            "steering_side":   {…},
            "color_code":      {stream_result:{…"description":"Alpinweiss 3"}},
            "interior_code":   {…"description":"Leather Vernasca black seam blue"},
            "transmission_type":{…},
            "options":         {stream_result: { "7502":{"description":"M leather steering wheel"}, … }},
            "transmission_code":{…}
          }
        }
      }
    }

Every `stream_map` entry has the SAME shape — the actual value lives at
``stream_result`` and can be:
  * a **scalar** (string / number / bool) for simple fields.
  * a **dict of length 1** wrapping the selected option — pluck the
    ``description`` (or the record's ``code``) from the single value.
  * a **dict of many keys** — that's the ``options`` block, each value
    being an option record with a ``description``.
  * an **empty list ``[]``** — data unavailable for this VIN.
  * a **literal ``False``** — likewise unavailable.

We normalise this into the same shape the existing valuation-PDF / AI
market-analysis / mobile UI already know how to render for ``bimmer_spec``
and ``mb_spec`` — just a new payload under ``sub.outvin_spec``.
"""

from __future__ import annotations

import base64
import logging
import os
import re
import time
from typing import Any, Optional

import httpx

logger = logging.getLogger("outvin")

OUTVIN_API_BASE = os.environ.get("OUTVIN_API_BASE", "https://www.outvin.com/api/v1").rstrip("/")
OUTVIN_USERNAME = os.environ.get("OUTVIN_USERNAME", "")
OUTVIN_PASSWORD = os.environ.get("OUTVIN_PASSWORD", "")
# What a dealer is told. Never the vendor's name or an exception's text: dealers must not learn who supplies the
# data (owner, 5 December 2026). NOT_SET_UP: this server has no account (#368); OUTVIN_API_BASE has a default, so
# the username and password are what "set up" means.
NOT_SET_UP = "Factory options reports aren't available right now. Nothing was ordered or charged."
UNAVAILABLE = "The factory options report couldn't be fetched just now. Nothing was charged. Try again later."


# After a failed or empty answer the same VIN is not sent to the supplier again for this long: the order box stays open
# after a failure, and on 25 December one car was sent six times in two minutes, two of them refused with a 429 (#1579).
# ponytail: in this server's memory, as the API runs one worker; a restart forgets it.
HOLD_S = 300
_held: dict[str, tuple[float, dict[str, Any]]] = {}


def configured() -> bool:
    return bool(OUTVIN_USERNAME and OUTVIN_PASSWORD)

# The 30+ marques Outvin's homepage lists as "Active brands" (read 29 December 2026: Volkswagen, Audi, Skoda and Seat
# are gone from it, #1601). core/report_catalog.py and the app's useVehicleIdentity.ts hold the same list. Kept in
# TITLE-case here so we can compare case-insensitively at the call
# site. Keep this list broad; the make-guard is defensive.
OUTVIN_SUPPORTED_MAKES: list[str] = [
    "Mercedes-Benz", "BMW", "Mini", "Lexus", "Toyota", "Volvo", "Opel",
    "Renault", "Dacia", "Lancia",
    "Land Rover", "Jaguar", "Polestar", "Peugeot", "Nissan",
    "Citroen", "Kia", "Hyundai", "Mazda", "DS", "Ford", "Chrysler",
    "Dodge", "Jeep", "Fiat", "Alfa Romeo", "Smart", "Chevrolet", "GMC",
    "Cadillac", "Buick", "Hummer", "Tesla",
]


def _normalise_make_for_compare(m: str) -> str:
    if not m:
        return ""
    return (
        m.upper()
        .replace(" ", "")
        .replace("-", "")
        .replace("_", "")
        .strip()
    )


_SUPPORTED_KEYS = {_normalise_make_for_compare(x) for x in OUTVIN_SUPPORTED_MAKES}
# Extra spellings — historical variants stored in the DB.
_SUPPORTED_KEYS.update({
    _normalise_make_for_compare("MERCEDES"),
    _normalise_make_for_compare("MERCEDES AMG"),
    _normalise_make_for_compare("MERCEDES-AMG"),
    _normalise_make_for_compare("MERCEDES-MAYBACH"),
    _normalise_make_for_compare("MAYBACH"),
    _normalise_make_for_compare("ALFA"),          # short-form the trade often uses
    _normalise_make_for_compare("LANDROVER"),
    _normalise_make_for_compare("RANGE ROVER"),   # Range Rover models classified under Land Rover on Outvin
    _normalise_make_for_compare("CHEVY"),
})


def is_outvin_supported_make(make: str | None) -> bool:
    """True when the SA-market spelling of ``make`` maps to an Outvin
    marque. Case- and punctuation-insensitive."""
    if not make:
        return False
    return _normalise_make_for_compare(make) in _SUPPORTED_KEYS


def _refusal(r: httpx.Response) -> str:
    """Why a 429, in fixed words: the vendor's own text could hold anything and reaches the log and the alert."""
    said = r.text.lower() if r.text else ""
    why = ("quota or credits used up" if re.search(r"quota|credit|subscription|(daily|monthly) limit", said)
           else "too many requests in a short time" if re.search(r"too many|rate.?limit|throttl|slow down", said)
           else "no known reason given")
    wait = (r.headers.get("retry-after") or "").strip()
    return f"outvin: refused with 429, {why}; retry after {f'{int(wait)} s' if re.fullmatch('[0-9]{1,6}', wait) else 'not given'}"


async def _fetch_raw(vin: str) -> dict[str, Any]:
    """GET the raw Outvin payload. Never leaks the password into logs.

    Retries once on transient upstream errors (502/504/read timeout) —
    Outvin's origin sits behind Cloudflare and periodically 502s while
    the origin cold-starts. A single retry with a short backoff usually
    clears it. Repeated 5xx after retry is surfaced as ``not_found`` so
    the dealer sees the friendly "no data available" toast instead of
    a scary error (no charge either way; caller decides).
    """
    if not (OUTVIN_USERNAME and OUTVIN_PASSWORD):
        raise RuntimeError(
            "outvin: OUTVIN_USERNAME / OUTVIN_PASSWORD not configured."
        )
    creds = f"{OUTVIN_USERNAME}:{OUTVIN_PASSWORD}".encode("utf-8")
    auth_hdr = "Basic " + base64.b64encode(creds).decode("ascii")
    url = f"{OUTVIN_API_BASE}/vehicle/{vin}"
    headers = {"Authorization": auth_hdr, "Accept": "application/json"}

    last_status: int | None = None
    import asyncio as _asyncio
    for attempt in range(2):
        try:
            async with httpx.AsyncClient(timeout=25.0) as h:
                r = await h.get(url, headers=headers)
            last_status = r.status_code

            if r.status_code == 200:
                try:
                    return r.json()
                except Exception:  # never the body: this text reaches the log and the alert
                    raise RuntimeError("outvin: answered 200 with a body that isn't JSON") from None

            if r.status_code in (401, 403):
                raise RuntimeError(
                    f"outvin auth error {r.status_code} — check OUTVIN_USERNAME/PASSWORD."
                )
            if r.status_code == 404:
                return {"__outvin_status__": "not_found"}
            if r.status_code == 402:
                # Vendor-reported "Payment Required" — the Outvin
                # subscription has run out of credits. Distinct from 429
                # (rate-limit) because 402 needs a manual top-up on
                # outvin.com and the caller can't retry their way out.
                raise RuntimeError(
                    "outvin: no API credits remaining on your subscription. "
                    "Top up at https://www.outvin.com/dashboard "
                    "(or contact support@outvin.com) before ordering more decodes."
                )
            if r.status_code == 429:
                raise RuntimeError(_refusal(r))
            if 500 <= r.status_code < 600:
                # Transient origin/gateway error. Retry once, then give up
                # gracefully with a "not_found"-like signal so the caller
                # renders "no data available for this VIN" instead of a
                # red error.
                logger.warning(
                    "outvin: transient upstream %s on attempt %d",
                    r.status_code, attempt + 1,
                )
                if attempt == 0:
                    await _asyncio.sleep(1.5)
                    continue
                return {
                    "__outvin_status__": "not_found",
                    "__outvin_transient__": True,
                    "__upstream_status__": r.status_code,
                }
            # Any other non-2xx we haven't classified.
            raise RuntimeError(f"outvin: unexpected status {r.status_code}")
        except (httpx.TimeoutException, httpx.NetworkError) as e:
            last_status = -1
            logger.warning("outvin: %s on attempt %d", type(e).__name__, attempt + 1)
            if attempt == 0:
                await _asyncio.sleep(1.5)
                continue
            # Repeated network failure — treat like transient upstream,
            # surface as "not_found" so the dealer isn't blocked by a
            # red error and isn't charged.
            return {
                "__outvin_status__": "not_found",
                "__outvin_transient__": True,
                "__upstream_status__": -1,
            }

    # Should never reach here — the loop always returns or raises.
    return {
        "__outvin_status__": "not_found",
        "__outvin_transient__": True,
        "__upstream_status__": last_status or -1,
    }


# ---------------------------------------------------------------------------
# stream_map decoding helpers
# ---------------------------------------------------------------------------
def _stream_result_display(entry: Any) -> Optional[str]:
    """Extract a human-readable value from a single stream_map entry.

    Handles the four shapes documented in the module docstring:
      * scalar (str/int/float/bool)  → returned verbatim (bools/False → None)
      * empty list ``[]``            → None
      * dict of length 1 wrapping a
        record with ``description``  → the description string
      * anything else                → best-effort ``str(...)``
    """
    if entry is None:
        return None
    val = entry.get("stream_result") if isinstance(entry, dict) else entry
    if val is False or val is None or val == []:
        return None
    if isinstance(val, (int, float)):
        return str(val)
    if isinstance(val, str):
        s = val.strip()
        return s or None
    if isinstance(val, dict):
        if not val:
            return None
        # Single-value dict — pluck description / code from the sole record.
        rec = next(iter(val.values()))
        if isinstance(rec, dict):
            desc = rec.get("description") or rec.get("code") or rec.get("value")
            if desc and isinstance(desc, str):
                return desc.strip() or None
        return None
    return None


def _normalise_datacard(raw: dict[str, Any]) -> dict[str, Any]:
    """Map the Outvin payload into the same shape the app already renders
    for ``bimmer_spec`` / ``mb_spec`` — see module docstring.

    Output shape::

        {
          "status": "ok",
          "provider": "outvin",
          "vin": "…",
          "make":      "Mercedes-Benz",
          "brand_code":"mercedes-benz",
          "model":     "Mercedes-AMG C 43 4MATIC Sedan",
          "series":    "C-Class",
          "generation":"W206",
          "body_type": "Sedan",
          "type_code": "206084",
          "engine_code": "M139m",
          "power_kw":  285,
          "fuel_type": "Petrol",
          "displacement": "2.00",
          "drive_type":"awd",
          "transmission":"automatic",
          "transmission_code": None,
          "colour":    "Alpinweiss 3",
          "interior":  "Leather Vernasca black seam blue",
          "production_date": "2023-12-01",
          "available_requests": 14,
          "options": [
            {"code": "7502", "kind": "OPT", "description": "M leather steering wheel"},
            …
          ],
          "options_total":      148,
          "options_with_desc":  148,
          "raw": {…}  # kept verbatim for the admin forensic view
        }
    """
    vehicle = ((raw.get("data") or {}).get("vehicle")) or {}
    make_obj = vehicle.get("make") or {}
    sm = vehicle.get("stream_map") or {}

    def sr(key: str) -> Optional[str]:
        return _stream_result_display(sm.get(key))

    # Options — the one field whose stream_result is a dict of MANY.
    options_out: list[dict[str, Any]] = []
    opts_entry = sm.get("options") or {}
    opts_res = opts_entry.get("stream_result") if isinstance(opts_entry, dict) else None
    if isinstance(opts_res, dict):
        for code_key, rec in opts_res.items():
            if not isinstance(rec, dict):
                continue
            desc = rec.get("description") or rec.get("code") or None
            if isinstance(desc, str):
                desc = desc.strip() or None
            options_out.append({
                "code": str(rec.get("code") or code_key or "").strip(),
                "kind": "OPT",       # Outvin doesn't split by SA/E/HO — everything is a plain option
                "description": desc,
            })

    # `system_power` on Outvin looks like kW (285 for X4 M40i ~= 285kW).
    power_kw: Optional[int] = None
    pw_raw = _stream_result_display(sm.get("system_power"))
    if pw_raw:
        try:
            power_kw = int(float(pw_raw))
        except (TypeError, ValueError):
            power_kw = None

    return {
        "status": "ok",
        "provider": "outvin",
        "vin": vehicle.get("vin"),
        "make": make_obj.get("make"),
        "brand_code": make_obj.get("brandCode"),
        "model": sr("model_name"),
        "series": sr("series"),
        "generation": sr("generation"),
        "body_type": sr("body_type"),
        "type_code": sr("type_code"),
        "engine_code": sr("engine_code"),
        "power_kw": power_kw,
        "fuel_type": sr("fuel_type"),
        "displacement": sr("displacement"),
        "drive_type": sr("drive_type"),
        "transmission": sr("transmission_type"),
        "transmission_code": sr("transmission_code"),
        "colour": sr("color_code"),
        "interior": sr("interior_code"),
        "steering_side": sr("steering_side"),
        "production_date": sr("production_date"),
        "available_requests": raw.get("available_requests"),
        "options": options_out,
        "options_total": len(options_out),
        "options_with_desc": sum(1 for o in options_out if o.get("description")),
        "raw": raw,
    }


async def fetch_outvin_spec(vin: str, *, hold: bool = True) -> dict[str, Any]:
    """Public entry — fetch + normalise Outvin's datacard for ``vin``. ``hold``: a dealer's order, which gets the last
    failed answer again for HOLD_S. A partner's call is always a real one: it is counted as one, and an outage is never
    kept for partners (#1459).

    Returns a dict with ``status`` ∈ {"ok","not_found","error"}. Never
    raises for expected failures.
    """
    if not vin:
        return {"status": "error", "error": "VIN is required."}
    vin = vin.strip().upper()
    if len(vin) < 11:
        return {"status": "error", "error": f"VIN {vin!r} looks too short."}
    if not configured():  # expected on a server without the account: a plain answer, not a logged failure
        return {"status": "error", "not_set_up": True, "error": NOT_SET_UP}

    if not hold:
        return await _ask(vin)
    now = time.monotonic()
    for old in [v for v, (until, _) in _held.items() if until <= now]:
        del _held[old]
    if vin in _held:
        return dict(_held[vin][1])
    got = await _ask(vin)
    if got.get("status") != "ok":
        _held[vin] = (time.monotonic() + HOLD_S, got)
    return got


async def _ask(vin: str) -> dict[str, Any]:
    """One lookup at the supplier and its answer in our words."""
    # Every "error" below reaches dealers, so none names the vendor or carries an exception's text (owner, 5 December
    # 2026). The logs keep the detail.
    try:
        raw = await _fetch_raw(vin)
    except Exception as e:
        # The reason is in the message, so the cockpit's alert carries it (#1575): our own words, or the error's type.
        logger.exception("outvin: raw fetch failed for VIN %s: %s", vin, e if type(e) is RuntimeError else type(e).__name__)
        return {"status": "error", "error": UNAVAILABLE}

    if raw.get("__outvin_status__") == "not_found":
        # Distinguish a genuine "no data on file" from a transient
        # upstream failure that we downgraded to not_found on retry
        # exhaustion — helps the app show a slightly better message
        # ("try again shortly" vs "not in dataset yet").
        if raw.get("__outvin_transient__"):
            us = raw.get("__upstream_status__")
            if not isinstance(us, int) or us < 100:  # no HTTP answer at all: a timeout or a network failure
                return {"status": "not_found", "transient": True,
                        "error": "The factory options report couldn't be fetched just now. Nothing was charged. "
                                 "Try again in a few minutes."}
            logger.warning("outvin: answered %s after retries for VIN %s", us, vin)
            return {
                "status": "not_found",
                "transient": True,  # not a "no records" answer: the order says to try again (#510 review)
                # The provider answers "try again later" (503) both when it is down and when the VIN belongs to a
                # make it doesn't cover (a Suzuki, 4 December 2026), so the message covers both.
                "error": (
                    "This VIN couldn't be decoded just now. Nothing was charged. If factory options are offered "
                    "for this make, try again in a few minutes; if not, trying again won't help."
                ),
            }
        return {
            "status": "not_found",
            "error": (
                "No factory options are on file for this VIN yet. Not all models are covered; try again in a few "
                "weeks. Nothing was charged."
            ),
        }

    veh = (raw.get("data") or {}).get("vehicle")
    if not isinstance(veh, dict) or not veh.get("vin"):
        logger.warning("outvin: empty payload for VIN %s", vin)
        return {
            "status": "not_found",
            "error": "No factory options are on file for this VIN. Nothing was charged.",
        }

    try:
        normalised = _normalise_datacard(raw)
    except Exception:
        logger.exception("outvin: normalise failed for VIN %s", vin)
        return {"status": "error", "error": UNAVAILABLE}

    logger.info(
        "outvin: decoded VIN=%s make=%s model=%s options=%d/%d (%d requests remaining)",
        vin,
        normalised.get("make"),
        normalised.get("model"),
        normalised.get("options_with_desc") or 0,
        normalised.get("options_total") or 0,
        normalised.get("available_requests") or -1,
    )
    return normalised
