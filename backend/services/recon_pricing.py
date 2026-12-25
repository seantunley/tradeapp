"""Evidence-only recon suggestions. One repair operation per physical part, no writes to the car."""
from __future__ import annotations

from datetime import date
from statistics import median

from models.submission import DETAILING, INTERIOR, MECHANICAL, OTHER_PARTS, PANELS, WHEEL_PARTS

OPERATIONS = {
    "body_polish": "Polish one panel",
    "body_spray": "Respray one panel",
    "body_repair": "Repair and respray one panel",
    "body_replace": "Replace and paint one panel, including parts",
    "paintless": "Paintless dent repair",
    "glass_chip": "Repair a glass chip",
    "glass_replace": "Replace glass, including fitting",
    "tyre_replace": "Replace one tyre, fitted and balanced",
    "tyre_repair": "Repair a puncture",
    "rim_refinish": "Refinish one rim",
    "rim_replace": "Replace one rim",
    "light_polish": "Restore one light",
    "light_replace": "Replace one light assembly",
    "mirror_replace": "Replace one mirror",
    "mirror_repair": "Repair one mirror",
    "trim_repair": "Repair interior trim",
    "trim_clean": "Clean one interior area",
    "trim_replace": "Replace one interior part",
    "diagnose": "Workshop diagnostic check only",
    "brake_pads": "Replace brake pads per axle",
    "brake_discs": "Replace discs and pads per axle",
    **{key: name for key, name in DETAILING.items() if key != "detail_other"},
}


def options_for(panel: str) -> tuple[str, ...]:
    if panel not in PANELS or panel in OTHER_PARTS:
        return ()
    if panel in DETAILING:
        return (panel,) if panel in OPERATIONS else ()
    if panel in MECHANICAL:
        return ("diagnose", "brake_pads", "brake_discs") if panel == "brakes" else ("diagnose",)
    if panel in WHEEL_PARTS:
        return ("tyre_replace", "tyre_repair") if panel.endswith("_tyre") else ("rim_refinish", "rim_replace")
    if panel in INTERIOR:
        return ("trim_repair", "trim_clean", "trim_replace")
    if panel in ("windscreen", "rear_window"):
        return ("glass_chip", "glass_replace")
    if panel.endswith("light"):
        return ("light_polish", "light_replace")
    if panel.endswith("_mirror"):
        return ("mirror_repair", "mirror_replace")
    return ("body_spray", "body_repair", "body_replace", "body_polish", "paintless")


def operation_for(panel: str, states: set[str], choice: str | None = None) -> str | None:
    options = options_for(panel)
    if not states or "No issues found" in states:
        return None
    if choice:
        return choice if choice in options else None
    if "Other" in states:
        return None
    if panel in DETAILING:
        return panel if panel in OPERATIONS else None
    if panel in MECHANICAL:
        if panel == "brakes" and states <= {"Worn pads", "Worn discs"}:
            return "brake_discs" if "Worn discs" in states else "brake_pads"
        return "diagnose"
    if "Needs replacing" in states:
        return next((key for key in options if key.endswith("_replace")), None)
    if panel.endswith("_tyre"):
        return "tyre_repair" if states == {"Puncture"} else None
    if panel.endswith("_rim"):
        return "rim_refinish" if states == {"Kerb rash"} else None
    if panel in INTERIOR:
        return "trim_clean" if states == {"Stained"} else "trim_repair"
    if panel in ("windscreen", "rear_window"):
        return "glass_chip" if states == {"Chipped"} else None
    if panel.endswith("light"):
        return "light_polish" if states == {"Cloudy"} else None
    if panel.endswith("_mirror"):
        return "mirror_repair" if "Scratches" in states else None
    # A previously resprayed part alone is history, not a request to repaint.
    if "Dents" in states:
        return "body_repair"
    return "body_spray" if "Scratches" in states else None


def _norm(value):
    return " ".join(str(value or "").casefold().split())


def _same_size(value):
    return _norm(value).replace(" ", "")


