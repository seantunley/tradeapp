"""Scheduled scans of the audit trail and the system log (#293): anything bad is found and shown, not left in a table.

Every SCAN_EVERY_S a pass runs each rule below over a recent window and raises a finding for what it sees. A finding
is a row in `audit_findings`: what, how serious, the evidence, and `open` until an admin acknowledges it with a
note. Serious findings (critical, high) are e-mailed to the admins once, as one digest per pass, through the notice
outbox (which retries and reports its own failures).

The owner chose three kinds (4 December 2026): security, system failures and data handling. Money and pricing
scans were not chosen.

Nothing here fails silently:
  * a rule that throws is logged and raises its own finding ("a scan rule failed"), and the other rules still run;
  * a finding that can't be stored undoes its rule's step, is logged as an ERROR and counted, and the rule runs again
    over the same events on the next pass;
  * the scan is a tracked job (core/job_loop.py): if it stops, the operations cockpit shows it overdue.

One pass at a time, and a pass is one transaction. A database lock lets one pass run across all servers; a second
(another server, or "Scan now") is skipped and says so. Findings, the e-mails queued for them, and how far each rule
has read commit together or not at all: there is no moment where a finding exists and its e-mail was never queued.

Each rule keeps its own place in each stream of events it reads (`cursors` in the state row), moved on only when
the rule ran and its findings were stored. The audit trail and the system log record, on every row, the transaction
that inserted it (docstore.COMMIT_ORDERED), and a place is a position in the order those transactions finished. A
pass reads only rows from transactions that had finished when it began (below the oldest one still running). So a
row is never passed over because its transaction committed late: a slow transaction, a database that was down, or
an audit event written later by the retry queue with its original time, is read by the first pass after it lands.
Every new row is stamped with its transaction by a trigger, whatever the writer sends; while the stamp is missing
(the column or trigger removed or disabled), the rules that read these tables fail and stay where they are, and rows
written meanwhile are read by row number once it is back.
Each row is read once, so nothing is counted twice. After downtime a rule reads on from where it stopped; if there
is more than one pass can read, it stops at the last row it read and continues next pass, and the pass reports that
rule as behind.

Rules that count over a window of time (failed sign-ins within 15 minutes, the same error within an hour, downloads
within a day) are driven by the same reading, not by the clock. Every event a pass reads is checked in every window
that contains it, against the events around it in time, whenever they were committed (`_windows_with`). So a burst
is found however late its events commit, and whether or not scans were running when it happened: the window is
checked when its last event to commit is read. The events around are read per key (an address, an account, an error
signature) and per stretch of time, page by page, with nothing capped; stretches a pass has no time for are saved
(log_scan_pending) and read first by the next pass, which comes soon, and coverage is incomplete until they are.
All of this is in the pass result and the findings summary, so incomplete coverage is shown.

The outbox's given-up notices are not read by position: each is marked as reported, in the same savepoint as its
finding.

Counters kept in a server's memory (lost audit events, refusals before the audit layer) are compared with the
previous reading in the same server's memory, never with a stored one: a stored reading would be another server's,
or from before a restart, and would hide new failures until the count passed the old total.

One finding per thing per window: each has a `key` (rule, subject, time bucket). Seeing it again inside the bucket
updates the same row (last seen, count); a later bucket raises a new one, so acknowledging today's finding never
hides tomorrow's.

Thresholds are starting values, at the top of this file, to tune against real traffic."""
from __future__ import annotations

import collections
from core.util import SAST  # every time shown is SAST (#671)
import hashlib
import html
import logging
import os
import re
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional
from zoneinfo import ZoneInfo

import docstore
import governance
from core.helpdesk_access import HELPDESK_ROLES
from core.tenancy import REGIONAL_ROLE

logger = logging.getLogger("audit.scans")
FINDINGS, KNOWN_ERRORS, STATE = "audit_findings", "log_scan_known_errors", "log_scan_state"
PENDING = "log_scan_pending"  # windows a pass could not reach, read first by the next one (_windows_with)
WINDOW_BUDGET, PAGE = 20000, 2000  # rows the window checks read in one pass; rows per page
SCAN_EVERY_S = 300
SEVERITIES = ("critical", "high", "medium", "low")
EMAILED = ("critical", "high")
CATEGORIES = {"security": "Security", "system": "System failures", "data": "Data handling"}

# --- thresholds (starting values) ---
FAILED_SIGNIN_ACCOUNTS_PER_ADDRESS = 5   # distinct accounts failing from one address in 15 minutes
FAILED_SIGNIN_ADDRESSES_PER_ACCOUNT = 4  # distinct addresses failing on one account in an hour
SAME_ERROR_AN_HOUR = 20
NOTICE_SAMPLE = 20  # ids kept on a day's undelivered-notices finding; its total counts them all
ERROR_RISE_FACTOR, ERROR_RISE_MIN = 3.0, 10  # last hour against the hourly average of the 7 days before
CLIENT_ERRORS_AN_HOUR = 20
REFUSALS_A_PASS = 50
DOWNLOADS_A_DAY, DOWNLOAD_RISE_FACTOR = 30, 3.0
WORK_HOURS = os.environ.get("AUDIT_WORK_HOURS", "6-20")  # local hours admins normally work, start-end
TIMEZONE = os.environ.get("AUDIT_TIMEZONE", "Africa/Johannesburg")
READ_LIMIT, WINDOW_LIMIT = 5000, 20000  # rows one rule reads from its place in one pass; rows a fixed-window count reads
# Rules that look at a fixed window, and how wide it is: after a gap they are run once per missed window.
NOTICE_PAGE, NOTICE_PASS_LIMIT, DIGEST_MAX = 200, 2000, 50  # findings read per page and per pass; findings per e-mail
FROM_PLACE = object()  # `p.since`: read on from this rule's place
VERIFY_STALE_S = 49 * 3600  # the trail is verified daily: twice that with no result is a finding
BOOT = uuid.uuid4().hex[:8]  # this server process, named on findings that come from its own counters
_STARTED = time.monotonic()
_BASELINE: dict = {}  # this process's previous counter readings (see the module docstring)
_SAID: set = set()
OWNED = ("submissions", "stock_items", "suppliers", "submission_drafts", "saved_searches")  # records a dealership owns
# Admins and everyone who works in the cockpit or helpdesk rather than for one dealership: whose sign-ins and changes
# these rules and the "Admin actions" report watch.
STAFF_ROLES = ("admin", *sorted(HELPDESK_ROLES), REGIONAL_ROLE)
PRIVILEGE_EVENTS = {
    "security.admin_created": ("high", "An admin or staff account was created"),
    "security.helpdesk_created": ("medium", "A helpdesk account was created"),
    "security.helpdesk_changed": ("low", "A helpdesk account's access changed"),
    "security.operator_granted": ("medium", "Security operator rights were granted"),
    "security.operator_removed": ("medium", "Security operator rights were removed"),
    "auth.mfa_reset": ("high", "A user's second sign-in factor was reset by an admin"),
    "user.permissions_changed": ("low", "A user's permissions changed"),
    "admin.dealer_password_reset": ("medium", "An admin reset a dealer's password"),
    "partner.client_created": ("medium", "A partner API client was created"),
    "partner.key_rotated": ("low", "A partner API key was replaced"),
}
COUNTS = {"store_failures": 0, "rule_failures": 0, "passes_skipped": 0, "notice_failures": 0, "last_pass_at": None,
          "raised_last_pass": 0, "coverage": None, "unsettled": 0}


def _iso(dt: datetime) -> str:
    return dt.isoformat()


def _bucket(now: datetime, hours: int = 24) -> str:
    """The time bucket a finding's key carries: the day by default, the hour for hours=1."""
    return now.strftime("%Y-%m-%d") if hours >= 24 else now.strftime("%Y-%m-%dT%H")


def signature(scope: str, message: str) -> str:
    """What makes two log lines "the same error": the scope and the message with numbers, ids and VINs taken out."""
    text = re.sub(r"[0-9a-f]{8}-[0-9a-f-]{27}|\b[0-9a-f]{12,}\b|(?-i:\b[A-HJ-NPR-Z0-9]{17}\b)", "#", message or "", flags=re.I)
    text = re.sub(r"\d+", "#", text)
    return f"{scope}: {text.splitlines()[0][:160] if text else ''}"


def _finding(rule: str, category: str, severity: str, key: str, title: str, detail: str, *, technical: str = "",
             **evidence) -> dict:
    """`title` and `detail` are for a person: who did what to whom, and when, in a sentence (#1149). `technical` keeps
    the event names, ids, paths and code locations on one line under it, so nothing a developer needs is lost."""
    return {"rule": rule, "category": category, "severity": severity, "key": f"{rule}:{key}", "title": title[:200],
            "detail": detail[:1000], "technical": technical[:1000], "evidence": governance.sanitize(evidence)}


# ----------------------------------------------------------------------------- names, in words (#1149)

WORDING = 2  # stored findings worded before this are reworded once from their evidence (reword_stored)


def _local(iso) -> str:
    """15 Dec 2026, 18:52 (SAST), or '' when the time can't be read."""
    try:
        return datetime.fromisoformat(str(iso)).astimezone(SAST).strftime("%d %b %Y, %H:%M").lstrip("0")
    except (TypeError, ValueError):
        return ""


def _person_name(u: Optional[dict]) -> str:
    """How a user is named, as the audit trail names its actors (governance.set_actor): first and last name, else
    their e-mail, else their account name."""
    if not u:
        return ""
    info = u.get("dealer_info") or {}
    return f"{info.get('first_name') or ''} {info.get('last_name') or ''}".strip() or u.get("name") or u.get("email") or ""


def _tech(*parts) -> str:
    """The technical line: the parts that are there, joined."""
    return " · ".join(str(p) for p in parts if p not in (None, "", [], {}))


class Names:
    """People and dealerships by id, read once per scan pass (one small projected read each, then cached). Only the
    background scan reads them, never the cockpit's list: the words are stored on the finding."""

    def __init__(self, db):
        self.db, self._people, self._dealerships = db, {}, {}

    async def person(self, user_id) -> dict:
        if not user_id:
            return {}
        if user_id not in self._people:
            self._people[user_id] = await self.db.users.find_one(
                {"id": user_id}, {"_id": 0, "email": 1, "name": 1, "role": 1, "dealership_id": 1, "dealer_info": 1}) or {}
        return self._people[user_id]

    async def dealership(self, dealership_id) -> str:
        if not dealership_id:
            return ""
        if dealership_id not in self._dealerships:
            d = await self.db.dealerships.find_one({"id": dealership_id}, {"_id": 0, "name": 1}) or {}
            self._dealerships[dealership_id] = d.get("name") or ""
        return self._dealerships[dealership_id]

    async def who(self, user_id, *, name: str = "", email: str = "", role: str = "") -> tuple[str, str]:
        """(short, full) for a person: 'Jaco Smith', and 'Jaco Smith (jaco@x.co.za, dealer at Northcliff Motors)'.
        Names given (from the audit entry, as they were then) win over the stored account (as it is now)."""
        u = await self.person(user_id) if user_id and not (name and email) else {}
        short = name or _person_name(u) or email or u.get("email") or (f"user {user_id}" if user_id else "")
        email = email or u.get("email") or ""
        role = role or u.get("role") or ""
        place = await self.dealership(u.get("dealership_id")) if u.get("dealership_id") else ""
        bits = [b for b in (email if email != short else "", f"{role} at {place}" if role and place else role or place) if b]
        return short, (f"{short} ({', '.join(bits)})" if bits else short)


