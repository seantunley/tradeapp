"""What the AI market analysis is told about a vehicle: specs, condition, market values and comparable stock."""
from __future__ import annotations

import math
from core.sast import in_sast, sast_date  # every time shown is SAST (#671)
import re
from datetime import datetime, timezone
from typing import Optional

from core.config import logger
# Dealer answers reach the prompt only as the app's fixed choices: the write-up is shown to cover agents from
# other dealerships (core/cover_view), so nothing a dealer typed may be echoed into it.
from core.cover_view import ACCIDENT_TYPES, RECON_CATEGORIES, SERVICE_HISTORY


# ============ Market analysis (AI) ============
def _warranty_label(status: Optional[str], legacy_bool: Optional[bool]) -> str:
    """Human-readable label for the market-analysis prompt covering both the
    new `factory_warranty_status` / `maintenance_plan_status` fields and
    legacy bool submissions."""
    if status == "active":
        return "Active"
    if status == "expired":
        return "Expired"
    if legacy_bool is True:
        return "Active"
    if legacy_bool is False:
        return "Expired / None"
    return "Not answered"


def _zar(n: Optional[float]) -> str:
    """Format a Rand value as `R123 456` or `—` when null."""
    if n is None:
        return "—"
    try:
        return f"R{int(round(float(n))):,}".replace(",", " ")
    except (TypeError, ValueError):
        return "—"


def _read_at(epoch) -> str:
    try:
        at = in_sast(float(epoch))  # SAST (#671)
        return at.strftime("%Y-%m-%d %H:%M SAST") if at else "an unknown time"
    except (TypeError, ValueError, OverflowError, OSError):
        return "an unknown time"


def live_listings_lines(live: Optional[list]) -> list[str]:
    """The adverts read for this car (services.live_listings.estimate_comparables: same trim, fuel and gearbox, nothing
    stated that differs, within 3 years; how many leave the generation, drive or body unstated), as observed figures
    with their site and the time they were read; or a plain statement that there are none (#122: the AI can't browse,
    so it is never told it has seen adverts it hasn't)."""
    if not live:
        return ["- Live listings: none read for this vehicle, so there are no observed adverts. "
                "Estimate from the facts above only."]
    out = []
    for r in live:
        s = r["summary"]
        p, km = s.get("price") or {}, s.get("mileage_km") or {}
        bits = [f"{s['count']} adverts (stating this car's trim, fuel and gearbox, and no generation, drive or body "
                "that differs; within 3 years of its year)"]
        if s.get("unconfirmed"):  # #518/#519: an exact advert may leave these unstated
            bits.append(f"{s['unconfirmed']} of them don't state the generation, drive or body, so those are "
                        "unconfirmed")
        if p:
            bits.append(f"asking price min {_zar(p.get('min'))}, median {_zar(p.get('median'))}, "
                        f"max {_zar(p.get('max'))} ({s.get('priced')} priced)")
        if km:
            bits.append(f"mileage min {km.get('min'):,} km, average {km.get('avg'):,} km, max {km.get('max'):,} km")
        out.append(f"- Live listings read from {r['site']} at {_read_at(r.get('fetched_at'))}: {'; '.join(bits)}")
    return out


def _pos(n) -> Optional[float]:
    """A price the estimate may rest on: a finite number above zero (#371 review), else None."""
    if isinstance(n, bool):
        return None
    try:
        v = float(n)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) and v > 0 else None


def _price(p) -> Optional[dict]:
    """An adverts' asking-price summary with every figure valid (min <= median <= max), else None."""
    if not isinstance(p, dict):
        return None
    vals = {k: _pos(p.get(k)) for k in ("min", "median", "max")}
    if None in vals.values() or not vals["min"] <= vals["median"] <= vals["max"]:
        return None
    return {k: p[k] for k in ("min", "median", "max")}