def _invoice_match(row, car, panel, op):
    """Use broader matches only for comparable labour, never to infer parts compatibility."""
    same_make = bool(row.get("make")) and _norm(row["make"]) == _norm(car.get("make"))
    same_model = same_make and bool(row.get("model")) and _norm(row["model"]) == _norm(car.get("model"))
    same_body = bool(row.get("body_type")) and _norm(row["body_type"]) == _norm(car.get("body_type"))
    same_panel = row.get("panel") == panel
    if op == "tyre_replace":
        if not row.get("tyre_size") or _same_size(row["tyre_size"]) != _same_size(car.get("tyre_size")):
            return None
        return 3, "matching tyre size"
    # Opposite sides of an equivalent fender, door or rim share a labour operation.
    def position(part):
        return (part or "").removeprefix("left_").removeprefix("right_")
    if not same_panel and position(row.get("panel")) != position(panel):
        return None
    then = row.get("year_of_production") or row.get("year")
    gap = abs(then - car["year"]) if type(then) is int and car.get("year") else None
    if row.get("body_type") and car.get("body_type") and not same_body:
        return None
    same_trim = bool(_norm(row.get("derivative"))) and _norm(row["derivative"]) == _norm(car.get("derivative"))
    if op.endswith("_replace") or op in {"brake_pads", "brake_discs"}:
        if not (same_model and same_panel and same_trim and gap == 0):
            return None
        return 4, "same vehicle specification and part"
    if same_model:
        if same_trim and gap is not None and gap <= 1:
            return 4, "same vehicle range and similar year"
        if gap is None or gap <= 3:
            return 3, "same vehicle range"
    cosmetic = op in {"body_spray", "body_repair", "paintless", "rim_refinish", "body_polish", "trim_clean"} or op.startswith("detail_")
    if not cosmetic or not same_body or gap is None or gap > 3:
        return None
    return (2, "similar cars of the same make and body type") if same_make else (1, "similar body type and age across makes")


def _match(row, car, panel, op):
    """Filter incompatible evidence before comparing specificity. Never infer parts fit from brand."""
    if row.get("operation") != op or row.get("repairer") != car["repairer"]:
        return None
    if row["source"] == "invoice":
        if any(row.get(k) and _norm(row[k]) != _norm(car.get(k)) for k in ("province", "parts", "paint")):
            return None
        return _invoice_match(row, car, panel, op)
    if row.get("panel") and row["panel"] != panel:
        return None
    for field in ("make", "model", "derivative", "province", "parts", "paint"):
        if row.get(field) and _norm(row[field]) != _norm(car.get(field)):
            return None
    if row.get("year") and row["year"] != car.get("year"):
        return None
    if row.get("tyre_size") and _same_size(row["tyre_size"]) != _same_size(car.get("tyre_size")):
        return None
    if op == "tyre_replace" and not row.get("tyre_size"):
        return None
    if op.endswith("_replace") and op != "tyre_replace" and row["source"] != "dealer":
        if not (row.get("make") and row.get("model") and row.get("panel")):
            return None
    score = sum(bool(row.get(k)) for k in ("make", "model", "derivative", "year", "province", "panel", "paint", "parts", "tyre_size"))
    return score, "matching rates"


def _retained(rows):
    if len(rows) < 5:
        return rows
    mids = [(r["low"] + r["high"]) / 2 for r in rows]
    mid = median(mids)
    limit = max(3 * median(abs(x - mid) for x in mids), mid * .3)
    return [r for r, x in zip(rows, mids) if abs(x - mid) <= limit]


def _range(rows):
    return _summary(_retained(rows))


def _summary(rows):
    # Doubling the midpoint before rounding keeps half-rand ties deterministic.
    amount = int(median(r["low"] + r["high"] for r in rows) / 2 + .5)
    return dict(low=min(r["low"] for r in rows), high=max(r["high"] for r in rows),
                average=int(sum(r["low"] + r["high"] for r in rows) / (2 * len(rows)) + .5),
                amount=amount, as_of=max(r["as_of"] for r in rows) if all(r["as_of"] for r in rows) else None,
                samples=len(rows))


