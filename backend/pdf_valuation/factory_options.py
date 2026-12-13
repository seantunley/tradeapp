"""Factory-fitted options: BMW (Bimmervin), Mercedes (mbtools) and multi-make (Outvin).

One layout for all three: a build specification as two label/value columns, then the fitted options grouped by
area (Safety, Technology, Interior, Exterior, Other), two to a row and A to Z within each area, each description with
its code small, grey and flush right at the end of its line. Options that came back with a code and no name are
listed in one line underneath. Every value from a supplier goes through the shared cleaner."""
from __future__ import annotations

import re
from typing import Any

from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.platypus import Paragraph, Spacer, Table, TableStyle

from services.cartrust_ownership import cell
from .context import PdfContext
from .theme import (
    BLOCK_GAP, BORDER, GUTTER_MM, HALF_W_MM, LINE, TEXT_MUTED, esc, fmt_date, kv_table, section, small,
    subhead, val_style,
)

_option = ParagraphStyle("option", parent=val_style, fontSize=8.5, leading=11)
_code = ParagraphStyle("optionCode", parent=val_style, fontName="Courier", fontSize=7, leading=11,
                       textColor=TEXT_MUTED, alignment=TA_RIGHT)
_group = ParagraphStyle("optionGroup", parent=subhead, spaceBefore=0, spaceAfter=0, keepWithNext=0)
_LABEL_MM = 24  # the spec's label column: its labels are short ("Engine", "Built")


def _clean(value) -> str:
    """Supplier text as the report prints it: nested values flattened key by key, then cleaned (#492 review)."""
    return cell(value, set())


def _readable(text: str) -> str:
    """'HEATED SEATS - DRIVERS/PASSENGERS' -> 'Heated Seats - Drivers/Passengers'. Only text with no lower-case letter
    is changed. A word of one or two letters stays (UK, ID); one holding '+' or a digit stays too (2XUSB+AU+SD), but
    for a size in inches (18IN -> 18in).
    ponytail: a word rule, not a dictionary; a three-letter abbreviation (ACC) becomes 'Acc'."""
    if not text or re.search(r"[a-z]", text):
        return text

    def word(w: str) -> str:
        if re.search(r"[\d+]", w):
            return re.sub(r"(\d)IN\b", r"\1in", w)
        return w if len(w) <= 2 else re.sub(r"[A-Z']+", lambda m: m.group(0).capitalize(), w)
    return " ".join(word(w) for w in text.split(" "))


def _options(spec: dict) -> list[dict]:
    """The fitted options as {code, description}. Older stored VIN report orders hold them as `factory_options` or
    `equipment`, with `option_code`/`id` and `name`/`label` (#843 review). Anything not a record is not an option."""
    opts = next((v for k in ("options", "factory_options", "equipment") if isinstance(v := spec.get(k), list) and v), [])
    return [{"code": next((o[k] for k in ("code", "option_code", "id") if o.get(k)), ""),
             "description": next((o[k] for k in ("description", "name", "label") if o.get(k)), "")}
            for o in opts if isinstance(o, dict)]


def _spec_block(rows: list) -> list:
    """The build specification: label/value pairs split over two columns, the first column taking the extra one."""
    rows = [(label, value) for label, value in rows if value]
    if not rows:
        return []
    half = (len(rows) + 1) // 2
    left = kv_table(rows[:half], HALF_W_MM, _LABEL_MM)
    right = kv_table(rows[half:], HALF_W_MM, _LABEL_MM) if rows[half:] else ""
    t = Table([[left, "", right]], colWidths=[HALF_W_MM * mm, GUTTER_MM * mm, HALF_W_MM * mm], hAlign="LEFT")
    t.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
    ]))
    return [t]


# The areas options are grouped under, in print order, and the words that put an option there: the first area
# with a matching word wins, so "Leather Steering Wheel" is Interior before "wheel" makes it Exterior.
# ponytail: a keyword list, not the manufacturer's own categories (the suppliers send none); an option no word
# matches goes under "Other equipment".
_AREAS = [
    ("Safety and driver assistance", r"airbag|abs|brake|lane|collision|blind\s*spot|camera|park(?:ing)?\s*(?:aid|assist|"
     r"sensor|distance)|pdc|hill|descent|stability|traction|esp|cruise|alarm|immobili[sz]er|isofix|tyre\s*pressure|"
     r"assist(?:ance|ant)?\b|warning|emergency|night\s*vision|head-?up"),
    ("Technology and entertainment", r"media|usb|sync|screen|nav|radio|audio|speaker|sound|hi-?fi|bluetooth|phone|"
     r"apple|android|carplay|display|dab|wireless|charg|head\s*unit|keyless|comfort\s*access|connected|wi-?fi|tv"),
    ("Interior", r"interior|seat|steering\s*wheel|trim|leather|upholster|carpet|mat|scuff|climate|air\s*con|a/c|"
     r"heater|armrest|console|dashboard|headlin|cabin|sun\s*visor|cup|ambient|pedal|gear\s*(?:knob|lever)|"
     r"insert|veneer|inlay"),
    ("Exterior", r"wheel|rim|tyre|tire|mudflap|paint|metallic|colou?r|head\s*lamp|headlight|lamp|light|fender|"
     r"bumper|grille|tailgate|rail|roof|mirror|glass|glazing|wiper|step|tow|bar|load\s*box|liner|canopy|"
     r"body|door|spoiler|chrome|badge|exhaust|window|sill|bonnet|hood"),
]
_AREA_RE = [(name, re.compile(rf"\b(?:{words})", re.I)) for name, words in _AREAS]
_OTHER = "Other equipment"


