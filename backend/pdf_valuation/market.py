"""Market values, AI market analysis, tyre estimate and AI vehicle insights."""
from __future__ import annotations

import math
import re

from reportlab.lib import colors as rl_colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import Flowable, Paragraph, Spacer, Table, TableStyle

from core.pdf_support import _fmt_zar
from core.value_estimate import estimate, latest_no_price
from .headings import section
from .theme import (
    CONTENT_W_MM, INK, LABEL_W_MM, LINE, MUTED, WARNING_BG, WARNING_TEXT, body, bullet, esc, fmt_date, fmt_datetime, kv_table, rand,
    small, subhead, val_style,
)
from .context import PdfContext


MARK = rl_colors.HexColor("#0F7A4D")  # the logo's green, dark enough for white paper


def _num(v):
    """A price as the app and core.value_estimate count one: finite and positive (a 0 is TransUnion's 'no value')."""
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and v > 0 else None


def _no_price_note(sub: dict):
    """The app's rule (#571, mobile tuAnswer.latestNoPrice): when TransUnion's latest answer for the car's details is
    newer than its last good valuation and had no price, there is no current value: (its note, the older price's
    label), else None. A cover agent's view carries no latest answer, so it shows the stored values, as their app does."""
    if not latest_no_price(sub):
        return None
    a = sub["tu_values_attempt"]
    same = bool(a.get("key")) and a.get("key") == sub.get("tu_values_valued_key")
    previous = _num(sub.get("tu_values_trade")) is not None or _num(sub.get("tu_values_retail")) is not None
    these = "The corrected details" if previous and not same else "These details"  # as the app words it
    mm = a.get("mm_code") not in (None, "", "[]", "0")
    # MSG039: TransUnion couldn't match the VIN and registration to a vehicle; it doesn't mean the model is missing (#702).
    which = "the corrected" if previous and not same else "this"
    note = (f"TransUnion recognises {these.lower()} but hasn't published trade or retail values yet."
            if a.get("result_code") != "MSG039" and mm else
            f"TransUnion couldn't match {which} VIN and registration to a vehicle. Check both against the licence disc.")
    return note, "Earlier TransUnion value" if same else "Previous details"


# The estimate's words, the same as the app's (mobile tuAnswer.ESTIMATE_TAG / ESTIMATE_LINE; owner, 9 Dec 2026, #704).
ESTIMATE_TAG = "Estimate · not TransUnion's value"
ESTIMATE_LINE = ("TransUnion couldn't value this VIN and registration. "
                 "This estimate is based on the M&M code, year and model only.")
# TransUnion was never asked for this car (#709 review: not "couldn't value")
ESTIMATE_LINE_UNASKED = ("There is no TransUnion value for this car yet. "
                         "This estimate is based on the M&M code, year and model only.")
_estimate_tag = ParagraphStyle("estimateTag", parent=body, fontName="Helvetica-Bold", fontSize=9, leading=12,
                               textColor=WARNING_TEXT)
_estimate_line = ParagraphStyle("estimateLine", parent=small, textColor=WARNING_TEXT)


def _estimate_box(est: dict) -> Table:
    """The estimated trade and retail in a highlighted box, labelled as an estimate and never as TransUnion's (#704)."""
    def money(v) -> Paragraph:
        return Paragraph(f"<b>{_fmt_zar(v)}</b>", val_style)
    rows = [r for r in (
        ["Estimated trade", money(est["trade"])] if est.get("trade") is not None else None,
        ["Estimated retail", money(est["retail"])] if est.get("retail") is not None else None,
        # what the guide was priced on: M&M code, year and mileage (#704 review)
        ["Based on", " · ".join(str(x) for x in (f"M&M {est['mm_code']}" if est.get("mm_code") else None, est.get("year"),
                                                 f"{est['mileage']:,} km" if est.get("mileage") is not None else None) if x)]
        if est.get("mm_code") or est.get("year") else None,
    ) if r]
    inner_mm = CONTENT_W_MM - 8  # inside the box's padding
    # the figures line up with the TransUnion rows above (the box's padding is taken off the label column)
    box = Table([[Paragraph(esc(ESTIMATE_TAG.upper()), _estimate_tag)], [kv_table(rows, width_mm=inner_mm, label_mm=LABEL_W_MM - 4)],
                 [Paragraph(esc(ESTIMATE_LINE if est.get("answered", True) else ESTIMATE_LINE_UNASKED), _estimate_line)]],
                colWidths=[CONTENT_W_MM * mm], hAlign="LEFT")
    box.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), WARNING_BG), ("BOX", (0, 0), (-1, -1), 0.9, WARNING_TEXT),
        ("LEFTPADDING", (0, 0), (-1, -1), 4 * mm), ("RIGHTPADDING", (0, 0), (-1, -1), 4 * mm),
        ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ("TOPPADDING", (0, 0), (-1, 0), 7), ("BOTTOMPADDING", (0, -1), (-1, -1), 7),
    ]))
    return box


