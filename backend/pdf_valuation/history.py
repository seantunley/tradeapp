"""NaTIS ownership history and the ordered VIN reports."""
from __future__ import annotations

import re

from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import PageBreak, Paragraph, Spacer

from core.pdf_support import _fmt_zar
from .theme import (
    CONTENT_W_MM, MUTED, body, bullet, data_table, esc, fmt_date, fmt_datetime, kv_table, page_title, section, small,
    subhead, val_style,
)
from .context import PdfContext

# Vendor names never reach the PDF (client, Feb 2027). Older report orders still hold them in their name.
_VENDOR = re.compile(r"\s*\((?:Kredo[^)]*|Bimmervin[^)]*|MBTools[^)]*|Outvin[^)]*)\)", flags=re.I)
_CODE = re.compile(r"\s*\[\d+\]")  # the insurer's internal make/model codes: "Suzuki [50] Jimny 2021 [53]"


def _strip_vendor(name) -> str:
    return _VENDOR.sub("", str(name)).strip() if name else ""


def add_ownership_history(ctx: PdfContext) -> None:
    sub, story = ctx.sub, ctx.story

    # The per-owner timeline captured from NaTIS, in our own layout: no vendor page, no vendor branding.
    kct_report = (sub.get("reports") or {}).get("kredo_cartrust") or {}
    from services.cartrust_store import open_summary
    ownership_summary = open_summary(kct_report.get("ownership_summary")) or {}  # stored sealed (#466)
    timeline = ownership_summary.get("timeline") if isinstance(ownership_summary, dict) else None
    if not (isinstance(timeline, list) and timeline):
        return
    # The count sits in the heading: under the table, it could land alone on the next page.
    count = ownership_summary.get("count") or len(timeline)
    meta_bits = [f"{count} owner{'s' if count != 1 else ''} on record"]
    if ownership_summary.get("last_change"):
        meta_bits.append(f"last change {fmt_date(ownership_summary['last_change'])}")
    story.append(section("OWNERSHIP HISTORY", note=" · ".join(meta_bits)))
    rows = []
    for idx, entry in enumerate(timeline[:20], start=1):
        if not isinstance(entry, dict):
            continue
        name = str(entry.get("name") or "Unknown owner").strip()
        kind = str(entry.get("kind") or "").capitalize()
        current = kind == "Current"
        rows.append([
            str(idx),
            Paragraph(f"<b>{esc(name)}</b>" if current else esc(name), val_style),
            Paragraph(f"<b>{kind}</b>" if current else kind, val_style),
            fmt_date(entry.get("date_iso")),
        ])
    story.append(data_table(["#", "Registered owner", "Status", "Date"], rows,
                            [10, CONTENT_W_MM - 10 - 32 - 30, 32, 30], right=(3,)))


def add_report_index(ctx: PdfContext) -> None:
    """The list of reports ordered for this vehicle; each delivered one's content follows on its own page."""
    reports, story = ctx.reports, ctx.story
    if not reports:
        return
    story.append(section("ORDERED REPORTS"))
    # A cost column only when a report carries a cost (none do since billing left the platform, #210).
    costed = any(r.get("cost_zar") for r in reports)
    rows = []
    for r in reports:
        rows.append([
            _strip_vendor(r.get("name") or r.get("type")),
            *([_fmt_zar(r.get("cost_zar"))] if costed else []),
            str(r.get("status") or "pending").replace("_", " ").capitalize(),
            fmt_date(r.get("ordered_at")),
        ])
    story.append(data_table(
        ["Report", *(["Cost"] if costed else []), "Status", "Ordered"], rows,
        [CONTENT_W_MM - 34 - 30 - (30 if costed else 0), *([30] if costed else []), 34, 30],
        right=(len(rows[0]) - 1,),
    ))