def _actor_of(e: dict) -> dict:
    return {"name": e.get("actor_name") or "", "email": e.get("actor_email") or "", "role": e.get("actor_role") or ""}


class Pass:
    """One scan pass: the database, the moment, each rule's places, and what the pass could not fully read."""

    def __init__(self, db, now: datetime, cursors: Optional[dict]):
        self.db, self.now = db, now
        self.horizon = 0  # the oldest transaction still running when the pass began (scan() sets it): read below it
        self.first_run = cursors is None  # nothing stored yet: the first pass learns what is already there
        self.cursors: dict[str, dict] = {k: dict(v) for k, v in (cursors or {}).items() if isinstance(v, dict)}
        self.rule = ""
        self.places: dict[str, dict] = {}  # the current rule's new places, kept only if the rule succeeds
        self.behind = False  # the current rule hit its read limit on some stream
        self.capped: set[str] = set()  # rules whose fixed-window count hit its limit: their numbers are lower bounds
        self.pending_windows = 0  # windows this pass could not reach and saved for the next one
        self.readings: dict = {}  # this process's counter readings, kept as the baseline once the pass commits
        self.names = Names(db)  # people and dealerships named in this pass's findings, read once each

    def begin(self, rule: str) -> None:
        self.rule, self.places, self.behind = rule, {}, False

    @property
    def since(self):
        """Read on from this rule's place (pass it as `since` to audit(), logs() or rows())."""
        return FROM_PLACE

    def _start(self) -> dict:
        """Where a stream with no place of its own starts: where the rule last got to, or, the first time, the events
        of the last interval."""
        mine = self.cursors.get(self.rule) or {}
        if isinstance((mine.get("*") or {}).get("pos"), list):
            return {"pos": list(mine["*"]["pos"])}
        return {"pos": [0, -1], "since": _iso(self.now - timedelta(seconds=SCAN_EVERY_S))}

    def keep_places(self) -> None:
        """The rule ran and its findings are stored: its places move."""
        mine = self.cursors.setdefault(self.rule, {})
        mine.update(self.places)
        mine["*"] = {"pos": [self.horizon, -1]}

    def keep_start(self) -> None:
        """The rule failed: its places stay. If it had none yet, the start of the window it just failed on is kept,
        so the next pass reads from there and not from one interval before itself."""
        self.cursors.setdefault(self.rule, {}).setdefault("*", self._start())

    async def rows(self, collection: str, flt: dict, since, limit: Optional[int] = None, time_field: str = "at") -> list[dict]:
        """Rows from the rule's place (since=p.since), or rows from a fixed time to now.

        From a place, rows come in the order their transactions finished (docstore.Collection.committed_after), only
        from transactions that had finished when the pass began: a row whose transaction is still open, however old
        its time, is not passed over but read by the pass after it commits. Each stream (collection, filter) keeps
        its own position, so each row is read once. The first time, only the last interval's rows are read. Hitting
        the limit means there is more: the position moves only to the last row read and the rule is reported as
        behind. From a fixed time, hitting the limit means the count is incomplete: the rule is reported as capped."""
        if since is not FROM_PLACE:
            limit = limit or WINDOW_LIMIT
            found = await self.db[collection].find({**flt, time_field: {"$gte": _iso(since), "$lte": _iso(self.now)}},
                                                   {"_id": 0}).sort(time_field, 1).to_list(limit)
            if len(found) >= limit:
                self.capped.add(self.rule)
            return found
        limit = limit or READ_LIMIT
        stream = f"{collection}:{hashlib.sha256(repr(sorted(flt.items(), key=str)).encode()).hexdigest()[:12]}"
        place = self.places.get(stream) or (self.cursors.get(self.rule) or {}).get(stream) or self._start()
        if not isinstance(place.get("pos"), list):  # a place stored by an older version (a time): start from its time
            place = {"pos": [0, -1], "since": place.get("at") or self._start().get("since")}
        # unstamped rows: from the start of the first read's window, then after the last one taken
        unstamped = place.get("unstamped", -1 if place.get("since") else None)
        rows, seq_high = await self.db[collection].committed_after(
            flt, tuple(place["pos"]), self.horizon, limit, since=place.get("since"), time_field=time_field, unstamped_after=unstamped)
        stamped = [pos for pos, _ in rows if pos[0] > 0]
        if len(rows) >= limit:
            # Unstamped rows come first. Stopping among them keeps the stamped position; stopping among stamped ones
            # means every unstamped row up to seq_high was taken.
            self.places[stream] = {"pos": list(stamped[-1]) if stamped else list(place["pos"]),
                                   "unstamped": seq_high if stamped else rows[-1][0][1],
                                   **({"since": place["since"]} if place.get("since") else {})}
            self.behind = True
        else:  # caught up: everything before the horizon is read
            self.places[stream] = {"pos": [self.horizon, -1], "unstamped": seq_high}
        return [doc for _, doc in rows if doc is not None]

    async def audit(self, flt: dict, since, limit: Optional[int] = None) -> list[dict]:
        return await self.rows(governance.AUDIT_COLLECTION, flt, since, limit)

    async def logs(self, flt: dict, since, limit: Optional[int] = None) -> list[dict]:
        return await self.rows(governance.SYSTEM_LOG_COLLECTION, flt, since, limit)


# ----------------------------------------------------------------------------- security

def _when(e: dict) -> Optional[datetime]:
    try:
        t = datetime.fromisoformat(str(e.get("at")))
        return t if t.tzinfo else t.replace(tzinfo=timezone.utc)
    except (ValueError, TypeError):
        logger.warning("Log scans: entry %s has a time that can't be read (%r)", e.get("id"), e.get("at"))
        return None


async def _windows_with(p: Pass, fresh: list[dict], collection: str, flt: dict, window: timedelta, key, value=None, *,
                        check: str, narrow=lambda e: {}) -> list[tuple[str, datetime, list[dict]]]:
    """Every window of length `window` that contains a newly read event, checked against all the events around it.

    `fresh` are the events this pass read from its place (in commit order: some may be months older than others). For
    each, the windows that contain it are the ones ending at an event between its time and its time + `window`; the
    largest set for a key always ends at one of that key's events, so checking those ends is exact.

    The events around them are read per key and per stretch of time: for each key (an address, an account, an error
    signature), the stretches around its new events are merged and each is read on its own, page by page, with
    nothing capped. `narrow(e)` narrows the query to e's key (it may be wider; every row's key is checked again).
    So a very old arrival and a recent burst are two short reads, and other keys' events are never read for them.

    A pass reads at most WINDOW_BUDGET rows here. Stretches it doesn't reach are saved (PENDING, by `check`) and read
    first by the next pass, which comes back for them soon (come_back_in): nothing is dropped, and the pass reports
    them as pending, so coverage is not shown as complete until they are done. `value(e)` says what to count distinct
    (an account, an address); without it each event counts. Returns, per key and per hour the window ends in, the
    window with the most: (key, end, events), for the caller's threshold."""
    stretches: dict = {}  # key -> {"narrow": ..., "spans": [(lo, hi, reach_from, reach_to)]}
    for e in fresh:
        t, k = _when(e), key(e)
        if t is None or k is None:
            continue
        reach_to = min(t + window, p.now)
        stretches.setdefault(k, {"narrow": narrow(e), "spans": []})["spans"].append((t - window, reach_to, t, reach_to))
    queue = []  # (lo, hi, key, narrow, reach, pending id)
    for row in await p.db[PENDING].find({"check": check}, {"_id": 0}).sort("created_at", 1).to_list(None):
        queue.append((_parse(row["lo"]), _parse(row["hi"]), row["key"], row.get("narrow") or {},
                      [(_parse(a), _parse(b)) for a, b in row["reach"]], row["id"]))
    fresh_work = []
    for k, d in stretches.items():
        cur = None
        for lo, hi, ra, rb in sorted(d["spans"], key=lambda x: x[0]):
            if cur and lo <= cur[1]:
                cur[1], cur[2] = max(cur[1], hi), cur[2] + [(ra, rb)]
            else:
                if cur:
                    fresh_work.append((cur[0], cur[1], k, d["narrow"], cur[2], None))
                cur = [lo, hi, [(ra, rb)]]
        if cur:
            fresh_work.append((cur[0], cur[1], k, d["narrow"], cur[2], None))
    queue += sorted(fresh_work, key=lambda x: x[0])
    best: dict = {}
    spent, done, left = 0, [], []
    for i, item in enumerate(queue):
        if spent >= WINDOW_BUDGET and i > 0:  # at least one stretch a pass, so the work always moves on
            left = queue[i:]
            break
        lo, hi, k, extra, reach, pid = item
        spent += await _slide(p, collection, {**flt, **extra}, lo, hi, window, key, k, value, reach, best)
        if pid:
            done.append(pid)
    if done:
        await p.db[PENDING].delete_many({"id": {"$in": done}})
    new_rows = [{"_id": (pid := uuid.uuid4().hex), "id": pid, "check": check, "key": k, "narrow": extra, "lo": _iso(lo), "hi": _iso(hi),
                 "reach": [[_iso(a), _iso(b)] for a, b in reach], "created_at": _iso(p.now), "rule": p.rule}
                for lo, hi, k, extra, reach, old in left if old is None]
    if new_rows:
        await p.db[PENDING].insert_many(new_rows)
    if left:
        p.pending_windows += len(left)
    return [(k, end, es) for (k, _), (_, end, es) in best.items()]


def _parse(value: str) -> datetime:
    t = datetime.fromisoformat(value)
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


async def _slide(p: Pass, collection: str, flt: dict, lo: datetime, hi: datetime, window: timedelta, key, k, value, reach,
                 best: dict) -> int:
    """Read one key's events from lo to hi, page by page in time order, sliding the window along them; keep the
    biggest window per hour that ends where it contains a new event. Returns the rows read."""
    read, after = 0, None
    held: collections.deque = collections.deque()
    counts: dict = {}
    span = {"at": {"$gte": _iso(lo), "$lte": _iso(hi)}}
    while True:
        q = {**flt, **span} if after is None else \
            {"$and": [flt, span, {"$or": [{"at": {"$gt": after[0]}}, {"at": after[0], "id": {"$gt": after[1]}}]}]}
        page = await p.db[collection].find(q, {"_id": 0}).sort([("at", 1), ("id", 1)]).to_list(PAGE)
        read += len(page)
        for e in page:
            t = _when(e)
            if t is None or key(e) != k:
                continue
            v = value(e) if value else e.get("id")
            held.append((t, v, e))
            counts[v] = counts.get(v, 0) + 1
            while held[0][0] < t - window:
                _, old, _ = held.popleft()
                counts[old] -= 1
                if not counts[old]:
                    del counts[old]
            if any(a <= t <= b for a, b in reach):
                slot = (k, _bucket(t, 1))
                if slot not in best or len(counts) > best[slot][0]:
                    best[slot] = (len(counts), t, [x for _, _, x in held])
        if len(page) < PAGE:
            return read
        after = (page[-1].get("at"), page[-1].get("id"))