def _values(ctx: PdfContext):
    """(trade, retail, why there is no current value or None, the estimate or None): one rule for the whole report."""
    sub = ctx.sub
    est = sub.get("value_estimate") if ctx.cover_agent else estimate(sub)
    return _num(sub.get("tu_values_trade")), _num(sub.get("tu_values_retail")), _no_price_note(sub), est


def current_values(ctx: PdfContext) -> tuple:
    """(trade, retail, estimated): TransUnion's current values, else the estimate's. An outdated value is never current."""
    trade, retail, no_price, est = _values(ctx)
    if no_price is None and (trade is not None or retail is not None):
        return trade, retail, False
    return ((est or {}).get("trade"), (est or {}).get("retail"), True) if est else (None, None, False)


class ValueLine(Flowable):
    """TransUnion trade and retail on one line, at their true distance. No covers and no offer: those are not values."""

    def __init__(self, trade, retail):
        super().__init__()
        self.values = ((trade, "TransUnion trade"), (retail, "TransUnion retail"))
        self.width, self.height = CONTENT_W_MM * mm, 66

    def draw(self):
        c, y = self.canv, 50
        numbers = [v for v, _ in self.values]
        low, high = min(numbers) * 0.9, max(numbers) * 1.03
        xs = [(v - low) / (high - low) * self.width for v in numbers]
        c.setLineCap(1)
        c.setLineWidth(8)
        c.setStrokeColor(LINE)
        c.line(4, y, self.width - 4, y)
        c.setStrokeColor(MARK)
        c.line(min(xs), y, max(xs), y)
        c.setStrokeColor(rl_colors.white)
        c.setLineWidth(2)
        c.setFillColor(MARK)
        for x in xs:
            c.circle(x, y, 7.5, stroke=1, fill=1)
        # Close together, the two labels stand either side of the middle instead of over each other.
        close, middle = abs(xs[1] - xs[0]) < 120, sum(xs) / 2
        for x, (value, label) in zip(xs, self.values):
            c.setFillColor(MUTED)
            if close:
                left = (x, value) == min(zip(xs, numbers))
                write, at = (c.drawRightString, middle - 8) if left else (c.drawString, middle + 8)
                if xs[0] == xs[1]:
                    write, at = (c.drawRightString, middle - 8) if label.endswith("trade") else (c.drawString, middle + 8)
            else:
                write, at = c.drawCentredString, min(max(x, 45), self.width - 45)
            c.setFont("Helvetica", 9)
            write(at, 25, label)
            c.setFillColor(INK)
            c.setFont("Helvetica-Bold", 13)
            write(at, 9, rand(value))


