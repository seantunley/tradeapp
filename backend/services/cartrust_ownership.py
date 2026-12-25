"""Ownership history from CarTrust results: whether the vendor PDF or JSON has owner rows, the ownership status and the owner timeline."""
from __future__ import annotations

import asyncio
import hashlib
import json as _json
import re
import threading
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Optional

from core.config import logger
from core.util import parse_iso
from services.cartrust_store import MAX_PDF_BYTES, payload_content, seal_summary


# ---------------------------------------------------------------------------
# Ownership-status helpers
# ---------------------------------------------------------------------------

_OWNERSHIP_EMPTY_MARKERS = {
    "no record found", "", "n/a", "na", "none", "null", "—", "-", "unknown",
}


OWNERSHIP_DERIVATION_VERSION = 5  # 5: title holders kept (#1087). Bump to derive every stored report again (start-up worker, status poll)
MAX_OWNERS = 100  # rows kept from the PDF (owners and title holders); more makes the read partial (the count is "at least")
# One row in the vendor PDF's ownership table: anything before the status is the name (possibly with an ID cell or
# the vendor's [HIDDEN] marker, which are dropped), then CURRENT|PREVIOUS, the type (OWNER or TITLE_HOLDER, the bank
# or finance house holding the title: both are kept, owner 15 Dec 2026, #1087) and a dd/mm/yyyy date.
_ROLE = r"(?P<role>OWNER|TITLE[_ ]?HOLDER)"
_PDF_OWNER_ROW = re.compile(r"^\s*(?P<lead>.*?)\s*\b(?P<kind>CURRENT|PREVIOUS)\s+" + _ROLE
                            + r"\s+(?P<date>\d{2}/\d{2}/\d{4})\s*$", re.I)


def role_of(m: "re.Match[str]") -> str:
    """A matched row's type: ``owner`` or ``title_holder``."""
    return "title_holder" if m.group("role").upper().startswith("TITLE") else "owner"
# The heading of the vendor PDF's ownership section ("Ownership History", "Ownership History Only"). A report
# can come without it (TA-000002, 7 Dec: one callback, no ownership section): then its owners weren't included,
# which is not the same as none on record (#527).
_PDF_SECTION = re.compile(r"^\s*ownership\s+history\b", re.I)  # a heading starts its line; prose mentions don't count


def read_pdf_owners(pdf_bytes: Optional[bytes]) -> dict[str, Any]:
    """The vendor PDF's owner rows, read once and bounded (#473 review): at most MAX_PDF_BYTES, MAX_PAGES pages and
    MAX_PAGE_CHARS per page. ``outcome``: ``absent`` (no PDF), ``complete`` (every page read), ``partial`` (some
    pages held no text, were too dense, or lay past MAX_PAGES) or ``unreadable`` (corrupt, truncated, scanned, too
    big). ``rows``: confirmed rows {name, kind, role, date_iso}, owners and title holders, each once (the same name,
    status, type and date once), never a heading alone. Never raises."""
    if pdf_bytes is None:
        return {"outcome": "absent", "rows": [], "section": False}
    if not pdf_bytes or len(pdf_bytes) > MAX_PDF_BYTES:
        return {"outcome": "unreadable", "rows": [], "section": False}
    rows: list[dict[str, Any]] = []
    seen: set = set()
    read = unread = 0
    section = False  # the report's ownership section heading was seen (#527)
    try:
        import io as _io
        import pdfplumber  # local import: pdfplumber is heavy
        with pdfplumber.open(_io.BytesIO(pdf_bytes)) as pdf:
            pages = pdf.pages
            more = len(pages) > MAX_PAGES
            for page in pages[:MAX_PAGES]:
                try:
                    text = page.extract_text() or ""
                except Exception:  # noqa: BLE001  silent-ok: an unreadable page is counted in `unread`, reported with the result
                    text = ""
                if not text.strip() or len(text) > MAX_PAGE_CHARS:
                    unread += 1
                    continue
                read += 1
                for line in text.splitlines():
                    section = section or bool(_PDF_SECTION.match(line))
                    m = _PDF_OWNER_ROW.match(line)
                    if not m:
                        continue
                    name = " ".join(t for t in m.group("lead").split()
                                    if t.strip("[]").upper() != "HIDDEN" and not any(c.isdigit() for c in t))
                    iso = _parse_ownership_date(m.group("date"))
                    row = {"name": name or None, "kind": m.group("kind").lower(), "role": role_of(m),
                           "date_iso": iso if iso and iso >= "1980" else None}
                    key = (name.upper(), row["kind"], row["role"], row["date_iso"])
                    if key not in seen:
                        seen.add(key)
                        rows.append(row)
    except Exception:  # noqa: BLE001
        logger.warning("CarTrust PDF: the owner rows could not be read", exc_info=True)
        return {"outcome": "unreadable", "rows": [], "section": False}
    if not read:
        return {"outcome": "unreadable", "rows": [], "section": False}
    # More owners than kept (MAX_OWNERS) is a partial read too: the count says "at least" (#473 re-review).
    return {"outcome": "partial" if unread or more or len(rows) > MAX_OWNERS else "complete", "rows": rows[:MAX_OWNERS],
            "section": section}


def _summary_from_rows(rows: list[dict[str, Any]], complete: bool) -> dict[str, Any]:
    """count, last_change and the timeline (newest first; rows of one date keep the report's order) from the same
    rows, so the count never disagrees with the owners listed. The timeline lists title holders too (#1087); the
    count and last change are the owners'. ``complete`` False: the PDF was read in part, so there may be more owners."""
    today = datetime.now().date().isoformat()
    timeline = sorted(rows, key=lambda r: r.get("date_iso") or "", reverse=True)
    owners = [r for r in timeline if r.get("role") != "title_holder"]
    past = [r["date_iso"] for r in owners if r.get("date_iso") and r["date_iso"] <= today]
    return {"count": len(owners), "last_change": max(past) if past else None, "timeline": timeline,
            "complete": complete}