def _late_note(p: Pass, end: datetime, window: timedelta) -> str:
    """Said on a finding whose window ended well before this pass: its events were recorded late, or scans were not
    running at the time."""
    if end >= p.now - window:
        return ""
    return (f" The window ended at {end.astimezone(SAST):%Y-%m-%d %H:%M} SAST: its events reached the trail late, or scans "
            "were not running then.")


async def failed_signins(p: Pass) -> list[dict]:
    out, flt = [], {"event": "auth.login_failed"}
    fresh = await p.audit(flt, p.since)
    quarter, hour = timedelta(minutes=15), timedelta(hours=1)
    for ip, end, es in await _windows_with(p, fresh, governance.AUDIT_COLLECTION, flt, quarter, check="signin_spray",
                                           narrow=lambda e: {"ip": e["ip"]} if e.get("ip") else {},
                                           key=lambda e: e.get("ip") or "unknown",
                                           value=lambda e: (e.get("details") or {}).get("email") or e.get("entity_id")):
        accounts = {(e.get("details") or {}).get("email") or e.get("entity_id") for e in es}
        if len(accounts) >= FAILED_SIGNIN_ACCOUNTS_PER_ADDRESS:
            out.append(_finding("signin_spray", "security", "high", f"{ip}:{_bucket(end, 1)}",
                                f"Failed sign-ins on {len(accounts)} accounts from one address",
                                f"{len(accounts)} different accounts failed to sign in from {ip} in 15 minutes: "
                                "someone may be trying one password on many accounts." + _late_note(p, end, quarter),
                                ip=ip, accounts=len(accounts), window_end=_iso(end)))
    for user_id, end, es in await _windows_with(p, fresh, governance.AUDIT_COLLECTION, flt, hour, check="signin_many_addresses",
                                                narrow=lambda e: {"entity_id": e["entity_id"]} if e.get("entity_id") else {},
                                                key=lambda e: e.get("entity_id"), value=lambda e: e.get("ip") or "unknown"):
        ips = {e.get("ip") or "unknown" for e in es}
        if len(ips) >= FAILED_SIGNIN_ADDRESSES_PER_ACCOUNT:
            email = next(((e.get("details") or {}).get("email") for e in es if (e.get("details") or {}).get("email")), "")
            who, who_full = await p.names.who(user_id, email=email)
            out.append(_finding("signin_many_addresses", "security", "medium", f"{user_id}:{_bucket(end, 1)}",
                                f"Failed sign-ins on {who or 'one account'}'s account from {len(ips)} addresses",
                                f"Someone failed to sign in as {who_full or 'this account'} from {len(ips)} different addresses in "
                                f"the hour to {end.astimezone(SAST):%H:%M} SAST: the password may be known or being guessed."
                                + _late_note(p, end, hour),
                                technical=_tech(f"user {user_id}", "addresses " + ", ".join(sorted(ips)[:10])),
                                user_id=user_id, addresses=len(ips), window_end=_iso(end)))
    return out


async def staff_signin_from_a_new_address(p: Pass) -> list[dict]:
    out = []
    for e in await p.audit({"event": "auth.login", "actor_role": {"$in": list(STAFF_ROLES)}}, p.since):
        user_id, ip = e.get("actor_id") or e.get("entity_id"), e.get("ip")
        if not user_id or not ip:
            continue
        audit = p.db[governance.AUDIT_COLLECTION]
        earlier = {"event": "auth.login", "entity_id": user_id, "at": {"$gte": _iso(p.now - timedelta(days=90)), "$lt": e["at"]}}
        if not await audit.find_one(earlier, {"_id": 0, "id": 1}):
            continue  # their first sign-in on record: nothing to compare with
        if await audit.find_one({**earlier, "ip": ip}, {"_id": 0, "id": 1}):
            continue
        # keyed by the day too: acknowledging this never hides the same address turning up again once it has aged out
        _, who_full = await _actor_words(p.names, e)
        out.append(_finding("staff_new_address", "security", "medium", f"{user_id}:{ip}:{str(e.get('at'))[:10]}",
                            f"{e.get('actor_name') or 'Someone on the staff'} signed in from an address not seen before",
                            f"{who_full} signed in on {_local(e.get('at'))} SAST from {ip}, an address this account has not "
                            "used in the last 90 days. If it wasn't them, end their sessions and reset their password.",
                            technical=_tech(f"user {user_id}", f"ip {ip}", e.get("user_agent"), f"audit entry {e.get('id')}"),
                            user_id=user_id, ip=ip, entry_id=e.get("id"), at=e.get("at")))
    return out


async def _actor_words(names: Names, e: dict) -> tuple[str, str]:
    """(short, full) for whoever made an audit entry, as the entry recorded them."""
    if e.get("actor_type") == "system":
        name = e.get("actor_name") or "a background task"
        return "TradeApp", f"TradeApp itself ({name})"
    a = _actor_of(e)
    short, full = await names.who(e.get("actor_id"), **a)
    return (short or "Someone"), (full or "Someone whose account was not recorded")


# The audit entry fields describe_privilege reads: rewording an old finding reads only these (trimmed in Postgres)
PRIVILEGE_FIELDS = {"_id": 0, **{k: 1 for k in ("id", "event", "details", "summary", "collection", "entity_id", "dealership_id",
                                                 "actor_type", "actor_id", "actor_name", "actor_email", "actor_role", "at",
                                                 "request_id")}}


async def describe_privilege(names: Names, e: dict) -> tuple[str, str, str]:
    """Title, detail and technical line for a change to access or credentials: who did it, to whom, at which
    dealership, and when, e.g. "TradeAPP Admin reset Jaco Smith's password at Northcliff Motors"."""
    event, details = e.get("event"), e.get("details") or {}
    actor, actor_full = await _actor_words(names, e)
    target, target_full, place = "", "", ""
    if e.get("collection") == "users" and e.get("entity_id"):
        target, target_full = await names.who(e["entity_id"])
        place = await names.dealership(e.get("dealership_id") or (await names.person(e["entity_id"])).get("dealership_id"))
    elif e.get("dealership_id"):
        place = await names.dealership(e["dealership_id"])
    them, them_full = target or "a user", target_full or "a user"
    at_place = f" at {place}" if place else ""
    when = _local(e.get("at"))
    on = f" on {when} SAST" if when else ""
    summary = (e.get("summary") or "").rstrip(".")
    if event == "admin.dealer_password_reset":
        how = ("TradeApp made up the new password and showed it once to the admin." if details.get("generated")
               else "The admin typed in the new password." if details.get("generated") is False else "")
        title = f"{actor} reset {them}'s password{at_place}"
        detail = (f"{actor_full} reset the password of {them_full}{on}. {target or 'They'} was signed out on every device "
                  f"and needs the new password to sign in again. {how}")
    elif event == "security.admin_created":
        title = f"{actor} created an admin or staff account" + (f" for {target}" if target else "")
        detail = (f"{actor_full} created an admin or staff account" + (f" for {target_full}" if target else "") +
                  f"{on}. These accounts can see and change every dealership's data, so check it was expected.")
    elif event == "security.helpdesk_created":
        title = f"{actor} created a helpdesk account" + (f" for {target}" if target else "")
        detail = (f"{actor_full} created a helpdesk account" + (f" for {target_full}" if target else "") +
                  f"{on}. These accounts read and answer support tickets, so check it was expected.")
    elif event == "security.helpdesk_changed":
        title = f"{actor} changed {them}'s helpdesk access"
        detail = f"{actor_full} changed the helpdesk access of {them_full}{on} and ended their sessions. It is now {_desk(details)}."
        if details.get("previous_role"):
            before = {"role": details["previous_role"], "active": details.get("previous_active")}
            detail += f" Before: {_desk(before)}."
        if "email" in (details.get("fields") or ()):
            detail += " The email they sign in with was changed too."
    elif event == "security.operator_granted":
        title = f"{actor} gave {them} security operator rights"
        detail = f"{actor_full} gave {them_full} security operator rights{on}. Operators can run the security console."
    elif event == "security.operator_removed":
        title = f"{actor} removed {them}'s security operator rights"
        detail = f"{actor_full} removed the security operator rights of {them_full}{on}. They can no longer run the security console."
    elif event == "auth.mfa_reset":
        title = f"{actor} reset {them}'s second sign-in step{at_place}"
        detail = (f"{actor_full} reset the second sign-in step (authenticator or passkey) of {them_full}{on}. "
                  f"{target or 'They'} was signed out everywhere and sets up a new one at the next sign-in.")
    elif event == "user.permissions_changed":
        title = f"{actor} changed {them}'s permissions{at_place}"
        detail = f"{actor_full} changed the permissions of {them_full}{on}." + (f" What changed: {summary}." if summary else "")
    elif event == "partner.client_created":
        title = f"{actor} created a partner API client"
        detail = f"{actor_full} created a partner API client{on}." + (f" {summary}." if summary else "")
    elif event == "partner.key_rotated":
        title = f"{actor} replaced a partner API key"
        detail = f"{actor_full} replaced a partner API key{on}; the old key stopped working at once."
    else:
        title = PRIVILEGE_EVENTS.get(event, ("", event or "An access change"))[1]
        detail = f"{summary or title}. By {actor_full}{on}."
    technical = _tech(event, e.get("collection") and e.get("entity_id") and f"{e['collection']}/{e['entity_id']}",
                      e.get("dealership_id") and f"dealership {e['dealership_id']}", e.get("actor_id") and f"by user {e['actor_id']}",
                      summary and f"recorded as \"{summary}\"", e.get("request_id") and f"request {e['request_id']}",
                      f"audit entry {e.get('id')}")
    return title, " ".join(detail.split()), technical


def _desk(access: dict) -> str:
    """'helpdesk manager, switched off'"""
    return str(access.get("role") or "helpdesk").replace("_", " ") + (", switched off" if access.get("active") is False else ", active")


async def privilege_changes(p: Pass) -> list[dict]:
    out = []
    for e in await p.audit({"event": {"$in": list(PRIVILEGE_EVENTS)}}, p.since):
        severity, _ = PRIVILEGE_EVENTS[e["event"]]
        title, detail, technical = await describe_privilege(p.names, e)
        out.append(_finding("privilege_change", "security", severity, e["id"], title, detail, technical=technical,
                            event=e["event"], summary=e.get("summary"), entry_id=e["id"], collection=e.get("collection"), entity_id=e.get("entity_id"),
                            dealership_id=e.get("dealership_id"), actor_id=e.get("actor_id"), at=e.get("at")))
    return out


DEFAULT_HOURS, DEFAULT_TIMEZONE = (6, 20), "Africa/Johannesburg"