def _learned(invoices, panel, score, basis):
    # One vehicle gets one vote even when several wheels or both fenders were repaired.
    # Prefer the requested side, then the newest invoice. Sample keys never leave this function.
    minimum = 3 if score >= 3 else 5
    if len(invoices) < minimum:
        return None
    def priority(row):
        return row.get("panel") == panel, row["as_of"]

    distinct = {}
    for row in invoices:
        sample = row.get("vehicle_sample")
        if sample is None or row["low"] != row["high"]:
            continue
        previous = distinct.get(sample)
        if not previous or priority(row) > priority(previous):
            distinct[sample] = row
    retained = _retained(list(distinct.values()))
    if len(retained) < minimum:
        return None
    prices = _summary(retained)
    if prices["high"] > prices["low"] * 1.6:
        return None
    # Use actual costs directly. Applying the historic discount to that median again
    # would double count it. Budgets inform the explanation only.
    reason = f'Median cost across {prices["samples"]} vehicles in the last 90 days · {basis}.'
    changes = [100 * (r["low"] / r["estimate"] - 1) for r in retained
               if type(r.get("estimate")) in (int, float) and 0 < r["estimate"] <= 10_000_000]
    if len(changes) >= 3:
        variance = round(median(changes))
        comparison = f'{abs(variance)}% {"above" if variance > 0 else "below"}' if variance else "in line with"
        reason += f" Across {len(changes)} estimates, invoices were typically {comparison} budget."
    return {**prices, "learned": True, "source": "Dealership invoices", "reason": reason,
            "confidence": "High" if score >= 3 else "Medium"}


def _network_price(row, panel, op):
    # The network reader checks contributor diversity and matching vehicle dimensions.
    # Only retain the public aggregate, even if a future reader adds internal fields.
    if row.get("operation") != op or row.get("panel") != panel or len(row["as_of"]) != 10:
        return None
    fields = ("low", "amount", "high", "samples")
    if (not all(type(row.get(k)) is int for k in fields) or row["samples"] < 10
            or not row["low"] <= row["amount"] <= row["high"]):
        return None
    return {**{k: row[k] for k in fields}, "as_of": row["as_of"], "network": True,
            "source": "Dealer network", "confidence": "Medium",
            "reason": "Based on comparable completed repairs across dealerships. Confirm the cost locally."}


def _market_average(rows):
    """One vote per site. A lone remaining observation cannot set an average."""
    if len(rows) < 2:
        return None
    centre = median(r["low"] + r["high"] for r in rows)
    comparable = [r for r in rows if centre / 2 <= r["low"] + r["high"] <= centre * 2]
    mids = [r["low"] + r["high"] for r in comparable]
    if len(mids) < 2 or max(mids) > 2 * min(mids):
        return None
    prices = _range(comparable)
    return {**prices, "amount": prices["average"], "confidence": "Low", "market": True,
            "provisional": any(r.get("provisional") for r in comparable)}


def _market_price(op, research):
    """The market's answer for one operation, strongest first: fitted prices, one reviewed price, published guides."""
    rows = [r for r in research if r.get("operation") == op and 0 < r["low"] <= r["high"] <= 10_000_000]
    fitted = [r for r in rows if not r.get("guide")]
    if average := _market_average(fitted):
        return {**average, "source": "Market average",
                "reason": "Average of local prices, using the midpoint of each range. Confirm with the workshop."}
    if len(fitted) == 1 and not fitted[0].get("provisional"):
        return {**_range(fitted), "confidence": "Low", "market": True, "source": "Reviewed market range",
                "reason": "One reviewed price. Confirm the scope and cost with a workshop."}
    # A published range never settles fitted prices that disagree.
    if len(fitted) < 2 and len(rows) > len(fitted) and (average := _market_average(rows)):
        return {**average, "guide": True, "source": "SA price guide",
                "reason": "Average of published service prices, using the midpoint of each range. "
                          "Prices may be undated or from other provinces. Confirm the work and VAT."}
    return None


