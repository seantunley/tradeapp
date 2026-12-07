"""The valuation PDF's layout system: colours, type, and the few building blocks every section is made from.

One content width (CONTENT_W_MM), one section heading (`section`), one label/value table (`kv_table`), one data
table (`data_table`), one row of figures (`stat_tiles`) and one two-column arrangement (`side_by_side`). Sections
are built from these and nothing else, so edges line up down the page and spacing is the same everywhere (#489)."""
from __future__ import annotations

from datetime import datetime
from xml.sax.saxutils import escape

from reportlab.lib import colors as rl_colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, Table, TableStyle


styles = getSampleStyleSheet()

# ---- Palette: charcoal bands and rules, white body, the logo's green only on charcoal ----
HEADER_BG = rl_colors.HexColor("#151515")
HEADER_TEXT = rl_colors.HexColor("#F6F6F4")
HEADER_ACCENT = rl_colors.HexColor("#8A8A8A")
ACCENT = rl_colors.HexColor("#B6FF00")  # the logo's green: too light for white paper, so only ever on HEADER_BG
FOOTER_BG = rl_colors.HexColor("#151515")
FOOTER_TEXT = rl_colors.HexColor("#B9B9B9")
BODY_BG = rl_colors.white
TEXT_PRIMARY = rl_colors.HexColor("#111111")
TEXT_SECONDARY = rl_colors.HexColor("#555555")
TEXT_MUTED = rl_colors.HexColor("#888888")
BORDER = rl_colors.HexColor("#D4D4D4")
CARD_BG = rl_colors.HexColor("#F7F7F5")
DIVIDER = rl_colors.HexColor("#E5E5E5")
DANGER_BG = rl_colors.HexColor("#FEEEEE")
DANGER_BORDER = rl_colors.HexColor("#F87171")
DANGER_TEXT = rl_colors.HexColor("#B91C1C")
SUCCESS_TEXT = rl_colors.HexColor("#166534")
WARNING_BG = rl_colors.HexColor("#FEF3C7")
WARNING_TEXT = rl_colors.HexColor("#92400E")

# Short names the section modules use.
BLACK = HEADER_BG
INK = TEXT_PRIMARY
MUTED = TEXT_SECONDARY
LINE = DIVIDER
PAPER = CARD_BG
OK = SUCCESS_TEXT
WARN = WARNING_TEXT
DANGER = DANGER_TEXT

# ---- Measures (mm). The page frame has no padding (render.py), so a CONTENT_W_MM table spans margin to margin. ----
MARGIN_MM = 14.0
CONTENT_W_MM = 210.0 - 2 * MARGIN_MM      # 182
GUTTER_MM = 6.0
HALF_W_MM = (CONTENT_W_MM - GUTTER_MM) / 2  # 88
LABEL_W_MM = 44.0                         # the label column of every full-width label/value table
SECTION_GAP = 16                          # points of space above every section heading
BLOCK_GAP = 8                             # points between blocks inside one section

body = ParagraphStyle("body", parent=styles["Normal"], fontName="Helvetica", fontSize=9, leading=13, textColor=INK)
small = ParagraphStyle("small", parent=styles["Normal"], fontName="Helvetica", fontSize=7.5, leading=10.5,
                       textColor=MUTED)
bullet = ParagraphStyle("bullet", parent=body, leftIndent=10, firstLineIndent=-10, spaceAfter=2)
subhead = ParagraphStyle("subhead", parent=body, fontName="Helvetica-Bold", spaceBefore=6, spaceAfter=2,
                         keepWithNext=1)
price_big = ParagraphStyle("priceBig", parent=styles["Normal"], fontName="Helvetica-Bold", fontSize=22, leading=26,
                           textColor=INK, alignment=TA_CENTER)
price_lbl = ParagraphStyle("priceLbl", parent=styles["Normal"], fontName="Helvetica-Bold", fontSize=7, leading=9,
                           textColor=MUTED, alignment=TA_CENTER)