def add_market_values(ctx: PdfContext) -> None:
    """The car's TransUnion values, the same as the app shows and the car is valued at (#331; owner, 8 Dec 2026, #652).
    When TransUnion has no trade and retail, the second price guide's figures (by M&M code, year and model) follow in a
    highlighted box as an estimate, never as TransUnion's value (core.value_estimate; owner, 9 Dec 2026, #704)."""
    sub, story = ctx.sub, ctx.story

    def money(v) -> Paragraph:
        return Paragraph(f"<b>{_fmt_zar(v)}</b>", val_style)
    trade, retail, no_price, est = _values(ctx)
    listed = _num(sub.get("tu_values_list_price"))
    mm = sub.get("tu_values_mm_code") if sub.get("tu_values_mm_code") not in (None, "", "[]", "0") else None
    if no_price is None and trade is None and retail is None and listed is None and est is None:
        return
    line = no_price is None and trade is not None and retail is not None
    story.append(section("WHERE THE VALUE SITS" if line else "MARKET VALUES"))
    if line:
        story.append(ValueLine(trade, retail))
    if no_price:
        note, label = no_price
        rows = [["TransUnion trade", "No current value"], ["TransUnion retail", "No current value"]]
        if trade is not None or retail is not None:
            earlier = " · ".join(f"{_fmt_zar(v)} {what}" for v, what in ((trade, "trade"), (retail, "retail"))
                                 if v is not None)
            rows.append([label, earlier])
        story.append(kv_table(rows))
        story.append(Spacer(1, 3))
        story.append(Paragraph(esc(note), small))
    else:
        rows = [r for r in (
            None if line else ["TransUnion trade", money(trade) if trade is not None else "No value"],
            None if line else ["TransUnion retail", money(retail) if retail is not None else "No value"],
            ["New list price", money(listed)] if listed is not None else None,
            ["M&M code", mm] if mm else None,
        ) if r]
        if rows:
            story.append(kv_table(rows))
        if trade is not None or retail is not None or listed is not None:
            story.append(Spacer(1, 3))
            story.append(Paragraph(f"TransUnion values, {fmt_datetime(sub.get('tu_values_fetched_at')) or '—'}", small))
    if est:
        story.append(Spacer(1, 6))
        story.append(_estimate_box(est))


def _made(wrap, verb: str) -> str:
    """'Estimated 6 Dec 2026' from a stored result's generated_at, for the section heading's note; '' without one."""
    when = fmt_date(wrap.get("generated_at")) if isinstance(wrap, dict) and wrap.get("generated_at") else ""
    return f"{verb} {when}" if when else ""


