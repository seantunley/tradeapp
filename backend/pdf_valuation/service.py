"""Warranty and plans, service history and reconditioning (skipped for unseen vehicles)."""
from __future__ import annotations

from typing import Optional

from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import KeepTogether, Paragraph, Spacer, Table, TableStyle

from core.media_execution import reports as report_pool
from core.pdf_support import _compute_service_gap, _fmt_zar
from models.submission import SERVICED_KM_MAX
from .theme import (
    BLACK, CONTENT_W_MM, DANGER, HALF_W_MM, INK, MUTED, OK, PAPER, WARN, body, esc, fmt_date, kv_table, section,
    side_by_side, small, val_style,
)
from .context import PdfContext
from .images import as_rlimage


def _coloured(text, colour, bold: bool = True) -> Paragraph:
    return Paragraph(esc(text), ParagraphStyle("status", parent=val_style, textColor=colour,
                                               fontName="Helvetica-Bold" if bold else "Helvetica"))


def recon_total(sub: dict) -> float:
    """The car's reconditioning total, as the Reconditioning section and the condition block (#1037) both print it."""
    items = sub.get("reconditioning_items") or []
    return (sub.get("reconditioning_total_zar") or sum((r.get("amount_zar") or 0) for r in items)) if items else 0


def _services(sub: dict) -> list:
    """The services due by the car's mileage, and which aren't in its service book, when the dealer ticked them (#1569).
    As the app words them (mobile redesign/vehicle/model.ts serviceRows)."""
    record = sub.get("service_record") or {}
    every, done = record.get("interval_km"), record.get("done") or []
    mileage = int(sub.get("mileage") or 0)
    if not every or mileage > SERVICED_KM_MAX or sub.get("service_history") == "No Service History":
        return []
    due = range(record.get("first_km") or every, mileage + 1, every)
    missing = [km for km in due if km not in done]
    if len(missing) == len(due):
        return []
    return [["Services done", f"{len(due) - len(missing)} of {len(due)}"],
            *([["Not in the book", ", ".join(f"{km:,}" for km in missing) + " km"]] if missing else [])]