_section = ParagraphStyle("sect", parent=styles["Normal"], fontName="Helvetica-Bold", fontSize=10, leading=12,
                          textColor=INK)
_page_title = ParagraphStyle("pageTitle", parent=styles["Normal"], fontName="Helvetica-Bold", fontSize=16,
                             leading=20, textColor=INK)
_label = ParagraphStyle("label", parent=styles["Normal"], fontName="Helvetica", fontSize=8.5, leading=11,
                        textColor=MUTED)
_th = ParagraphStyle("th", parent=styles["Normal"], fontName="Helvetica-Bold", fontSize=7.5, leading=10,
                     textColor=MUTED)

# Value cells wrap inside the table cell so long derivatives, VINs and notes never overflow.
val_style = ParagraphStyle("val", parent=styles["Normal"], fontName="Helvetica", fontSize=8.5, leading=11,
                           textColor=INK, wordWrap="CJK")
val_mono_style = ParagraphStyle("valMono", parent=val_style, fontName="Courier")


def esc(text) -> str:
    """Text from the database, safe inside a Paragraph (a stray '<' would otherwise break the page)."""
    return escape(str(text))


def value_cell(text, mono: bool = False) -> Paragraph:
    return Paragraph(esc(text) if text not in (None, "") else "—", val_mono_style if mono else val_style)


def fmt_date(value) -> str:
    """'2026-12-05T08:24:20+00:00' or a datetime -> '5 Dec 2026'. Anything else is returned as it came."""
    if not value:
        return ""
    try:
        d = value if isinstance(value, datetime) else datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return f"{d.day} {d:%b %Y}"
    except ValueError:
        return str(value)[:10]


def fmt_datetime(value) -> str:
    """-> '5 Dec 2026 at 08:24 UTC' (stored times are UTC)."""
    if not value:
        return ""
    try:
        d = value if isinstance(value, datetime) else datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return f"{d.day} {d:%b %Y} at {d:%H:%M} UTC"
    except ValueError:
        return str(value)[:19].replace("T", " ")


def section(title: str, width_mm: float = CONTENT_W_MM, note: str = "") -> Table:
    """A section heading: bold title over a charcoal rule, space above, never left alone at the foot of a page.
    `title` is our own wording (already markup-safe); `note` is a short summary set at the right of the rule."""
    cells, widths = [Paragraph(title, _section)], [width_mm * mm]
    if note:
        cells.append(Paragraph(f'<para align="right">{esc(note)}</para>', small))
        widths = [width_mm * 0.4 * mm, width_mm * 0.6 * mm]
    t = Table([cells], colWidths=widths, spaceBefore=SECTION_GAP, spaceAfter=4)
    t.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "BOTTOM"),
        ("LINEBELOW", (0, 0), (-1, -1), 0.9, HEADER_BG),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ]))
    t.keepWithNext = 1
    return t


def page_title(title: str) -> Table:
    """The heading of a report that starts its own page: large title over a short thick rule."""
    t = Table([[Paragraph(esc(title), _page_title)], [""]], colWidths=[CONTENT_W_MM * mm], rowHeights=[None, 3],
              spaceAfter=2)
    t.setStyle(TableStyle([
        ("LINEBELOW", (0, 0), (-1, 0), 2.2, HEADER_BG),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, 0), 6),
    ]))
    t.keepWithNext = 1
    return t


def row_style() -> TableStyle:
    """Label/value rows: grey label, dark value, a hairline under each."""
    return TableStyle([
        ("FONT", (0, 0), (-1, -1), "Helvetica", 8.5),
        ("TEXTCOLOR", (0, 0), (0, -1), MUTED),
        ("TEXTCOLOR", (1, 0), (-1, -1), INK),
        ("LINEBELOW", (0, 0), (-1, -1), 0.4, LINE),
        ("TOPPADDING", (0, 0), (-1, -1), 4.5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4.5),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 8),
    ])


