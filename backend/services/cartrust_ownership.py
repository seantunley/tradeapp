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

# Lines of the vendor's PDF that carry its name, links or page numbers: never printed on TradeAPP's report (#390).
_VENDOR_LINE = re.compile(
    r"kredo|car\s*trust|whozhoo|lightstone|outvin|bimmervin|mb\s*tools|https?://|www\.|powered\s+by", re.I)
_PAGE_NUMBER = re.compile(r"^(page\s+)?\d+\s*(of|/)\s*\d+$|^page\s+\d+$", re.I)
_NOT_DATA = re.compile(r"(important\s+)?(disclaimer|terms|contact us|about us)\b", re.I)  # the vendor's own legal text
_HEAVY_FONT = re.compile(r"bold|black|heavy", re.I)


def _pdf_extract_sections(pdf_bytes: bytes) -> list[dict[str, Any]]:
    """The vendor PDF's text as ``[{"heading", "lines"}]`` for TradeAPP's own ownership report (#390), with the
    vendor's name, links, page numbers and disclaimer left out.

    A heading is a short line, without digits or a colon, set in bold or in a larger type than the body text. A
    heading-like line straight after a heading (a table's column header) stays in that heading's section. Lines
    before the first heading go under "Report details". Never raises: an unreadable PDF gives ``[]``.
    """
    try:
        import io as _io
        import pdfplumber
        with pdfplumber.open(_io.BytesIO(pdf_bytes)) as pdf:
            lines = [ln for page in pdf.pages[:20] for ln in page.extract_text_lines()]
    except Exception:
        logger.warning("ownership report: the stored vendor PDF could not be read; its sections are left out",
                       exc_info=True)
        return []
    sizes = [round(c["size"]) for ln in lines for c in ln.get("chars", []) if c["text"].strip()]
    body_size = max(set(sizes), key=sizes.count) if sizes else 0
    sections: list[dict[str, Any]] = []
    for ln in lines:
        text = re.sub(r"\s+", " ", ln.get("text") or "").strip()
        if not text or _VENDOR_LINE.search(text) or _PAGE_NUMBER.match(text):
            continue
        chars = [c for c in ln.get("chars", []) if c["text"].strip()]
        styled = bool(chars) and all(_HEAVY_FONT.search(c.get("fontname") or "") or c["size"] > body_size + 1
                                     for c in chars)
        after_heading = bool(sections) and not sections[-1]["lines"]
        if styled and len(text) <= 60 and not re.search(r"[\d:]", text) and not after_heading:
            sections.append({"heading": text, "lines": []})
            continue
        if not sections:
            sections.append({"heading": "Report details", "lines": []})
        sections[-1]["lines"].append(text)
    return [s for s in sections if s["lines"] and not _NOT_DATA.match(s["heading"])]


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
