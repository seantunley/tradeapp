"""Ownership history from CarTrust results: whether the vendor PDF or JSON has owner rows, the ownership status and the owner timeline."""
from __future__ import annotations

import json as _json
import re
from datetime import datetime
from typing import Any, Optional

from core.config import logger


# ---------------------------------------------------------------------------
# Ownership-status helpers
# ---------------------------------------------------------------------------

_OWNERSHIP_KEYS = (
    "OwnerID", "OwnerInitials", "OwnerSurname", "OwnerNationality",
    "PreviousOwnerID", "PreviousOwnerDate",
)


_OWNERSHIP_EMPTY_MARKERS = {
    "no record found", "", "n/a", "na", "none", "null", "—", "-", "unknown",
}


def derive_ownership(callback_payload: dict[str, Any], pdf_bytes: Optional[bytes]) -> tuple[str, Optional[dict]]:
    """A completed report's ownership (#467): ``(status, summary)``, the one derivation the callback, the status
    endpoint and the start-up re-derive all use. The callback JSON first; Kredo often leaves its ownership block all
    "No Record Found" while its PDF carries the owner history (TA-000001: nine owners in the PDF, none in the JSON), so
    the PDF next. ``populated`` with a summary when either has owners; ``no_record`` when the section is there but
    neither has any; ``unknown`` when there is no ownership section and the PDF has no owners. Never ``pending``: that
    was a finished report saying it wasn't. Never raises (the helpers it calls don't)."""
    status = _derive_ownership_status(callback_payload or {})
    if status != "populated" and pdf_bytes and _pdf_has_ownership_rows(pdf_bytes):
        status = "populated"
    if status != "populated":
        return ("no_record" if status == "pending" else status), None
    summary = _derive_ownership_summary(callback_payload or {})
    if pdf_bytes and (summary.get("count") is None or summary.get("last_change") is None or not summary.get("timeline")):
        from_pdf = _pdf_extract_ownership_summary(pdf_bytes)
        for key in ("count", "last_change"):
            if summary.get(key) is None and from_pdf.get(key):
                summary[key] = from_pdf[key]
        if not summary.get("timeline") and from_pdf.get("timeline"):
            summary["timeline"] = from_pdf["timeline"]
    return status, summary


def _pdf_has_ownership_rows(pdf_bytes: bytes) -> bool:
    """Aug 2026 — some Kredo callbacks land with an empty ownership
    block ("No Record Found" everywhere) but the actual owner
    history is populated inside the delivered PDF. This scanner
    extracts the PDF text and looks for markers that mean "we have
    a populated Ownership History section", so we can flip
    ownership_status → populated even when the JSON schema stayed
    stale.

    Never raises — bad PDF just returns False so we fall back to
    the JSON-only derivation.
    """
    try:
        import pdfplumber  # local import — pdfplumber is heavy
        import io as _io
        with pdfplumber.open(_io.BytesIO(pdf_bytes)) as pdf:
            text_parts = []
            for page in pdf.pages[:10]:  # generous — most reports are 4-6 pages
                try:
                    t = page.extract_text() or ""
                    text_parts.append(t)
                except Exception:
                    logger.warning("CarTrust PDF: could not read a page's text; ownership rows on it are missed", exc_info=True)
                    continue
            text = "\n".join(text_parts)
    except Exception:
        logger.warning("_pdf_has_ownership_rows: handled failure, continuing with: return False", exc_info=True)
        return False
    if not text:
        return False
    upper = text.upper()
    # Kredo's PDF-only ownership section is rendered as a table with
    # these distinctive headings. Presence of any of these strongly
    # indicates the report carries populated owner data.
    signals = (
        "OWNERSHIP HISTORY",
        "OWNERSHIP TYPE",
        "OWNERSHIP STATUS",
        "TITLE_HOLDER",
        "CURRENT OWNER",
        "PREVIOUS OWNER",
    )
    hits = sum(1 for s in signals if s in upper)
    return hits >= 2  # two independent markers to avoid false positives