def derive_ownership(callback_payload: dict[str, Any], pdf_bytes: Optional[bytes]) -> tuple[str, Optional[dict]]:
    """A completed report's ownership (#467, #473 review): ``(status, summary)``, the one derivation the callback,
    the status poll and the start-up worker use.

    - Owner rows in the PDF: ``populated``, the summary (count, last change, timeline) from those rows. Kredo often
      leaves its JSON ownership block all "No Record Found" while its PDF carries the owners (TA-000001: nine).
    - Owners in the JSON only: ``populated``, the JSON's summary (no timeline).
    - ``no_record`` only when it is authoritative: the JSON block says "No Record Found" and the PDF was read in
      full with its ownership section and no owner rows (or there is no PDF).
    - ``not_included``: the same, but the PDF has no ownership section at all, so the report left the owners out
      (#527): it is not shown as "no owners on record".
    - Otherwise ``unknown``: no ownership block, or a PDF that couldn't be read in full (scanned, corrupt,
      truncated, too long). Never ``pending``, and never "no record" from evidence that couldn't be read.
    Never raises."""
    cb = callback_payload or {}
    json_status = _derive_ownership_status(cb)
    pdf = read_pdf_owners(pdf_bytes)
    complete = pdf["outcome"] == "complete"
    if any(r.get("role") != "title_holder" for r in pdf["rows"]):
        return "populated", _summary_from_rows(pdf["rows"], complete)
    # Title holders alone are not owners (#1087 review): the status is decided as if there were no rows (so the
    # owner-details wait, #838, and billing are as before), and the title holders ride along to be shown.
    held = _summary_from_rows(pdf["rows"], complete) if pdf["rows"] else None
    if json_status == "populated":
        return "populated", {**_derive_ownership_summary(cb), "timeline": held["timeline"] if held else [],
                             "complete": complete}
    if json_status == "pending" and complete and not pdf["section"]:
        return "not_included", held
    if json_status == "pending" and pdf["outcome"] in ("complete", "absent"):
        return "no_record", held
    return "unknown", held


def source_fingerprint(content: Any, pdf: Optional[bytes]) -> str:
    """What a derivation read (#473 re-review): the callback's content as opened (every key: cartrust_json,
    cartrustJson or an inline datacard) and the PDF's bytes. The same content sealed again has the same
    fingerprint."""
    h = hashlib.sha256(_json.dumps(content if isinstance(content, dict) else {}, sort_keys=True, default=str)
                       .encode("utf-8"))
    # No PDF, an unreadable one (b"") and its bytes fingerprint apart: a change between them is a new source.
    h.update(b"\x00none" if pdf is None else b"\x01" + hashlib.sha256(pdf).digest())
    return h.hexdigest()[:32]


def lists_owners(summary: Any) -> bool:
    """The summary's timeline lists at least one owner (not only title holders, #1087)."""
    timeline = summary.get("timeline") if isinstance(summary, dict) else None
    return any(isinstance(r, dict) and r.get("role") != "title_holder" for r in timeline or [])


def _row_key(r: dict) -> tuple:
    return r.get("name"), r.get("kind"), r.get("role"), r.get("date_iso")


def _keep_known_owners(status: str, summary: Optional[dict], existing_status: Any, existing: Any) -> Optional[dict]:
    """Owners on record are never taken away by a delivery that lists none (#1087 review): the stored summary is
    kept, with this delivery's title holders added. Only when the delivery carries something (title holders, or
    owners in its JSON) and lists no owner rows; a delivery that lists owners replaces the summary as before, and
    one carrying nothing keeps the existing no-record rule. None: no merge."""
    if existing_status != "populated" or not summary or not isinstance(existing, dict) or lists_owners(summary):
        return None
    if status == "populated" and not lists_owners(existing):
        return None  # owners in the new JSON, none listed before: the new summary is the better evidence
    old = [r for r in existing.get("timeline") or [] if isinstance(r, dict)]
    seen = {_row_key(r) for r in old}
    new = [r for r in summary.get("timeline") or [] if isinstance(r, dict) and _row_key(r) not in seen]
    def newest(rows: list) -> list:
        return sorted(rows, key=lambda r: r.get("date_iso") or "", reverse=True)

    # Every known owner stays, so the stored count and completeness still describe the rows; title holders fill the
    # room left, newest first, so repeated deliveries can't grow it (#1094).
    owners = [r for r in old if r.get("role") != "title_holder"][:MAX_OWNERS]
    holders = newest([r for r in old + new if r.get("role") == "title_holder"])[:MAX_OWNERS - len(owners)]
    return {**existing, "timeline": newest(owners + holders)}


def ownership_fields(status: str, summary: Optional[dict], existing_status: Any, source: str,
                     existing_summary: Any = None) -> dict[str, Any]:
    """The fields a derivation writes (unprefixed), stamped with its version and the full content it read (source:
    source_fingerprint of the opened callback and PDF). ``populated`` writes its summary, sealed (#466); an authoritative
    ``no_record`` clears a stale summary unless owners have already been confirmed; ``unknown`` never replaces owners (populated); owners on record are never
    replaced by a delivery listing none (_keep_known_owners, existing_summary opened); ``unchanged`` (the same
    content, sealed again) writes the stamp only."""
    fields: dict[str, Any] = {"ownership_derivation": {"v": OWNERSHIP_DERIVATION_VERSION, "source": source}}
    kept = _keep_known_owners(status, summary, existing_status, existing_summary)
    if kept is not None:
        status, summary = "populated", kept
    if status == "populated":
        fields.update(ownership_status="populated", ownership_summary=seal_summary(summary))
    elif status == "no_record":
        # A later delivery with no records must not erase already confirmed owners for the same report.
        if existing_status == "populated" and isinstance(existing_summary, dict) and (
                lists_owners(existing_summary) or (isinstance(existing_summary.get("count"), int) and existing_summary["count"] > 0)):
            return fields
        fields.update(ownership_status="no_record", ownership_summary=seal_summary(summary) if summary else None)
    elif status in ("unknown", "not_included") and existing_status != "populated":
        # Owners once seen are kept; a "no record" whose evidence no longer holds (the PDF became unreadable) isn't.
        fields["ownership_status"] = status
        if summary:  # title holders only (#1087)
            fields["ownership_summary"] = seal_summary(summary)
    return fields


# Owner, 19 Dec 2026 (#1370): wait at most 30 minutes from the original order for ownership enrichment.
HISTORY_WAIT = timedelta(minutes=30)
# Owner, 15 Dec 2026 (#1114): a delivered car report whose document has no ownership section at all is held 15 minutes
# from its delivery, then once more from the system's re-order (routes/cartrust_reorder). Never past HISTORY_WAIT.
NOT_INCLUDED_WAIT = timedelta(minutes=15)
HISTORY_IN_PROGRESS = ("This report is in progress: the vehicle history is still arriving. It is usually ready within "
                       "30 minutes of ordering.")