def kv_table(rows: list, width_mm: float = CONTENT_W_MM, label_mm: float = LABEL_W_MM) -> Table:
    """Label/value rows. A label is plain text; a value is plain text or a ready-made flowable."""
    cells = [[Paragraph(esc(label), _label), v if hasattr(v, "wrap") else value_cell(v)] for label, v in rows]
    t = Table(cells, colWidths=[label_mm * mm, (width_mm - label_mm) * mm], hAlign="LEFT")
    t.setStyle(row_style())
    return t


def data_table(header: list, rows: list, col_mm: list, right: tuple = ()) -> Table:
    """A table with a header row, repeated when it runs onto another page. Cells are plain text or flowables;
    `right` lists the columns set flush right (money, dates at the edge)."""
    def cell(v, style, col):
        if hasattr(v, "wrap"):
            return v
        text = esc(v) if v not in (None, "") else "—"
        return Paragraph(f'<para align="right">{text}</para>' if col in right else text, style)

    cells = [[cell(h, _th, i) for i, h in enumerate(header)]]
    cells += [[cell(v, val_style, i) for i, v in enumerate(r)] for r in rows]
    t = Table(cells, colWidths=[w * mm for w in col_mm], repeatRows=1, hAlign="LEFT")
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), CARD_BG),
        ("LINEBELOW", (0, 0), (-1, 0), 0.6, BORDER),
        ("LINEBELOW", (0, 1), (-1, -1), 0.4, LINE),
        ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("LEFTPADDING", (0, 0), (-1, -1), 6), ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]))
    return t


def stat_tiles(tiles: list, width_mm: float = CONTENT_W_MM) -> Table:
    """A row of figures. Each tile is (label, value, note); a value of None prints as a quiet 'Not set'."""
    n = len(tiles)
    gap = 3.0
    w = (width_mm - gap * (n - 1)) / n
    size = 17 if n <= 3 else 14
    cells, widths = [], []
    for i, (label, value, note) in enumerate(tiles):
        figure = (f'<font name="Helvetica-Bold" color="#111111">{esc(value)}</font>' if value is not None
                  else '<font color="#888888">Not set</font>')
        cells.append([
            Paragraph(f'<font name="Helvetica-Bold" size="7" color="#555555">{esc(label).upper()}</font>', small),
            Paragraph(figure, ParagraphStyle("tileFig", parent=styles["Normal"], fontName="Helvetica",
                                             fontSize=size, leading=size + 6)),
            *([Paragraph(esc(note), small)] if note else []),
        ])
        widths.append(w * mm)
        if i < n - 1:
            cells.append("")
            widths.append(gap * mm)
    t = Table([cells], colWidths=widths, hAlign="LEFT")
    st = [("VALIGN", (0, 0), (-1, -1), "TOP"), ("TOPPADDING", (0, 0), (-1, -1), 8),
          ("BOTTOMPADDING", (0, 0), (-1, -1), 9), ("LEFTPADDING", (0, 0), (-1, -1), 10),
          ("RIGHTPADDING", (0, 0), (-1, -1), 6)]
    for i in range(n):
        st += [("BACKGROUND", (2 * i, 0), (2 * i, 0), CARD_BG), ("BOX", (2 * i, 0), (2 * i, 0), 0.6, BORDER),
               ("LINEABOVE", (2 * i, 0), (2 * i, 0), 2, HEADER_BG)]
    t.setStyle(TableStyle(st))
    return t


def side_by_side(left: list, right: list) -> Table:
    """Two columns of flowables, tops aligned, with the standard gutter between them."""
    t = Table([[left, "", right]], colWidths=[HALF_W_MM * mm, GUTTER_MM * mm, HALF_W_MM * mm], hAlign="LEFT",
              spaceBefore=SECTION_GAP)
    t.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
    ]))
    return t