def work_hours() -> tuple[int, int, ZoneInfo, list[str]]:
    """The working hours and time zone the settings give, and what is wrong with them. A setting that can't be read
    falls back to the default and is reported (a finding), not ignored: with a bad value the rule would otherwise
    treat every hour as working hours and never raise anything."""
    problems = []
    try:
        start, end = (int(x) for x in WORK_HOURS.split("-"))
        if not 0 <= start < end <= 24:
            raise ValueError("start must be before end, both within 0-24")
    except ValueError:
        start, end = DEFAULT_HOURS
        problems.append(f"AUDIT_WORK_HOURS is {WORK_HOURS!r}; it must look like 6-20 (start hour, end hour). Using 6-20.")
    try:
        zone = ZoneInfo(TIMEZONE)
    except Exception:  # silent-ok: an unknown zone name is reported as a finding by the rule that calls this
        zone = ZoneInfo(DEFAULT_TIMEZONE)
        problems.append(f"AUDIT_TIMEZONE is {TIMEZONE!r}, which is not a known time zone. Using {DEFAULT_TIMEZONE}.")
    return start, end, zone, problems


async def admin_actions_outside_hours(p: Pass) -> list[dict]:
    start, end, zone, problems = work_hours()
    out = [_finding("scan_setting_invalid", "system", "medium", f"work_hours:{_bucket(p.now)}",
                    "A log scan setting can't be read", " ".join(problems), settings=problems)] if problems else []
    by_admin: dict[tuple, list] = {}
    flt = {"event": "api.request", "actor_role": {"$in": list(STAFF_ROLES)}, "method": {"$in": ["POST", "PUT", "PATCH", "DELETE"]}}
    for e in await p.audit(flt, p.since):
        try:
            local = datetime.fromisoformat(e.get("at") or "").astimezone(zone)
        except ValueError:
            logger.warning("Log scans: audit entry %s has a time that can't be read (%r)", e.get("id"), e.get("at"))
            continue
        if (not start <= local.hour < end and (e.get("details") or {}).get("status", 500) < 400
                and not str(e.get("path") or "").startswith(NOT_CHANGES)):
            # by the account and the day only: a name changed mid-day is the same admin's same finding
            by_admin.setdefault((e.get("actor_id"), local.strftime("%Y-%m-%d")), []).append(e)
    for (actor_id, day), es in by_admin.items():
        es = sorted(es, key=lambda x: x.get("at") or "")
        # One finding per admin per day, seen again on later passes: the day's changes are carried on from the
        # finding already stored (read here, in the scan's own transaction and under its lock), so its title,
        # detail and evidence always describe the whole day, not only the latest pass. Older findings (before
        # #1149) kept no actions and start afresh.
        key = f"{actor_id}:{day}"
        stored = await p.db[FINDINGS].find_one({"key": f"admin_outside_hours:{key}"}, {"_id": 0, "evidence": 1}) or {}
        earlier = stored.get("evidence") or {}
        kept = list(earlier.get("actions") or [])
        total = (int(earlier.get("changes") or 0) if "actions" in earlier else 0)
        seen = {a.get("id") for a in kept}
        fresh = [x for x in es if x.get("id") not in seen]
        total += len(fresh)
        actions = sorted(kept + [{"id": x.get("id"), "at": x.get("at"), "method": x.get("method"), "path": x.get("path"),
                                  "summary": x.get("summary")} for x in fresh], key=lambda a: a.get("at") or "")[:ACTIONS_KEPT]
        # the day's true first and last times, kept apart from the bounded sample of actions
        times = [t for t in (earlier.get("first_at") if "actions" in earlier else None,
                             earlier.get("last_at"), *(x.get("at") for x in fresh)) if t]
        first_at, last_at = min(times), max(times)
        # named as they were on their latest entry in this pass
        title, detail, technical = await describe_outside_hours(p, es[-1], actions, total, first_at, last_at, start, end, zone)
        out.append(_finding("admin_outside_hours", "security", "low", key, title, detail, technical=technical,
                            actor_id=actor_id, changes=total, first_at=first_at, last_at=last_at, actions=actions,
                            methods=sorted({a["method"] for a in actions if a.get("method")}),
                            work_start=start, work_end=end, work_zone=zone.key,
                            paths=sorted({a["path"] for a in actions if a.get("path")})[:10]))
    return out


ACTIONS_KEPT = 50  # changes kept on one admin's out-of-hours finding for a day; `changes` counts them all


# Requests that keep a session going or sign someone in or out: not changes to anything, so not counted (#1149)
NOT_CHANGES = ("/api/auth/access", "/api/auth/renew", "/api/auth/logout", "/api/auth/login", "/api/auth/mfa/verify", "/api/auth/step-up",
               "/api/auth/passkey/options", "/api/auth/passkey/verify", "/api/auth/download-grant", "/api/auth/regional-sign-out")
_ID_IN_PATH = re.compile(r"/(?=[^/]*\d)[0-9a-zA-Z_-]{8,}(?=/|$)")


def _request_words(method, path) -> str:
    """POST /api/admin/dealers/<id>/reset-password -> 'admin › dealers › reset password (POST)': the page's words in
    order, ids left out. Worked out from the path alone, so naming a request costs no read."""
    words = [s.replace("-", " ").replace("_", " ") for s in _ID_IN_PATH.sub("", str(path or "")).split("/") if s and s != "api"]
    return f"{' › '.join(words) or str(path)} ({method})"


def _span(first_at, last_at) -> str:
    """'between 21:00 and 21:50 SAST on 2 Dec 2026'; both dates when the two fall on different SAST days; 'at ...'
    when they are the same moment."""
    a, b = _local(first_at), _local(last_at)
    if not a or not b or a == b:
        return f"at {a or b} SAST"
    if a[:-7] == b[:-7]:
        return f"between {a[-5:]} and {b[-5:]} SAST on {a[:-7]}"
    return f"between {a} and {b} SAST"


async def describe_outside_hours(p: Pass, entry: dict, actions: list[dict], n: int, first_at: str, last_at: str,
                                 start: int, end: int, zone: ZoneInfo) -> tuple[str, str, str]:
    """Who, when, and what they did that day, each request named by its path in words. `entry` is one of their
    audit entries (who they are); `actions` a bounded sample of the day's changes in time order; `n` how many there
    were in all, from `first_at` to `last_at` (kept apart from the sample, so they stay exact)."""
    actor, actor_full = await _actor_words(p.names, entry)
    shown = 10
    done = [f"{_local(a.get('at'))[-5:]} {_request_words(a.get('method'), a.get('path'))}" for a in actions[:shown]]
    title = f"{actor} made {n} change{'s' if n != 1 else ''} outside working hours"
    detail = (f"{actor_full} made {n} change{'s' if n != 1 else ''} {_span(first_at, last_at)}, outside "
              f"working hours ({start}:00 to {end}:00 ({zone.key})). What they did: {'; '.join(done)}"
              + (f"; and {n - len(done)} more" if n > len(done) else "") + ".")
    technical = _tech(entry.get("actor_id") and f"user {entry['actor_id']}",
                      "requests: " + ", ".join(f"{a.get('summary')}" for a in actions[:5]) + (" …" if n > 5 else ""))
    return title, detail, technical


STANDING_AGAIN = timedelta(days=1)


async def standing(p: Pass, rule: str, kind: str, wrong: list[str]) -> list[tuple[str, list[str]]]:
    """[(key, problems)] to raise for what stays wrong until someone changes a setting: one finding for the problems
    that turned up together, kept while they last, acknowledged or not. A problem no such finding covers gets a new one,
    so it is told. A finding none of whose problems is reported any more is closed here, with a note and an audit
    entry; a problem back within a day reopens its finding without telling everyone again, a later one is new."""
    coll, out = p.db[FINDINGS], []
    left = list(governance.sanitize({"wrong": wrong})["wrong"])  # as a stored finding holds them
    stored = await coll.find({"rule": rule, "$or": [{"key": f"{rule}:{kind}"}, {"evidence.standing": kind}]},
                             {"_id": 0, "id": 1, "key": 1, "title": 1, "status": 1, "evidence": 1, "cleared_at": 1,
                              "closed_by_scan": 1}).sort("first_seen", 1).to_list(None)
    for f in stored:
        cleared, ev = f.get("cleared_at"), f.get("evidence") or {}
        if cleared and cleared < _iso(p.now - STANDING_AGAIN):
            continue
        covers = ev.get("gaps") or ev.get("problems") or []
        still, left = [x for x in left if x in covers], [x for x in left if x not in covers]
        if still:
            if cleared:
                again = {"status": "open", "acknowledged_at": None, "acknowledged_by": None, "note": None, "closed_by_scan": False}
                await coll.update_one({"id": f["id"]}, {"$set": {"cleared_at": None, **(again if f.get("closed_by_scan") else {})}})
            out.append((f["key"].removeprefix(f"{rule}:"), still))
        elif not cleared:
            closed = {"status": "acknowledged", "acknowledged_at": _iso(p.now), "closed_by_scan": True,
                      "acknowledged_by": {"id": None, "email": "the log scan"}, "note": "Closed by the log scan: this is no longer reported."}
            await coll.update_one({"id": f["id"], "status": f["status"]},
                                  {"$set": {"cleared_at": _iso(p.now), **(closed if f["status"] == "open" else {})}})
            await governance.record("finding.cleared", f"No longer reported: {f['title']}", entity_type=FINDINGS, entity_id=f["id"],
                                    details={"rule": rule, "problems": covers}, db=p.db)
    if left:
        out.append((f"{kind}:{hashlib.sha256('|'.join(sorted(left)).encode()).hexdigest()[:12]}:{_iso(p.now)[:16]}", left))
    return out


