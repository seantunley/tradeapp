"""NaTIS ownership history and the ordered VIN reports.

Everything here that comes from a supplier (owner names, report rows, titles, labels) is printed through the
ownership report's cleaner, services/cartrust_ownership (#492 review): links and supplier names removed, identity
numbers, passport numbers, phone numbers, e-mail and street addresses hidden as "[hidden]", a row labelled as a
person's identifier or contact detail hidden whole, and every list bounded. What was cut or left out is said on the
page. Nothing from a supplier reaches a Paragraph any other way."""
from __future__ import annotations

import re

from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import PageBreak, Paragraph, Spacer

from core.pdf_support import _fmt_zar, _ownership_pending
from services.cartrust_ownership import (
    HIDDEN, SHORTENED, _PERSON_COLUMN, cell, has_fact, is_person_section, is_vehicle_label, label_kind, person_text,
)
from .theme import (
    CONTENT_W_MM, MUTED, body, bullet, data_table, esc, fmt_date, fmt_datetime, kv_table, page_title, section, small,
    subhead, val_style,
)
from .context import PdfContext

# Vendor names never reach the PDF (client, Feb 2027). Older report orders still hold them in their name.
_VENDOR = re.compile(r"\s*\((?:Kredo[^)]*|Bimmervin[^)]*|MBTools[^)]*|Outvin[^)]*)\)", flags=re.I)
_CODE = re.compile(r"\s*\[\d+\]")  # the insurer's internal make/model codes: "Suzuki [50] Jimny 2021 [53]"
_ISO_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
MAX_OWNERS = 40       # rows printed from the timeline (owners and title holders)
MAX_REPORT_ROWS = 60  # rows printed from any one list in a report (services, claims, items, section entries)
MAX_SECTIONS = 20     # sections printed from a report with no layout of its own


def _strip_vendor(name) -> str:
    return _VENDOR.sub("", str(name)).strip() if name else ""


def _date(value, notes: set) -> str:
    """A date as "5 Dec 2026" when it is one; anything else is supplier text and goes through the cleaner."""
    s = str(value or "").strip()
    return fmt_date(s) if _ISO_DATE.match(s) else cell(s, notes)


def _bounded(items, limit: int, notes: set) -> list:
    items = list(items) if isinstance(items, (list, tuple)) else []
    if len(items) > limit:
        notes.add(SHORTENED)
    return items[:limit]


def _field(label, value, notes: set, person: bool = False) -> str:
    """A labelled value. Hidden whole when its label names an identifier or contact detail, or, in a section about
    a person, anything but a name, kind or date (label_kind: fail closed). A person's name has its numbers hidden."""
    kind = label_kind(label)
    if person and not kind:
        kind = "person" if _PERSON_COLUMN.search(str(label)) else "private"
    if kind == "private":
        return HIDDEN if value not in (None, "", [], {}) else ""
    if kind == "person":
        return person_text(cell(value, notes))
    return cell(value, notes, is_vehicle_label(label))  # an "Engine Number" row shows its number (#498)


def notes_block(notes: set) -> list:
    """What was cut or could not be shown, as small print (sorted: the same report always reads the same)."""
    return [Paragraph(esc(n), small) for n in sorted(notes)]


def _is_holder(entry) -> bool:
    return isinstance(entry, dict) and entry.get("role") == "title_holder"


def _finance_history(ctx: PdfContext, kct_report: dict, timeline) -> None:
    """Finance history on its own (#1479): the banks or finance houses holding the title (#1087), from the ownership
    data. Names only, through the cleaner (person_text), as the ownership table prints them."""
    story = ctx.story
    holders = [e for e in timeline if _is_holder(e)] if isinstance(timeline, list) else []
    story.append(section("FINANCE HISTORY"))
    if _ownership_pending(ctx.sub):
        story.append(Paragraph(
            "<b>Finance history pending.</b> Open the report again once the ownership check is complete.", body))
        if not holders:
            return
    elif not holders:
        story.append(Paragraph(esc({
            "populated": "No bank or finance house is recorded as holding the title in the available records.",
            "no_record": "No finance records were returned for this car.",
        }.get(kct_report.get("ownership_status"), "Finance information is not yet available in this report.")), small))
        return
    rows = []
    for idx, entry in enumerate(holders[:MAX_OWNERS], start=1):
        kind = {"current": "Current", "previous": "Previous"}.get(str(entry.get("kind") or "").strip().lower(), "")
        iso = str(entry.get("date_iso") or "")
        rows.append([str(idx), Paragraph(esc(person_text(entry.get("name")) or "Unknown"), val_style), kind,
                     fmt_date(iso) if _ISO_DATE.match(iso) else ""])
    story.append(data_table(["#", "Bank or finance house", "Status", "Date"], rows,
                            [10, CONTENT_W_MM - 10 - 26 - 28, 26, 28], right=(3,)))