def _derive_ownership_status(callback_payload: dict[str, Any]) -> str:
    """Peek into a Kredo cartrust callback and decide whether the
    ownership section actually contains real data.

    Returns one of:
      * ``"populated"`` — at least one ownership field has a real value
      * ``"pending"``   — every ownership field is either missing or a
        recognised empty marker (``"No Record Found"``, ``"N/A"``, …)
      * ``"unknown"``   — we couldn't locate an ownership block at all
        (schema drift, or the callback JSON was not the datacard shape)

    Never raises — defensive by design because it runs on the webhook
    hot path.
    """
    try:
        ct_raw = callback_payload.get("cartrust_json") or callback_payload.get("cartrustJson")
        if ct_raw is None:
            # Some Kredo payloads inline the datacard at top level.
            data = callback_payload
        elif isinstance(ct_raw, str):
            import json as _json
            data = _json.loads(ct_raw)
        else:
            data = ct_raw

        ownership = None
        # Walk shallowly (max 3 levels) for an "ownership" dict.
        def _find(o, depth: int = 0):
            nonlocal ownership
            if depth > 3 or ownership is not None:
                return
            if isinstance(o, dict):
                for k, v in o.items():
                    if isinstance(k, str) and k.lower() in ("ownership", "owner_history", "owners"):
                        if isinstance(v, dict):
                            ownership = v
                            return
                    _find(v, depth + 1)
            elif isinstance(o, list):
                for x in o[:20]:
                    _find(x, depth + 1)
        _find(data)

        if ownership is None:
            return "unknown"

        populated = False
        for k in _OWNERSHIP_KEYS:
            v = ownership.get(k)
            if v is None:
                continue
            s = str(v).strip().lower()
            if s not in _OWNERSHIP_EMPTY_MARKERS:
                populated = True
                break
        return "populated" if populated else "pending"
    except Exception:
        logger.exception("_derive_ownership_status: unexpected failure")
        return "unknown"


# ---------------------------------------------------------------------------
# Ownership summary derivation
# ---------------------------------------------------------------------------
# Once `ownership_status` flips to `populated` we also try to derive a tiny
# summary the mobile card can render inline — the total number of registered
# owners and the most-recent ownership change date. Kredo's callback JSON
# doesn't have a single canonical schema across VINs (some payloads carry a
# list under `owner_history`, others carry sibling `PreviousOwner1_ID`
# fields, others only carry a single `PreviousOwnerDate`). This helper walks
# every shape we've seen, keeps whatever it can extract, and returns `None`
# for the fields we couldn't confidently derive. Never raises.
_OWNERSHIP_DATE_KEYS = (
    "PreviousOwnerDate", "OwnershipChangeDate", "TransferDate", "Date",
    "date", "date_of_change", "change_date", "transfer_date",
)


def _parse_ownership_date(raw: Any) -> Optional[str]:
    """Return an ISO date string (YYYY-MM-DD) parsed from a variety of
    date shapes Kredo emits. Returns `None` on failure."""
    if not raw:
        return None
    s = str(raw).strip()
    if not s or s.lower() in _OWNERSHIP_EMPTY_MARKERS:
        return None
    # Common shapes: 2024-03-15, 15/03/2024, 15-03-2024, 2024/03/15,
    # 2024-03-15T00:00:00, 15 Mar 2024
    fmts = (
        "%Y-%m-%d", "%Y/%m/%d", "%d/%m/%Y", "%d-%m-%Y",
        "%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M:%SZ",
        "%d %b %Y", "%d %B %Y", "%b %Y", "%B %Y",
    )
    for fmt in fmts:
        try:
            return datetime.strptime(s, fmt).date().isoformat()
        except ValueError:  # not this format
            continue
    # Last-ditch: extract YYYY-MM-DD substring
    m = re.search(r"(\d{4})[-/](\d{2})[-/](\d{2})", s)
    if m:
        try:
            return datetime(int(m.group(1)), int(m.group(2)), int(m.group(3))).date().isoformat()
        except ValueError:  # not a real calendar date
            return None
    m = re.search(r"(\d{2})[-/](\d{2})[-/](\d{4})", s)
    if m:
        try:
            return datetime(int(m.group(3)), int(m.group(2)), int(m.group(1))).date().isoformat()
        except ValueError:  # not a real calendar date
            return None
    return None