def history_arriving(status: Any, ordered_at: Any, ownership_status: Any, now: Optional[datetime] = None,
                     hold: Any = None) -> bool:
    """Use the durable service window for new requests and the old cap for legacy records."""
    if status not in ("ordering", "pending", "completed") or ownership_status == "populated":
        return False
    if isinstance(hold, dict) and hold.get("deadline_at"):
        deadline = parse_iso(hold["deadline_at"])
        return bool(deadline and (now or datetime.now(timezone.utc)) < deadline and
                    (status != "completed" or hold.get("open")) and ownership_status != "no_record")
    at = ordered_at if isinstance(ordered_at, datetime) else parse_iso(ordered_at if isinstance(ordered_at, str) else None)
    if at is not None and at.tzinfo is None:
        at = at.replace(tzinfo=timezone.utc)
    if at is None or (now or datetime.now(timezone.utc)) - at >= HISTORY_WAIT:
        return False
    return bool(hold.get("open")) if status == "completed" and isinstance(hold, dict) else True


CALL_OVER = timedelta(minutes=5)  # an order's call to the supplier has ended by then (its client gives up after a minute)


def order_unconfirmed(report: dict, now: datetime) -> bool:
    """The order was sent and its answer never came: it may or may not have been accepted (#1499)."""
    at = parse_iso(report.get("ordered_at"))
    return report.get("status") == "ordering" and bool(
        report.get("reconcile") or (report.get("dispatched_at") and at and now - at > CALL_OVER))


REORDER_AFTER = timedelta(hours=24)


def can_reorder(report: Optional[dict], now: Optional[datetime] = None) -> bool:
    """An accepted order the supplier never delivered may be ordered again, by the dealer: the same rule as the claim in
    routes/cartrust.order_ownership, so the app offers it exactly when the server takes it (#1499)."""
    report, now = report or {}, now or datetime.now(timezone.utc)
    if report.get("status") != "pending" or report.get("reconcile"):
        return False
    deadline = parse_iso((report.get("hold") or {}).get("deadline_at"))
    at = parse_iso(report.get("ordered_at"))
    return bool(at and now - at > REORDER_AFTER and not (deadline and deadline > now))


def ownership_progress(report: dict, now: Optional[datetime] = None) -> dict:
    """Only service times, the stage and whether the order is confirmed may leave the internal job record."""
    if order_unconfirmed(report, now or datetime.now(timezone.utc)):
        return {"ownership_unconfirmed": True}
    hold = report.get("hold") or {}
    if report.get("ownership_status") == "populated":
        return {"ownership_stage": "received"} if report.get("ownership_received_at") or hold.get("deadline_at") else {}
    now = now or datetime.now(timezone.utc)
    if not hold.get("deadline_at") or not history_arriving(
            report.get("status"), report.get("ordered_at"), report.get("ownership_status"), now, hold):
        return {}
    resumes = parse_iso(hold.get("resumes_at"))
    result = {"ownership_stage": "processing", "ownership_next_check_at": hold.get("due_at")}
    if resumes and resumes > now:
        result.update(ownership_stage="scheduled", ownership_resumes_at=resumes.isoformat())
    return result


def submission_report_arriving(status: Any, ordered_at: Any, ownership_status: Any,
                               now: Optional[datetime] = None, hold: Any = None) -> bool:
    """Vehicle report availability is independent of background ownership enrichment."""
    resumes = parse_iso(hold.get("resumes_at")) if isinstance(hold, dict) else None
    if resumes:
        # An already available partial Trust Report must not lock again at reopening.
        return False
    return status != "completed" and history_arriving(status, ordered_at, ownership_status, now, hold)


def needs_ownership(report: dict) -> bool:
    """A completed report never derived by this version (unstamped, or an older version): it is derived in full. A
    stamped one was derived from its content when that was written (every content write stamps it or clears the
    stamp), so the status poll and the start-up worker leave it unread (#550, #554); the weekly check opens it
    (routes/cartrust_reports.verify_stored_reports)."""
    stamp = report.get("ownership_derivation") or {}
    return report.get("status") == "completed" and stamp.get("v") != OWNERSHIP_DERIVATION_VERSION


# Derivations at once, in worker threads, beside the report renders: one per report (singleflight), the slot held
# until the worker really ends (#404's pattern). Every caller goes through derive_bounded: the callback, the status
# poll and the start-up worker (#473 re-review).
DERIVE_SLOTS = 1
DERIVE_TIMEOUT_S = 45
_derive_slots = threading.BoundedSemaphore(DERIVE_SLOTS)
_deriving: set = set()


async def derive_bounded(key: str, load: Callable[[], tuple], known_source: Optional[str] = None) -> Optional[tuple]:
    """``(status, summary, source)`` for one report: ``load()`` (run in the worker) opens its content and PDF; when
    their fingerprint equals ``known_source`` nothing is parsed and the status is ``unchanged``. None when another
    derivation of this report runs, every slot is busy, or it passes DERIVE_TIMEOUT_S: the caller derives later."""
    if key in _deriving or not _derive_slots.acquire(blocking=False):
        return None
    _deriving.add(key)

    def work():
        try:
            content, pdf = load()
            source = source_fingerprint(content, pdf)
            if known_source is not None and source == known_source:
                return "unchanged", None, source
            return (*derive_ownership(content, pdf), source)
        finally:
            _derive_slots.release()
    try:
        fut = asyncio.get_running_loop().run_in_executor(None, work)
    except BaseException:
        _derive_slots.release()
        _deriving.discard(key)
        raise
    fut.add_done_callback(lambda f: (_deriving.discard(key), f.cancelled() or f.exception()))
    try:
        return await asyncio.wait_for(asyncio.shield(fut), DERIVE_TIMEOUT_S)
    except asyncio.TimeoutError:
        logger.warning("cartrust: ownership derivation passed %ss; it keeps its slot until it ends", DERIVE_TIMEOUT_S)
        return None


def _pdf_has_ownership_rows(pdf_bytes: bytes) -> bool:
    """Owner rows in the PDF (read_pdf_owners: confirmed rows, not headings)."""
    return bool(read_pdf_owners(pdf_bytes)["rows"])


def _key(k: Any) -> str:
    return str(k).lower().replace("_", "")


# The owner fields Kredo's callbacks use, as a closed list (#473 re-review): after an optional Owner / PreviousOwner /
# PreviousOwner2 prefix, a name field or a date field. Anything else (sourceName, reportFileName, a nationality, a
# timestamp) is never owner evidence.
_NAME_FIELDS = frozenset({"surname", "initials", "initial", "name", "firstname", "firstnames", "fullname", "lastname",
                          "names"})
