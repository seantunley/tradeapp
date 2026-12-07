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


def _autotrader_search_url_for_sub(sub: dict) -> str | None:
    """Build the same AutoTrader.co.za deep-link the frontend "Compare Live
    Listings" card generates. We inject this URL into the AI market
    analysis prompt so GPT reasons against exactly the same set of
    listings the dealer can open in a browser — same make, derivative
    keywords, year range, fuel, transmission and dealerrating=3 filter.
    Returns `None` if there's not enough identifying data to build a
    meaningful URL.
    """
    import re as _re
    import urllib.parse as _up

    make = (sub.get("make_name") or "").strip()
    if not make:
        return None
    make_slug = _re.sub(r"[^a-z0-9]+", "-", make.lower()).strip("-")

    # Derivative keywords — split on non-alphanumerics, keep tokens ≥ 2
    # chars, upper-case for AutoTrader's search UI.
    derivative = (sub.get("derivative_name") or sub.get("model_name") or "").strip()
    tokens = [
        t.upper() for t in _re.split(r"[^A-Za-z0-9]+", derivative)
        if len(t) >= 2
    ]

    range_ = sub.get("variant_manufacture_range") or {}
    y_from = range_.get("min") or sub.get("year") or sub.get("year_registered")
    y_to = range_.get("max") or sub.get("year") or sub.get("year_registered")

    fuel = (sub.get("fuel_type") or "").strip().capitalize()
    trans = (sub.get("transmission") or "").strip().capitalize()

    qs: list[tuple[str, str]] = []
    for t in tokens:
        qs.append(("keyword", t))
    if y_from and y_to:
        qs.append(("year", f"{y_from}-to-{y_to}"))
    if fuel:
        qs.append(("fueltype", fuel))
    if trans:
        qs.append(("transmission", trans))
    qs.append(("dealerrating", "3"))

    return f"https://www.autotrader.co.za/cars-for-sale/{make_slug}?{_up.urlencode(qs)}"


def _market_analysis_context(sub: dict) -> str:
    """Build the enriched Vehicle-context block sent to GPT-5.2 for the
    market analysis. Combines everything the app already knows about the
    car — Kredo trade/retail values, VIN accident history, BMW/JLR
    factory data, service history, paint & recon — into a compact,
    prompt-friendly report so the model can ground its answer instead of
    guessing from make/model/year alone. Missing pieces are omitted
    silently so the prompt stays tight for cars with limited data.
    """
    lines: list[str] = ["Vehicle:"]

    # -- AutoTrader reference URL (drives the analysis) -------------------
    # This is the *only* market data source we ask GPT to consider —
    # exactly the same deep-link the dealer sees in the Compare Live
    # Listings card. Filters: same make, same derivative keywords, model-
    # year run, fuel type, transmission, dealerrating >= 3.
    at_url = _autotrader_search_url_for_sub(sub)
    if at_url:
        lines.append(f"- AutoTrader reference search: {at_url}")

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
    from core import field_crypto
    ct_json_raw = field_crypto.open_text(ct_payload.get("cartrust_json") if ct_payload else None,
                                         field_crypto.CARTRUST_JSON)  # sealed at rest (#466)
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

    return "\n".join(lines) + "\n\nProvide the JSON market analysis for the South African market."