def market_evidence(sub: dict, live: Optional[list], sources: Optional[dict] = None,
                    drive: Optional[str] = None) -> dict:
    """What a market estimate rests on, as the server read it (#122), stored with the estimate: the TransUnion values
    when the submission has valid ones, per site the verified adverts' figures (estimate_comparables) and when the site
    was read, each site's status (estimate_comparables' `sources`: no exact matches, no asking prices, switched
    off, couldn't be read), and the catalogue drive the adverts were matched with (None: unknown).

    Refresh semantics (#371 review): an estimate is as of these reads. It is never re-run on its own (a paid call,
    owner's rule): it goes out of date when one of its own fields or the delivered reports change, and otherwise
    stays, with each site's read time and the TransUnion look-up date said with it; the dealer's Refresh reads again.
    Over 30 days old it is still shown, marked as possibly out of date (routes/submission_ai.mark_aged, owner 8 Dec
    2026), so the dealer knows to refresh it."""
    tu = None
    trade, retail = _pos(sub.get("tu_values_trade")), _pos(sub.get("tu_values_retail"))
    if trade or retail:
        tu = {"trade": sub.get("tu_values_trade") if trade else None, "retail": sub.get("tu_values_retail") if retail else None,
              "fetched_at": str(sub["tu_values_fetched_at"]) if sub.get("tu_values_fetched_at") else None}
    adverts = [{"site": r["site"], "fetched_at": r.get("fetched_at"), "count": r["summary"]["count"],
                "unconfirmed": r["summary"].get("unconfirmed") or 0,
                "priced": r["summary"].get("priced") or 0, "price": _price(r["summary"].get("price")),
                "mileage_km": r["summary"].get("mileage_km")} for r in live or []]
    for a in adverts:
        if a["price"] is None:
            a["priced"] = 0
    return {"transunion": tu, "adverts": adverts, "sources": dict(sources or {}), "drive": drive}


def _adverts(n: int) -> str:
    return f"{n} advert{'' if n == 1 else 's'}"


def adverts_summary(ev: dict) -> str:
    """The live adverts behind an estimate, in the server's words from what it read (never the model's): counted as
    adverts, not cars (one car can be advertised on both sites), priced as asking prices, with when each was read."""
    if not ev["adverts"]:
        why = "; ".join(f"{site}: {status}" for site, status in (ev.get("sources") or {}).items())
        return "No live adverts for this trim were available, so no asking prices were used." + (f" ({why}.)" if why else "")
    parts = []
    for a in ev["adverts"]:
        bit = f"{a['site']}, read {_read_at(a['fetched_at'])}: {_adverts(a['count'])} for this trim within 3 years"
        if a.get("unconfirmed"):  # stated apart, never read as confirmed (#519 review)
            bit += f" ({a['unconfirmed']} not stating the generation, drive or body)"
        if a["price"]:
            p = a["price"]
            bit += (f", asking {_zar(p['min'])} to {_zar(p['max'])} (median {_zar(p['median'])}, "
                    f"{a['priced']} with a price)")
        parts.append(bit)
    return "; ".join(parts) + ". Asking prices are not sale prices" + (
        ", and a car can be advertised on more than one site." if len(parts) > 1 else ".")


def market_disclaimer(ev: dict) -> str:
    """The estimate's disclaimer, said by the server (never the model's own): what it rests on, naming TransUnion
    only when its values were there. Dealers see it on screen and in the PDF, so it never mentions AI (owner's rule,
    5 December 2026)."""
    base = "Estimate from the vehicle's details" + (" and TransUnion values" if ev["transunion"] else "")
    priced = [a["site"] for a in ev["adverts"] if a["price"]]
    if not priced:
        return f"{base}, not based on advertised prices."
    return f"{base}, weighed against advertised asking prices on {' and '.join(priced)}."


# Text the model may not state as fact: adverts it never saw (the server says what was read) and data-source names
# dealers never see. ponytail: a word list, sentence by sentence; a structured-output narrative replaces it if the
# model keeps finding other wording.
_ADVERT_TALK = re.compile(r"listing|listed|advert|\bads?\b|autotrader|auto trader|webuycars|we buy cars|cars\.co\.za"
                          r"|for sale|on sale|search|result set|kredo|truetrade|lightstone|cartrust", re.I)
_SENTENCES = re.compile(r"(?<=[.!?])\s+")