def add_ownership_history(ctx: PdfContext) -> None:
    sub, story = ctx.sub, ctx.story

    # The per-owner timeline captured from NaTIS, in our own layout: no vendor page, no vendor branding.
    kct_report = (sub.get("reports") or {}).get("kredo_cartrust") or {}
    if not kct_report or not (ctx.shows("ownership") or ctx.shows("finance")):
        return
    from services.cartrust_store import open_summary
    ownership_summary = open_summary(kct_report.get("ownership_summary")) or {}  # stored sealed (#466)
    timeline = ownership_summary.get("timeline") if isinstance(ownership_summary, dict) else None
    if not ctx.shows("ownership"):
        return _finance_history(ctx, kct_report, timeline)
    if not ctx.shows("finance") and isinstance(timeline, list):  # owners only: the title holders are finance's
        timeline = [e for e in timeline if not _is_holder(e)]
    # A saved copy is a snapshot. Keep the wording valid across closing and reopening
    # without caching a countdown or treating title holders as a final owner count.
    pending = _ownership_pending(sub)
    if pending:
        story.append(section("OWNERSHIP HISTORY"))
        story.append(Paragraph(
            "<b>Ownership history pending.</b> Open the report again once the ownership check is complete.", body))
    if not (isinstance(timeline, list) and timeline):
        if pending:
            return
        status = kct_report.get("ownership_status")
        if status == "populated":
            count = ownership_summary.get("count")
            detail = (f"{count} owner{'s' if count != 1 else ''} on record; detailed ownership timeline unavailable."
                      if isinstance(count, int) and not isinstance(count, bool) and count > 0
                      else "Ownership information was returned; a detailed ownership timeline is unavailable.")
        elif status == "no_record":
            detail = "No ownership records were returned. This does not establish that the vehicle has had no owners."
        elif status == "not_included":
            detail = "Ownership information was not included in the available vehicle report."
        elif status == "unknown":
            detail = "Ownership information could not be reliably verified from the available report."
        else:
            detail = "Ownership information is not yet available in this report."
        story.append(section("OWNERSHIP HISTORY"))
        story.append(Paragraph(esc(detail), small))
        return
    rows = []
    for idx, entry in enumerate(timeline[:MAX_OWNERS], start=1):
        if not isinstance(entry, dict):
            continue
        # A name may show; a number inside it (an ID typed into the name field) may not: person_text.
        name = person_text(entry.get("name")) or "Unknown owner"
        kind = {"current": "Current", "previous": "Previous"}.get(str(entry.get("kind") or "").strip().lower(), "")
        role = "Title holder" if entry.get("role") == "title_holder" else "Owner"  # #1087
        current = kind == "Current"
        iso = str(entry.get("date_iso") or "")
        rows.append([
            str(idx),
            Paragraph(f"<b>{esc(name)}</b>" if current else esc(name), val_style),
            Paragraph(f"<b>{kind}</b>" if current else kind, val_style),
            role,
            fmt_date(iso) if _ISO_DATE.match(iso) else "",
        ])
    if not rows:
        return
    if not pending:
        # The count sits in the heading: under the table, it could land alone on the next page.
        # Owners only: title holders are listed, never counted (#1087); a stored zero stays zero.
        owners = sum(1 for e in timeline if isinstance(e, dict) and e.get("role") != "title_holder")
        try:
            count = max(0, int(ownership_summary["count"]))
        except (KeyError, TypeError, ValueError):
            count = owners
        prefix = "At least " if ownership_summary.get("complete") is False else ""
        meta_bits = [f"{prefix}{count} owner{'s' if count != 1 else ''} on record"]
        if ownership_summary.get("complete") is False:
            meta_bits.append("available entries; history may be incomplete")
        last_change = str(ownership_summary.get("last_change") or "")
        if _ISO_DATE.match(last_change):
            meta_bits.append(f"last change {fmt_date(last_change)}")
        story.append(section("OWNERSHIP HISTORY", note=" · ".join(meta_bits)))
    story.append(data_table(["#", "Name", "Status", "Type", "Date"], rows,
                            [10, CONTENT_W_MM - 10 - 26 - 28 - 28, 26, 28, 28], right=(4,)))
    if len(timeline) > MAX_OWNERS:
        story.append(Spacer(1, 3))
        story.append(Paragraph(f"The {MAX_OWNERS} most recent entries are shown.", small))