def _derive_ownership_summary(callback_payload: dict[str, Any]) -> dict[str, Any]:
    """Peek at the Kredo callback payload and try to extract:
      * ``count``       — total number of registered owners (int or None)
      * ``last_change`` — ISO date of the most recent ownership change (or None)
      * ``timeline``    — list of {name, kind, date_iso} rows (usually
        empty from JSON — Kredo only publishes the timeline in the PDF)

    Robust across shapes. Never raises.
    """
    result: dict[str, Any] = {"count": None, "last_change": None, "timeline": []}
    try:
        ct_raw = callback_payload.get("cartrust_json") or callback_payload.get("cartrustJson")
        if ct_raw is None:
            data = callback_payload
        elif isinstance(ct_raw, str):
            data = _json.loads(ct_raw)
        else:
            data = ct_raw

        # Collect ownership blocks — could be dict OR list.
        found_blocks: list[Any] = []

        def _walk(o, depth: int = 0):
            if depth > 4:
                return
            if isinstance(o, dict):
                for k, v in o.items():
                    if isinstance(k, str) and k.lower() in (
                        "ownership", "owner_history", "owners",
                        "ownershiphistory", "previousowners",
                    ):
                        found_blocks.append(v)
                    _walk(v, depth + 1)
            elif isinstance(o, list):
                for x in o[:20]:
                    _walk(x, depth + 1)

        _walk(data)

        dates_found: list[str] = []
        count: Optional[int] = None

        for block in found_blocks:
            if isinstance(block, list):
                # A list of owner objects — count each with any real value.
                real = 0
                for item in block:
                    if isinstance(item, dict):
                        has_data = any(
                            (str(v).strip().lower() not in _OWNERSHIP_EMPTY_MARKERS)
                            for v in item.values()
                            if v is not None and str(v).strip()
                        )
                        if has_data:
                            real += 1
                            for dk in _OWNERSHIP_DATE_KEYS:
                                iso = _parse_ownership_date(item.get(dk))
                                if iso:
                                    dates_found.append(iso)
                if real:
                    count = max(count or 0, real)
            elif isinstance(block, dict):
                # Count non-empty PreviousOwnerN_ID or PreviousOwnerID keys.
                prev_owners = 0
                has_current = False
                for k, v in block.items():
                    if v is None:
                        continue
                    s = str(v).strip().lower()
                    if not s or s in _OWNERSHIP_EMPTY_MARKERS:
                        continue
                    lk = str(k).lower()
                    if "previousowner" in lk and ("id" in lk or "surname" in lk):
                        prev_owners += 1
                    elif lk.startswith("ownerid") or lk in ("ownerid", "owner_id"):
                        has_current = True
                # Dates
                for dk in _OWNERSHIP_DATE_KEYS:
                    iso = _parse_ownership_date(block.get(dk))
                    if iso:
                        dates_found.append(iso)
                block_total = (1 if has_current else 0) + prev_owners
                if block_total:
                    count = max(count or 0, block_total)

        if dates_found:
            # Latest ownership change wins.
            result["last_change"] = max(dates_found)
        if count is not None:
            result["count"] = int(count)
    except Exception:
        logger.exception("_derive_ownership_summary: unexpected failure")
    return result


_OWNER_ROW = re.compile(
    r"^\s*(?P<name>.+?)\s+\[?HIDDEN\]?\s+(?P<kind>CURRENT|PREVIOUS)\s+OWNER\s+(?P<date>\d{2}/\d{2}/\d{4})\s*$",
    re.I | re.M,
)

# ---------------------------------------------------------------------------
# TradeAPP's own ownership report (#390): what is read from the stored vendor PDF and callback JSON
# ---------------------------------------------------------------------------
# Limits on what is read (review of #404): a source beyond them is read in part, and the report says so.
MAX_PDF_BYTES = 10_000_000     # the stored PDF; a bigger one is not opened
MAX_JSON_CHARS = 2_000_000     # the callback JSON; a bigger one is not parsed
MAX_PAGES = 60
MAX_PAGE_CHARS = 30_000        # characters on one page; a page with more is not read
MAX_LINES = 3_000              # lines read from the PDF in all
MAX_CELL = 300                 # characters in one line or table cell (a row must fit one page, even 12 columns wide)
MAX_SECTIONS = 60              # sections in the JSON
MAX_ROWS = 500                 # rows in one JSON section
MAX_COLS = 12                  # columns in one JSON section
MAX_CELLS = 20_000             # cells in all JSON sections together

# Notes printed at the top of the report when the source could not be read in full. No vendor name.
SHORTENED = ("This report was shortened: the source report is longer than TradeAPP reads, so its last part is not "
             "shown. Contact TradeAPP if you need the full record.")
UNREADABLE_PAGES = ("Part of the source report could not be read ({n} page(s) hold no readable text, such as a "
                    "scanned image), so it is not shown here. Contact TradeAPP if you need it.")
