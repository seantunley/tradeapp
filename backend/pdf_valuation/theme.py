"""Colours, paragraph styles and table styles shared by every section of the valuation PDF."""
from __future__ import annotations

from reportlab.lib import colors as rl_colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.platypus import Paragraph, TableStyle


styles = getSampleStyleSheet()

# ---- Style palette (Batch C charcoal — Feb 2026 PDF redesign) ----
# Dark header/footer bands (#151515) with ivory text + logo over a
# white body with subtle #FAFAFA cards and #D4D4D4 outlines. The
# legacy token names (BLACK, INK, MUTED, LINE, PAPER, OK, WARN,
# DANGER) are kept as aliases so the section modules can use either.
HEADER_BG = rl_colors.HexColor("#151515")
HEADER_TEXT = rl_colors.HexColor("#F6F6F4")
HEADER_ACCENT = rl_colors.HexColor("#8A8A8A")
FOOTER_BG = rl_colors.HexColor("#151515")
FOOTER_TEXT = rl_colors.HexColor("#B9B9B9")
BODY_BG = rl_colors.white
TEXT_PRIMARY = rl_colors.HexColor("#111111")
TEXT_SECONDARY = rl_colors.HexColor("#555555")
TEXT_MUTED = rl_colors.HexColor("#888888")
BORDER = rl_colors.HexColor("#D4D4D4")
CARD_BG = rl_colors.HexColor("#FAFAFA")
DIVIDER = rl_colors.HexColor("#E5E5E5")
DANGER_BG = rl_colors.HexColor("#FEEEEE")
DANGER_BORDER = rl_colors.HexColor("#F87171")
DANGER_TEXT = rl_colors.HexColor("#B91C1C")
SUCCESS_TEXT = rl_colors.HexColor("#166534")
WARNING_BG = rl_colors.HexColor("#FEF3C7")
WARNING_TEXT = rl_colors.HexColor("#92400E")

# Legacy aliases — point to new palette so existing call-sites
# (TableStyle("BACKGROUND", BLACK) etc.) retone in-place.
BLACK = HEADER_BG
INK = TEXT_PRIMARY
MUTED = TEXT_SECONDARY
LINE = DIVIDER
PAPER = CARD_BG
OK = SUCCESS_TEXT
WARN = WARNING_TEXT
DANGER = DANGER_TEXT

# Content width for A4 minus the 12mm side margins.
CONTENT_W_MM = 186.0



def row_style() -> TableStyle:
    return TableStyle([
        ("FONT", (0, 0), (-1, -1), "Helvetica", 8),
        ("FONT", (0, 0), (0, -1), "Helvetica-Bold", 8),
        ("TEXTCOLOR", (0, 0), (0, -1), MUTED),
        ("TEXTCOLOR", (1, 0), (1, -1), INK),
        ("LINEBELOW", (0, 0), (-1, -1), 0.35, LINE),
        ("TOPPADDING", (0, 0), (-1, -1), 3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
    ])


section_title = ParagraphStyle(
    "sect", parent=styles["Normal"], fontName="Helvetica-Bold",
    fontSize=8, textColor=MUTED, leading=10, spaceBefore=6,
    spaceAfter=3, letterSpace=1.5,
)
body = ParagraphStyle(
    "body", parent=styles["Normal"], fontName="Helvetica",
    fontSize=9, leading=12, textColor=INK,
)
small = ParagraphStyle(
    "small", parent=styles["Normal"], fontName="Helvetica",
    fontSize=7, leading=10, textColor=MUTED,
)
price_big = ParagraphStyle(
    "priceBig", parent=styles["Normal"], fontName="Helvetica-Bold",
    fontSize=22, leading=26, textColor=INK, alignment=TA_CENTER,
)
price_lbl = ParagraphStyle(
    "priceLbl", parent=styles["Normal"], fontName="Helvetica-Bold",
    fontSize=7, leading=9, textColor=MUTED, alignment=TA_CENTER,
)

# Value cells wrap inside the table cell so long derivatives, VINs and notes never overflow.
# PDF should feed through this so the layout stays clean.
val_style = ParagraphStyle(
    "val", parent=styles["Normal"], fontName="Helvetica",
    fontSize=8, leading=10, textColor=INK, wordWrap="CJK",
)
val_mono_style = ParagraphStyle(
    "valMono", parent=styles["Normal"], fontName="Courier",
    fontSize=8, leading=10, textColor=INK, wordWrap="CJK",
)

def value_cell(text, mono: bool = False) -> Paragraph:
    return Paragraph(str(text) if text is not None else "—", val_mono_style if mono else val_style)