def add_report_index(ctx: PdfContext) -> None:
    """The list of reports ordered for this vehicle; each delivered one's content follows on its own page."""
    reports, story = ctx.reports, ctx.story
    if not reports:
        return
    notes: set = set()
    story.append(section("ORDERED REPORTS"))
    # A cost column only when a report carries a cost (none do since billing left the platform, #210).
    costed = any(r.get("cost_zar") for r in reports)
    rows = []
    for r in reports:
        rows.append([
            cell(_strip_vendor(r.get("name") or r.get("type")), notes),
            *([_fmt_zar(r.get("cost_zar"))] if costed else []),
            cell(str(r.get("status") or "pending").replace("_", " ").capitalize(), notes),
            _date(r.get("ordered_at"), notes),
        ])
    story.append(data_table(
        ["Report", *(["Cost"] if costed else []), "Status", "Ordered"], rows,
        [CONTENT_W_MM - 34 - 30 - (30 if costed else 0), *([30] if costed else []), 34, 30],
        right=(len(rows[0]) - 1,),
    ))


def _service_history(data: dict, notes: set) -> list:
    """JLR online service history: vehicle, latest service, services, alerts."""
    out: list = []
    v = data.get("vehicle") if isinstance(data.get("vehicle"), dict) else {}
    vrows = [[lbl, cell(v[k], notes)] for lbl, k in [
        ("VIN", "vin"), ("Model", "model_name"), ("Model year", "model_year"),
        ("Engine", "engine"), ("Colour", "colour"),
        ("Warranty start", "warranty_start_date"),
        ("Registration country", "registration_country"),
    ] if v.get(k)]
    if vrows:
        out += [section("VEHICLE DETAILS"), kv_table(vrows)]

    # The latest service, as the on-screen "Latest Service Detail" card shows it, service items included.
    ls = data.get("last_service") if isinstance(data.get("last_service"), dict) else {}
    services = _bounded(data.get("services"), MAX_REPORT_ROWS, notes)
    if any(ls.get(k) for k in ("type", "distance", "date", "job_number", "repairer_name", "repairer_location",
                               "service_items")):
        out.append(section("LATEST SERVICE DETAIL" if services else "LAST SERVICE RECORDED"))
        ls_rows = [[lbl, cell(ls[key], notes)] for lbl, key in [
            ("Type", "type"), ("Distance", "distance"), ("Date", "date"),
            ("Job number", "job_number"),
            ("Repairer", "repairer_name"),
            ("Location", "repairer_location"),
            ("Repairer type", "repairer_type"),
        ] if ls.get(key)]
        if ls_rows:
            out.append(kv_table(ls_rows))
        items = _bounded(ls.get("service_items"), MAX_REPORT_ROWS, notes)
        if items:
            out.append(Paragraph("Service items", subhead))
            out += [Paragraph(f"•  {esc(cell(item, notes))}", bullet) for item in items]

    if services:
        out.append(section(f"SERVICE HISTORY ({len(services)})"))
        srv_rows = []
        for s in services:
            if not isinstance(s, dict):
                continue
            odo_str = ""
            if s.get("odometer"):
                odo_str = str(s["odometer"]).strip()
                # Some pages return "84089 km" already; only a bare number gets the unit.
                if not odo_str.lower().endswith("km"):
                    odo_str = f"{odo_str} km"
            srv_rows.append([cell(s.get("job_date"), notes), cell(odo_str, notes),
                             *(cell(s.get(k), notes) for k in ("repairer", "job_number", "details"))])
        out.append(data_table(["Date", "Odometer", "Repairer", "Job no.", "Details"], srv_rows,
                              [24, 24, 50, 24, CONTENT_W_MM - 122]))

    alerts = _bounded(data.get("alerts"), MAX_REPORT_ROWS, notes)
    if alerts:
        out.append(section(f"ALERTS ({len(alerts)})"))
        out += [Paragraph(f"•  {esc(cell(a, notes))}", bullet) for a in alerts]

    # When it was captured. The source and any link back to it stay off the PDF (client, Feb 2027).
    if data.get("captured_at"):
        out.append(Spacer(1, 4))
        out.append(Paragraph(esc(f"Captured {cell(fmt_datetime(data['captured_at']), notes)}"),
                             ParagraphStyle("prov", parent=small, textColor=MUTED)))
    return out


