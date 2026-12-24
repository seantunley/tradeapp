"""Make every ReportLab Paragraph safe for user, vendor and AI text (RPT-14).

ReportLab paragraphs are markup: a stray `<`, `&` or an unknown tag in a dealer's note, a vendor field or AI
output raised an error (the PDF failed with a 500) or lost the text. All PDF builders import `Paragraph`
from `reportlab.platypus` at call time, so installing this subclass there once covers every builder: text
that parses as markup renders exactly as before; text that doesn't is shown literally instead.
"""
import re
from xml.sax.saxutils import escape

import reportlab.platypus as _platypus
from reportlab.platypus.paragraph import Paragraph as _RLParagraph


# Tags that make ReportLab open a file or an address, or link out of the document. No builder uses them inside a
# paragraph (photos are Image flowables), so they are dropped wherever they appear (#162): typed into a car's
# colour, such a tag failed the whole PDF for everyone who opened it.
_ACTIVE_TAGS = re.compile(r"</?\s*(?:img|a|link|anchor|onDraw|index|seq|seqreset|seqdefault|seqformat)\b[^>]*>", re.I)


class SafeParagraph(_RLParagraph):
    def __init__(self, text, *args, **kwargs):
        if isinstance(text, str) and "<" in text:
            text = _ACTIVE_TAGS.sub("", text)
        try:
            super().__init__(text, *args, **kwargs)
        except (ValueError, IndexError):  # ReportLab's markup parser rejected it: show the characters as they are
            super().__init__(escape(str(text)), *args, **kwargs)


_VENDOR_LABELS = re.compile(r"\s*\((?:Kredo|CarTrust|Bimmervin|MBTools|Outvin)[^)]*\)|\b(?:CarTrust|Bimmervin|MBTools|Outvin)\b\s*", re.I)
_KREDO_IN_PROSE = re.compile(r"\b(?:the\s+)?Kredo(?:\s+(?:VIN|Mobility))?\b", re.I)


def white_label(text) -> str:
    """Remove data-vendor names from text printed on a TradeAPP document (white-label rule, RPT-15):
    'Service History (Kredo)' -> 'Service History', 'CarTrust NaTIS History' -> 'NaTIS History'."""
    if text is None:
        return ""
    out = _KREDO_IN_PROSE.sub("the market guide", _VENDOR_LABELS.sub(" ", str(text)))
    return re.sub(r"\s{2,}", " ", out).strip(" -·,;:")


def install() -> None:
    _platypus.Paragraph = SafeParagraph


install()
