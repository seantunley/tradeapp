"""The Trust Report's headings, in the app's heading face (#1546). The other PDFs keep the plain ones in theme.py."""
from __future__ import annotations

from pathlib import Path

from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Paragraph, Table, TableStyle

from .theme import CONTENT_W_MM, HEADER_BG, INK, SECTION_GAP, esc, small, styles

HEADING = "Antonio"
pdfmetrics.registerFont(TTFont(HEADING, str(Path(__file__).with_name("fonts") / "Antonio-SemiBold.ttf")))

_section = ParagraphStyle("brandSection", parent=styles["Normal"], fontName=HEADING, fontSize=13.5, leading=17, textColor=INK)
_page_title = ParagraphStyle("brandTitle", parent=styles["Normal"], fontName=HEADING, fontSize=21, leading=27, textColor=INK)


def section(title: str, width_mm: float = CONTENT_W_MM, note: str = "") -> Table:
    """theme.section in the heading face: `title` is our own wording, `note` a short summary at the right of the rule."""
    cells, widths = [Paragraph(title, _section)], [width_mm * mm]
    if note:
        cells.append(Paragraph(f'<para align="right">{esc(note)}</para>', small))
        widths = [width_mm * 0.6 * mm, width_mm * 0.4 * mm]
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
    """theme.page_title in the heading face."""
    t = Table([[Paragraph(esc(title), _page_title)], [""]], colWidths=[CONTENT_W_MM * mm], rowHeights=[None, 3], spaceAfter=2)
    t.setStyle(TableStyle([
        ("LINEBELOW", (0, 0), (-1, 0), 1.4, HEADER_BG),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, 0), 6),
    ]))
    t.keepWithNext = 1
    return t
