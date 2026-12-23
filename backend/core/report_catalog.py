"""The paid vehicle report catalogue, how to tell an empty vendor result, and mock report data for development."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from core.pdf_support import _fmt_zar

# Longer than any report's call to its supplier (90 seconds at most): an order still "processing" after it was cut off
# (the server stopped, the database was away), so it is no order and may be placed again (#1499).
CALL_OVER = timedelta(minutes=10)
NOT_SAVED = "The report came back but couldn't be saved. Please order it again: it won't be charged twice."


def call_cutoff() -> str:
    return (datetime.now(timezone.utc) - CALL_OVER).isoformat()


def shown_orders(sub_id: str) -> dict:
    """A car's report orders as they are shown and counted: not one that was cut off, nor one whose answer came but
    couldn't be saved ("interrupted"). The car then offers the report again, and ordering it finishes that order."""
    return {"submission_id": sub_id, "$or": [{"status": {"$nin": ["processing", "interrupted"]}},
                                             {"status": "processing", "ordered_at": {"$gt": call_cutoff()}}]}


SHOWN_FIELDS = {"_id": 0, "answer": 0}  # of those orders: an answer kept for the next order is never part of one


# Vehicle report catalogue — dealers may purchase these against a submission's
# VIN after an offer has been received. `cost_zar` is what TradeAPP pays the vendor (not charged to dealers:
# billing was removed in Dec 2026).
#
# Aug 2026: Lightstone Verification / Lightstone Repair / CarVertical
# were removed from this catalogue because none of them were ever
# wired to a real API — they had a mocked-JSON generator behind them.
# Historical orders of those types keep rendering (see `_mock_report_data`
# and the PDF branches further down), but the catalogue and the
# ReportOrderCreate Literal reject any *new* orders with those types.
# Bookkeeping fields every vendor result carries: they say nothing about the vehicle.
_RESULT_META_KEYS = {
    "status", "vin", "source", "fetched_at", "checked_at", "error", "message", "warnings", "make", "note", "vendor",
    "provider", "cached", "option_counts", "unknown_codes", "url", "pdf_url", "country", "raw", "request_id",
}


def vendor_result_has_data(result) -> bool:
    """True if a vendor answer holds any real value beyond bookkeeping. A lookup that "succeeds" with nothing
    in it is not charged (client decision 2026-11-30, RPT-13)."""
    def useful(v) -> bool:
        if isinstance(v, dict):
            return any(useful(x) for k, x in v.items() if k not in _RESULT_META_KEYS)
        if isinstance(v, (list, tuple)):
            return any(useful(x) for x in v)
        return v not in (None, "", 0, False, [], {})
    return isinstance(result, dict) and useful(result)