UNREADABLE_PDF = ("The source report's document could not be read, so this report shows only the records delivered "
                  "with it.")
UNREADABLE_JSON = "Some of the records delivered with the source report could not be read, so they are not shown."

HIDDEN = "[hidden]"

# Branding: the vendors' names (with a "by"/"from" before them and "and <other vendor>" after), and links.
_BRANDS = r"kredo|car\s*trust|whozhoo|lightstone|outvin|bimmervin|mb\s*tools"
_BRAND = re.compile(rf"(?:\b(?:powered\s+by|by|from|via)\s+)?(?:the\s+)?\b(?:{_BRANDS})(?:\s+mobility)?"
                    rf"(?:\s*\(?pty\)?\s*ltd)?(?:\s*(?:,|and|&|/)\s*(?:{_BRANDS}))*\b", re.I)
_URL = re.compile(r"https?://\S+|www\.\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:co\.za|com|net|org|io)\b\S*", re.I)
# Words left over once a branding line's names are removed: a line of only these is branding, not a fact.
_FILLER = {"powered", "by", "and", "the", "of", "a", "from", "via", "supplied", "provided", "mobility", "report",
           "vehicle", "pty", "ltd", "copyright", "all", "rights", "reserved", "c"}

# Owner identifiers and contact details (privacy, review of #404). Owner names and initials stay.
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
_SA_ID = re.compile(r"(?<!\d)(?:\d{13}|\d{6}[ -]\d{4}[ -]\d{2}[ -]?\d)(?!\d)")
_PHONE = re.compile(r"(?<![\w+])(?:\+27|0027|0)[ -]?\(?\d{2}\)?[ -]?\d{3}[ -]?\d{4}(?!\d)|\+\d[\d -]{8,}\d")
# ponytail: a letter or two then 7-8 digits reads as a passport number; an engine number shaped like one is hidden too.
_PASSPORT = re.compile(r"\b[A-Z]{1,2}\d{7,8}\b")
_STREET = re.compile(r"\b(?:p\.?\s?o\.?\s+box\s+\d+|\d{1,5}[a-z]?\s+(?:[A-Z][\w'-]*\s+){1,4}"
                     r"(?:street|str|st|road|rd|avenue|ave|drive|dr|lane|ln|crescent|cres|close|way|boulevard|blvd"
                     r"|place|pl)\b\.?)", re.I)
# "Address: …", "ID number: …", "Cell: …": the value after such a label is hidden, to the end of the line or up to
# the next known vehicle label ("Make:", "Date:"), so an address of any shape is hidden whole.
_PRIVATE_LABEL = re.compile(r"\b((?:physical\s+|postal\s+|residential\s+|street\s+)?address|id(?:entity)?\s*(?:no\.?|number)"
                            r"|passport(?:\s*(?:no\.?|number))?|e-?mail|cell(?:phone)?|mobile|tel(?:ephone)?|phone"
                            r"|contact\s+(?:no\.?|number|details))(\s*:\s*)(.+?)"
                            r"(?=\s+(?:name|surname|initials|make|model|vin|registration|date|status|colou?r|engine"
                            r"|mileage|odometer|year|province)\b[^:]{0,15}:|$)", re.I)
# A JSON column whose every value is hidden: owner identifiers and contact details.
_PRIVATE_FIELD = re.compile(r"(?:^|[^a-z])id(?:$|[^a-z])|ownerid|idnumber|identity|passport|address|e-?mail|phone"
                            r"|cell|mobile|telephone|^tel|contact", re.I)


# Fail closed (#404 review): the patterns above can't know every identifier's shape (a bare foreign ID in its own
# table cell, an account or policy number). Any other token holding 7 or more digits is hidden too, unless it is a
# VIN, a date, an amount or reading written with separators, or follows a vehicle label (engine, chassis, VIN,
# registration). In a person's section (owners, the requester) a token with 5 or more digits is hidden unless it is a
# date: there only names, kinds and dates are kept.
_VIN_TOKEN = re.compile(r"[A-HJ-NPR-Z0-9]{17}", re.I)
_DATE_TOKEN = re.compile(r"\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}(?:T[\d:.]+Z?)?")
_AMOUNT_TOKEN = re.compile(r"R?\d{1,3}(?:[, ]\d{3})+(?:\.\d+)?(?:km)?", re.I)
_VEHICLE_LABEL = re.compile(r"(?:engine|chassis|vin|registration|reg)\.?\s*(?:no\.?|number)?\s*:?\s*$", re.I)
_PERSON_SECTION = re.compile(r"owner|title\s*holder|requested\s+by|requester|person|buyer|seller|applicant|driver"
                             r"|contact|personal", re.I)