def add_insights(ctx: PdfContext) -> None:
    sub, story = ctx.sub, ctx.story

    # ============ AI MARKET ANALYSIS ============
    # The analysis payload lives at `sub.market_analysis.analysis.*`
    # (the outer object also carries `generated_at` + `model`). Historic
    # code here read the wrong schema (`estimated_value.low_zar` etc.)
    # and produced an empty section. This renderer mirrors the on-screen
    # panel so admins / dealers see the same numbers + reasoning on the
    # printed PDF.
    ma_wrap = sub.get("market_analysis") or {}
    ma = ma_wrap.get("analysis") if isinstance(ma_wrap.get("analysis"), dict) else {}
    if ma:
        story.append(section("MARKET ESTIMATE"))
        # When it was made, as a small caption on top (dealers never see AI wording: owner's rule, 5 Dec 2026).
        stamp_bits: list[str] = []
        if ma_wrap.get("generated_at"):
            stamp_bits.append(f"Updated {fmt_datetime(ma_wrap['generated_at'])}")
        if ma.get("confidence"):
            stamp_bits.append(f"Confidence: {str(ma['confidence']).upper()}")  # AI may return a non-string
        if ma_wrap.get("aged"):  # over 30 days old (routes/submission_ai.mark_aged, owner 8 Dec 2026)
            stamp_bits.append("This estimate is over 30 days old: refresh it in the app for a current one.")
        if ma_wrap.get("inputs_unverified"):
            stamp_bits.append("Made before input checks existed: refresh to confirm it still matches the vehicle and its reports.")
        if stamp_bits:
            story.append(Paragraph(" · ".join(stamp_bits), small))
            story.append(Spacer(1, 3))

        # Number rows — mirror on-screen "Estimated Market Range /
        # Trade / Retail" panel.
        rng = ma.get("estimated_market_range_zar") or {}
        ma_rows: list = []
        if rng.get("low") is not None or rng.get("high") is not None:
            ma_rows.append([
                "Estimated market range",
                f"{_fmt_zar(rng.get('low'))} — {_fmt_zar(rng.get('high'))}",
            ])
        if rng.get("typical") is not None:
            ma_rows.append(["Typical market value", _fmt_zar(rng.get("typical"))])
        if ma.get("trade_price_estimate_zar") is not None:
            ma_rows.append(["Trade estimate", _fmt_zar(ma.get("trade_price_estimate_zar"))])
        if ma.get("retail_price_estimate_zar") is not None:
            ma_rows.append(["Retail estimate", _fmt_zar(ma.get("retail_price_estimate_zar"))])
        if ma.get("recon_impact_zar") is not None:
            ma_rows.append(["Recon adjustment", f"− {_fmt_zar(ma.get('recon_impact_zar'))}"])
        if ma_rows:
            t_ma = kv_table(ma_rows)
            story.append(t_ma)
            story.append(Spacer(1, 4))

        # Year positioning + Mileage positioning paragraphs: how the year of production and the mileage moved the
        # estimate (any sentence about adverts was removed when it was made: enforce_evidence, #122).
        if ma.get("year_positioning"):
            story.append(Paragraph("Year positioning", subhead))
            story.append(Paragraph(str(ma.get("year_positioning")), body))
            story.append(Spacer(1, 3))
        if ma.get("mileage_positioning"):
            story.append(Paragraph("Mileage positioning", subhead))
            story.append(Paragraph(str(ma.get("mileage_positioning")), body))
            story.append(Spacer(1, 3))

        # The live adverts, in the server's words from what it read (asking prices, when read).
        if ma.get("listings_summary"):
            story.append(Paragraph("Live adverts", subhead))
            story.append(Paragraph(str(ma.get("listings_summary")), body))
            story.append(Spacer(1, 3))

        # Key factors bullet list — one of the most useful takeaways for
        # a buyer at inspection.
        kf = ma.get("key_factors") or []
        if kf:
            story.append(Paragraph("Key factors", subhead))
            for f in kf:
                story.append(Paragraph(f"•  {esc(f)}", bullet))
            story.append(Spacer(1, 3))

        # Disclaimer — tiny grey text saying what the estimate rests on, as the server wrote it (only current
        # estimates reach here: older ones are out of date, routes/submission_ai.current_ai_results, #122).
        if ma.get("disclaimer"):
            disc_style = ParagraphStyle(
                "disc", parent=small, textColor=MUTED, fontSize=6.5, leading=8,
            )
            story.append(Paragraph(str(ma.get("disclaimer")), disc_style))

    # ============ TYRE ESTIMATE ============
    # The tyres and recall analysis is a report section the dealer picks (#1479).
    tyre_wrap = (sub.get("tyre_estimate") or {}) if ctx.shows("tyres") else {}
    tyre = tyre_wrap.get("estimate") if isinstance(tyre_wrap, dict) else None
    if isinstance(tyre, dict) and tyre:
        # The same rows as the ownership report's (pdf_documents/cartrust.py, #537); a row with no figure is left out.
        def _range(r):
            if not isinstance(r, dict):
                return None
            if r.get("low") is not None and r.get("high") is not None:
                return f"{_fmt_zar(r['low'])} to {_fmt_zar(r['high'])}"
            return _fmt_zar(r["typical"]) if r.get("typical") is not None else None

        def _zar(v):
            return _fmt_zar(v) if v is not None else None

        brands = tyre.get("recommended_brands")
        rows = [
            ["Tyre size", tyre.get("tyre_spec")],
            ["Price per tyre", _range(tyre.get("per_tyre_range_zar"))],
            ["Set of four", _range(tyre.get("set_of_four_zar"))],
            ["Fitment and balancing", _zar(tyre.get("fitment_and_balance_zar"))],
            ["Total replacement", _zar(tyre.get("total_replacement_estimate_zar"))],
            ["Suggested brands", ", ".join(str(b) for b in brands) if isinstance(brands, list) else brands],
            ["Notes", tyre.get("notes")],
            ["Confidence", str(tyre.get("confidence") or "").capitalize()],
        ]
        story.append(section("TYRE REPLACEMENT ESTIMATE", note=_made(tyre_wrap, "Estimated")))
        story.append(kv_table([r for r in rows if r[1]]))
        story.append(Spacer(1, 3))
        story.append(Paragraph("An estimate of South African retail prices: confirm at a fitment centre.", small))

    # ============ AI VEHICLE INSIGHTS (recalls / known issues) ============
    # Feb 2027 — if the dealer generated GPT-5.2 vehicle insights on
    # the vehicle detail page, replay the salient bullets here so the
    # PDF captures the same expert brief buyers see in-app.
    insights_wrap = (sub.get("vehicle_insights") or {}) if ctx.shows("tyres") else {}
    insights = insights_wrap.get("insights") if isinstance(insights_wrap, dict) else None
    if isinstance(insights, dict):
        recalls = insights.get("recalls") or []
        # The stored names (services/ai_schemas.py); the older names are kept for insights stored before them (#406).
        known = insights.get("common_issues") or insights.get("known_issues") or []
        recomm = insights.get("buying_checklist") or insights.get("recommendations") or []
        summary_txt = (insights.get("summary") or "").strip()
        if recalls or known or recomm or summary_txt:
            story.append(section("RECALLS AND KNOWN ISSUES", note=_made(insights_wrap, "Compiled")))
            # Always printed: general guidance, never an official recall check (insights["verified"] is False; #537,
            # the ownership report's wording).
            story.append(Paragraph("General guidance, not an official recall check: confirm recall status with the "
                                   "manufacturer by VIN.", small))
            story.append(Spacer(1, 4))

            def _esc(v: str) -> str:
                s = str(v)
                # Feb 2027 — GPT-5.2 sometimes appends "Source: <vendor>"
                # citations to recall/known-issue bullets. Strip any
                # vendor citation before escaping so the PDF stays
                # source-agnostic per client request.
                s = re.sub(
                    r"\s*[\(\[\—\-]\s*Source[s]?:.*?(?=$|[\n\.\;\)\]])",
                    "",
                    s,
                    flags=re.I,
                )
                s = re.sub(r"\bSource[s]?:\s*[^.\n]*", "", s, flags=re.I)
                s = re.sub(
                    r"\b(Kredo(?:\s+VIN|\s+Mobility)?|Bimmervin|MBTools|Outvin)\b",
                    "",
                    s,
                    flags=re.I,
                )
                # Tidy up leftover whitespace / dangling separators.
                s = re.sub(r"\s{2,}", " ", s).strip(" —-·,;:")
                return (
                    s.replace("&", "&amp;")
                    .replace("<", "&lt;")
                    .replace(">", "&gt;")
                )

            if summary_txt:
                story.append(Paragraph(_esc(summary_txt), body))
                story.append(Spacer(1, 4))

            def _bullets(items):
                lines = []
                for item in items[:8]:
                    if isinstance(item, dict):
                        note = item.get("summary") or item.get("description") or ""
                        txt = item.get("title") or note
                        if item.get("typical_cost_zar"):
                            note = f"{note} (typical cost: {item['typical_cost_zar']})".strip()
                        if item.get("year_range"):
                            note = f"{note} (affects {item['year_range']})".strip()
                        if note and note != txt:
                            txt = f"<b>{_esc(str(txt))}</b> — {_esc(str(note))}"
                        else:
                            txt = _esc(str(txt))
                    else:
                        txt = _esc(str(item))
                    if txt.strip():
                        lines.append(f"• {txt}")
                return lines

            if recalls:
                story.append(Paragraph("Recalls", subhead))
                for line in _bullets(recalls):
                    story.append(Paragraph(line, bullet))
                story.append(Spacer(1, 3))
            if known:
                story.append(Paragraph("Known issues to check", subhead))
                for line in _bullets(known):
                    story.append(Paragraph(line, bullet))
                story.append(Spacer(1, 3))
            if recomm:
                story.append(Paragraph("Buying checklist", subhead))
                for line in _bullets(recomm):
                    story.append(Paragraph(line, bullet))
            story.append(Spacer(1, 4))
            story.append(Paragraph(
                "General guidance — verify against a workshop inspection before committing to purchase.",
                small,
            ))