def _area(description: str) -> str:
    return next((name for name, rx in _AREA_RE if rx.search(description)), _OTHER)


def _named(opts: list[dict]) -> list[tuple[str, str]]:
    """(description, code) for every option that has a description of its own, once each (a record the supplier
    sent twice is shown once, #566), A to Z."""
    out = set()
    for o in opts:
        desc, code = _clean(o.get("description")), _clean(o.get("code"))
        if desc and desc != code:
            out.add((_readable(desc), code))
    return sorted(out, key=lambda x: (x[0].lower(), x[1]))


def _unnamed_codes(opts: list[dict], named: list[tuple[str, str]]) -> list[str]:
    """Codes fitted with no description of their own, once each; a code already listed with a description is not
    repeated here. An empty record (no code, no description) is nothing to show and is not counted."""
    shown = {c for _, c in named}
    return sorted({code for o in opts
                   if (code := _clean(o.get("code"))) and _clean(o.get("description")) in ("", code)
                   and code not in shown})


_CODE_MM = 17      # an option code (a4dab0, S5ACA) set flush right at the end of its line
_CODE_MAX_MM = 40  # a longer code wraps rather than squeezing its description out


def _option_grid(label: str, named: list[tuple[str, str]]) -> list:
    """`label`'s options two to a row, each description with its code flush right at the end of the line. The label
    is the table's first row, repeated on each page the list runs onto (a heading kept with the whole list would
    push it all to a new page). The code column is as wide as this list's longest code (#566), so a long code stays
    on one line."""
    widest = max((stringWidth(c, "Courier", _code.fontSize) for _, c in named), default=0) / mm + 1
    code_mm = min(max(_CODE_MM, widest), _CODE_MAX_MM)
    desc_mm = HALF_W_MM - code_mm
    cells = [[Paragraph(esc(d), _option), Paragraph(esc(c), _code)] for d, c in named]
    rows = [[Paragraph(esc(label), _group), "", "", "", ""]]
    for i in range(0, len(cells), 2):
        left, right = cells[i], (cells[i + 1] if i + 1 < len(cells) else ["", ""])
        rows.append([*left, "", *right])
    t = Table(rows, colWidths=[desc_mm * mm, code_mm * mm, GUTTER_MM * mm, desc_mm * mm, code_mm * mm],
              hAlign="LEFT", repeatRows=1, spaceBefore=BLOCK_GAP + 4)
    style = [
        ("SPAN", (0, 0), (-1, 0)), ("LINEBELOW", (0, 0), (-1, 0), 0.6, BORDER),
        ("LINEBELOW", (0, 1), (1, -1), 0.4, LINE),
        ("TOPPADDING", (0, 0), (-1, -1), 3.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 3.5),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 4),
        ("RIGHTPADDING", (1, 0), (1, -1), 0), ("RIGHTPADDING", (4, 0), (4, -1), 0),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        # The smaller code sits on the description's baseline: pushed down by the difference in type size.
        ("TOPPADDING", (1, 1), (1, -1), 4.5), ("TOPPADDING", (4, 1), (4, -1), 4.5),
    ]
    # The right column's rule stops where its options stop.
    right_rows = len(cells) // 2
    if right_rows:
        style.append(("LINEBELOW", (3, 1), (4, right_rows), 0.4, LINE))
    t.setStyle(TableStyle(style))
    return [t]


def _unnamed(codes: list[str]) -> list:
    if not codes:
        return []
    return [Spacer(1, BLOCK_GAP), Paragraph(
        f"<b>Fitted, no description from the manufacturer ({len(codes)}):</b> {esc(', '.join(codes))}", small)]


def _block(title: str, spec_rows: list, opts: list[dict]) -> list:
    """One make's section: heading with the count of what is listed (#566: empty and repeated records are not
    counted), the build specification, then the options grouped by area."""
    named = _named(opts)
    unnamed = _unnamed_codes(opts, named)
    total = len(named) + len(unnamed)
    out = [section(esc(title), note=f"{total} options fitted" if total else "")]
    out += _spec_block(spec_rows)
    if not total:
        return out + [Spacer(1, BLOCK_GAP), Paragraph("No factory options were returned for this VIN.", small)]
    if named:
        # The suppliers send no categories: say whose grouping this is (#566).
        out += [Spacer(1, BLOCK_GAP), Paragraph("Grouped by TradeAPP from the option names; the manufacturer's "
                                                "own list is not grouped.", small)]
    by_area: dict[str, list] = {}
    for d, c in named:
        by_area.setdefault(_area(d), []).append((d, c))
    for name in [a for a, _ in _AREAS] + [_OTHER]:
        if by_area.get(name):
            out += _option_grid(f"{name} ({len(by_area[name])})", by_area[name])
    return out + _unnamed(unnamed)