def add_report_pages(ctx: PdfContext) -> None:
    """Each delivered report's content, starting its own page."""
    story = ctx.story
    for r in ctx.reports or []:
        data = r.get("result_data")
        if not data or (r.get("status") or "").lower() != "delivered":
            continue
        # The factory-option reports are already printed in full under "FACTORY FITTED VEHICLE OPTIONS" (from the
        # copy on the submission); printing them again here made a near-empty duplicate page.
        if r.get("type") in ("bmw_options", "mb_options", "outvin_spec"):
            continue
        story.append(PageBreak())
        story.append(page_title(_strip_vendor(r.get("name") or r.get("type") or "Report").upper()))
        if r.get("mocked"):
            story.append(Paragraph(
                "MOCK DATA — will be replaced by the real provider response once integrated.", small))

        # -------- JLR online service history: vehicle, services, alerts --------
        if r.get("type") == "landrover_osh" and isinstance(data, dict):
            v = data.get("vehicle") or {}
            vrows = [[lbl, str(v[k])] for lbl, k in [
                ("VIN", "vin"), ("Model", "model_name"), ("Model year", "model_year"),
                ("Engine", "engine"), ("Colour", "colour"),
                ("Warranty start", "warranty_start_date"),
                ("Registration country", "registration_country"),
            ] if v.get(k)]
            if vrows:
                story.append(section("VEHICLE DETAILS"))
                story.append(kv_table(vrows))

            # The latest service, as the on-screen "Latest Service Detail" card shows it, service items included.
            ls = data.get("last_service") or {}
            if isinstance(ls, dict) and any(ls.get(k) for k in
                    ("type", "distance", "date", "job_number",
                     "repairer_name", "repairer_location", "service_items")):
                story.append(section("LATEST SERVICE DETAIL" if data.get("services") else "LAST SERVICE RECORDED"))
                ls_rows = [[lbl, str(ls[key])] for lbl, key in [
                    ("Type", "type"), ("Distance", "distance"), ("Date", "date"),
                    ("Job number", "job_number"),
                    ("Repairer", "repairer_name"),
                    ("Location", "repairer_location"),
                    ("Repairer type", "repairer_type"),
                ] if ls.get(key)]
                if ls_rows:
                    story.append(kv_table(ls_rows))
                items = ls.get("service_items") or []
                if isinstance(items, list) and items:
                    story.append(Paragraph("Service items", subhead))
                    for item in items:
                        story.append(Paragraph(f"•  {esc(item)}", bullet))

            services = data.get("services") or []
            if services:
                story.append(section(f"SERVICE HISTORY ({len(services)})"))
                srv_rows = []
                for s in services:
                    odo_str = ""
                    if s.get("odometer"):
                        odo_str = str(s["odometer"]).strip()
                        # Some pages return "84089 km" already; only a bare number gets the unit.
                        if not odo_str.lower().endswith("km"):
                            odo_str = f"{odo_str} km"
                    srv_rows.append([s.get("job_date"), odo_str, s.get("repairer"), s.get("job_number"),
                                     s.get("details")])
                story.append(data_table(["Date", "Odometer", "Repairer", "Job no.", "Details"], srv_rows,
                                        [24, 24, 50, 24, CONTENT_W_MM - 122]))

            alerts = data.get("alerts") or []
            if alerts:
                story.append(section(f"ALERTS ({len(alerts)})"))
                for a in alerts:
                    story.append(Paragraph(f"•  {esc(a)}", bullet))

            # When it was captured. The source and any link back to it stay off the PDF (client, Feb 2027).
            if data.get("captured_at"):
                story.append(Spacer(1, 4))
                story.append(Paragraph(f"Captured {fmt_datetime(data['captured_at'])}",
                                       ParagraphStyle("prov", parent=small, textColor=MUTED)))
            continue

        # -------- Accident / claim history --------
        if r.get("type") == "kredo_vin_history" and isinstance(data, dict):
            claims = data.get("claims") or data.get("accident_claims") or []
            summary_rows = []
            if data.get("claim_count") is not None or claims:
                n = data["claim_count"] if data.get("claim_count") is not None else len(claims)
                summary_rows.append(["Claims on record", Paragraph(f"<b>{esc(n)}</b>", val_style)])
            if data.get("last_claim_date"):
                summary_rows.append(["Last claim", fmt_date(data["last_claim_date"])])
            if summary_rows:
                story.append(Spacer(1, 6))
                story.append(kv_table(summary_rows))
            if claims:
                rows = []
                for c in claims:
                    vehicle_line = _CODE.sub("", f"{c.get('manufacturer') or ''} {c.get('model') or ''}").strip()
                    try:
                        mileage_num = int(c.get("mileage_at_claim") or 0)
                    except (TypeError, ValueError):
                        mileage_num = 0
                    locs = list(c.get("damage_locations") or [])
                    if c.get("glass_damage"):
                        locs.append("Windscreen")
                    rows.append([
                        fmt_date(c.get("accident_date") or c.get("creation_date")),
                        vehicle_line,
                        f"{mileage_num:,} km" if mileage_num else "Not recorded",  # 0 means the insurer left it out
                        ", ".join(str(l).replace("-", " ").title() for l in locs),
                        c.get("id"),
                    ])
                story.append(section("CLAIMS"))
                story.append(data_table(["Date", "Vehicle", "Mileage", "Damage", "Reference"], rows,
                                        [24, 34, 24, CONTENT_W_MM - 138, 56]))
            else:
                story.append(Spacer(1, 6))
                story.append(Paragraph("No claims recorded for this VIN.", body))
            continue

        # -------- Any other report: its summary and sections --------
        if data.get("summary"):
            story.append(Spacer(1, 6))
            story.append(Paragraph(esc(data["summary"]), body))
        for section_name, section_val in (data.get("sections") or {}).items():
            if isinstance(section_val, list) and section_val:
                story.append(section(esc(section_name).upper()))
                for item in section_val:
                    story.append(Paragraph(f"•  {esc(item)}", bullet))
            elif isinstance(section_val, dict) and section_val:
                story.append(section(esc(section_name).upper()))
                story.append(kv_table([[str(k), str(v)] for k, v in section_val.items()]))