async def trail_integrity(p: Pass) -> list[dict]:
    from core import audit_integrity
    out, day = [], _bucket(p.now)
    state, health = audit_integrity.state(), governance.health()
    just_started = time.monotonic() - _STARTED <= 900  # the first verification is still to come
    if state["guard"] != "installed":
        out.append(_finding("trail_unguarded", "security", "high", day, "The audit trail is not append-only at the database",
                            f"The trigger that refuses changes to audit entries is {state['guard']}.", guard=state["guard"]))
    if state.get("in_production"):
        # not one a day: it stays open until someone acknowledges it or the gaps are closed. A server that has just
        # started and not yet compared the trail with its outside copy isn't a gap.
        gaps = [g for g in state.get("production_gaps") or [] if not (just_started and g.endswith(audit_integrity.FIRST_COMPARISON))]
        for key, some in await standing(p, "trail_not_production_ready", "standing", gaps):
            out.append(_finding("trail_not_production_ready", "security", "high", key,
                                "The audit trail is not yet protected as production needs", "; ".join(some) + ".",
                                gaps=some, standing="standing"))
    if str(state.get("sealing") or "").startswith("stopped"):
        out.append(_finding("trail_sealing_stopped", "security", "critical", day, "Sealing of the audit trail has stopped",
                            f"Sealing {state['sealing']}. New entries are not being sealed.", sealing=state["sealing"]))
    verify = state.get("last_verify")
    status = (verify or {}).get("status") or ("ok" if (verify or {}).get("ok") else "failed")
    # A missing seal key alone is one standing finding, not one per check (#934); anything else raises its own.
    unsigned = [x for x in (verify or {}).get("problems") or [] if x == audit_integrity.UNSIGNED]
    for key, some in await standing(p, "trail_unverified", "unsigned", unsigned) if verify else ():
        out.append(_finding("trail_unverified", "security", "high", key, "The audit trail could not be fully verified",
                            "; ".join(some) + ". Nothing wrong was found, but not everything could be checked.",
                            problems=some, standing="unsigned"))
    if verify and status == "failed":
        problems = verify.get("problems") or [
            f"{verify.get('altered_count')} altered, {verify.get('missing_count')} missing, {verify.get('chain_breaks')} chain break(s)"]
        out.append(_finding("trail_tampered", "security", "critical", verify["at"][:13], "Audit trail verification failed",
                            "; ".join(problems) + f". {verify.get('checked')} seals were checked.",
                            problems=problems, altered=(verify.get("altered") or [])[:20], missing=(verify.get("missing") or [])[:20],
                            chain_breaks=verify.get("chain_breaks"), forged=(verify.get("forged") or [])[:20]))
    elif verify and status == "incomplete" and verify.get("problems") != [audit_integrity.UNSIGNED]:
        out.append(_finding("trail_unverified", "security", "high", verify["at"][:13], "The audit trail could not be fully verified",
                            "; ".join(verify.get("problems") or []) + ". Nothing wrong was found, but not everything could be checked.",
                            problems=verify.get("problems"), unsealed_overdue=verify.get("unsealed_overdue")))
    # a verification that never ran, or stopped running, is not a pass
    age = None
    if verify:
        try:
            age = (p.now - datetime.fromisoformat(verify["at"])).total_seconds()
        except (ValueError, TypeError, KeyError):
            age = None
    if (verify is None and not just_started) or (age is not None and age > VERIFY_STALE_S):
        out.append(_finding("trail_verify_stale", "security", "high", day, "The audit trail has not been verified recently",
                            ("No verification has run since this server started." if verify is None else
                             f"The last verification was {int(age // 3600)} hours ago; it should run daily."),
                            last_verified=(verify or {}).get("at"), server=BOOT))
    # entries waiting too long for a seal, between verifications
    overdue = await audit_integrity.overdue(p.db, p.now)
    if overdue:
        out.append(_finding("trail_unsealed", "security", "high", _bucket(p.now, 1), f"{overdue} audit entr{'y is' if overdue == 1 else 'ies are'} overdue for a seal",
                            f"Entries more than {audit_integrity.OVERDUE_S // 60} minutes old have no seal, so a change to them would "
                            "not be found. Sealing may have stopped or fallen behind.", overdue=overdue))
    # this server's own counters, against this server's previous reading (never a stored one: see the module docstring)
    before = _BASELINE.get("health") or {}
    for field, title in (("events_lost", "Audit events were lost"), ("degraded_entries", "Audit entries could not be built in full"),
                         ("event_write_failures", "Audit events failed to write and were retried"),
                         ("system_log_write_failures", "System log lines could not be stored"),
                         ("system_log_lines_lost", "System log lines were lost"),
                         ("early_log_records_dropped", "Log lines from start-up were dropped")):
        grew = (health.get(field) or 0) - (before.get(field) or 0)
        if grew > 0:
            lost = field in ("events_lost", "degraded_entries", "system_log_write_failures", "system_log_lines_lost")
            out.append(_finding(f"trail_{field}", "system" if "log" in field else "security", "high" if lost else "medium",
                                f"{BOOT}:{_bucket(p.now, 1)}", title,
                                f"{grew} since this server's last scan ({health.get(field)} since it started). "
                                f"{health.get('events_waiting')} event(s) are waiting to be written.", count=grew, server=BOOT))
    p.readings["health"] = {k: v for k, v in health.items() if isinstance(v, int) and not isinstance(v, bool)}
    return out


# ----------------------------------------------------------------------------- system failures

AREAS = {"notifications": "Notifications", "auth": "Sign-in", "mfa": "Sign-in", "billing": "Billing", "client": "The app",
         "audit": "The audit trail", "governance": "The audit trail", "jobs": "Background jobs", "worker": "Background jobs",
         "pdf": "Reports and PDFs", "pdf_valuation": "Reports and PDFs", "storage": "File storage", "cover": "Covers",
         "submissions": "Cars", "partner": "Partner API", "uvicorn": "The web server", "startup": "Start-up",
         "governance.request": "The API", "governance.unhandled": "The API", "readiness": "The server's health check"}


def _area(scope: str) -> str:
    """notifications.dispatch -> 'Notifications'; an unknown scope reads as its own words."""
    head = (scope or "").split(".")[0]
    return AREAS.get(scope) or AREAS.get(head) or (head.replace("_", " ").capitalize() if head else "An unnamed part of the server")


def _said(row: dict) -> str:
    """An error's first line in its own words, without the scope repeated in front of it."""
    scope, message = row.get("scope") or "", str(row.get("message") or "").strip()
    line = message.splitlines()[0] if message else "(no message)"
    if scope and any(line.lower().startswith(part.lower() + ":") for part in scope.split(".")):
        line = line.split(":", 1)[1].strip()  # "notifications: postmark suspended" in scope notifications: said once
    return line


def describe_repeated(es: list[dict], sig: str) -> tuple[str, str]:
    """Detail and technical line for one error repeated in a window: an error that may well be known, so it is
    never called new. The span is the window's own first and last events."""
    es = sorted(es, key=lambda e: e.get("at") or "")
    first, last = es[0], es[-1]
    area, n = _area(first.get("scope") or ""), len(es)
    detail = f"{area} logged the same error {n} times {_span(first.get('at'), last.get('at'))}. It said: \"{_said(last)[:300]}\"."
    technical = _tech(first.get("scope") and f"scope {first['scope']}", last.get("where") and f"at {last['where']}",
                      last.get("id") and f"latest log {last['id']}", last.get("request_id") and f"request {last['request_id']}",
                      f"signature \"{sig}\"")
    return detail, technical


def describe_error(row: dict, count: int, sig: str) -> tuple[str, str, str]:
    """Title, detail and technical line for an error in the system log: which part of TradeAPP, what it said in its own
    words (the first line, not the signature with its numbers taken out), when, and how often."""
    scope, line = row.get("scope") or "", _said(row)
    area = _area(scope)
    when = _local(row.get("at"))
    short = line if len(line) <= 90 else line[:90].rsplit(" ", 1)[0].rstrip(";,:") + "…"
    title = f"New error in {area.lower() if area.startswith('The ') else area}: {short}"
    detail = (f"{area} logged an error it has not logged before" + (f", first at {when} SAST" if when else "") +
              f". It said: \"{line[:300]}\". Seen {count} time{'s' if count != 1 else ''} so far.")
    technical = _tech(scope and f"scope {scope}", row.get("where") and f"at {row['where']}", row.get("level"),
                      row.get("request_id") and f"request {row['request_id']}", row.get("id") and f"log {row['id']}",
                      f"signature \"{sig}\"")
    return title, detail, technical

async def errors(p: Pass) -> list[dict]:
    out = []
    known = p.db[KNOWN_ERRORS]
    recent = await p.logs({"level": {"$in": ["ERROR", "CRITICAL"]}}, p.now - timedelta(days=7) if p.first_run else p.since)
    seen: dict[str, dict] = {}
    for e in recent:
        sig = signature(e.get("scope") or "", e.get("message") or "")
        row = seen.setdefault(sig, {"count": 0, "first": e, "scope": e.get("scope")})
        row["count"] += 1
    for sig, row in seen.items():
        key = hashlib.sha256(sig.encode()).hexdigest()[:32]
        was = await known.find_one({"id": key}, {"_id": 0, "id": 1})
        if not was:
            try:
                async with docstore.transaction(p.db):  # a savepoint: a duplicate must not undo the rest of the pass
                    await known.insert_one({"_id": key, "id": key, "signature": sig, "first_seen": _iso(p.now),
                                            "last_seen": _iso(p.now), "count": row["count"]})
            except Exception as e:  # silent-ok: only a duplicate is absorbed (another pass stored it); anything else is raised
                if type(e).__name__ != "DuplicateKeyError":
                    raise
                was = True  # stored a moment ago by another pass: it is known, not new
        if was:
            await known.update_one({"id": key}, {"$set": {"last_seen": _iso(p.now)}, "$inc": {"count": row["count"]}})
            continue
        if p.first_run:
            continue  # the first pass learns what is already normal instead of raising all of it
        first = row["first"]
        title, detail, technical = describe_error(first, row["count"], sig)
        out.append(_finding("new_error", "system", "medium", key, title, detail, technical=technical,
                            log_id=first.get("id"), scope=row["scope"], request_id=first.get("request_id"), count=row["count"],
                            signature=sig))
    hour, errors_flt = timedelta(hours=1), {"level": {"$in": ["ERROR", "CRITICAL"]}}
    for sig, end, es in await _windows_with(p, recent, governance.SYSTEM_LOG_COLLECTION, errors_flt, hour, check="repeated_error",
                                            narrow=lambda e: {"scope": e["scope"]} if e.get("scope") else {},
                                            key=lambda e: signature(e.get("scope") or "", e.get("message") or "")):
        if len(es) >= SAME_ERROR_AN_HOUR:
            detail, technical = describe_repeated(es, sig)
            out.append(_finding("repeated_error", "system", "high", f"{hashlib.sha256(sig.encode()).hexdigest()[:16]}:{_bucket(end, 1)}",
                                f"The same error {len(es)} times in an hour", detail + _late_note(p, end, hour),
                                technical=technical, count=len(es), window_end=_iso(end), signature=sig))
    for _, end, es in await _windows_with(p, recent, governance.SYSTEM_LOG_COLLECTION, errors_flt, hour, check="error_rise",
                                          key=lambda e: "all"):
        if len(es) < ERROR_RISE_MIN:
            continue
        week = await p.db[governance.SYSTEM_LOG_COLLECTION].count_documents(
            {**errors_flt, "at": {"$gte": _iso(end - timedelta(days=7, hours=1)), "$lt": _iso(end - hour)}})
        average = week / (7 * 24)
        if len(es) > ERROR_RISE_FACTOR * max(average, 1.0):
            out.append(_finding("error_rise", "system", "high", _bucket(end, 1), f"Errors are up: {len(es)} in an hour",
                                f"{len(es)} errors in the hour to {end.astimezone(SAST):%H:%M} SAST against an hourly average of "
                                f"{average:.1f} over the 7 days before." + _late_note(p, end, hour),
                                last_hour=len(es), hourly_average=round(average, 1), window_end=_iso(end)))
    client_flt = {"scope": {"$in": ["client.web", "client.ios", "client.android"]}}
    client = await p.logs(client_flt, p.since)
    for _, end, es in await _windows_with(p, client, governance.SYSTEM_LOG_COLLECTION, client_flt, hour, check="app_errors",
                                          key=lambda e: "all"):
        if len(es) >= CLIENT_ERRORS_AN_HOUR:
            out.append(_finding("app_errors", "system", "medium", _bucket(end, 1), f"The app reported {len(es)} errors in an hour",
                                "Phones or browsers are reporting crashes or failed requests. Filter the System log by scope "
                                "client." + _late_note(p, end, hour), count=len(es), window_end=_iso(end)))
    return out