# The only columns a person's section shows; any other column there is hidden whole. No names, surnames or initials
# (owner decision, 7 December 2026: no personal data for dealers; #404 had kept names).
_PERSON_COLUMN = re.compile(r"owner\s*type|^type$|kind|status|date|^from$|^to$|period|role", re.I)
# The words a person's section line keeps: its column headings and an owner's status. Everything else (a name, an
# identifier, a contact detail) is hidden; labels ("Name:") and dates stay.
_PERSON_WORDS = {"current", "previous", "owner", "owners", "title", "holder", "holders", "type", "date", "dates",
                 "status", "from", "to", "period", "role", "kind", "no", "number", "id", "name", "names", "of", "the",
                 "and", "since", "until"}


def _hide_numbers(s: str, min_digits: int, vehicle_labels: bool) -> str:
    out, pos = [], 0
    for m in re.finditer(r"\S+", s):
        token = m.group(0).strip(".,;:()[]")
        digits = sum(c.isdigit() for c in token)
        keep = (digits < min_digits or _DATE_TOKEN.fullmatch(token) is not None
                or (vehicle_labels and (_VIN_TOKEN.fullmatch(token) is not None
                                        or _AMOUNT_TOKEN.fullmatch(token) is not None
                                        or _VEHICLE_LABEL.search(s[:m.start()]) is not None)))
        out.append(s[pos:m.start()] + (m.group(0) if keep else HIDDEN))
        pos = m.end()
    return "".join(out) + s[pos:]


def person_line(text: str) -> str:
    """A line of a person's section (owners, the requester) as a dealer sees it: labels ("Name:"), dates and the
    section's own words (current, previous, owner, …) kept; every other word, a name included, is hidden, and runs
    of hidden words shown as one [hidden]. Fails closed: an unknown word is hidden."""
    out: list[str] = []
    for tok in str(text or "").split():
        core = tok.strip(".,;()[]")
        keep = tok.endswith(":") or core.lower() in _PERSON_WORDS or _DATE_TOKEN.fullmatch(core) is not None
        word = tok if keep else HIDDEN
        if word == HIDDEN and out and out[-1] == HIDDEN:
            continue
        out.append(word)
    return " ".join(out)


def person_text(value: Any) -> str:
    """Text in a person's section: report_text, then person_line (no names, identifiers or contact details)."""
    return person_line(report_text(value))


def is_person_section(heading: Any) -> bool:
    return bool(_PERSON_SECTION.search(str(heading or "")))


def report_text(value: Any) -> str:
    """Text from the source report as TradeAPP prints it, on the page and in the PDF metadata: links and the
    vendors' names removed (the rest of the line kept), and owner identifiers and contact details hidden: South
    African ID numbers, passport-like numbers, phone numbers, e-mail addresses and street addresses. The one
    function for the PDF's text, the callback JSON and the metadata."""
    from pdf_safety import white_label
    s = re.sub(r"\s+", " ", "" if value is None else str(value)).strip()
    s = _EMAIL.sub(HIDDEN, s)
    s = _URL.sub(" ", s)
    s = _PRIVATE_LABEL.sub(lambda m: m.group(1) + m.group(2) + HIDDEN, s)
    for pattern in (_SA_ID, _PHONE, _PASSPORT, _STREET):
        s = pattern.sub(HIDDEN, s)
    s = _hide_numbers(s, 7, True)
    s = white_label(_BRAND.sub(" ", s))
    s = re.sub(r"\(\s*\)", " ", s)  # "(by <vendor>)" leaves "()"
    s = re.sub(r"\(\s+", "(", re.sub(r"\s+\)", ")", s))
    s = re.sub(r"\s+([,;.])", r"\1", s)
    return re.sub(r"\s{2,}", " ", s).strip(" -·,;:|")


def has_fact(text: str) -> bool:
    """Is anything left once the branding is gone? A line of only filler words ("Vehicle Report") is not a fact."""
    return any(w not in _FILLER for w in re.findall(r"[a-z0-9]+", text.lower()))