REPORT_CATALOG = {
    # BMW-family VIN-linked report — sourced live from Bimmervin (BMW
    # factory order). Currently offered on BMW and MINI vehicles only.
    # Front-end filters this out of the catalog for other brands.
    "bmw_options": {
        "name": "BMW Factory Options",
        "cost_zar": 20.0,
        "supported_makes": ["BMW", "MINI"],
    },
    # Mercedes-family VIN-linked report — sourced live from mbtools.com
    # (the sanctioned developer API behind the mb.vin consumer front-end,
    # confirmed same operator as bimmer.work / Bimmervin). Free-tier key
    # while we're piloting — cost mirrors bmw_options.
    "mb_options": {
        "name": "Mercedes Factory Options",
        "cost_zar": 20.0,
        "supported_makes": [
            "Mercedes-Benz", "Mercedes Benz", "Mercedes",
            "Mercedes-AMG", "Mercedes AMG", "AMG",
            "Mercedes-Maybach", "Mercedes Maybach", "Maybach",
            "Smart",
        ],
    },
    # Outvin multi-make VIN datacard — R20/lookup, supports 30+ makes
    # (Mercedes-Benz, BMW, Mini, Lexus, Toyota, Volvo, Opel, Audi,
    # Volkswagen, Skoda, Renault, Dacia, Lancia, Land Rover, Jaguar,
    # Seat, Polestar, Peugeot, Nissan, Citroen, Kia, Hyundai, Mazda,
    # DS, Ford, Chrysler, Dodge, Jeep, Fiat, Alfa Romeo, Smart,
    # Chevrolet, GMC, Cadillac, Buick, Hummer, Tesla). Coexists with
    # bmw_options and mb_options on Mercedes/BMW vehicles because the
    # data is complementary (Outvin has readable model names & richer
    # metadata; Bimmervin/mbtools have specialist SA-code libraries).
    # The DISPLAY NAME is not static — the frontend rewrites it to
    # "<Make> Factory Options" per-submission (e.g. "Volkswagen Factory
    # Options"). Keep this catalog name generic as a defensive fallback
    # for any UI that doesn't know the rewrite trick.
    "outvin_spec": {
        "name": "Factory Options",
        "cost_zar": 20.0,
        "supported_makes": [
            "Mercedes-Benz", "BMW", "Mini", "MINI", "Lexus", "Toyota",
            "Volvo", "Opel", "Audi", "Volkswagen", "VW", "Skoda", "Renault",
            "Dacia", "Lancia", "Land Rover", "LAND ROVER", "Range Rover",
            "Jaguar", "Seat", "Polestar", "Peugeot", "Nissan", "Citroen",
            "Kia", "Hyundai", "Mazda", "DS", "Ford", "Chrysler", "Dodge",
            "Jeep", "Fiat", "Alfa", "Alfa Romeo", "Smart", "Chevrolet",
            "GMC", "Cadillac", "Buick", "Hummer", "Tesla",
        ],
    },
    # JLR Online Service History — Land Rover / Range Rover / Jaguar.
    # Scraped live from https://osh.landrover.com. Result caches on the
    # submission so a given VIN is only scraped once. Only offered on
    # JLR-family submissions.
    "landrover_osh": {
        "name": "Land Rover / Jaguar Service History",
        "cost_zar": 20.0,
        "supported_makes": [
            "LAND ROVER", "LAND-ROVER", "LANDROVER",
            "RANGE ROVER", "RANGE-ROVER",
            "JAGUAR",
        ],
    },
    # Kredo VIN accident / claim history — live lookup, per-lookup
    # dealer charge. Front-end also references this via the same
    # REPORT_CATALOG so the "OPEN FULL REPORT PDF" download endpoint
    # accepts it.
    "kredo_vin_history": {
        "name": "Accident / Claim History",
        "cost_zar": 100.0,
    },
    # Porsche VIN Decode — 100% rule-based, no external vendor. Uses
    # the static tables in services/porsche_vin.py (WMI, ROW/NA
    # structure, model/type code, model-year cycles, factory codes,
    # NA check-digit maths). Priced at R20 to match the other OEM
    # datacard tiers even though there's no per-lookup cost — the
    # margin funds ongoing maintenance of the lookup tables as
    # Porsche publishes new codes.
    "porsche_vin": {
        "name": "Porsche VIN Decode",
        "cost_zar": 20.0,
        "supported_makes": ["PORSCHE", "Porsche"],
    },
    # Ferrari VIN Decode — same rule-based approach as Porsche (no
    # external vendor call). Sold at R20 because Ferrari doesn't
    # appear in Outvin's dataset and there's no OEM datacard endpoint
    # to hit — the value is the curated model / era / plant lookup.
    "ferrari_vin": {
        "name": "Ferrari VIN Decode",
        "cost_zar": 20.0,
        "supported_makes": ["FERRARI", "Ferrari"],
    },
}