def enforce_evidence(analysis: dict, ev: dict) -> dict:
    """The model's answer held to the evidence (#122), whatever it wrote: no narrative sentence or key factor about
    adverts or sources (nor TransUnion when there were no TransUnion values); the adverts' summary, the asking-price
    range and the disclaimer from the server's figures; low confidence without any price evidence, and at most medium
    when every advert used leaves the generation, drive or body unconfirmed."""
    talk = _ADVERT_TALK if ev["transunion"] else re.compile(f"{_ADVERT_TALK.pattern}|transunion", re.I)
    for k in ("year_positioning", "mileage_positioning"):
        if isinstance(analysis.get(k), str):
            kept = " ".join(s for s in _SENTENCES.split(analysis[k]) if not talk.search(s))
            if kept:
                analysis[k] = kept
            else:
                analysis.pop(k)
    if isinstance(analysis.get("key_factors"), list):
        analysis["key_factors"] = [f for f in analysis["key_factors"] if not talk.search(str(f))]
    # The model's figures stay an estimate, never a measurement (#371 review): kept only when valid and in order;
    # the asking prices actually observed are kept apart, from the server's figures.
    rng = analysis.get("estimated_market_range_zar")
    if isinstance(rng, dict):
        low, typical, high = (_pos(rng.get(k)) for k in ("low", "typical", "high"))
        if None in (low, typical, high) or not low <= typical <= high:
            analysis.pop("estimated_market_range_zar")
    if "retail_price_estimate_zar" in analysis and _pos(analysis["retail_price_estimate_zar"]) is None:
        analysis.pop("retail_price_estimate_zar")
    prices = [a["price"] for a in ev["adverts"] if a["price"]]
    if prices:
        analysis["observed_asking_zar"] = {"low": min(p["min"] for p in prices), "high": max(p["max"] for p in prices)}
    else:
        analysis.pop("observed_asking_zar", None)
    # Thin evidence is low confidence: no TransUnion values and fewer than three priced adverts.
    if not ev["transunion"] and sum(a["priced"] for a in ev["adverts"] if a["price"]) < 3:
        analysis["confidence"] = "low"
    # Every advert used leaves the generation, drive or body unconfirmed: at most medium (owner, 8 Dec 2026).
    used = [a for a in ev["adverts"] if a["price"]]
    if used and all(a.get("unconfirmed", 0) >= a["count"] for a in used) and analysis.get("confidence") == "high":
        analysis["confidence"] = "medium"
    analysis["listings_summary"] = adverts_summary(ev)
    analysis["disclaimer"] = market_disclaimer(ev)
    return analysis