def _claims(data: dict, notes: set) -> list:
    """Accident / claim history."""
    out: list = []
    all_claims = data.get("claims") or data.get("accident_claims") or []
    claims = [c for c in _bounded(all_claims, MAX_REPORT_ROWS, notes) if isinstance(c, dict)]
    summary_rows = []
    if data.get("claim_count") is not None or claims:
        try:
            n = int(data["claim_count"]) if data.get("claim_count") is not None else len(all_claims)
        except (TypeError, ValueError):
            n = len(all_claims)
        summary_rows.append(["Claims on record", Paragraph(f"<b>{n}</b>", val_style)])
    if data.get("last_claim_date"):
        summary_rows.append(["Last claim", _date(data["last_claim_date"], notes)])
    if summary_rows:
        out += [Spacer(1, 6), kv_table(summary_rows)]
    if not claims:
        return out + [Spacer(1, 6), Paragraph("No claims recorded for this VIN.", body)]
    rows = []
    for c in claims:
        vehicle_line = _CODE.sub("", f"{c.get('manufacturer') or ''} {c.get('model') or ''}").strip()
        try:
            mileage_num = int(c.get("mileage_at_claim") or 0)
        except (TypeError, ValueError):
            mileage_num = 0
        locs = _bounded(c.get("damage_locations"), 12, notes)
        if c.get("glass_damage"):
            locs.append("Windscreen")
        rows.append([
            _date(c.get("accident_date") or c.get("creation_date"), notes),
            cell(vehicle_line, notes),
            f"{mileage_num:,} km" if mileage_num else "Not recorded",  # 0 means the insurer left it out
            cell(", ".join(str(loc).replace("-", " ").title() for loc in locs), notes),
        ])
    # The insurer's own claim reference is not printed: it identifies a person's claim, not the vehicle.
    out.append(section("CLAIMS"))
    out.append(data_table(["Date", "Vehicle", "Mileage", "Damage"], rows, [26, 50, 30, CONTENT_W_MM - 106]))
    return out


def _generic(data, notes: set) -> list:
    """Any other report: its summary and its sections, every title, label and value cleaned, lists bounded."""
    out: list = []
    if not isinstance(data, dict):
        return out
    if data.get("summary"):
        summary = cell(data["summary"], notes)
        if has_fact(summary):
            out += [Spacer(1, 6), Paragraph(esc(summary), body)]
    sections = data.get("sections") if isinstance(data.get("sections"), dict) else {}
    for name, val in _bounded(list(sections.items()), MAX_SECTIONS, notes):
        title = cell(name, notes)
        title = title.upper() if has_fact(title) else "FURTHER DETAILS"
        person = is_person_section(name)
        if isinstance(val, list):
            # In a section about a person a loose line has no label to allow it by: hidden (fail closed).
            items = [HIDDEN if person and i not in (None, "", [], {}) else cell(i, notes)
                     for i in _bounded(val, MAX_REPORT_ROWS, notes)]
            items = [i for i in items if i]
            if items:
                out.append(section(esc(title)))
                out += [Paragraph(f"•  {esc(i)}", bullet) for i in items]
        elif isinstance(val, dict):
            rows = [[cell(k, notes), _field(k, v, notes, person)]
                    for k, v in _bounded(list(val.items()), MAX_REPORT_ROWS, notes)]
            rows = [r for r in rows if r[0] and r[1]]
            if rows:
                out += [section(esc(title)), kv_table(rows)]
    return out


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
        notes: set = set()
        title = cell(_strip_vendor(r.get("name") or r.get("type") or "Report"), notes)
        if r.get("type") == "landrover_osh" and isinstance(data, dict):
            content = _service_history(data, notes)
        elif r.get("type") == "kredo_vin_history" and isinstance(data, dict):
            content = _claims(data, notes)
        else:
            content = _generic(data, notes)
        story.append(PageBreak())
        story.append(page_title((title if has_fact(title) else "Report").upper()))
        if r.get("mocked"):
            story.append(Paragraph(
                "MOCK DATA — will be replaced by the real provider response once integrated.", small))
        story += notes_block(notes)
        story += content