def cell(value: Any, notes: set) -> str:
    """One line or table cell: flattened, cleaned by report_text and cut at MAX_CELL (the report then says so)."""
    if isinstance(value, (list, dict)):
        if len(value) > MAX_COLS:  # a nested list or object is cut too, and the report says so
            notes.add(SHORTENED)
        value = (", ".join(str(v) for v in value[:MAX_COLS]) if isinstance(value, list)
                 else "; ".join(f"{k}: {v}" for k, v in list(value.items())[:MAX_COLS]))
    s = report_text(value)
    if len(s) > MAX_CELL:
        notes.add(SHORTENED)
        s = s[:MAX_CELL - 1].rstrip() + "…"
    return s


_PAGE_NUMBER = re.compile(r"^(page\s+)?\d+\s*(of|/)\s*\d+$|^page\s+\d+$", re.I)
_NOT_DATA = re.compile(r"(contact\s+us|about\s+us)\b", re.I)  # the vendor's own marketing pages
# The vendor's legal limitations: kept (branding removed) at the end of the report, for the owner and supplier to
# approve (#390 review).
_LEGAL = re.compile(r"(important\s+)?(disclaimer|terms|limitation|liability|legal)", re.I)
_HEAVY_FONT = re.compile(r"bold|black|heavy", re.I)


def _pdf_extract_sections(pdf_bytes: bytes) -> tuple[list[dict[str, Any]], set[str]]:
    """The vendor PDF's text as ``[{"heading", "lines", "legal"}]`` for TradeAPP's own ownership report (#390), each
    line through ``cell`` (branding removed, owner identifiers hidden), with page numbers and the vendor's contact
    pages left out, and the notes the report must print: shortened (past MAX_PAGES or MAX_LINES, or a long line),
    pages that hold no readable text (scanned images), or a PDF that could not be read at all.

    A heading is a short line, without digits or a colon, set in bold or in a larger type than the body text. A
    heading-like line straight after a heading (a table's column header) stays in that heading's section. Lines
    before the first heading go under "Report details". A line that is only branding is dropped. Never raises.
    """
    notes: set[str] = set()
    if len(pdf_bytes) > MAX_PDF_BYTES:
        logger.warning("ownership report: the stored vendor PDF is %s bytes, over the limit; not read", len(pdf_bytes))
        return [], {UNREADABLE_PDF}
    lines: list[dict] = []
    unreadable = 0
    try:
        import io as _io
        import pdfplumber
        with pdfplumber.open(_io.BytesIO(pdf_bytes)) as pdf:
            if len(pdf.pages) > MAX_PAGES:
                notes.add(SHORTENED)
            for page in pdf.pages[:MAX_PAGES]:
                try:
                    if len(page.chars) > MAX_PAGE_CHARS:
                        unreadable += 1
                        continue
                    got = page.extract_text_lines()
                    if not any((ln.get("text") or "").strip() for ln in got):
                        unreadable += bool(page.images)  # a scanned page; a blank one is just blank
                        continue
                except Exception:
                    logger.warning("ownership report: a page of the vendor PDF could not be read", exc_info=True)
                    unreadable += 1
                    continue
                lines.extend(got)
                if len(lines) >= MAX_LINES:
                    notes.add(SHORTENED)
                    lines = lines[:MAX_LINES]
                    break
    except Exception:
        logger.warning("ownership report: the stored vendor PDF could not be read; its sections are left out",
                       exc_info=True)
        return [], {UNREADABLE_PDF}
    if unreadable:
        notes.add(UNREADABLE_PAGES.format(n=unreadable))
    sizes = [round(c["size"]) for ln in lines for c in ln.get("chars", []) if c["text"].strip()]
    body_size = max(set(sizes), key=sizes.count) if sizes else 0
    sections: list[dict[str, Any]] = []
    for ln in lines:
        raw = re.sub(r"\s+", " ", ln.get("text") or "").strip()
        if not raw or _PAGE_NUMBER.match(raw):
            continue
        text = cell(raw, notes)
        if not has_fact(text):  # the line was only branding
            continue
        chars = [c for c in ln.get("chars", []) if c["text"].strip()]
        styled = bool(chars) and all(_HEAVY_FONT.search(c.get("fontname") or "") or c["size"] > body_size + 1
                                     for c in chars)
        after_heading = bool(sections) and not sections[-1]["lines"]
        if styled and len(text) <= 60 and not re.search(r"[\d:]", text) and not after_heading:
            sections.append({"heading": text, "lines": [], "legal": bool(_LEGAL.match(text))})
            continue
        if not sections:
            sections.append({"heading": "Report details", "lines": [], "legal": False})
        if is_person_section(sections[-1]["heading"]):
            text = person_line(text)  # a person's section keeps labels, kinds and dates only: no names
        sections[-1]["lines"].append(text)
    return [s for s in sections if s["lines"] and not _NOT_DATA.match(s["heading"])], notes