def quote(car, panel, op, evidence, research, today: date):
    result = dict(panel=panel, operation=op, label=OPERATIONS.get(op, "Choose the work needed"),
                  options=[dict(key=k, label=OPERATIONS[k]) for k in options_for(panel)],
                  amount=None, low=None, high=None, as_of=None, samples=0,
                  confidence="Unpriced", source="No matching price", reason="Enter a cost or confirm the repair.")
    if not op:
        return result
    if op == "tyre_replace" and not car.get("tyre_size"):
        return {**result, "reason": "Enter the size from the tyre before estimating replacement."}
    grouped = {}
    network = None
    for row in evidence:
        if row.get("source") not in ("dealer", "invoice", "supplier", "network"):
            continue
        try:
            age = (today - date.fromisoformat(row["as_of"][:10])).days
            if not 0 <= age <= 365 or not 0 < row["low"] <= row["high"] <= 10_000_000:
                continue
        except (ValueError, KeyError, TypeError):
            continue
        if row["source"] == "network":
            if car.get("pricing") != "local" and network is None:
                network = _network_price(row, panel, op)
            continue
        match = _match(row, car, panel, op)
        if match is not None:
            grouped.setdefault((row["source"], *match), []).append(row)
    # Keep actual workshop costs separate from advertised prices.
    market = _market_price(op, research)
    scope = " Includes diagnosis only. Repair costs are unknown." if op == "diagnose" else ""
    history = learned = None
    tiers = sorted(((score, label, rows) for (kind, score, label), rows in grouped.items() if kind == "invoice"), reverse=True)
    for score, basis, invoices in tiers:
        recent = [r for r in invoices if (today - date.fromisoformat(r["as_of"][:10])).days <= 90]
        learned = learned or _learned(recent, panel, score, basis)
        if history is None:
            prices = _range(recent if len(recent) >= 3 else invoices)
            if score >= 3 or prices["samples"] >= 3:
                history = {**prices, "basis": basis, "score": score}
    benchmark = ""
    if history:
        count = history["samples"]
        avg = f'{history["average"]:,}'.replace(",", " ")
        benchmark = f' Average R {avg} across {count} invoice {"line" if count == 1 else "lines"} · {history["basis"]}.'
    # Market first, then the dealership's own evidence (owner, 25 Dec 2026, #1568). "Dealership only" sends no market rows.
    if market:
        return {**result, **market, "reason": market["reason"] + benchmark + scope}
    if learned:
        return {**result, **learned, "reason": learned["reason"] + scope}
    if network:
        return {**result, **network, "reason": network["reason"] + scope}
    for source, name in (("dealer", "Dealership rate"), ("supplier", "Verified price"), ("invoice", "Workshop invoices")):
        if source == "invoice":
            if history is None:
                continue
            score = history["score"]
            prices = {k: v for k, v in history.items() if k != "score"}
        else:
            rates = [(score, rows) for (kind, score, _), rows in grouped.items() if kind == source]
            if not rates:
                continue
            score, rows = max(rates, key=lambda group: group[0])
            fresh = [r for r in rows if (today - date.fromisoformat(r["as_of"][:10])).days <= 90]
            prices = _range(fresh or rows)
        recent = (today - date.fromisoformat(prices["as_of"][:10])).days <= 90
        broad = prices["high"] > prices["low"] * 1.6
        strong = source == "dealer" or (prices["samples"] >= 3 and score >= 2)
        confidence = "Low" if broad or not recent or (source == "invoice" and (prices["samples"] < 2 or score < 3)) else ("High" if strong else "Medium")
        reason = "Midpoint of the matching range." if prices["samples"] == 1 else "Median of comparable prices."
        if source == "invoice":
            reason = "Typical workshop cost from completed repairs."
        reason += benchmark
        if not recent:
            reason += " Older than 90 days. Confirm with the workshop."
        return {**result, **prices, "source": name, "confidence": confidence, "reason": reason + scope}
    return {**result, "reason": "No comparable price available. Enter a workshop cost manually." + scope}