async def add_service_and_reconditioning(ctx: PdfContext) -> None:
    sub, story = ctx.sub, ctx.story
    # An "unseen" vehicle had no physical inspection: service and reconditioning content would be undefined or
    # auto-defaulted, and misleading to print.
    if ctx.unseen:
        return

    # Warranty and plans, as the dealer declared them at valuation.
    warranty: list = []
    fw = sub.get("factory_warranty_status")
    mp = sub.get("maintenance_plan_status")
    sp = sub.get("service_plan_status")
    # The old yes/no answer counts only for a car from before the status: beside an empty status it means nothing
    # was answered, and False would print as expired (#1613).
    legacy = None if "factory_warranty_status" in sub else sub.get("factory_warranty")
    if fw or mp or sp or legacy is not None:
        def status(v: Optional[str], legacy_b: Optional[bool] = None) -> Paragraph:
            if v == "active" or (v != "expired" and legacy_b is True):
                return _coloured("Active", OK)
            if v == "expired":
                return _coloured("Expired", DANGER)
            if legacy_b is False:
                return _coloured("Expired / None", DANGER)
            return _coloured("Not answered", MUTED, bold=False)
        warranty = [
            ["Factory warranty", status(fw, legacy)],
            ["Maintenance plan", status(mp)],
            ["Service plan", status(sp)],
        ]

    service: list = []
    if sub.get("service_history"):
        last = sub.get("last_service_date")
        service = [
            ["History", sub.get("service_history")],
            *_services(sub),
            ["Last service", fmt_date(last) if last and last != "TBC" else "To be confirmed"],
            ["Service mileage", f"{int(sub.get('last_service_mileage')):,} km" if sub.get("last_service_mileage")
             else "To be confirmed"],
        ]
        gap = _compute_service_gap(sub)
        months = gap["months_ago"]
        km_since = gap["km_since"]
        if months is not None or km_since is not None:
            time_colour = DANGER if (months is not None and months >= 24) else (WARN if (months is not None and months >= 12) else OK)
            km_colour = DANGER if (km_since is not None and km_since >= 30000) else (WARN if (km_since is not None and km_since >= 15000) else OK)
            service.append(["Time since", _coloured(gap["label_time"], time_colour)])
            service.append(["Mileage since", _coloured(gap["label_km"], km_colour)])

    if warranty and service:
        story.append(side_by_side(
            [section("WARRANTY AND PLANS", HALF_W_MM), kv_table(warranty, HALF_W_MM, 34)],
            [section("SERVICE HISTORY", HALF_W_MM), kv_table(service, HALF_W_MM, 34)],
        ))
    elif warranty or service:
        story.append(section("WARRANTY AND PLANS" if warranty else "SERVICE HISTORY"))
        story.append(kv_table(warranty or service))

    # Reconditioning: one full-width line per item, its photos (up to five) underneath, then the total.
    recon_items = sub.get("reconditioning_items") or []
    if not recon_items:
        return
    story.append(section("RECONDITIONING"))
    total = recon_total(sub)
    head_style = ParagraphStyle("reconHead", parent=body, fontName="Helvetica-Bold", fontSize=9.5, leading=12,
                                textColor=INK)
    amount_w = 44.0
    thumb_w = CONTENT_W_MM / 5
    for r in recon_items:
        heading = r.get("category") or r.get("label") or "Reconditioning"
        if (ctx.cover_agent or r.get("body_panel")) and (area := r.get("area")):
            heading += f" · {area}"
        raw_photos = []
        if isinstance(r.get("photos"), list):
            raw_photos.extend([p for p in r["photos"] if p])
        if r.get("photo") and r["photo"] not in raw_photos:
            raw_photos.append(r["photo"])
        photo_row = None
        if raw_photos:
            thumbs: list = []
            for uri in raw_photos[:5]:
                raw = await ctx.images.fetch(uri)
                img = await report_pool.run(as_rlimage, raw, thumb_w - 2, (thumb_w - 2) * 0.75, fill=True) if raw else None
                thumbs.append(img or Paragraph("", small))
            while len(thumbs) < 5:  # five cells always, so the thumbnails keep one size
                thumbs.append(Paragraph("", small))
            photo_row = Table([thumbs], colWidths=[thumb_w * mm] * 5, hAlign="LEFT")
            photo_row.setStyle(TableStyle([
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 2 * mm),
                ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
            ]))
        head_row = Table(
            [[Paragraph(esc(heading), head_style),
              Paragraph(f'<para align="right"><b>{_fmt_zar(r.get("amount_zar") or 0)}</b></para>', body)]],
            colWidths=[(CONTENT_W_MM - amount_w) * mm, amount_w * mm], hAlign="LEFT",
        )
        head_row.setStyle(TableStyle([
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("BACKGROUND", (0, 0), (-1, -1), PAPER),
            ("LEFTPADDING", (0, 0), (-1, -1), 8), ("RIGHTPADDING", (0, 0), (-1, -1), 8),
            ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ]))
        story.append(KeepTogether([head_row, *([photo_row] if photo_row is not None else []), Spacer(1, 4)]))
    total_row = Table(
        [[Paragraph('<font name="Helvetica-Bold" size="8.5" color="#F6F6F4">TOTAL RECONDITIONING</font>', body),
          Paragraph(f'<para align="right"><font name="Helvetica-Bold" size="11" color="#F6F6F4">{_fmt_zar(total)}</font></para>', body)]],
        colWidths=[(CONTENT_W_MM - amount_w) * mm, amount_w * mm], hAlign="LEFT",
    )
    total_row.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), BLACK),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 8), ("RIGHTPADDING", (0, 0), (-1, -1), 8),
        ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
    ]))
    story.append(total_row)
