"""Market values, AI market analysis, tyre estimate and AI vehicle insights."""
from __future__ import annotations

import re
from datetime import datetime

import pdf_safety
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, Spacer, Table

from core.pdf_support import _fmt_zar
from .theme import MUTED, body, row_style, section_title, small, val_style, value_cell
from .context import PdfContext


def add_market_values(ctx: PdfContext) -> None:
    sub, story = ctx.sub, ctx.story

    # ============ MARKET VALUES ============
    # Feb 2027 — vendor name (Kredo) removed from the PDF at the
    # client's request. Data is still Kredo-sourced under the hood.
    mv = sub.get("market_values") or {}
    if isinstance(mv, dict) and mv.get("status") == "ok":
        story.append(Paragraph("MARKET VALUES", section_title))
        mv_mono = ParagraphStyle("mvMono", parent=val_style, fontName="Courier-Bold", fontSize=9)
        mv_rows = [
            ["New List Price", Paragraph(_fmt_zar(mv.get("new_list_price_zar")), mv_mono)],
            ["M&M Code", Paragraph(str(mv.get("mm_code") or "—"), mv_mono)],
            ["Trade Value", Paragraph(_fmt_zar(mv.get("trade_price_zar")), mv_mono)],
            ["Retail Value", Paragraph(_fmt_zar(mv.get("retail_price_zar")), mv_mono)],
        ]
        t_mv = Table(mv_rows, colWidths=[46 * mm, 140 * mm])
        t_mv.setStyle(row_style())
        story.append(t_mv)
        # Footer note — provenance + captured-at timestamp so the reader
        # knows this is a locked historical snapshot, not a live reading.
        fetched_at = mv.get("fetched_at")
        try:
            if isinstance(fetched_at, datetime):
                ts_txt = fetched_at.strftime("%d %b %Y %H:%M UTC")
            elif isinstance(fetched_at, str):
                ts_txt = fetched_at.split(".")[0].replace("T", " ") + " UTC"
            else:
                ts_txt = "—"
        except Exception:
            ts_txt = "—"
        story.append(Spacer(1, 2))
        # Feb 2027 — client asked to keep the source of VIN-linked
        # data OFF the PDF. The market-values were still captured &
        # locked at valuation time, so we surface the timestamp
        # (useful for reference) without naming Kredo.
        story.append(Paragraph(
            f"Captured {ts_txt} · locked at valuation",
            small,
        ))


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
        story.append(Paragraph("AI MARKET ANALYSIS", section_title))
        # Model / generated stamp — small caption on top.
        stamp_bits: list[str] = []
        if ma_wrap.get("generated_at"):
            stamp_bits.append(f"Generated {str(ma_wrap['generated_at'])[:19].replace('T', ' ')} UTC")
        if ma_wrap.get("model"):
            stamp_bits.append(f"Model: {ma_wrap['model']}")
        if ma.get("confidence"):
            stamp_bits.append(f"Confidence: {str(ma['confidence']).upper()}")  # AI may return a non-string
        if ma_wrap.get("inputs_unverified"):
            stamp_bits.append("Made before input checks existed: regenerate to confirm it still matches the vehicle and its reports.")
        if stamp_bits:
            story.append(Paragraph(" · ".join(stamp_bits), small))
            story.append(Spacer(1, 3))

        # Number rows — mirror on-screen "Estimated Market Range /
        # Trade / Retail" panel.
        rng = ma.get("estimated_market_range_zar") or {}
        ma_rows: list = []
        if rng.get("low") is not None or rng.get("high") is not None:
            ma_rows.append([
                "Estimated Market Range",
                value_cell(f"{_fmt_zar(rng.get('low'))} — {_fmt_zar(rng.get('high'))}"),
            ])
        if rng.get("typical") is not None:
            ma_rows.append(["Typical Market Value", value_cell(_fmt_zar(rng.get("typical")))])
        if ma.get("trade_price_estimate_zar") is not None:
            ma_rows.append(["Trade Estimate", value_cell(_fmt_zar(ma.get("trade_price_estimate_zar")))])
        if ma.get("retail_price_estimate_zar") is not None:
            ma_rows.append(["Retail Estimate", value_cell(_fmt_zar(ma.get("retail_price_estimate_zar")))])
        if ma.get("recon_impact_zar") is not None:
            ma_rows.append(["Recon Adjustment", value_cell(f"− {_fmt_zar(ma.get('recon_impact_zar'))}")])
        if ma_rows:
            t_ma = Table(ma_rows, colWidths=[52 * mm, 132 * mm])
            t_ma.setStyle(row_style())
            story.append(t_ma)
            story.append(Spacer(1, 4))

        # Year positioning + Mileage positioning paragraphs — new
        # first-class narrative fields so the dealer can see exactly how
        # the year of production and the mileage moved the price against
        # comparable AutoTrader listings.
        if ma.get("year_positioning"):
            story.append(Paragraph("<b>Year positioning</b>", body))
            story.append(Paragraph(str(ma.get("year_positioning")), body))
            story.append(Spacer(1, 3))
        if ma.get("mileage_positioning"):
            story.append(Paragraph("<b>Mileage positioning</b>", body))
            story.append(Paragraph(str(ma.get("mileage_positioning")), body))
            story.append(Spacer(1, 3))

        # Listings summary paragraph.
        if ma.get("listings_summary"):
            story.append(Paragraph("<b>Listings summary</b>", body))
            story.append(Paragraph(str(ma.get("listings_summary")), body))
            story.append(Spacer(1, 3))

        # Key factors bullet list — one of the most useful takeaways for
        # a buyer at inspection.
        kf = ma.get("key_factors") or []
        if kf:
            story.append(Paragraph("<b>Key factors</b>", body))
            for f in kf:
                story.append(Paragraph(f"•  {f}", small))
            story.append(Spacer(1, 3))

        # Market-guide alignment explanation (vendor names removed: white-label rule, RPT-15).
        if ma.get("kredo_alignment"):
            story.append(Paragraph("<b>Market-guide alignment</b>", body))
            story.append(Paragraph(pdf_safety.white_label(ma.get("kredo_alignment")), body))
            story.append(Spacer(1, 3))

        # Disclaimer — tiny grey text so admins know how the estimate was
        # derived.
        if ma.get("disclaimer"):
            disc_style = ParagraphStyle(
                "disc", parent=small, textColor=MUTED, fontSize=6.5, leading=8,
            )
            story.append(Paragraph(str(ma.get("disclaimer")), disc_style))

    # ============ TYRE ESTIMATE ============
    tyre_wrap = sub.get("tyre_estimate") or {}
    tyre = tyre_wrap.get("estimate") if isinstance(tyre_wrap, dict) else None
    if tyre:
        story.append(Paragraph("TYRE REPLACEMENT ESTIMATE", section_title))
        tyre_rows = [
            ["Tyre Spec", value_cell(tyre.get("tyre_spec") or "—")],
            ["Set of 4 Replacement", value_cell(_fmt_zar(tyre.get("total_replacement_estimate_zar")))],
            ["Fitment & Balance", value_cell(_fmt_zar(tyre.get("fitment_and_balance_zar")))],
            ["Confidence", value_cell(str(tyre.get("confidence") or "—").upper())],
        ]
        t_t = Table(tyre_rows, colWidths=[46 * mm, 140 * mm])
        t_t.setStyle(row_style())
        story.append(t_t)

    # ============ AI VEHICLE INSIGHTS (recalls / known issues) ============
    # Feb 2027 — if the dealer generated GPT-5.2 vehicle insights on
    # the vehicle detail page, replay the salient bullets here so the
    # PDF captures the same expert brief buyers see in-app.
    insights_wrap = sub.get("vehicle_insights") or {}
    insights = insights_wrap.get("insights") if isinstance(insights_wrap, dict) else None
    if isinstance(insights, dict):
        recalls = insights.get("recalls") or []
        # The stored names (services/ai_schemas.py); the older names are kept for insights stored before them (#406).
        known = insights.get("common_issues") or insights.get("known_issues") or []
        recomm = insights.get("buying_checklist") or insights.get("recommendations") or []
        summary_txt = (insights.get("summary") or "").strip()
        if recalls or known or recomm or summary_txt:
            story.append(Paragraph("AI VEHICLE ANALYSIS", section_title))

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
                story.append(Paragraph("<b>Recalls</b>", body))
                for line in _bullets(recalls):
                    story.append(Paragraph(line, body))
                story.append(Spacer(1, 3))
            if known:
                story.append(Paragraph("<b>Known issues to check</b>", body))
                for line in _bullets(known):
                    story.append(Paragraph(line, body))
                story.append(Spacer(1, 3))
            if recomm:
                story.append(Paragraph("<b>Buying checklist</b>", body))
                for line in _bullets(recomm):
                    story.append(Paragraph(line, body))
            story.append(Spacer(1, 4))
            story.append(Paragraph(
                "AI-generated summary — verify against a workshop inspection before committing to purchase.",
                small,
            ))