def _mock_report_data(report_type: str, sub: dict) -> dict:
    """Generate a realistic-looking mock payload for a given report type.

    This is a placeholder until real Lightstone / CarVertical APIs are wired
    up. Content is deterministic-ish based on the submission so the same
    vehicle always renders the same story in the UI. Structure is
    intentionally shaped as {summary, sections: {label: {k: v}}} so the
    generic frontend renderer (ReportResultBody) handles it without knowing
    each provider's schema.
    """
    vin = (sub.get("vin") or "").strip() or "—"
    make = sub.get("make_name") or "—"
    model = sub.get("model_name") or "—"
    year = sub.get("year") or sub.get("year_registered") or "—"
    mileage = int(sub.get("mileage") or 0)

    if report_type == "lightstone_verification":
        return {
            "summary": (
                f"Vehicle verification complete. VIN {vin} matches SAPS and eNaTIS records "
                f"for a {year} {make} {model}. No stolen/interest markers found."
            ),
            "sections": {
                "Identity Match": {
                    "VIN": vin,
                    "Registered Make/Model": f"{make} {model}",
                    "Registered Year": str(year),
                    "Registered Colour": sub.get("colour") or "—",
                    "License Number": (sub.get("license_disk_data") or "").split("|")[0][:12] or "CA 000 000",
                },
                "Registration Status": {
                    "Current Status": "Active",
                    "Licence Expiry": "2027-03-31",
                    "Registered Owner Type": "Private",
                    "Duplicate Keys Issued": "No",
                    "Ownership Changes (last 3y)": "1",
                },
                "SAPS / Interest Checks": {
                    "Stolen Marker": "None",
                    "Border Alert": "None",
                    "Finance Interest": "None",
                    "Insurance Write-off": "None",
                },
                "Compliance": {
                    "Roadworthy Certificate": "Valid — 2025-11-18",
                    "eNaTIS Last Sync": "2026-07-14",
                },
            },
        }

    if report_type == "lightstone_repair":
        approx_events = 3 if mileage > 80000 else 2
        return {
            "summary": (
                f"Repair history captured for VIN {vin}. {approx_events} insurance/workshop event(s) "
                "found across the last 6 years. No structural repairs recorded."
            ),
            "sections": {
                "Repair Summary": {
                    "Total Events": str(approx_events),
                    "Structural Repairs": "0",
                    "Cosmetic Repairs": str(approx_events - 1) if approx_events > 1 else "0",
                    "Mechanical Repairs": "1",
                    "Highest Claim Value": _fmt_zar(23400),
                },
                "Events Timeline": [
                    "2022-08 — Rear bumper respray (Cosmetic, claim R8,240)",
                    "2023-11 — Front left panel repair (Cosmetic, claim R14,180)",
                    "2025-04 — Alternator replacement (Mechanical, claim R23,400)",
                ][:approx_events],
                "Service Milestones": {
                    "Last Full Service": "2026-02 · 92,400 km",
                    "Cambelt / Chain": "OK — replaced 2024-06",
                    "Battery": "OK — replaced 2025-09",
                },
            },
        }

    if report_type == "car_vertical":
        return {
            "summary": (
                f"International history dossier for VIN {vin}. Cross-referenced against 900+ international "
                "databases including EU imports, mileage records, and damage archives."
            ),
            "sections": {
                "Overview": {
                    "VIN": vin,
                    "Vehicle": f"{year} {make} {model}",
                    "First Registered": f"{max(int(year or 2020) - 1, 1990)}-04-12",
                    "Country of Origin": "South Africa",
                    "Imported": "No",
                },
                "Mileage Cross-check": {
                    "Records Found": "4",
                    "Latest Reading": f"{mileage:,} km",
                    "Rollback Detected": "No",
                    "Consistency": "PASS",
                },
                "Damage Records": {
                    "Photos Attached": "2",
                    "Severity": "Minor" if mileage < 100000 else "Moderate",
                    "Airbag Deployment": "No",
                    "Odometer Freeze": "No",
                },
                "International Checks": [
                    "EU Stolen Vehicle Database: No match",
                    "Auction History (US/EU): 0 auction listings",
                    "Recall Notices: None outstanding",
                ],
                "Estimated Market Value (ZAR)": {
                    "Trade": _fmt_zar((sub.get("price") or 0) * 0.94),
                    "Retail": _fmt_zar((sub.get("price") or 0) * 1.12),
                },
            },
        }

    return {"summary": "No mock data for this report type.", "sections": {}}