_DATE_FIELDS = frozenset({"date", "ownerdate", "ownershipdate", "changedate", "ownershipchangedate", "transferdate",
                          "dateofchange", "dateofownership"})
_ID_FIELDS = frozenset({"id", "idnumber", "idno"})
_OWNER_PREFIX = re.compile(r"(previous)?owner(\d*)(.*)")


def _owner_key(k: Any) -> tuple[Optional[str], tuple]:
    """(kind, owner) for an ownership key: kind "name", "date" or "id" (None for anything else); owner the prefix it
    belongs to (previous or current, and its number), (False, "") without one."""
    kk = _key(k)
    if kk in _DATE_FIELDS:  # OwnershipChangeDate, TransferDate: about the current change
        return "date", (False, "")
    m = _OWNER_PREFIX.fullmatch(kk)
    field, owner = (m.group(3), (bool(m.group(1)), m.group(2))) if m else (kk, (False, ""))
    if field in _NAME_FIELDS:
        return "name", owner
    if field in _DATE_FIELDS:
        return "date", owner
    if field in _ID_FIELDS:
        return "id", owner
    return None, owner


def _evidence(k: Any, v: Any) -> bool:
    """A real owner field: a name field holding non-empty text (not a "no record" marker), or a date field holding a
    valid date. Booleans, numbers and malformed dates are not evidence."""
    kind, _owner = _owner_key(k)
    if kind == "name":
        return isinstance(v, str) and v.strip().lower() not in _OWNERSHIP_EMPTY_MARKERS
    if kind == "date":
        return isinstance(v, str) and _parse_ownership_date(v) is not None
    return False


def _absence_key(k: Any) -> bool:
    """A key that, read "No Record Found", says there is no owner: a name, date or owner-ID field."""
    return _owner_key(k)[0] is not None


def _ownership_block(callback_payload: Any) -> Any:
    """The callback's ownership block (a dict, or a list of owners), from cartrust_json, cartrustJson or a datacard
    inline at the top level; None when there is none. The one place the status and the count both read."""
    data = payload_content(callback_payload)  # stored sealed (#466)
    ct_raw = data.get("cartrust_json") or data.get("cartrustJson")
    if isinstance(ct_raw, str):
        data = _json.loads(ct_raw)
    elif ct_raw is not None:
        data = ct_raw
    found = None

    def _find(o, depth: int = 0):
        nonlocal found
        if depth > 3 or found is not None:
            return
        if isinstance(o, dict):
            for k, v in o.items():
                if isinstance(k, str) and k.lower() in ("ownership", "owner_history", "owners",
                                                        "ownershiphistory", "previousowners"):
                    if isinstance(v, (dict, list)):
                        found = v
                        return
                _find(v, depth + 1)
        elif isinstance(o, list):
            for x in o[:20]:
                _find(x, depth + 1)
    _find(data)
    return found


def _block_items(block: Any) -> list[dict]:
    return [i for i in (block if isinstance(block, list) else [block])[:200] if isinstance(i, dict)]


def _block_owners(block: Any) -> set:
    """The owners an ownership block shows, by the evidence rule (_evidence): a list holds one owner per item with
    distinct evidence; a dict names owners by key prefix (Owner…, PreviousOwner…, PreviousOwner2_…), one owner per
    prefix with evidence. Values nested deeper are not read."""
    owners: set = set()
    if isinstance(block, list):
        for item in _block_items(block):
            who = tuple(sorted((_key(k), str(v).strip().upper()) for k, v in item.items() if _evidence(k, v)))
            if who:
                owners.add(who)
    elif isinstance(block, dict):
        owners = {_owner_key(k)[1] for k, v in block.items() if _evidence(k, v)}
    return owners


def _derive_ownership_status(callback_payload: dict[str, Any]) -> str:
    """The callback JSON's own verdict on ownership (#473 reviews): ``populated`` when the block shows an owner by
    the same rule the count uses (_block_owners); ``pending`` (an explicit, authoritative absence) only when owner
    fields are there (_absence_key) and every one reads "No Record Found"; otherwise ``unknown``. Never raises."""
    try:
        block = _ownership_block(callback_payload)
        if _block_owners(block):
            return "populated"
        values = [str(v).strip().lower() for item in _block_items(block) for k, v in item.items()
                  if _absence_key(k) and v is not None and not isinstance(v, (dict, list))]
        return "pending" if values and all(v == "no record found" for v in values) else "unknown"
    except Exception:
        logger.exception("_derive_ownership_status: unexpected failure")
        return "unknown"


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
    """The JSON's owner summary: ``count`` (the owners _block_owners finds, the same rule as the status), the latest
    ``last_change`` among the block's dates, and no ``timeline`` (Kredo publishes that in the PDF). Never raises."""
    result: dict[str, Any] = {"count": None, "last_change": None, "timeline": []}
    try:
        block = _ownership_block(callback_payload)
        owners = _block_owners(block)
        if owners:
            result["count"] = len(owners)
        dates = [iso for item in _block_items(block) for dk in _OWNERSHIP_DATE_KEYS
                 for iso in [_parse_ownership_date(item.get(dk))] if iso]
        if dates:
            result["last_change"] = max(dates)
    except Exception:
        logger.exception("_derive_ownership_summary: unexpected failure")
    return result


_OWNER_ROW = re.compile(
    r"^\s*(?P<name>.+?)\s+\[?HIDDEN\]?\s+(?P<kind>CURRENT|PREVIOUS)\s+" + _ROLE + r"\s+(?P<date>\d{2}/\d{2}/\d{4})\s*$",
    re.I | re.M,
)

# ---------------------------------------------------------------------------
# TradeAPP's own ownership report (#390): what is read from the stored vendor PDF and callback JSON
# ---------------------------------------------------------------------------
# Limits on what is read (review of #404): a source beyond them is read in part, and the report says so.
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
SHORTENED = ("This report was shortened: the source report is longer than TradeApp reads, so its last part is not "
             "shown. Contact TradeApp if you need the full record.")
UNREADABLE_PAGES = ("Part of the source report could not be read ({n} page(s) hold no readable text, such as a "
                    "scanned image), so it is not shown here. Contact TradeApp if you need it.")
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
# The only columns a person's section shows; any other column there is hidden whole.
_PERSON_COLUMN = re.compile(r"name|surname|initial|owner\s*type|^type$|kind|status|date|^from$|^to$|period|role", re.I)


