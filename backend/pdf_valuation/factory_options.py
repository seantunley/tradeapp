"""Factory-fitted options: BMW (Bimmervin), Mercedes (mbtools) and multi-make (Outvin)."""
from __future__ import annotations

from typing import Any

from reportlab.lib import colors as rl_colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, Table

from .theme import CONTENT_W_MM, PAPER, esc, row_style, section, small, value_cell
from .context import PdfContext
from services.cartrust_ownership import cell


def _clean(value) -> str:
    """Supplier text as the report prints it: nested values flattened key by key, then cleaned (#492 review)."""
    return cell(value, set())


def add_factory_options(ctx: PdfContext) -> None:
    sub, story = ctx.sub, ctx.story

    # ============ BMW FACTORY FITTED OPTIONS (Bimmervin) ============
    # Only rendered for BMW-group vehicles that have a cached Bimmervin
    # snapshot. Shows the raw factory-fitted option list (SA + E codes)
    # with plain-English descriptions from the local dictionary. No
    # chassis/colour/fabric meta — those are already in the vehicle
    # details table above.
    bs = sub.get("bimmer_spec") or {}
    if isinstance(bs, dict) and bs.get("status") == "ok":
        story.append(section("FACTORY FITTED VEHICLE OPTIONS"))
        # Caption row — VIN reminder + a compact SA / E / HO count
        # summary so the dealer can gauge the scope at a glance without
        # counting rows.
        opt_counts = bs.get("option_counts") or {}
        sa_n = int(opt_counts.get("sa") or 0)
        e_n = int(opt_counts.get("e") or 0)
        ho_n = int(opt_counts.get("ho") or 0)
        described_n = int(opt_counts.get("described") or 0)
        total_n = sa_n + e_n + ho_n
        cap_bits = [f"VIN {bs.get('vin') or '—'}"]
        if total_n:
            cap_bits.append(f"{total_n} options")
        if sa_n:
            cap_bits.append(f"{sa_n} SA")
        if e_n:
            cap_bits.append(f"{e_n} E")
        if ho_n:
            cap_bits.append(f"{ho_n} HO")
        if described_n and total_n:
            cap_bits.append(f"{described_n}/{total_n} named")
        story.append(Paragraph(
            f'<font name="Helvetica" size="8" color="#555555">' +
            esc(_clean(" · ".join(str(b) for b in cap_bits))) +
            "</font>",
            small,
        ))
        opts = [o for o in (bs.get("options") or []) if isinstance(o, dict)] if isinstance(bs.get("options"), list) else []
        if opts:
            # Nicer typography and colour-blocked "Kind" column so SA /
            # E / HO groups read like proper section chips. Also uses
            # slightly larger row padding for a calmer, less cramped
            # feel on print.
            opt_rows: list[list[Any]] = [["Kind", "Code", "Description"]]
            order = {"SA": 0, "E": 1, "HO": 2}
            sorted_opts = sorted(
                opts,
                key=lambda x: (order.get(str(x.get("kind")), 9), str(x.get("code") or "")),
            )
            for o in sorted_opts:
                kind = o.get("kind") or ""
                code = o.get("code") or ""
                desc = o.get("description") or "—"
                opt_rows.append([
                    Paragraph(
                        f'<font name="Helvetica-Bold" size="8">{esc(_clean(kind))}</font>',
                        ParagraphStyle("opt_kind", parent=small, leading=10, alignment=1),
                    ),
                    Paragraph(
                        f'<font name="Courier-Bold" size="8">{esc(_clean(code))}</font>',
                        ParagraphStyle("opt_code", parent=small, leading=10),
                    ),
                    value_cell(_clean(desc) or "—"),
                ])
            t_opts = Table(opt_rows, colWidths=[14 * mm, 22 * mm, (CONTENT_W_MM - 36) * mm], repeatRows=1)
            ts_opts = row_style()
            ts_opts.add("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 8)
            ts_opts.add("BACKGROUND", (0, 0), (-1, 0), PAPER)
            # Colour the Kind column a subtle tint so SA/E/HO groups are
            # visually separable without adding row-band shading which
            # can print poorly.
            ts_opts.add("BACKGROUND", (0, 1), (0, -1), rl_colors.HexColor("#FAFAFA"))
            ts_opts.add("ALIGN", (0, 0), (0, -1), "CENTER")
            ts_opts.add("LEFTPADDING", (0, 0), (-1, -1), 6)
            ts_opts.add("TOPPADDING", (0, 1), (-1, -1), 3)
            ts_opts.add("BOTTOMPADDING", (0, 1), (-1, -1), 3)
            t_opts.setStyle(ts_opts)
            story.append(t_opts)
        else:
            story.append(Paragraph("No factory options returned for this VIN.", small))

    # ============ MERCEDES FACTORY FITTED OPTIONS (mbtools.com) ============
    # Mercedes-family twin of the Bimmervin BMW block above. Only rendered
    # when the submission carries an `mb_spec` snapshot (i.e. the dealer
    # actually ordered the mb_options report). Layout mirrors the BMW
    # section so print + on-screen readers get a consistent look; the only
    # deltas are (a) we surface the mbtools-provided chassis / model year /
    # head-unit / navi-region metadata in the caption, and (b) we render
    # SA codes only (Mercedes doesn't return E/HO groups). Codes without a
    # `salesTerm` from the API fall back to code-only rows.
    ms = sub.get("mb_spec") or {}
    if isinstance(ms, dict) and ms.get("status") == "ok":
        story.append(section("FACTORY FITTED VEHICLE OPTIONS"))
        cap_bits = [f"VIN {ms.get('vin') or '—'}"]
        if ms.get("series"):
            cap_bits.append(f"Chassis W{ms['series']}")
        if ms.get("year"):
            cap_bits.append(str(ms['year']))
        if ms.get("fuel"):
            cap_bits.append(ms['fuel'])
        hu = ms.get("headunit") or {}
        if hu.get("generation"):
            cap_bits.append(f"Head Unit {hu['generation']}")
        if hu.get("navi_region"):
            cap_bits.append(f"Navi {hu['navi_region']}")
        total_n = int(ms.get("options_total") or 0)
        with_desc = int(ms.get("options_with_desc") or 0)
        if total_n:
            cap_bits.append(f"{total_n} options")
        if with_desc and total_n:
            cap_bits.append(f"{with_desc}/{total_n} named")
        story.append(Paragraph(
            '<font name="Helvetica" size="8" color="#555555">' +
            esc(_clean(" · ".join(str(b) for b in cap_bits))) +
            "</font>",
            small,
        ))

        opts = [o for o in (ms.get("options") or []) if isinstance(o, dict)] if isinstance(ms.get("options"), list) else []
        if opts:
            # Sort: named codes first (more useful to dealers), then
            # unnamed alphanumerically. Same visual style as BMW section.
            sorted_opts = sorted(
                opts,
                key=lambda x: (0 if x.get("description") else 1, str(x.get("code") or "")),
            )
            opt_rows: list[list[Any]] = [["Kind", "Code", "Description"]]
            for o in sorted_opts:
                kind = o.get("kind") or "SA"
                code = o.get("code") or ""
                desc = o.get("description") or "—"
                opt_rows.append([
                    Paragraph(
                        f'<font name="Helvetica-Bold" size="8">{esc(_clean(kind))}</font>',
                        ParagraphStyle("mb_opt_kind", parent=small, leading=10, alignment=1),
                    ),
                    Paragraph(
                        f'<font name="Courier-Bold" size="8">{esc(_clean(code))}</font>',
                        ParagraphStyle("mb_opt_code", parent=small, leading=10),
                    ),
                    value_cell(_clean(desc) or "—"),
                ])
            t_opts = Table(opt_rows, colWidths=[14 * mm, 22 * mm, (CONTENT_W_MM - 36) * mm], repeatRows=1)
            ts_opts = row_style()
            ts_opts.add("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 8)
            ts_opts.add("BACKGROUND", (0, 0), (-1, 0), PAPER)
            ts_opts.add("BACKGROUND", (0, 1), (0, -1), rl_colors.HexColor("#FAFAFA"))
            ts_opts.add("ALIGN", (0, 0), (0, -1), "CENTER")
            ts_opts.add("LEFTPADDING", (0, 0), (-1, -1), 6)
            ts_opts.add("TOPPADDING", (0, 1), (-1, -1), 3)
            ts_opts.add("BOTTOMPADDING", (0, 1), (-1, -1), 3)
            t_opts.setStyle(ts_opts)
            story.append(t_opts)
        else:
            story.append(Paragraph("No factory options returned for this VIN.", small))

    # ============ OUTVIN OEM VEHICLE SPEC (any of 30+ makes) ============
    # Third factory-options renderer — the Outvin multi-make datacard.
    # Coexists with the BMW/MB blocks above because the data is
    # complementary: Outvin has cleaner readable model names + richer
    # engineering fields (production date, engine code, kW, colour name,
    # interior trim name), while Bimmervin/mbtools carry mature SA-code
    # description libraries. If a submission has both, we render both.
    # Section title is dynamic — "VOLKSWAGEN FACTORY OPTIONS", etc.
    os_ = sub.get("outvin_spec") or {}
    if isinstance(os_, dict) and os_.get("status") == "ok":
        _mk_upper = _clean(os_.get("make") or sub.get("make_name")).upper() or "VEHICLE"
        story.append(section(esc(f"{_mk_upper} FACTORY OPTIONS")))
        cap_bits: list[str] = []
        if os_.get("vin"):
            cap_bits.append(f"VIN {os_['vin']}")
        if os_.get("model"):
            cap_bits.append(str(os_["model"]))
        if os_.get("production_date"):
            cap_bits.append(f"Built {os_['production_date']}")
        eng_bits: list[str] = []
        if os_.get("engine_code"):  eng_bits.append(f"Engine {os_['engine_code']}")
        if os_.get("displacement"): eng_bits.append(f"{os_['displacement']}L")
        if os_.get("power_kw"):     eng_bits.append(f"{os_['power_kw']}kW")
        if os_.get("fuel_type"):    eng_bits.append(str(os_["fuel_type"]))
        if os_.get("transmission"): eng_bits.append(str(os_["transmission"]))
        if os_.get("drive_type"):   eng_bits.append(str(os_["drive_type"]).upper())
        if eng_bits:
            cap_bits.append(" · ".join(eng_bits))
        trim_bits: list[str] = []
        if os_.get("colour"):   trim_bits.append(f"Colour {os_['colour']}")
        if os_.get("interior"): trim_bits.append(f"Interior {os_['interior']}")
        if trim_bits:
            cap_bits.append(" · ".join(trim_bits))
        total_n = int(os_.get("options_total") or 0)
        with_desc = int(os_.get("options_with_desc") or 0)
        if total_n:
            cap_bits.append(f"{total_n} options ({with_desc} named)")
        story.append(Paragraph(
            '<font name="Helvetica" size="8" color="#555555">' +
            esc(_clean(" · ".join(str(b) for b in cap_bits))) +
            "</font>",
            small,
        ))

        opts = [o for o in (os_.get("options") or []) if isinstance(o, dict)] if isinstance(os_.get("options"), list) else []
        if opts:
            # Named first, then coded-only alphabetically.
            sorted_opts = sorted(
                opts,
                key=lambda x: (0 if x.get("description") else 1, str(x.get("code") or "")),
            )
            opt_rows: list[list[Any]] = [["Kind", "Code", "Description"]]
            for o in sorted_opts:
                kind = o.get("kind") or "OPT"
                code = o.get("code") or ""
                desc = o.get("description") or "—"
                opt_rows.append([
                    Paragraph(
                        f'<font name="Helvetica-Bold" size="8">{esc(_clean(kind))}</font>',
                        ParagraphStyle("ov_opt_kind", parent=small, leading=10, alignment=1),
                    ),
                    Paragraph(
                        f'<font name="Courier-Bold" size="8">{esc(_clean(code))}</font>',
                        ParagraphStyle("ov_opt_code", parent=small, leading=10),
                    ),
                    value_cell(_clean(desc) or "—"),
                ])
            t_opts = Table(opt_rows, colWidths=[14 * mm, 26 * mm, (CONTENT_W_MM - 40) * mm], repeatRows=1)
            ts_opts = row_style()
            ts_opts.add("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 8)
            ts_opts.add("BACKGROUND", (0, 0), (-1, 0), PAPER)
            ts_opts.add("BACKGROUND", (0, 1), (0, -1), rl_colors.HexColor("#FAFAFA"))
            ts_opts.add("ALIGN", (0, 0), (0, -1), "CENTER")
            ts_opts.add("LEFTPADDING", (0, 0), (-1, -1), 6)
            ts_opts.add("TOPPADDING", (0, 1), (-1, -1), 3)
            ts_opts.add("BOTTOMPADDING", (0, 1), (-1, -1), 3)
            t_opts.setStyle(ts_opts)
            story.append(t_opts)
        else:
            story.append(Paragraph("No factory options returned for this VIN.", small))