async def background_jobs(p: Pass) -> list[dict]:
    from routes.operations import job_health
    out = []
    for job in job_health():
        if job.get("health") == "failed":
            out.append(_finding("job_failed", "system", "high", f"{job['id']}:{_bucket(p.now)}",
                                f"Background job {job['id'].replace('_', ' ')} is not running properly",
                                f"Status {job.get('status')}; {job.get('health_error') or job.get('last_error') or 'no detail'}. "
                                f"Last success: {job.get('last_success') or 'never since this server started'}.",
                                job=job["id"], error=job.get("health_error"), last_success=job.get("last_success")))
    return out


async def undelivered_notices(p: Pass) -> list[dict]:
    """Notices the outbox gave up on. The outbox marks a notice dead once and never revives it, so each is reported
    once by marking it seen, in the rule's own savepoint: if the finding can't be stored, the marks roll back too.
    No time or position is involved, so a notice that died in a transaction that committed late is still found.
    One finding a day per channel and reason (#934): while a sender isn't set up, every notice fails the same way. Its
    evidence holds the day's number of notices and the last few of their ids, carried on from the finding already stored
    (read here, in the scan's own transaction and under its lock); the finding's own `count` is the number of scans."""
    from core import notify_outbox
    coll = p.db[notify_outbox.COLL]
    dead = await coll.find({"status": "dead", "dead_seen": {"$ne": True}}, {"_id": 0}).sort("dead_at", 1).to_list(READ_LIMIT)
    if not dead:
        return []
    if len(dead) >= READ_LIMIT:
        p.behind = True
    await coll.update_many({"id": {"$in": [d["id"] for d in dead]}}, {"$set": {"dead_seen": True}})
    causes: dict[str, list] = {}
    for d in dead:
        causes.setdefault(signature(str(d.get("channel")), str(d.get("last_error"))), []).append(d)
    out = []
    for cause, ds in causes.items():
        key = f"{_bucket(p.now)}:{hashlib.sha256(cause.encode()).hexdigest()[:16]}"
        stored = await p.db[FINDINGS].find_one({"key": f"notices_given_up:{key}"}, {"_id": 0, "evidence": 1}) or {}
        earlier = stored.get("evidence") or {}
        total = int(earlier.get("count") or 0) + len(ds)
        out.append(_finding("notices_given_up", "system", "medium", key,
                            f"Notices could not be delivered ({ds[0].get('channel')})",
                            f"TradeApp gave up on {total} notice(s) today after its retries: {str(ds[0].get('last_error'))[:200]}. "
                            "More that fail the same way today are added here.",
                            count=total, keys=[*(earlier.get("keys") or []), *(d["id"] for d in ds)][-NOTICE_SAMPLE:]))
    return out


async def refusals_before_the_audit_layer(p: Pass) -> list[dict]:
    from core import edge_refusals
    # this server's own counters, against this server's previous reading (see the module docstring)
    out, before, now = [], _BASELINE.get("refusals") or {}, edge_refusals.snapshot()
    for check, c in now.items():
        grew = c["count"] - (before.get(check) or 0)
        if grew >= REFUSALS_A_PASS:
            gate = check == "origin_gate"
            out.append(_finding("refusals", "security" if gate else "system", "high" if gate else "medium",
                                f"{check}:{BOOT}:{_bucket(p.now, 1)}",
                                f"{grew} requests refused by the {check.replace('_', ' ')}",
                                "If the Cloudflare Worker is live, its secret may not match the server's: every visitor is then refused."
                                if gate else f"{grew} requests were refused with HTTP {c['status']} since this server's last scan.",
                                count=grew, server=BOOT))
    p.readings["refusals"] = {k: v["count"] for k, v in now.items()}
    return out


# ----------------------------------------------------------------------------- data handling

async def bulk_and_destructive_changes(p: Pass) -> list[dict]:
    out = []
    for e in await p.audit({"op": {"$in": ["bulk_delete", "bulk_update", "drop"]}}, p.since):
        person = e.get("actor_type") == "user"
        if e["op"] == "drop":
            out.append(_finding("collection_dropped", "data", "critical", e["id"], f"Collection {e['collection']} was dropped",
                                f"{e.get('count')} documents removed at once by {e.get('actor_name')}.", entry_id=e["id"],
                                collection=e["collection"], count=e.get("count"), actor=e.get("actor_name")))
        elif e["collection"] in governance.BULK_VALUES_EXEMPT:
            continue  # the vehicle catalogue is replaced wholesale on every upload
        elif e["op"] == "bulk_delete":
            out.append(_finding("bulk_delete", "data", "high" if person else "medium", e["id"],
                                f"{e.get('count')} {e['collection']} records deleted at once",
                                f"By {e.get('actor_name')} ({e.get('actor_type')}). Each record's values are kept on the trail under this bulk id.",
                                entry_id=e["id"], collection=e["collection"], count=e.get("count"), actor=e.get("actor_name")))
        elif person:
            out.append(_finding("bulk_update", "data", "medium", e["id"], f"{e.get('count')} {e['collection']} records changed at once",
                                f"By {e.get('actor_name')}. Fields: {', '.join(e.get('changed_fields') or []) or 'unknown'}.",
                                entry_id=e["id"], collection=e["collection"], count=e.get("count"), actor=e.get("actor_name")))
    for e in await p.audit({"event": "trash.purged", "actor_type": "user"}, p.since):
        out.append(_finding("trash_purged", "data", "medium", e["id"], "A record was permanently deleted from the trash",
                            f"{e.get('summary')}. By {e.get('actor_name')}.", entry_id=e["id"], actor=e.get("actor_name")))
    for e in await p.audit({"event": "audit.maintenance"}, p.since):
        out.append(_finding("trail_maintenance", "data", "low", e["id"], "The audit trail was changed through maintenance",
                            f"{e.get('summary')}. By {e.get('actor_name')}.", entry_id=e["id"], actor=e.get("actor_name")))
    scripts: dict[str, int] = {}
    for e in await p.audit({"actor_type": "system", "actor_name": {"$regex": "^script:"}}, p.since):
        scripts[e["actor_name"]] = scripts.get(e["actor_name"], 0) + 1
    for name, n in scripts.items():
        out.append(_finding("script_ran", "data", "low", f"{name}:{_bucket(p.now)}", "A maintenance script changed data",
                            f"{name} wrote {n} audit entr(ies) since the last scan.", script=name, entries=n))
    return out


async def unusual_downloads(p: Pass) -> list[dict]:
    out, day = [], timedelta(hours=24)
    flt = {"event": "api.request", "method": "GET", "actor_type": "user"}
    fresh = [e for e in await p.audit(flt, p.since) if (e.get("details") or {}).get("status", 500) < 400]
    for actor_id, end, es in await _windows_with(p, fresh, governance.AUDIT_COLLECTION, flt, day, check="downloads",
                                                 narrow=lambda e: {"actor_id": e["actor_id"]} if e.get("actor_id") else {},
                                                 key=lambda e: e.get("actor_id") if (e.get("details") or {}).get("status", 500) < 400 else None):
        es = [e for e in es if (e.get("details") or {}).get("status", 500) < 400]
        if len(es) < DOWNLOADS_A_DAY:
            continue
        earlier = await p.db[governance.AUDIT_COLLECTION].count_documents(
            {**flt, "actor_id": actor_id, "at": {"$gte": _iso(end - timedelta(days=15)), "$lt": _iso(end - day)}})
        usual = earlier / 14
        if len(es) > DOWNLOAD_RISE_FACTOR * max(usual, 1.0):
            out.append(_finding("downloads", "data", "medium", f"{actor_id}:{_bucket(end)}",
                                f"{es[0].get('actor_name') or 'A user'} downloaded {len(es)} documents in 24 hours",
                                f"Their usual is about {usual:.0f} a day. Reports, exports and PDFs are counted." + _late_note(p, end, day),
                                actor_id=actor_id, count=len(es), usual=round(usual, 1), window_end=_iso(end)))
    return out


async def changes_outside_the_owners_dealership(p: Pass) -> list[dict]:
    out, groups = [], None
    flt = {"collection": {"$in": list(OWNED)}, "op": {"$in": ["update", "delete"]}, "actor_role": "dealer"}
    for e in await p.audit(flt, p.since):
        owner, actor = e.get("dealership_id"), e.get("actor_dealership_id")
        if not owner or not actor or owner == actor:
            continue
        if groups is None:
            groups = [set(g.get("dealership_ids") or []) for g in await p.db.dealer_groups.find({}, {"_id": 0, "dealership_ids": 1}).to_list(None)]
        if any(owner in g and actor in g for g in groups):
            continue  # a group manager working in another dealership of their group
        theirs, ours = await p.names.dealership(actor) or f"dealership {actor}", await p.names.dealership(owner) or f"dealership {owner}"
        who, who_full = await _actor_words(p.names, e)
        what = {"submissions": "car", "stock_items": "stock item", "suppliers": "supplier", "submission_drafts": "draft car",
                "saved_searches": "saved search"}.get(e["collection"], f"{e['collection']} record")
        out.append(_finding("cross_dealership_change", "data", "high", e["id"],
                            f"{who} of {theirs} {'deleted' if e.get('op') == 'delete' else 'changed'} a {what} of {ours}",
                            f"{who_full} {'deleted' if e.get('op') == 'delete' else 'changed'} a {what} belonging to {ours} on "
                            f"{_local(e.get('at'))} SAST. Dealers should only change their own dealership's records. "
                            f"Fields: {', '.join(e.get('changed_fields') or []) or 'whole record'}.",
                            technical=_tech(f"{e['collection']}/{e.get('entity_id')}", f"actor dealership {actor}",
                                            f"owner dealership {owner}", f"audit entry {e['id']}"),
                            entry_id=e["id"], collection=e["collection"], entity_id=e.get("entity_id"), actor_id=e.get("actor_id")))
    return out


RULES = (failed_signins, staff_signin_from_a_new_address, privilege_changes, admin_actions_outside_hours, trail_integrity,
         errors, background_jobs, undelivered_notices, refusals_before_the_audit_layer,
         bulk_and_destructive_changes, unusual_downloads, changes_outside_the_owners_dealership)


# ----------------------------------------------------------------------------- findings

async def raise_finding(db, finding: dict, now: datetime) -> bool:
    """Store a finding, or update the one with the same key. True when it is new."""
    coll = db[FINDINGS]
    existing = await coll.find_one({"key": finding["key"]}, {"_id": 0, "id": 1, "count": 1})
    if not existing:
        fid = hashlib.sha256(finding["key"].encode()).hexdigest()[:24]
        try:
            async with docstore.transaction(db):  # a savepoint: a duplicate must not undo the rest of the pass
                await coll.insert_one({"_id": fid, "id": fid, **finding, "wording": WORDING, "status": "open",
                                       "first_seen": _iso(now), "last_seen": _iso(now),
                                       "count": 1, "acknowledged_at": None, "acknowledged_by": None, "note": None,
                                       "emailed": False, "notices": [], "notices_open": False, "notice_complete": False,
                                       "notice_state": "none"})
                await governance.record("finding.raised", f"{finding['severity'].upper()}: {finding['title']}", entity_type=FINDINGS,
                                        entity_id=fid, details={"rule": finding["rule"], "category": finding["category"]}, db=db)
            return True
        except Exception as e:  # silent-ok: only a duplicate is absorbed (another pass stored it); anything else is raised
            if type(e).__name__ != "DuplicateKeyError":
                raise
            existing = {"id": fid}  # stored a moment ago by another pass
    await coll.update_one({"id": existing["id"]}, {"$set": {"last_seen": _iso(now), "detail": finding["detail"],
                                                             "title": finding["title"], "technical": finding.get("technical") or "",
                                                             "evidence": finding["evidence"]}, "$inc": {"count": 1}})
    return False