# A label that is only the person's role ("Owner", "Registered owner", "Title holder"): its value is their name.
_PERSON_NAME_LABEL = re.compile(r"(?:(?:registered|previous|current|first|last)\s+)?(?:owner|title\s*holder)s?", re.I)


def label_kind(label: Any) -> str:
    """What a label (a column header, a row's first cell, a key) says of the value beside it (#492 re-review):
    "private": hidden whole (an identifier or contact detail, or anything about a person that is not a name, kind
    or date: fail closed); "person": a name, kind or date of a person, shown with its numbers hidden; "" otherwise."""
    s = str(label or "")
    if _PRIVATE_FIELD.search(s):
        return "private"
    if not _PERSON_SECTION.search(s):
        return ""
    return "person" if _PERSON_COLUMN.search(s) or _PERSON_NAME_LABEL.fullmatch(s.strip()) else "private"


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


def person_text(value: Any) -> str:
    """Text in a person's section (owners, the requester): report_text, then any token with 5 or more digits that is
    not a date hidden."""
    return _hide_numbers(report_text(value), 5, False)


def is_person_section(heading: Any) -> bool:
    return bool(_PERSON_SECTION.search(str(heading or "")))


def is_vehicle_label(label: Any) -> bool:
    """Is this row label or column header, on its own, the name of a vehicle identifier ("Engine Number", "Engine",
    "Chassis No.", "VIN", "Registration Number")? Its value is then the vehicle's, in the next cell (#498)."""
    return _VEHICLE_LABEL.fullmatch(str(label or "").strip()) is not None


def report_text(value: Any, vehicle_id: bool = False) -> str:
    """Text from the source report as TradeAPP prints it, on the page and in the PDF metadata: links and the
    vendors' names removed (the rest of the line kept), and owner identifiers and contact details hidden: South
    African ID numbers, passport-like numbers, phone numbers, e-mail addresses and street addresses. The one
    function for the PDF's text, the callback JSON and the metadata.

    ``vehicle_id``: the value sits in a cell whose own label is a vehicle identifier's (is_vehicle_label), so it is
    an engine, chassis, VIN or registration number and must show (owner, 7 Dec 2026; #498). The two shape guesses
    that an engine number trips (passport-like, any long number) are off for that cell; ID numbers, phones, e-mail
    and street addresses are still hidden there."""
    from pdf_safety import white_label
    s = re.sub(r"\s+", " ", "" if value is None else str(value)).strip()
    s = _EMAIL.sub(HIDDEN, s)
    s = _URL.sub(" ", s)
    s = _PRIVATE_LABEL.sub(lambda m: m.group(1) + m.group(2) + HIDDEN, s)
    for pattern in (_SA_ID, _PHONE, _STREET) if vehicle_id else (_SA_ID, _PHONE, _PASSPORT, _STREET):
        s = pattern.sub(HIDDEN, s)
    if not vehicle_id:
        s = _hide_numbers(s, 7, True)
    s = white_label(_BRAND.sub(" ", s))
    s = re.sub(r"\(\s*\)", " ", s)  # "(by <vendor>)" leaves "()"
    s = re.sub(r"\(\s+", "(", re.sub(r"\s+\)", ")", s))
    s = re.sub(r"\s+([,;.])", r"\1", s)
    return re.sub(r"\s{2,}", " ", s).strip(" -·,;:|")


def has_fact(text: str) -> bool:
    """Is anything left once the branding is gone? A line of only filler words ("Vehicle Report") is not a fact."""
    return any(w not in _FILLER for w in re.findall(r"[a-z0-9]+", text.lower()))


def _flatten(value: Any, notes: set, depth: int = 0) -> str:
    """A nested list or object as one line, key by key: the value under a private key (label_kind) is hidden whole
    at any depth, a person's has its numbers hidden, and anything nested deeper than three levels is hidden. Lists
    and objects are cut at MAX_COLS (the report then says so). The caller still runs the line through report_text."""
    if not isinstance(value, (list, dict)):
        return re.sub(r"\s+", " ", "" if value is None else str(value)).strip()
    if depth >= 3:
        return HIDDEN
    if len(value) > MAX_COLS:
        notes.add(SHORTENED)
    if isinstance(value, list):
        return ", ".join(p for p in (_flatten(v, notes, depth + 1) for v in value[:MAX_COLS]) if p)
    parts = []
    for k, v in list(value.items())[:MAX_COLS]:
        if v in (None, "", [], {}):
            continue
        kind = label_kind(k)
        text = HIDDEN if kind == "private" else _flatten(v, notes, depth + 1)
        parts.append(f"{k}: {_hide_numbers(text, 5, False) if kind == 'person' else text}")
    return "; ".join(parts)


