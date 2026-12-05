"""What the AI market analysis is told about a vehicle: specs, condition, market values and comparable stock."""
from __future__ import annotations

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
        return datetime.fromtimestamp(float(epoch), timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    except (TypeError, ValueError, OverflowError, OSError):
        return "an unknown time"


def live_listings_lines(live: Optional[list]) -> list[str]:
    """The adverts read for exactly this car (services.live_listings.estimate_comparables: same trim, generation and
    year), as observed figures with their site and the time they were read; or a plain statement that there are none
    (#122: the AI can't browse, so it is never told it has seen adverts it hasn't)."""
    if not live:
        return ["- Live listings: none read for this vehicle, so there are no observed adverts. "
                "Estimate from the facts above only."]
    out = []
    for r in live:
        s = r["summary"]
        p, km = s.get("price") or {}, s.get("mileage_km") or {}
        bits = [f"{s['count']} adverts (same trim and generation, within 3 years of this car's year)"]
        if p:
            bits.append(f"asking price min {_zar(p.get('min'))}, median {_zar(p.get('median'))}, "
                        f"max {_zar(p.get('max'))} ({s.get('priced')} priced)")
        if km:
            bits.append(f"mileage min {km.get('min'):,} km, average {km.get('avg'):,} km, max {km.get('max'):,} km")
        out.append(f"- Live listings read from {r['site']} at {_read_at(r.get('fetched_at'))}: {'; '.join(bits)}")
    return out


MARKET_NOTE = "Estimate from the vehicle's details and TransUnion values"


def market_disclaimer(comparables: Optional[list]) -> str:
    """The estimate's disclaimer, said by the server (never the model's own, which older analyses claimed was read
    from AutoTrader), with the live listings it used (`comparables`: site and count). Dealers see it on screen and
    in the PDF, so it never mentions AI (owner's rule, 5 December 2026); mobile MarketAnalysisCard says the same."""
    used = [c for c in comparables or [] if isinstance(c, dict) and c.get("count")]
    if not used:
        return f"{MARKET_NOTE}, not based on live adverts."
    n = " and ".join(f"{c['count']} live listing{'' if c['count'] == 1 else 's'} from {c.get('site')}" for c in used)
    return f"{MARKET_NOTE}. Based on {n}."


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
    lines.append(
        f"- Factory warranty: {_warranty_label(sub.get('factory_warranty_status'), sub.get('factory_warranty'))}"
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
        when = f" (looked up {str(sub['tu_values_fetched_at'])[:10]})" if sub.get("tu_values_fetched_at") else ""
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
        ov_bits.append(f"OEM VIN datacard (Outvin): make={mk}")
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