REWORD_A_PASS = 200  # stored findings reworded per pass, so a large backlog never makes one pass slow


async def reword_stored(p: Pass) -> int:
    """Findings stored before #1149 said "An admin reset a dealer's password. By TradeAPP Admin." Reword them once
    from what they kept (the audit entry or log line they point at), so the list reads the same throughout. Each is
    marked with WORDING whether or not it could be reworded, so it is read once. Status, notes and counts stay."""
    coll = p.db[FINDINGS]
    old = await coll.find({"wording": {"$exists": False}},
                          {"_id": 0, "id": 1, "rule": 1, "evidence": 1, "detail": 1, "title": 1, "first_seen": 1}).to_list(REWORD_A_PASS)
    for f in old:
        ev, words = f.get("evidence") or {}, None
        if f.get("rule") == "privilege_change" and ev.get("entry_id"):
            # by id, which the trail indexes (uniq_id): one row each
            e = await p.db[governance.AUDIT_COLLECTION].find_one({"id": ev["entry_id"]}, PRIVILEGE_FIELDS)
            if e:
                words = await describe_privilege(p.names, e)
        elif f.get("rule") == "new_error":
            # from what the finding kept ("<signature> (N time(s) so far). At <where>."), with no read of the log
            m = re.match(r"^(.*) \((\d+) time\(s\) so far\)\. At (.*)\.$", f.get("detail") or "", re.S)
            if m:
                scope = ev.get("scope") or ""
                message = m.group(1)[len(scope) + 2:] if m.group(1).startswith(f"{scope}: ") else m.group(1)
                words = describe_error({"scope": scope, "message": message, "where": m.group(3), "at": f.get("first_seen"),
                                        "id": ev.get("log_id"), "request_id": ev.get("request_id")}, int(m.group(2)), m.group(1))
        elif f.get("rule") == "admin_outside_hours" and ev.get("actor_id"):
            # from what the finding kept (the paths), with no read of the trail
            paths = [x for x in ev.get("paths") or [] if x and not str(x).startswith(NOT_CHANGES)]
            name = (f.get("title") or "").replace(" made changes outside working hours", "") or "An admin"
            who, who_full = await p.names.who(ev["actor_id"], name=name if name != "An admin" else "")
            if paths:
                words = (f"{who} made changes outside working hours",
                         f"{who_full} made changes outside working hours on {_local(ev.get('first_at'))[:-7]}, starting at "
                         f"{_local(ev.get('first_at'))[-5:]} SAST. Pages used: "
                         + "; ".join(_request_words("", x).removesuffix(" ()") for x in paths) + ".",
                         _tech(f"user {ev['actor_id']}", "paths " + ", ".join(paths)))
            else:  # it was only sign-in renewals or sign-outs, which are no longer counted as changes
                words = (f"{who} renewed their sign-in outside working hours (no longer counted)",
                         f"{who_full} only renewed their sign-in or signed out. That is not a change, so it is no longer "
                         "counted: nothing was changed outside working hours.",
                         _tech(f"user {ev['actor_id']}", "paths " + ", ".join(str(x) for x in ev.get("paths") or [])))
        fields = {"wording": WORDING}
        if words:
            fields.update(title=words[0][:200], detail=words[1][:1000], technical=words[2][:1000])
        await coll.update_one({"id": f["id"]}, {"$set": fields})
    return len(old)


NOTE_MIN = 3


async def acknowledge(db, finding_id: str, note: str, by: dict) -> Optional[dict]:
    """Close a finding with a note saying what was checked or done. The note is what an auditor reads later, so
    spaces alone are not one: ValueError. None when there is no open finding with that id."""
    note = (note or "").strip()
    if len(note) < NOTE_MIN:
        raise ValueError(f"The note must say what was checked or done (at least {NOTE_MIN} characters).")
    res = await db[FINDINGS].update_one({"id": finding_id, "status": "open"}, {"$set": {
        "status": "acknowledged", "acknowledged_at": _iso(datetime.now(timezone.utc)), "note": note[:1000],
        "acknowledged_by": {"id": by.get("id"), "email": by.get("email")}}})
    if not res.modified_count:
        return None
    fresh = await db[FINDINGS].find_one({"id": finding_id}, {"_id": 0})
    await governance.record("finding.acknowledged", f"Acknowledged: {fresh['title']}", entity_type=FINDINGS, entity_id=finding_id,
                            details={"note": note[:300], "rule": fresh["rule"]}, db=db)
    return fresh


async def admin_addresses(db) -> list[str]:
    return [u["email"].strip().lower() for u in
            await db.users.find({"role": "admin", "active": {"$ne": False}}, {"_id": 0, "email": 1}).to_list(50) if u.get("email")]


async def recipients(db) -> list[str]:
    extra = [a.strip().lower() for a in os.environ.get("AUDIT_ALERT_EMAILS", "").split(",") if a.strip()]
    return sorted(set(await admin_addresses(db) + extra))


def _digest_row(f: dict, full: bool) -> str:
    """One finding in the e-mail. An active admin gets its title and detail, which name people and dealerships
    (#1149). Any other address (AUDIT_ALERT_EMAILS) gets only how serious it is and what kind, and is sent to the
    cockpit: findings are admin-only, and an extra address is not known to be an admin's."""
    said = (f"{html.escape(f['title'])}{' (already acknowledged)' if f.get('status') != 'open' else ''}<br>"
            f"<small>{html.escape(f['detail'][:300])}</small>") if full else (
            f"A {html.escape(str(f.get('rule') or 'finding').replace('_', ' '))} finding"
            f"{' (already acknowledged)' if f.get('status') != 'open' else ''}. "
            "<small>Sign in to the admin cockpit to see who and what it concerns.</small>")
    return (f"<tr><td><b>{html.escape(f['severity'].upper())}</b></td><td>{html.escape(CATEGORIES[f['category']])}</td>"
            f"<td>{said}</td></tr>")


def notice_summary(notices: list) -> str:
    """One word for what became of a finding's e-mails, from each recipient's own state."""
    states = [n.get("state") for n in notices or []]
    if not states:
        return "none"
    if all(x == "delivered" for x in states):
        return "delivered"
    if any(x == "queued" for x in states):
        return "partly delivered" if any(x == "delivered" for x in states) else "queued"
    if any(x == "delivered" for x in states):
        return "partly delivered"
    return "undeliverable" if any(x == "undeliverable" for x in states) else "unknown"


async def _owed(db) -> list[dict]:
    """Serious findings not yet queued for every recipient, oldest first, whatever their status: an acknowledged
    finding is still owed to someone it was never sent to. Read page by page (time and id), up to NOTICE_PASS_LIMIT a
    pass; a finding leaves this list once it is complete, so the oldest are never starved by newer ones."""
    out, place = [], None
    while len(out) < NOTICE_PASS_LIMIT:
        flt: dict = {"severity": {"$in": list(EMAILED)}, "notice_complete": {"$ne": True}}
        if place:
            flt = {"$and": [flt, {"$or": [{"first_seen": {"$gt": place[0]}}, {"first_seen": place[0], "id": {"$gt": place[1]}}]}]}
        page = await db[FINDINGS].find(flt, {"_id": 0}).sort([("first_seen", 1), ("id", 1)]).to_list(NOTICE_PAGE)
        out.extend(page)
        if len(page) < NOTICE_PAGE:
            break
        place = (page[-1]["first_seen"], page[-1]["id"])
    return out[:NOTICE_PASS_LIMIT]


async def queue_notices(db, now: datetime) -> dict:
    """Queue the e-mail for every serious finding that has not been queued for every recipient yet.

    What is owed is recorded on the finding: `notices` holds one entry per recipient it has been queued for (the
    outbox key and what became of it), and `notice_complete` is set once every current recipient has one. Until
    then the finding is found again on every pass, so a pass that failed, a recipient whose e-mail could not be
    queued, or a finding acknowledged before its e-mail went loses nothing. One recipient's success never marks
    another's. The outbox key is made from the findings and the recipient, so the same e-mail can't be queued twice.
    Queuing rides on the pass's transaction; the outbox then delivers and retries."""
    from core import notify_outbox
    owed = await _owed(db)
    to = await recipients(db)
    admins = set(await admin_addresses(db))  # only these see names and detail in the e-mail (_digest_row)
    result = {"queued": 0, "failed": 0, "owed": 0, "more_owed": False, "nobody": False}
    if not owed:
        return result
    if not to:
        waiting = tuple(sorted(f["id"] for f in owed if not f.get("notices")))
        result["owed"], result["nobody"] = len(waiting), True
        if waiting and waiting not in _SAID:
            _SAID.add(waiting)
            logger.error("Log scans: %d serious finding(s) and nobody to e-mail (no active admin has an address, and "
                         "AUDIT_ALERT_EMAILS is empty)", len(waiting))
        return result
    notices = {f["id"]: list(f.get("notices") or []) for f in owed}
    failed_for: set[str] = set()
    for address in to:
        mine = [f for f in owed if not any(n.get("to") == address for n in notices[f["id"]])]
        mine.sort(key=lambda f: (SEVERITIES.index(f["severity"]), f["first_seen"]))
        for i in range(0, len(mine), DIGEST_MAX):
            part = mine[i:i + DIGEST_MAX]
            rows = "".join(_digest_row(f, address in admins) for f in part)
            payload = {"subject": f"TradeApp: {len(part)} serious finding(s) in the logs"[:120],
                       "html": f"<p>The log scan at {now.astimezone(SAST):%Y-%m-%d %H:%M} SAST found:</p><table cellpadding='6'>{rows}</table>"
                               "<p>Each stays open in the admin cockpit (Audit and logs, Findings) until someone acknowledges it.</p>"}
            key = (f"finding-digest:{hashlib.sha256('|'.join(sorted(f['id'] for f in part)).encode()).hexdigest()[:20]}:"
                   f"{hashlib.sha256(address.encode()).hexdigest()[:12]}")
            staged: dict = {}  # what this e-mail adds to each finding: kept only once its savepoint is released
            try:
                async with docstore.transaction(db):  # a savepoint: one e-mail failing leaves the others queued
                    await notify_outbox.enqueue(key, "email", address, payload)  # False means already queued: also done
                    for f in part:
                        mine_now = notices[f["id"]] + [{"to": address, "key": key, "state": "queued", "at": _iso(now)}]
                        await db[FINDINGS].update_one({"id": f["id"]}, {"$set": {
                            "notices": mine_now, "notices_open": True, "emailed": True, "notice_state": notice_summary(mine_now)}})
                        staged[f["id"]] = mine_now
                # Released: the outbox row and every finding's update are now part of the pass. Only now does the
                # in-memory record follow, so a savepoint that rolled back part-way leaves nothing behind in it, and
                # "complete" below is decided from what was really written.
                notices.update(staged)
                result["queued"] += 1
            except Exception:
                result["failed"] += 1
                failed_for.update(f["id"] for f in part)
                COUNTS["notice_failures"] += 1
                logger.exception("Log scans: the findings e-mail for one recipient could not be queued; it is tried again next pass")
    for f in owed:  # complete once every current recipient has it queued
        if all(any(n.get("to") == address for n in notices[f["id"]]) for address in to):
            await db[FINDINGS].update_one({"id": f["id"]}, {"$set": {"notice_complete": True}})
    result["owed"] = len(failed_for)
    result["more_owed"] = len(owed) >= NOTICE_PASS_LIMIT  # this pass read its limit: there may be more behind it
    return result