def cell(value: Any, notes: set, vehicle_id: bool = False) -> str:
    """One line or table cell: flattened, cleaned by report_text and cut at MAX_CELL (the report then says so)."""
    nested = isinstance(value, (list, dict))
    s = report_text(_flatten(value, notes) if nested else value, vehicle_id and not nested)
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
    heading-like line straight after a heading (a table's column header) stays in that heading's section. One after a
    label whose value is still to come ("Title Holder:") is that value and joins the label, unless its words are those
    of a section's heading (_HEADING_WORDS). An owner's row comes before any heading (#1488 review): a line with its
    hidden ID cell is never one, nor are the bold lines after it until the row is complete. Lines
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
    person = False  # the section holds a person's details: it keeps names, kinds and dates only
    open_label, last_type = False, None  # the last line is a label without its value; the type its last word is set in
    # What the last lines are about: a finance "field" (label and value), a finance "row", or neither; and whether the
    # field's value has already run on to a line of its own.
    finance, runs = "", False
    row: list[str] = []  # the lines so far of an owner's row that isn't complete yet, from its hidden ID cell on
    for ln in lines:
        raw = re.sub(r"\s+", " ", ln.get("text") or "").strip()
        if not raw or _PAGE_NUMBER.match(raw):
            continue
        text = cell(raw, notes)
        if not has_fact(text):  # the line was only branding
            continue
        if raw.endswith(":") and not text.endswith(":"):
            text += ":"  # `cell` drops it, and it says the label's value is still to come
        chars = [c for c in ln.get("chars", []) if c["text"].strip()]
        styled = bool(chars) and all(_HEAVY_FONT.search(c.get("fontname") or "") or c["size"] > body_size + 1
                                     for c in chars)
        this_type = (chars[-1].get("fontname"), round(chars[-1]["size"])) if chars else None
        after_heading = bool(sections) and not sections[-1]["lines"]
        known = bool(_HEADING_WORDS.fullmatch(text) or _LEGAL.match(text))
        if _HIDDEN_CELL.search(text):
            row = [] if _ANY_LABEL.match(text) else [text]
        elif row and (len(row) == MAX_ROW_LINES or _starts_afresh(text, row=True)
                      or (styled and known and not _ROW_PIECE.fullmatch(text))):
            row = []
        elif row:
            row.append(text)
        if styled and not row and len(text) <= 60 and not re.search(r"[\d:]", text) and not after_heading:
            last = sections[-1]["lines"][-1] if sections else ""
            # A finance value runs on in the type it is set in, or in any type once it has gone past its first line.
            runs_on = finance == "field" and (this_type == last_type or runs)
            if (open_label or runs_on) and not known:
                person = person or is_person_section(text)  # hidden as it would be under a heading of that name
                joined = cell(f"{last} {raw}", notes)
                sections[-1]["lines"][-1] = _hide_numbers(joined, 5, False) if person else joined
                last_type = this_type
                continue
            # `unsure`: straight after finance, words no section is known by may be the rest of the finance house's name.
            unsure = bool(finance) and not known
            sections.append({"heading": text, "lines": [], "legal": bool(_LEGAL.match(text)), "unsure": unsure})
            person, open_label, last_type = is_person_section(text), _finance_label(text), this_type
            # "Title Holder: SAMPLE" set like a heading: its value may run on too.
            value = open_label or (not known and bool(_FINANCE.search(text)))
            finance, runs = "field" if value else finance if unsure else "", False
            continue
        if not sections:
            sections.append({"heading": "Report details", "lines": [], "legal": False})
        if person:
            text = _hide_numbers(text, 5, False)
        sections[-1]["lines"].append(text)
        # Under a finance heading ("Title Holder"), lines set like headings are still its value.
        open_label = text.endswith(":") or _finance_label(text) or (open_label and after_heading and styled)
        last_type = this_type
        whole = _PDF_OWNER_ROW.match(" ".join(row)) if row else None
        if whole:
            row, finance, runs = [], "row" if role_of(whole) == "title_holder" else "", False
        elif _finance_line(text, person):
            finance, runs = "field" if ":" in text or _label_only(text) else "row", False
        elif finance and not _starts_afresh(text):
            runs = True
        elif not (finance and _SUB_LABEL.match(text)):
            finance, runs = "", False
    return [s for s in sections if s["lines"] and not _NOT_DATA.match(s["heading"])], notes


_TITLE_HOLDER = re.compile(r"title[\s_-]*holder", re.I)
# Words that say a heading, label, column or line is about who finances the car.
# ponytail: a list of words; a bank named with none of them, under a label with none, would still print.
_FINANCE = re.compile(r"financ|title[\s_-]*holder|bank\b|\b(?:absa|fnb|mfc)\b|hire\s*purchase|credit\s+(?:agreement|provider)"
                      r"|settlement|instal?ment|encumbr|\blien|\blease[ds]?\b|\blessor|outstanding\s+(?:balance|amount)", re.I)
# A finance label itself, where a name may stand: an owner's own name may hold "finance" ("BLUE FINANCE STAFF CC").
_LABEL = (r"(?:financed\b|financier|financial\s+(?:interest|institution|status|agreement|details)"
          r"|finance\s+(?:by|house|company|institution|interest|agreement|status|details|provider|holder)|bank\s*:)")
_FINANCE_LABEL = re.compile(rf"^\s*{_LABEL}|{_LABEL}\s*(?:name\s*)?:", re.I)
_NAME_COLUMN = re.compile(r"name|surname|initial|owner(?!\s*(?:type|kind|status|role|date))", re.I)
_OWNER_LABEL = re.compile(r"\s*(?:(?:registered|previous|current|first|last)\s+)?owners?\b", re.I)
_NAME_LINE = re.compile(r"\s*(?:(?:registered|previous|current|first|last)\s+)?(?:owners?\b|(?:sur)?name\s*:|initials?\s*:)", re.I)


# What a finance label is made of besides those words: a line of nothing else has its value on the next one.
_LABEL_WORDS = re.compile(r"\b(?:current|previous|registered|name|by|house|company|institution|interest|agreement|status"
                          r"|details?|provider|holder|amount|balance|number|no|type|of|the)\b|[^a-z]+", re.I)
_FINANCE_WORD = re.compile(rf"[a-z]*(?:{_FINANCE.pattern})[a-z]*", re.I)
_ANY_LABEL = re.compile(r"\s*[^:]{1,40}:")
_SUB_LABEL = re.compile(r"\s*(?:name|company|institution|holder|branch|account|reference|agreement|amount|interest|house"
                        r"|provider|by)\b[^:]*:", re.I)
# Any sign of finance in a section, also a "TITLE" and a "HOLDER" broken over two lines.
_FINANCE_CUE = re.compile(rf"{_FINANCE.pattern}|\btitle|holder", re.I)
_HIDDEN_CELL = re.compile(r"\[HIDDEN\]", re.I)
MAX_ROW_LINES = 5  # an owner's row broken at every cell after the name: ID, status, "TITLE", "HOLDER", date
# A piece of an owner's row after the name, also when its words could be a heading's ("CURRENT", "TITLE HOLDER").
_ROW_PIECE = re.compile(r"(?:HIDDEN|CURRENT|PREVIOUS|OWNER|TITLE|HOLDER|[\W\d_])+", re.I)
# A table's column headers: two or more of these words and nothing else.
_TABLE_HEAD = re.compile(r"\s*(?:(?:owner|name|surname|initials?|id|number|no|status|kind|type|role|date|from|to)\b\W*){2,}", re.I)
# A field of the vehicle printed without a colon ("Colour WHITE"), or a line that says nothing was found. Words a company's
# name may well start with ("IMPORT", "SERIES", "BODY") are left out: those fields need their colon.
_VEHICLE_FIELD = re.compile(r"\s*(?:make|model|year|colou?r|vin|chassis|engine|regist(?:er|ration)|licen[cs]e|odometer|mileage"
                            r"|reading|fuel|transmission|tare|police|saps|stolen|theft|microdot|accident|damage|claims?|recalls?"
                            r"|roadworthy|no)\b\W*\w", re.I)
_NOTHING_FOUND = re.compile(r"\s*no\b", re.I)  # "No records found": under a finance heading that is the finance answer


# A real section heading is made of these words only; any other bold line after an open label is the label's value.
# ponytail: a list of words; an unlisted heading straight after an empty label is read as that label's value.
_HEADING_WORDS = re.compile(
    r"(?:(?:ownership|owners?|vehicle|car|registration|registered|history|details?|information|confirmation|verification"
    r"|identification|checks?|reports?|summary|results?|recalls?|service|accidents?|damage|claims?|mileage|odometer|readings?"
    r"|microdot|police|saps|stolen|theft|financial|finance|interests?|title|holders?|requested|by|only|current|previous"
    r"|specifications?|licen[cs]e|roadworthy|warranty|import|export|code|status|natis|contact|persons?|personal|market"
    r"|valuation|and|of|the|for)(?:\W+|$))+", re.I)


def _label_only(text: str) -> bool:
    return text.rstrip().endswith(":") or not _LABEL_WORDS.sub("", _FINANCE_WORD.sub("", text))


def _finance_label(text: str) -> bool:
    """A line or heading that is a finance label and nothing else."""
    return bool(_FINANCE.search(text)) and _label_only(text)


def _drop_finance(items: list, text_of, about) -> list:
    """`items` (the JSON's rows) without the ones about finance (`about`), nor the value of a finance label that stands
    alone ("Title Holder", then the name): the next item, and any "Name:" or "Account:" lines of it. After a label with
    a colon the value may run over several lines, so everything goes up to the next "Label:" or owner, which stay."""
    out, waiting = [], ""  # a finance label's value is still to come: one "line" of it, or a whole "field"
    for item in items:
        text = text_of(item)
        if about(item):
            waiting = "field" if ":" in text else "line" if _label_only(text) else ""
        elif waiting and _SUB_LABEL.match(text):
            pass
        elif waiting and text and not any(r.match(text) for r in (_ANY_LABEL, _NAME_LINE, _OWNER_ROW, _PDF_OWNER_ROW)):
            waiting = "field" if waiting == "field" else ""
        else:
            waiting = ""
            out.append(item)
    return out


def _starts_afresh(text: str, row: bool = False) -> bool:
    """A line that can't be the rest of the one above: a "Label:", an owner's own line or a complete owner row. With an
    owner's `row` open, "OWNER 01/02/2024" and "CURRENT OWNER 01/02/2024" are the rest of it."""
    if row and _ROW_PIECE.fullmatch(text):
        return False
    return any(r.match(text) for r in (_ANY_LABEL, _NAME_LINE, _PDF_OWNER_ROW))


def _whole_rows(lines: list[str]) -> list[str]:
    """Owner rows the PDF broke over up to MAX_ROW_LINES lines, put back together, so each is judged by its own role. A row starts
    at the line holding its hidden ID cell, which comes after the name; one that doesn't add up stays in pieces."""
    out: list[str] = []
    run: list[str] = []
    for line in lines:
        row = _PDF_OWNER_ROW.match(line)
        if run and not (row and row["lead"]) and not _HIDDEN_CELL.search(line) and not _ANY_LABEL.match(line):
            run.append(line)
            if _PDF_OWNER_ROW.match(" ".join(run)):
                out, run = [*out, " ".join(run)], []
            elif len(run) == MAX_ROW_LINES:
                out, run = out + run, []
            continue
        out, run = out + run, []
        if _HIDDEN_CELL.search(line) and not row and not _ANY_LABEL.match(line):
            run = [line]
        else:
            out.append(line)
    return out + run


def _sure_lines(lines: list[str], person: bool, under_finance: bool = False) -> list[str]:
    """The lines of a section that mentions finance which are surely not about it (#1488 review): complete owner rows,
    fields with a label of their own, and column headers. Anything else may be a piece of the finance house's name, in a
    layout not seen yet, so it is left out: a missing detail can be asked for, a printed name can't be taken back.
    `under_finance`: the section's own heading is about finance, maybe only a bold cell of the title holder's row. A label
    there may be the finance house's ("Contact:"), so of the fields only the vehicle's stay."""
    out: list[str] = []
    # The last thing left out: a finance "label" whose value is to come, or anything "else".
    finance = "label" if under_finance else ""
    value = False  # the last line kept is a label whose value is on this one
    for line in _whole_rows(lines):
        row = _PDF_OWNER_ROW.match(line)
        if row and role_of(row) == "owner":
            keep = bool(row["lead"])
        elif _finance_line(line, person):
            # "TITLE_HOLDER 18/09/2024" is the end of a row, not a label whose value is still to come.
            finance, value = "label" if _label_only(line) and not re.search(r"\d/\d", line) else "else", False
            continue
        elif _HIDDEN_CELL.search(line) and not _ANY_LABEL.match(line):
            keep = False  # a row that doesn't add up: its role is not known, so neither is whose name it holds
        elif _TABLE_HEAD.fullmatch(line):
            keep = True
        elif finance and _SUB_LABEL.match(line):
            keep = False
        elif under_finance:
            keep = bool(value or _VEHICLE_FIELD.match(line) and not _NOTHING_FOUND.match(line)
                        and (finance != "label" or _ANY_LABEL.match(line)))
        else:
            keep = bool(value or _ANY_LABEL.match(line) or _NAME_LINE.match(line)
                        or finance != "label" and _VEHICLE_FIELD.match(line))
        if keep:
            out.append(line)
            value, finance = line.endswith(":") and finance != "label", ""
        else:
            # Under a finance heading the name may run on ("MODEL SAMPLE CAPITAL") until the row's date.
            finance, value = "label" if under_finance and not re.search(r"\d/\d", line) else "else", False
    return out


def _alone(row: list) -> str:
    """A row's only filled cell; for a full row, its label as a field of its own."""
    cells = [str(v) for v in row if v not in (None, "")]
    return cells[0] if len(cells) == 1 else f"{cells[0][:40]}: {' '.join(cells[1:])}" if cells else ""


def _finance_line(line: str, person: bool) -> bool:
    """A line of the PDF that is about finance. One naming an owner is judged by its labels only."""
    if _TITLE_HOLDER.search(line):
        return True
    if _OWNER_ROW.match(line) or _PDF_OWNER_ROW.match(line):
        return False
    label, colon, _ = line.partition(":")
    named = _NAME_LINE.match(line) or (person and not (colon and _FINANCE.search(label)))
    return bool((_FINANCE_LABEL if named else _FINANCE).search(line))


def _finance_row(row: list, columns: list, person: bool) -> bool:
    """A table row that is about finance: by its label or any other cell, except an owner's own name."""
    cells = [str(v or "") for v in row]
    if any(_TITLE_HOLDER.search(v) for v in cells):
        return True
    owner = any(_OWNER_LABEL.fullmatch(v.strip()) for v in cells)
    first_is_name = bool(_NAME_COLUMN.search(str(columns[0]))) if columns else person
    for i, v in enumerate(cells):
        name = (bool(_NAME_COLUMN.search(str(columns[i]))) if i < len(columns) else i == 0 and person) \
            or (i > 0 and not first_is_name and _OWNER_LABEL.match(cells[0]))
        if _FINANCE_LABEL.search(v) and not owner if name else _FINANCE.search(v):
            return True
    return False


def _broken_by_headings(sections: list[dict]) -> list[bool]:
    """Per section of the PDF: may its last lines be the start of a title holder's row whose next cell, set in bold, was
    read as the next section's heading? Read from the end, because the row may be cut more than once: a heading is such a
    cell when it is made of a row's words, or holds words no section is known by and what follows it is finance."""
    out, cut = [], False  # cut: the section after this one starts with a cell of the row
    for s in reversed(sections):
        out.append(cut)
        heading, lines = str(s["heading"]), s.get("lines", [])
        cut = not s.get("legal") and bool(_ROW_PIECE.fullmatch(heading) or not _HEADING_WORDS.fullmatch(heading) and (
            cut or any(_FINANCE_CUE.search(t) for t in (heading, *lines))))
    return out[::-1]


def without_finance(sections: list[dict]) -> list[dict]:
    """The report's sections for a dealer who hasn't bought finance history (#1479): no heading, column, row or line
    about finance or a title holder, whatever the section is called (#1488 review). A section read from the PDF
    (`lines`) keeps only the lines recognised as something else (_sure_lines) when it mentions finance, or holds owners or
    a cut row (_broken_by_headings) in a PDF that does, or has an owner's row that doesn't add up; one from the JSON
    (`columns`, `rows`) has its cells to go by. The supplier's legal limitations stay."""
    out = []
    mentioned = any(_FINANCE_CUE.search(t) for s in sections if not s.get("legal") for t in (str(s["heading"]), *s.get("lines", [])))
    for s, cut in zip(sections, _broken_by_headings(sections)):
        if s.get("legal"):
            out.append({**s, "lines": [ln for ln in s["lines"] if not _TITLE_HOLDER.search(ln)]})
            continue
        lines, known = s.get("lines", []), bool(_HEADING_WORDS.fullmatch(str(s["heading"])))
        s, person = dict(s), is_person_section(s["heading"])
        if _FINANCE.search(str(s["heading"])):
            # It may be a bold cell of the title holder's row ("CURRENT TITLE_HOLDER", "SAMPLE BANK"), with other owners
            # and the car's fields under it: those stay, nothing else does.
            sure = _sure_lines(lines, person, under_finance=True)
            if sure:
                out.append({**s, "heading": "Further details", "lines": sure})
            continue
        hidden = [ln for ln in _whole_rows(lines) if _HIDDEN_CELL.search(ln) and not _ANY_LABEL.match(ln)]
        if s.get("unsure") or any(_FINANCE_CUE.search(ln) for ln in lines) or (lines and mentioned and (person or hidden or cut)) \
                or not all(_PDF_OWNER_ROW.match(ln) for ln in hidden):
            s["lines"] = _sure_lines(lines, person)
            if not known:  # it may be a piece of the name too
                s["heading"] = "Further details"
        if "rows" in s:
            # A finance column goes, then each row is judged by what is left of it.
            gone = {i for i, c in enumerate(s["columns"]) if _FINANCE.search(str(c))}
            s["columns"] = [c for i, c in enumerate(s["columns"]) if i not in gone]
            rows = [[v for i, v in enumerate(r) if i not in gone] for r in s["rows"]]
            s["rows"] = _drop_finance([r for r in rows if any(r)], _alone, lambda r: _finance_row(r, s["columns"], person))
        out.append(s)
    return out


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
        # A private column (owner ID, contact details) is hidden; in a person's section every column but a name, kind
        # or date one is hidden too, and so is any column without a header (fail closed, #404 review).
        # The header is read with label_kind, the same rule as a row's label and a key (#492 re-review): "Owner
        # residence" is private and "Owner Name" a person's, in any section.
        kinds = [label_kind(c) for c in raw_cols]
        private = [k == "private" or (person and not _PERSON_COLUMN.search(str(c))) for c, k in zip(raw_cols, kinds)]
        person_col = [k == "person" for k in kinds]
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
            # A row labelled "Engine Number" in its first cell, or a column headed "Engine": the other cells hold
            # the vehicle's own number, which shows (#498). Never in a person's section.
            row_label = not person and len(vals) > 1 and is_vehicle_label(vals[0])
            vehicle = [not person and (row_label and i > 0 or i < len(raw_cols) and is_vehicle_label(raw_cols[i]))
                       for i in range(len(vals))]
            # A label/value row ("Owner passport" | "XZ123456", "Residential address" | "Flat A, Oak Estate"): the
            # row's first cell says what the others hold, as a column header would (#492 re-review). Not in a
            # person's section: there the first cell is a name, and the columns already allow only names and dates.
            row_kind = label_kind(vals[0]) if not person and len(vals) > 1 and isinstance(vals[0], str) else ""
            # Private wins over a person's name, and a person's name over the engine-number exception.
            vals = [HIDDEN if v not in (None, "") and ((private[i] if i < len(private) else person)
                                                       or (row_kind == "private" and i > 0))
                    else _hide_numbers(cell(v, notes), 5, False)
                    if person or (row_kind == "person" and i > 0) or (i < len(person_col) and person_col[i])
                    else cell(v, notes, vehicle[i])
                    for i, v in enumerate(vals)]
            if any(vals):
                data.append(vals)
        out.append({"heading": heading, "columns": [cell(c, notes) for c in raw_cols], "rows": data})
    return out


def _pdf_extract_ownership_summary(pdf_bytes: bytes) -> dict[str, Any]:
    """The owner summary from the PDF's confirmed rows (read_pdf_owners; #473 review: one bounded read)."""
    owners = read_pdf_owners(pdf_bytes)
    if not owners["rows"]:
        return {"count": None, "last_change": None, "timeline": []}
    return _summary_from_rows(owners["rows"], owners["outcome"] == "complete")