def _json_sections(cartrust_json: Any, notes: set) -> list[dict[str, Any]]:
    """The callback JSON's ``pdf_sections`` as ``[{"heading", "columns", "rows"}]``, every cell through ``cell``, a
    private column's values (owner ID, contact details: _PRIVATE_FIELD) hidden, and within the limits (MAX_SECTIONS,
    MAX_ROWS, MAX_COLS; past them the report says it was shortened). Malformed parts are skipped; never raises."""
    payload = cartrust_json
    if isinstance(payload, str):
        if len(payload) > MAX_JSON_CHARS:
            notes.add(UNREADABLE_JSON)
            return []
        try:
            payload = _json.loads(payload) if payload.strip() else {}
        except ValueError:
            notes.add(UNREADABLE_JSON)
            return []
    secs = payload.get("pdf_sections") if isinstance(payload, dict) else None
    if not isinstance(secs, dict):
        # Present but malformed: said, not dropped. Nothing stored at all is not a note.
        if secs not in (None, "", [], {}) or (payload not in (None, "", {}, []) and not isinstance(payload, dict)):
            notes.add(UNREADABLE_JSON)
        return []
    items = list(secs.items())
    if len(items) > MAX_SECTIONS:
        notes.add(SHORTENED)
        items = items[:MAX_SECTIONS]
    out = []
    cells_left = MAX_CELLS
    for name, sec in items:
        if not isinstance(sec, dict):
            notes.add(UNREADABLE_JSON)
            continue
        if cells_left <= 0:
            notes.add(SHORTENED)
            break
        person = is_person_section(sec.get("heading")) or is_person_section(name)
        heading = cell(sec.get("heading") or name, notes)
        heading = heading if has_fact(heading) else "Further details"
        raw_cols = sec.get("columns") if isinstance(sec.get("columns"), list) else []
        if len(raw_cols) > MAX_COLS:
            notes.add(SHORTENED)
            raw_cols = raw_cols[:MAX_COLS]
        rows = sec.get("rows")
        rows = rows if isinstance(rows, list) else ([] if rows in (None, "", {}) else [rows])
        if len(rows) > MAX_ROWS:
            notes.add(SHORTENED)
            rows = rows[:MAX_ROWS]
        # A private column (owner ID, contact details) is hidden; in a person's section every column but a kind or
        # date one is hidden too (names included, owner decision 7 December 2026), and so is any column without a
        # header (fail closed, #404 review).
        private = [bool(_PRIVATE_FIELD.search(str(c))) or (person and not _PERSON_COLUMN.search(str(c)))
                   for c in raw_cols]
        data = []
        for r in rows:
            if cells_left <= 0:
                notes.add(SHORTENED)
                break
            if isinstance(r, dict) and raw_cols:
                vals = [r.get(c) if isinstance(c, str) else None for c in raw_cols]
            elif isinstance(r, (list, tuple)):
                if len(r) > MAX_COLS:
                    notes.add(SHORTENED)
                vals = list(r)[:MAX_COLS]
            else:
                vals = [r]
            cells_left -= len(vals)
            vals = [HIDDEN if v not in (None, "") and (private[i] if i < len(private) else person)
                    else _hide_numbers(cell(v, notes), 5, False) if person else cell(v, notes)
                    for i, v in enumerate(vals)]
            if any(vals):
                data.append(vals)
        out.append({"heading": heading, "columns": [cell(c, notes) for c in raw_cols], "rows": data})
    return out