def _market_analysis_context(sub: dict, live: Optional[list] = None) -> str:
    """Build the enriched Vehicle-context block sent to GPT-5.2 for the
    market analysis. Combines everything the app already knows about the
    car — TransUnion and Kredo values, VIN accident history, BMW/JLR
    factory data, service history, paint & recon, and any live listings
    already read (`live`) — into a compact report so the model can ground
    its estimate. Missing pieces are omitted silently so the prompt stays
    tight for cars with limited data.
    """
    lines: list[str] = ["Vehicle:"]

    # -- Core identity & condition ---------------------------------------
    lines.append(f"- Make: {sub.get('make_name')}")
    lines.append(f"- Model: {sub.get('model_name')}")
    lines.append(f"- Derivative: {sub.get('derivative_name')}")
    lines.append(f"- Year of production: {sub.get('year')}")
    if sub.get("year_registered") and sub.get("year_registered") != sub.get("year"):
        lines.append(f"- Year registered: {sub.get('year_registered')}")
    try:
        km = int(sub.get("mileage") or 0)
        lines.append(f"- Mileage: {km:,} km")
        # Mileage per year vs SA average (~20,000 km/year is the common yardstick)
        yr = sub.get("year") or sub.get("year_registered")
        if yr:
            age = max(1, datetime.now(timezone.utc).year - int(yr))
            per_year = km / age
            avg_delta = per_year - 20000
            deviation = "typical"
            if avg_delta < -6000:
                deviation = f"below-average (~{int(per_year):,} km/yr)"
            elif avg_delta > 6000:
                deviation = f"above-average (~{int(per_year):,} km/yr)"
            else:
                deviation = f"average (~{int(per_year):,} km/yr)"
            lines.append(f"- Mileage vs SA average: {deviation}")
    except Exception:
        logger.warning("_market_analysis_context: handled failure, continuing with: pass", exc_info=True)
        pass
    lines.append(f"- Colour: {sub.get('colour')}")

    # Ratings: prefer granular scores when present, otherwise legacy overall
    ratings = []
    for key, label in (
        ("mechanical_condition", "Mechanical"),
        ("cosmetic_condition", "Cosmetic"),
        ("interior_condition", "Interior"),
        ("history_condition", "History"),
    ):
        val = sub.get(key)
        if val is not None:
            ratings.append(f"{label} {val}/10")
    if ratings:
        lines.append(f"- Condition ratings: {', '.join(ratings)}")
    elif sub.get("condition") is not None:
        lines.append(f"- Condition: {sub.get('condition')}/10")

    # -- Warranty & Maintenance Plan -------------------------------------
    # Beside an empty status the old yes/no answer means nothing was answered (#1613).
    legacy = None if "factory_warranty_status" in sub else sub.get("factory_warranty")
    lines.append(
        f"- Factory warranty: {_warranty_label(sub.get('factory_warranty_status'), legacy)}"
    )
    lines.append(
        f"- Maintenance plan: {_warranty_label(sub.get('maintenance_plan_status'), None)}"
    )
    lines.append(
        f"- Service plan: {_warranty_label(sub.get('service_plan_status'), None)}"
    )

    # -- Service history (dealer-declared) --------------------------------
    if sub.get("service_history") in SERVICE_HISTORY:
        lines.append(f"- Service history (declared): {sub['service_history']}")
    if sub.get("last_service_date"):
        lines.append(f"- Last service date: {sub['last_service_date']}")
    if sub.get("last_service_mileage"):
        lines.append(f"- Last service mileage: {sub['last_service_mileage']} km")

    # -- Paint & accident (dealer-declared) -------------------------------
    if sub.get("paint_evidence"):
        lines.append(
            f"- Paint evidence: Yes ({sub.get('paint_quality') or 'quality unrated'})"
        )
    else:
        lines.append("- Paint evidence: None reported")
    if sub.get("accident_damage"):
        types = [t for t in sub.get("accident_damage_types") or [] if t in ACCIDENT_TYPES]
        lines.append(
            f"- Dealer-declared accident damage: Yes ({', '.join(types) if types else 'unspecified'})"
        )
    else:
        lines.append("- Dealer-declared accident damage: None reported")

    # -- Reconditioning (money needed to retail-ready) --------------------
    recon_items = sub.get("reconditioning_items") or []
    recon_total = sub.get("reconditioning_total_zar")
    if recon_items or recon_total:
        cat_lines = []
        for r in recon_items:
            amt = r.get("amount_zar") or 0
            lbl = next((x for x in (r.get("category"), r.get("label")) if x in RECON_CATEGORIES), "Other")
            if amt:
                cat_lines.append(f"{lbl} {_zar(amt)}")
        cat_str = ", ".join(cat_lines) if cat_lines else "no line items"
        lines.append(
            f"- Reconditioning required: total {_zar(recon_total)} ({cat_str})"
        )

    # -- TransUnion values (the lookup the car is valued at) ---------------
    if sub.get("tu_values_trade") or sub.get("tu_values_retail"):
        when = f" (looked up {sast_date(sub['tu_values_fetched_at'])})" if sub.get("tu_values_fetched_at") else ""
        lines.append(f"- TransUnion values{when}: trade {_zar(sub.get('tu_values_trade'))}, "
                     f"retail {_zar(sub.get('tu_values_retail'))}")

    # -- Kredo TrueTrade values (SA industry benchmark) -------------------
    mv = sub.get("market_values") or {}
    if (mv.get("status") or "ok") == "ok" and (mv.get("retail_price_zar") or mv.get("adjusted_retail_zar")):
        lines.append("- Kredo TrueTrade values (SA benchmark for this M&M code):")
        if mv.get("mm_code"):
            lines.append(f"    · M&M code: {mv['mm_code']}")
        if mv.get("new_price_zar"):
            lines.append(f"    · Original list price: {_zar(mv['new_price_zar'])}")
        if mv.get("retail_price_zar"):
            lines.append(f"    · Book retail: {_zar(mv['retail_price_zar'])}")
        if mv.get("market_price_zar"):
            lines.append(f"    · Market: {_zar(mv['market_price_zar'])}")
        if mv.get("adjusted_retail_zar"):
            lines.append(f"    · Adjusted retail (this unit): {_zar(mv['adjusted_retail_zar'])}")
        if mv.get("adjusted_trade_zar"):
            lines.append(f"    · Adjusted trade (this unit): {_zar(mv['adjusted_trade_zar'])}")

    # -- Kredo CarTrust / VIN accident-claim history ----------------------
    kct = (sub.get("reports") or {}).get("kredo_cartrust") or {}
    ct_payload = kct.get("callback_payload") or {}
    ct_json_raw = ct_payload.get("cartrust_json") if ct_payload else None
    if isinstance(ct_json_raw, str):
        try:
            import json as _json_std
            ct_data = _json_std.loads(ct_json_raw)
        except Exception:
            logger.warning("_market_analysis_context: handled failure, continuing with: ct_data = None", exc_info=True)
            ct_data = None
    elif isinstance(ct_json_raw, dict):
        ct_data = ct_json_raw
    else:
        ct_data = None
    if ct_data:
        cc = ct_data.get("claim_count") or ct_data.get("accident_count")
        if cc is not None:
            lines.append(f"- Kredo CarTrust: {cc} recorded insurance/accident claim(s)")

    # Also consider VIN-history report if ordered
    for r in (sub.get("report_orders_snapshot") or []):
        if r.get("type") == "kredo_vin_history":
            data = r.get("result_data") or {}
            cc = data.get("claim_count")
            if cc is not None:
                lines.append(f"- Kredo VIN accident/claim history: {cc} claim(s) on file")

    # -- BMW factory options (Bimmervin) ---------------------------------
    bs = sub.get("bimmer_spec") or {}
    if bs:
        counts = bs.get("option_counts") or {}
        opts = bs.get("options") or []
        premium_hits = []
        opt_str_all = " ".join(str(o).lower() for o in opts) if opts else ""
        for keyword, label in [
            ("m sport", "M Sport package"),
            ("m-sport", "M Sport package"),
            ("sunroof", "Sunroof"),
            ("panorama", "Panoramic roof"),
            ("harman", "Harman/Kardon audio"),
            ("head-up", "Head-Up display"),
            ("head up", "Head-Up display"),
            ("adaptive cruise", "Adaptive cruise"),
            ("laser", "Laser headlights"),
            ("individual", "BMW Individual finish"),
        ]:
            if keyword in opt_str_all and label not in premium_hits:
                premium_hits.append(label)
        total_opts = counts.get("total") or len(opts)
        if total_opts:
            hits_str = f" — notable: {', '.join(premium_hits[:5])}" if premium_hits else ""
            lines.append(
                f"- BMW factory options (Bimmervin): {total_opts} options fitted{hits_str}"
            )

    # -- Mercedes factory options (mbtools.com) -------------------------
    ms = sub.get("mb_spec") or {}
    if isinstance(ms, dict) and ms.get("status") == "ok":
        mb_opts = ms.get("options") or []
        total_mb = int(ms.get("options_total") or len(mb_opts))
        described = int(ms.get("options_with_desc") or 0)
        # Surface the human-readable "salesTerm" entries so the AI can pick
        # up premium equipment (AMG packages, Burmester, etc.).
        premium_mb: list[str] = []
        keyword_map = [
            ("amg", "AMG package/trim"),
            ("burmester", "Burmester audio"),
            ("keyless go", "KEYLESS GO"),
            ("panoramic", "Panoramic sunroof"),
            ("mbux", "MBUX enhanced"),
            ("mercedes me", "Mercedes me connect"),
            ("distronic", "Distronic (adaptive cruise)"),
            ("head-up", "Head-Up display"),
            ("night", "Nightlighting / Night package"),
            ("driver's package", "Driver's package"),
        ]
        seen_terms: set[str] = set()
        for o in mb_opts:
            term = (o.get("description") or "").lower()
            if not term:
                continue
            for kw, label in keyword_map:
                if kw in term and label not in seen_terms:
                    seen_terms.add(label)
                    premium_mb.append(label)
        chassis = ms.get("series")
        chassis_str = f" (W{chassis} chassis)" if chassis else ""
        hits_str = f" — notable: {', '.join(premium_mb[:5])}" if premium_mb else ""
        lines.append(
            f"- Mercedes factory options (mbtools){chassis_str}: {total_mb} option codes"
            f" ({described} named){hits_str}"
        )

    # -- Outvin OEM datacard (any of 30+ makes) --------------------------
    # Outvin returns clean model / production / power / colour / interior
    # metadata plus a fully-named factory-option list, so we surface those
    # directly to the AI to sharpen its valuation reasoning on any make
    # (not just BMW / Merc where we have specialist decoders).
    os_ = sub.get("outvin_spec") or {}
    if isinstance(os_, dict) and os_.get("status") == "ok":
        ov_bits: list[str] = []
        mk = os_.get("make") or sub.get("make_name") or "vehicle"
        ov_bits.append(f"OEM VIN datacard: make={mk}")  # the analysis is shown to dealers: no data-source names
        if os_.get("model"): ov_bits.append(f"model={os_['model']}")
        if os_.get("production_date"): ov_bits.append(f"built={os_['production_date']}")
        if os_.get("engine_code"): ov_bits.append(f"engine_code={os_['engine_code']}")
        if os_.get("power_kw"): ov_bits.append(f"{os_['power_kw']}kW")
        if os_.get("displacement"): ov_bits.append(f"{os_['displacement']}L")
        if os_.get("colour"): ov_bits.append(f"colour={os_['colour']}")
        if os_.get("interior"): ov_bits.append(f"interior={os_['interior']}")
        ov_opts = os_.get("options") or []
        # Highlight premium items the AI should call out.
        premium_ov: list[str] = []
        keyword_map_ov = [
            ("panoramic", "Panoramic sunroof"),
            ("harman", "Harman/Kardon audio"),
            ("burmester", "Burmester audio"),
            ("bose", "Bose audio"),
            ("bang", "Bang & Olufsen audio"),
            ("head-up", "Head-Up display"),
            ("adaptive cruise", "Adaptive cruise"),
            ("lane keep", "Lane keeping"),
            ("360", "360° camera"),
            ("massage", "Massaging seats"),
            ("ventilated", "Ventilated seats"),
            ("m sport", "M Sport package"),
            ("amg", "AMG package/trim"),
            ("r-line", "R-Line trim"),
            ("gti", "GTI trim"),
            ("s-line", "S-Line trim"),
        ]
        seen_ov: set[str] = set()
        for o in ov_opts:
            term = (o.get("description") or "").lower()
            if not term:
                continue
            for kw, label in keyword_map_ov:
                if kw in term and label not in seen_ov:
                    seen_ov.add(label)
                    premium_ov.append(label)
        total_ov = len(ov_opts)
        if total_ov:
            hits = f" — notable: {', '.join(premium_ov[:6])}" if premium_ov else ""
            ov_bits.append(f"{total_ov} factory options{hits}")
        lines.append("- " + "; ".join(ov_bits))

    # -- JLR OSH service history (Land Rover / Range Rover / Jaguar) -----
    losh = sub.get("landrover_osh") or {}
    services = losh.get("services") or []
    if services or losh.get("alerts"):
        recent = services[0] if services else {}
        alerts = losh.get("alerts") or []
        parts = [f"{len(services)} JLR service records on file"]
        if recent.get("service_date"):
            parts.append(f"most recent {recent['service_date']}")
        if alerts:
            parts.append(f"{len(alerts)} active alert(s)")
        lines.append(f"- JLR Online Service History: {'; '.join(parts)}")

    lines += live_listings_lines(live)
    return "\n".join(lines) + "\n\nProvide the JSON market analysis for the South African market."