async def refresh_notice_states(db, now: datetime) -> int:
    """Queued is not delivered: copy what the outbox says became of each e-mail onto the finding, per recipient
    (queued, delivered, undeliverable, or unknown when the outbox row is gone). Every finding with an e-mail still
    queued is looked at, however old, page by page; `notice_state` is the summary across its recipients. Returns
    how many findings still have an e-mail on its way."""
    from core import notify_outbox
    last, pending = "", 0
    while True:
        page = await db[FINDINGS].find({"notices_open": True, "id": {"$gt": last}}, {"_id": 0, "id": 1, "notices": 1}) \
            .sort("id", 1).to_list(NOTICE_PAGE)
        if not page:
            return pending
        last = page[-1]["id"]
        keys = sorted({n["key"] for f in page for n in f.get("notices") or [] if n.get("state") == "queued"})
        rows = await db[notify_outbox.COLL].find({"id": {"$in": keys}}, {"_id": 0, "id": 1, "status": 1}).to_list(len(keys)) if keys else []
        status = {r["id"]: r.get("status") for r in rows}
        for f in page:
            updated = []
            for n in f.get("notices") or []:
                if n.get("state") == "queued":
                    got = status.get(n["key"], "gone")
                    n = {**n, "state": {"sent": "delivered", "dead": "undeliverable", "failed": "undeliverable",
                                        "gone": "unknown"}.get(got, "queued")}
                updated.append(n)
            pending += any(n.get("state") == "queued" for n in updated)
            if updated != (f.get("notices") or []):
                await db[FINDINGS].update_one({"id": f["id"]}, {"$set": {
                    "notices": updated, "notices_open": any(n["state"] == "queued" for n in updated),
                    "notice_state": notice_summary(updated)}})


def _skipped(now: datetime) -> dict:
    COUNTS["passes_skipped"] += 1
    return {"at": _iso(now), "skipped": "another scan pass is running", "new": [], "rules_failed": [], "rules_behind": [],
            "rules_capped": [], "emails_queued": 0, "emails_failed": 0}


async def scan(db, now: Optional[datetime] = None) -> dict:
    """One pass of every rule. Returns what happened (for the job log, the admin endpoint and tests)."""
    from core import notify_outbox
    now = now or datetime.now(timezone.utc)
    await docstore.prepare(db, [FINDINGS, KNOWN_ERRORS, STATE, PENDING, "audit_events", "system_logs", "users", "dealerships", "dealer_groups",
                                "notify_outbox"])
    new, failed, behind = [], [], []
    async with docstore.transaction(db):
        conn = docstore._TX_CONN.get()
        if not await conn.fetchval("SELECT pg_try_advisory_xact_lock(hashtext($1))", f"log-scan:{db._schema}"):
            return _skipped(now)
        # Before this pass writes anything (so it has no transaction id of its own yet): the oldest transaction still
        # running. Rows from transactions below it are all committed, and none can appear below it later.
        snap = await conn.fetchrow("SELECT txid_snapshot_xmin(s) AS horizon, (SELECT count(*) FROM txid_snapshot_xip(s)) AS running "
                                   "FROM txid_current_snapshot() s")
        # How long the oldest transaction that has written something has been open: rows committed after it wait for
        # it (they are held, not lost), so one left open would hold every alert back. Said below if it is too long.
        held_since = await conn.fetchval("SELECT min(xact_start) FROM pg_stat_activity WHERE backend_xid IS NOT NULL "
                                         "AND pid <> pg_backend_pid()")
        state = await db[STATE].find_one({"id": "state"}, {"_id": 0}) or {}
        p = Pass(db, now, state.get("cursors") if isinstance(state.get("cursors"), dict) else None)
        p.horizon = int(snap["horizon"])
        try:
            async with docstore.transaction(db):  # a savepoint: rewording old findings never stops the scan
                await reword_stored(p)
        except Exception:
            logger.exception("Log scans: older findings could not be reworded; they keep their old wording for now")
        for rule in RULES:
            name = rule.__name__
            p.begin(name)
            try:
                async with docstore.transaction(db):  # a savepoint: a rule that fails undoes only what it stored itself
                    fresh = []
                    for f in await rule(p):
                        try:
                            if await raise_finding(db, f, now):
                                fresh.append(f)
                        except Exception:
                            COUNTS["store_failures"] += 1
                            logger.error("Log scans: a finding could not be stored: %s", f.get("title"))
                            raise
                new.extend(fresh)
                p.keep_places()  # the rule's places move only now: it ran, and what it found is stored
                if p.behind:
                    behind.append(name)
            except Exception as e:
                COUNTS["rule_failures"] += 1
                failed.append(name)
                p.capped.discard(name)
                p.keep_start()
                logger.exception("Log scan rule %s failed", name)
                f = _finding("scan_rule_failed", "system", "high", f"{name}:{_bucket(now)}",
                             f"A log scan rule failed: {name.replace('_', ' ')}",
                             f"{type(e).__name__}. This check did not run, so what it looks for may be going unseen. "
                             "It will read the same events again on the next pass.", rule_name=name)
                if await raise_finding(db, f, now):
                    new.append(f)
        for name in behind:
            f = _finding("scan_behind", "system", "medium", f"{name}:{_bucket(now, 1)}",
                         f"A log scan rule is behind: {name.replace('_', ' ')}",
                         f"There were more events than one pass reads ({READ_LIMIT}). It carries on from where it stopped "
                         "next pass; until it catches up, newer events are not yet checked.", rule_name=name)
            if await raise_finding(db, f, now):
                new.append(f)
        held = (now - held_since).total_seconds() if held_since is not None else 0
        if held > HELD_BACK_S:
            f = _finding("scan_held_back", "system", "high", _bucket(now, 1), "The log scans are held back by a long transaction",
                         f"A database transaction has been open for {int(held // 60)} minutes. The scans read events in the "
                         "order their transactions finish, so nothing written after it is checked until it ends. Nothing "
                         "is lost, but alerts are delayed. Find and end the transaction.", open_since=held_since.isoformat())
            if await raise_finding(db, f, now):
                new.append(f)
        notices = await queue_notices(db, now)
        pending_delivery = await refresh_notice_states(db, now)
        # Work this pass could not finish, so the job knows to come back (start()) and the cockpit can show it:
        # rows whose transactions were still running when the pass began (some may hold events it has to read),
        # e-mails still owed, and e-mails queued but not yet delivered.
        # windows saved for later: this pass's, plus any a failed rule left (they stay until a pass reads them)
        pending_windows = await db[PENDING].count_documents({})
        coverage = {"at": _iso(now), "rules": len(RULES), "failed": failed, "behind": behind, "capped": sorted(p.capped),
                    "windows_pending": pending_windows, "complete": not (failed or behind or p.capped or pending_windows),
                    "notices_owed": notices["owed"], "notices_failed": notices["failed"], "notices_more_owed": notices["more_owed"],
                    "notices_nobody_to_send_to": notices["nobody"], "notices_pending_delivery": pending_delivery,
                    "transactions_running_at_start": int(snap["running"]), "held_back_seconds": int(held), "server": BOOT}
        unsettled = int(snap["running"])
        await db[STATE].update_one({"id": "state"}, {"$set": {
            "last_run_at": _iso(now), "cursors": p.cursors, "coverage": coverage}}, upsert=True)
    # committed: only now does this server's counter baseline move
    _BASELINE.update(p.readings)
    if notices["queued"]:
        notify_outbox.kick()
    COUNTS.update(last_pass_at=_iso(now), raised_last_pass=len(new), coverage=coverage, unsettled=unsettled)
    if new or not coverage["complete"]:
        logger.log(logging.INFO if coverage["complete"] else logging.WARNING,
                   "Log scans: %d new finding(s), %d e-mail(s) queued%s", len(new), notices["queued"],
                   "" if coverage["complete"] else f"; coverage incomplete (failed {failed}, behind {behind}, "
                   f"capped {sorted(p.capped)})")
    return {"at": _iso(now), "new": [{"key": f["key"], "severity": f["severity"], "title": f["title"]} for f in new],
            "rules_failed": failed, "rules_behind": behind, "rules_capped": sorted(p.capped),
            "emails_queued": notices["queued"], "emails_failed": notices["failed"], "coverage": coverage, "unsettled": unsettled}


HELD_BACK_S = 600  # a transaction open longer than this, holding the scans back, is a finding
DELIVERY_CHECK_S = 900  # how soon to look again at e-mails that are queued but not yet delivered


def come_back_in(result: dict) -> Optional[float]:
    """When the next pass is needed, from what this one left unfinished; None when nothing is (the job's schedule then
    decides: in economy mode, sleep until something is written).

    Soon (job_loop.settle_s: one interval, or a minute in economy mode): transactions were running when the pass
    began, a rule is behind, windows are pending, an e-mail could not be queued, or there are more e-mails owed than
    one pass handles. Later (DELIVERY_CHECK_S): e-mails are queued but
    not yet delivered. Not at all: findings owed to nobody, because no admin has an address. Adding one is a write,
    which wakes the scan by itself; polling for it would keep an idle database awake for nothing."""
    from core import job_loop
    soon = float(job_loop.settle_s(SCAN_EVERY_S))  # in economy mode within a minute, while the database is awake
    if result.get("skipped"):
        return soon  # another pass held the lock: look again after it
    cov = result.get("coverage") or {}
    if (result.get("unsettled") or result.get("rules_behind") or result.get("emails_failed") or cov.get("notices_more_owed")
            or cov.get("failed") or cov.get("windows_pending")):
        return soon
    if cov.get("notices_pending_delivery"):
        return float(DELIVERY_CHECK_S)
    return None


def start(db, background: set) -> None:
    """The scan is a tracked job that follows writes (core/job_loop.py). Outside economy mode it runs every
    SCAN_EVERY_S. In economy mode it sleeps while nothing is written and runs within a minute of a write (while the
    database is still awake from it), so an alert is never held back until the shared wake-up six hours away, and an idle system is left to sleep. Work a
    pass leaves unfinished brings it back sooner (come_back_in), and that is shown in the cockpit as the next run."""
    from core import economy, job_loop
    last: dict = {}

    async def once():
        last.clear()
        last.update(await scan(db))

    async def next_wait():
        if not economy.enabled():
            return None  # its usual interval
        return come_back_in(last)

    job_loop.start("log_scan", SCAN_EVERY_S, once, background, logger, schedule="activity", next_wait=next_wait)