def _pdf_extract_ownership_summary(pdf_bytes: bytes) -> dict[str, Any]:
    """Fallback: scrape the CarTrust PDF text for owner count, last
    ownership-change date, AND the full per-owner timeline. Kredo
    sometimes ships fully populated owner tables inside the PDF while
    leaving the JSON stub empty.

    Kredo's PDF ownership table is rendered as one row per owner with
    the shape:
        NAME [HIDDEN] (CURRENT|PREVIOUS) OWNER dd/mm/yyyy
    We split each row into `{name, kind, date}` for the mobile
    timeline drilldown, then use the same rows to derive `count`
    and `last_change`.

    Returns
    -------
    dict with keys:
      * ``count`` (int|None)
      * ``last_change`` (ISO date str|None)
      * ``timeline`` (list of {name, kind, date_iso})
    """
    result: dict[str, Any] = {"count": None, "last_change": None, "timeline": []}
    try:
        import pdfplumber  # local — heavy
        import io as _io
        with pdfplumber.open(_io.BytesIO(pdf_bytes)) as pdf:
            text_parts = []
            for page in pdf.pages[:10]:
                try:
                    text_parts.append(page.extract_text() or "")
                except Exception:
                    logger.warning("CarTrust PDF: could not read a page's text; ownership rows on it are missed", exc_info=True)
                    continue
            text = "\n".join(text_parts)
    except Exception:
        logger.warning("_pdf_extract_ownership_summary: handled failure, continuing with: return result", exc_info=True)
        return result
    if not text:
        return result

    # Match the ENTIRE row so we capture the owner name too. Grabs
    # everything from the start of the line up to "[HIDDEN]" (or the
    # first "  " gap) as the name — Kredo hides the ID column value
    # with the literal "[HIDDEN]" marker.
    #
    # Line shape examples (_OWNER_ROW):
    #   TRADEAPP WHOLESALE (PTY) LTD [HIDDEN] CURRENT OWNER 14/04/2026
    #   SMITH [HIDDEN] PREVIOUS OWNER 25/11/2020
    timeline: list[dict[str, Any]] = []
    today = datetime.now().date().isoformat()
    for m in _OWNER_ROW.finditer(text):
        name = (m.group("name") or "").strip().rstrip(",").strip()
        # Clean up double whitespace + odd unicode.
        name = re.sub(r"\s+", " ", name)
        kind = (m.group("kind") or "").strip().lower()
        iso = _parse_ownership_date(m.group("date"))
        # Sanity: drop rows with clearly bogus dates (before 1980).
        if iso and iso < "1980":
            iso = None
        # Keep the row even if the date is future — dealers still want
        # to see it — but flag it so the UI can render an asterisk if
        # we ever surface that.
        entry: dict[str, Any] = {
            "name": name or "Unknown owner",
            "kind": kind if kind in ("current", "previous") else "previous",
            "date_iso": iso,
        }
        timeline.append(entry)

    if timeline:
        # Sort newest → oldest by date (undated rows sink to the bottom).
        timeline.sort(key=lambda r: (r.get("date_iso") or ""), reverse=True)
        result["timeline"] = timeline[:50]  # cap defensively
        result["count"] = len(timeline)
        # Most-recent ownership change (ignore future dates so the
        # summary line stays believable).
        past_dates = [r["date_iso"] for r in timeline if r.get("date_iso") and r["date_iso"] <= today]
        if past_dates:
            result["last_change"] = max(past_dates)
        return result

    # ---- Fallback path: table-less PDFs -------------------------------
    # Loose owner-row match — no name captured — kept for VINs whose
    # PDFs use a different layout (e.g. Kredo's older "Owner 1 / Owner 2"
    # rendering). Timeline stays empty in that case.
    owner_row_re = re.compile(
        r"(CURRENT|PREVIOUS)\s+OWNER\s+(\d{2}/\d{2}/\d{4})", re.I
    )
    matches = owner_row_re.findall(text)
    if matches:
        result["count"] = len(matches)
        iso_dates: list[str] = []
        for _kind, dstr in matches:
            iso = _parse_ownership_date(dstr)
            if iso and "1980" <= iso <= today:
                iso_dates.append(iso)
        if iso_dates:
            result["last_change"] = max(iso_dates)
        return result

    # ---- Very-last-ditch fallback for exotic PDFs ---------------------
    m = re.search(r"(?:number\s+of\s+owners|total\s+owners|owner\s+count)\s*[:\-]?\s*(\d{1,2})", text, re.I)
    if m:
        try:
            result["count"] = int(m.group(1))
        except Exception:
            logger.warning("_pdf_extract_ownership_summary: handled failure, continuing with: pass", exc_info=True)
            pass

    m = re.search(
        r"(?:latest\s+change|ownership\s+change\s+date|transfer\s+date|date\s+of\s+ownership)"
        r"[:\-\s]+([\d]{1,4}[-/][\d]{1,2}[-/][\d]{1,4})",
        text, re.I,
    )
    if m:
        iso = _parse_ownership_date(m.group(1))
        if iso:
            result["last_change"] = iso
    return result