def _title_case(value) -> str:
    return _readable(_clean(value))


def _make_block(kind: str, data: dict, make_name: str = "") -> list:
    """One supplier's options as a section: "bimmer" (BMW), "mb" (Mercedes) or "outvin" (any other make)."""
    if kind == "bimmer":  # its SA, E and HO kinds are in the codes; grouped by area like the others
        return _block("FACTORY FITTED VEHICLE OPTIONS", [], _options(data))
    if kind == "mb":  # SA codes only, with the head unit and navigation region
        hu = data.get("headunit") if isinstance(data.get("headunit"), dict) else {}
        return _block("FACTORY FITTED VEHICLE OPTIONS", [
            ("Chassis", f"W{_clean(data.get('series'))}" if _clean(data.get("series")) else ""),
            ("Model year", _clean(data.get("year"))),
            ("Fuel", _title_case(data.get("fuel"))),
            ("Head unit", _clean(hu.get("generation"))),
            ("Navigation", _clean(hu.get("navi_region"))),
        ], _options(data))
    # Any other make: the richest build specification of the three.
    make = _title_case(data.get("make") or make_name).upper() or "VEHICLE"
    engine = ", ".join(x for x in (
        _title_case(data.get("engine_code")),
        f"{_clean(data.get('displacement'))} L" if _clean(data.get("displacement")) else "",
        f"{_clean(data.get('power_kw'))} kW" if _clean(data.get("power_kw")) else "") if x)
    built = _clean(data.get("production_date"))
    return _block(f"{make} FACTORY OPTIONS", [
        ("Model", _clean(data.get("model"))),  # the supplier's own wording (owner, 8 Dec 2026)
        ("Built", fmt_date(built) if built else ""),
        ("Engine", engine),
        ("Fuel", _title_case(data.get("fuel_type"))),
        ("Gearbox", _title_case(data.get("transmission"))),
        ("Drive", _clean(data.get("drive_type")).upper()),
        ("Colour", _title_case(data.get("colour"))),
        ("Interior", _title_case(data.get("interior"))),
    ], _options(data))


def add_factory_options(ctx: PdfContext) -> None:
    for key, kind in (("bimmer_spec", "bimmer"), ("mb_spec", "mb"), ("outvin_spec", "outvin")):
        spec = ctx.sub.get(key) or {}
        if isinstance(spec, dict) and spec.get("status") == "ok":
            ctx.story += _make_block(kind, spec, ctx.sub.get("make_name") or "")


# Ordered reports that are factory options, by the order's type: on a car (report_orders.type) or on the VIN reports
# page (vin_report_orders.report_type).
OPTIONS_REPORTS = {"bmw_options": "bimmer", "mb_options": "mb", "outvin_spec": "outvin", "outvin": "outvin",
                   "bimmervin": "bimmer", "mbtools": "mb"}  # the last two: older VIN reports page orders
_TITLE = "Factory options report"


def options_report_pdf(report_type: str, data: dict, *, vehicle: str, vin: str, reference: str, report_date: str,
                       sample: bool = False, build_rows: list = ()) -> bytes:
    """A factory options report on its own, in the Trust Report's design (#840): the page bands, the vehicle, then
    the same grouped options section the Trust Report prints. Not sealed: it is a supplier lookup, not a TradeAPP
    report. CPU-bound: call it off the event loop."""
    from io import BytesIO
    from .render import page_canvas, page_doc
    from .theme import page_title

    buf = BytesIO()
    doc = page_doc(buf, f"{_TITLE} {reference or vin}", _TITLE)
    story: list = [page_title(_TITLE), Spacer(1, BLOCK_GAP),
                   *_spec_block([("Vehicle", vehicle), *build_rows, ("VIN", vin), ("Reference", reference),
                                 ("Report date", report_date)])]
    if sample:
        story += [Spacer(1, BLOCK_GAP), Paragraph("Sample data: this report was built for testing.", small)]
    story += _make_block(OPTIONS_REPORTS[report_type], data if isinstance(data, dict) else {})
    story += [Spacer(1, BLOCK_GAP * 2), Paragraph(
        "Factory options as recorded by the manufacturer for this VIN. Options can be added or removed after the car "
        "leaves the factory: confirm them on inspection.", small)]
    doc.build(story, canvasmaker=page_canvas(f"{_TITLE.upper()}  ·  {reference or vin}", vehicle[:64],
                                             "TradeAPP  ·  Confidential  ·  Factory options as recorded for this VIN."))
    return buf.getvalue()
