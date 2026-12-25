"""Read budgets (#896, part of #436): how many reads of each kind a signed-in account may make an hour. A script walking
the feed, opening every car, fetching every photo or every report goes past what any dealer reads and is answered
429 with Retry-After; a dealer flicking through 200 cars, a manager reviewing, and many dealers behind one office
address are far below it (the budgets are per account, never per address).

Kinds (one place, `classify`): lists (the give-cover feed, My Valuations, stock, the trading desk), details (a car's
record, photo links, covers), photos (each picture, grant-signed links included) and reports (PDFs and report data).
Status polls ("still arriving?", market values, scan links) are in no kind: they are small and polled by design.

Exempt: admins (an account that is an admin when the request ends is never counted), and the partner API (its own
limits, and no session). Signed-out requests are not counted here (core/threat.py watches the address).

Cost: in-process counters, a dict lookup and an add per request, no database read or write on the request path. One
finding row per account, kind and window when a budget is first passed (core/threat.py, signal "budget"; shown in the
Operations console under Security). In shared mode the hourly and minute allowances are checked together
after authentication and before the handler runs, in a single remote call.

READ_BUDGETS_MODE: "observe" (default: only record the finding), "enforce" (answer 429) or "off". Observe first: the
budgets are a guess until a week of findings from real use shows no dealer near them (#897).
READ_BUDGET_LISTS, _DETAILS, _PHOTOS, _REPORTS: reads an hour for each kind."""
from __future__ import annotations

import json
import math
import os
import re

from core import scale_store

WINDOW_S = 3600
MAX_KEYS = 50000  # (account, kind) windows held; the oldest window goes first


def _reads(name: str, raw: str, default: int) -> int:
    raw = raw.strip()
    if not raw:
        return default
    if not raw.isdigit() or int(raw) < 1:
        raise RuntimeError(f"{name} must be a whole number of reads an hour above zero, not {raw!r}.")
    return int(raw)


# About 2.5 times what a busy dealer reads in an hour: 200 cars opened is 600 detail reads and some 2,400 photos.
BUDGETS = {
    "lists": _reads("READ_BUDGET_LISTS", os.environ.get("READ_BUDGET_LISTS", ""), 1200),
    "details": _reads("READ_BUDGET_DETAILS", os.environ.get("READ_BUDGET_DETAILS", ""), 1500),
    "photos": _reads("READ_BUDGET_PHOTOS", os.environ.get("READ_BUDGET_PHOTOS", ""), 6000),
    "reports": _reads("READ_BUDGET_REPORTS", os.environ.get("READ_BUDGET_REPORTS", ""), 120),
}
MODE = os.environ.get("READ_BUDGETS_MODE", "observe").strip().lower()
if MODE not in ("enforce", "observe", "off"):
    raise RuntimeError(f"READ_BUDGETS_MODE must be enforce, observe or off, not {MODE!r}.")

# Every kind's GET paths, first match wins (a list before a record: /submissions/my is not a car).
_RULES = tuple((kind, re.compile(rx)) for kind, rx in (
    ("photos", r"^/api/(cover/thumbnails|cover/given/photos|submissions/photos)$"),
    ("photos", r"^/api/submissions/[^/]+/(photos/[^/]+|panel-photos|people/[^/]+/photos/[^/]+)$"),
    ("reports", r"^/api/(submissions/[^/]+/(reports(/[^/]+)?|[a-z-]+\.pdf)|cover/submissions/[^/]+/trust-report\.pdf"
                r"|kredo/cartrust/pdf/[^/]+|vin-reports/(?!makes$|available$|mine$|request/)[^/]+(/pdf)?)$"),
    ("lists", r"^/api/(cover/(submissions|declined-submissions|mine|received-batch)|submissions/my|history|drafts"
              r"|stock(/export\.csv)?|trading-desk/(receiving|giving|deadlines)|dealer/(recent-submissions-ticker|home-analytics)"
              r"|stats/deal-outcomes/list|vin-reports/mine)$"),
    ("details", r"^/api/(submissions/[^/]+(/(media|covers))?|cover/submissions/[^/]+)$"),
))

_windows: dict[tuple[str, str], list] = {}  # (user id, kind) -> [window start, reads, finding written]
_swept = [0.0]


_BODY_READS = {
    "/api/vehicle-page": "lists",
    "/api/stats/deal-outcomes/page": "lists",
    "/api/cover/deadlines": "lists",
    "/api/trading-desk/deadlines": "lists",
    "/api/find": "lists",
    "/api/recon/estimate": "details",
    "/api/recon/status": None,  # status only, like other lightweight polls
}


def body_read(method: str, path: str) -> bool:
    """Exact read-only operations with private inputs kept out of URLs."""
    return method == "POST" and path in _BODY_READS


def classify(path: str, method: str = "GET") -> str | None:
    if method != "GET":
        return _BODY_READS.get(path) if method == "POST" else None
    for kind, rx in _RULES:
        if rx.match(path):
            return kind
    return None


def _live(key: tuple[str, str], now: float) -> list | None:
    w = _windows.get(key)
    if w is not None and w[0] + WINDOW_S <= now:  # the window is over: the account starts again
        del _windows[key]
        return None
    return w


def refused(uid: str, kind: str, now: float) -> tuple[int, bool] | None:
    """None while the account is within its budget; else (seconds until the window resets, first time this window)."""
    w = _live((uid, kind), now)
    if w is None or w[1] < BUDGETS[kind]:
        return None
    first = not w[2]
    w[2] = True
    return max(1, math.ceil(w[0] + WINDOW_S - now)), first


def unflag(uid: str, kind: str) -> None:
    if (w := _windows.get((uid, kind))) is not None:
        w[2] = False


def count(uid: str, kind: str, now: float) -> None:
    key = (uid, kind)
    w = _live(key, now)
    if w is None:
        if len(_windows) >= MAX_KEYS:
            sweep(now, force=True)
            if len(_windows) >= MAX_KEYS:
                del _windows[next(iter(_windows))]
        _windows[key] = w = [now, 0, False]
    w[1] += 1


def sweep(now: float, force: bool = False) -> None:
    """Drop finished windows; at most once a minute unless forced."""
    if not force and now - _swept[0] < 60:
        return
    _swept[0] = now
    for k in [k for k, w in _windows.items() if w[0] + WINDOW_S <= now]:
        del _windows[k]


def message(wait: int) -> str:
    """What the dealer reads: plain, and honest about how long when it is long."""
    return ("Too many requests. Try again in a few minutes." if wait <= 600
            else f"Too many requests. Try again in about {math.ceil(wait / 60)} minutes.")


# #361 complements the hourly read budgets above. Count admitted work before the
# handler starts, after account, session family and acting dealership verification.
WORK = ("all", "pdf", "export", "ocr", "lookup")
_LOOKUPS = re.compile(r"/api/(kredo/(cartrust/order|tu-values|value|vin-history)|vin-reports/order"
                      r"|submissions/[^/]+/(market-values/refresh|market-analysis|reports|ad-blurb)"
                      r"|admin/public-submissions/[^/]+/market-values)")


def work_kind(method: str, path: str) -> str | None:
    if method == "GET":
        if path.endswith("/export.csv"):
            return "export"
        if path.endswith(".pdf") or path.startswith("/api/kredo/cartrust/pdf/") or re.fullmatch(r"/api/vin-reports/[^/]+/pdf", path):
            return "pdf"
    if method == "POST":
        if path == "/api/vehicles/license-disk/decode":
            return "ocr"
        if _LOOKUPS.fullmatch(path):
            return "lookup"
    return None


class RequestBudgets:
    """One server, fixed minutes. Charging a request has no await and succeeds for all keys or none.

    Observe peak requests per minute before selecting limits. The operator must supply
    explicit per-account and per-dealership limits for every category to enforce.
    """
    def __init__(self, mode: str, raw: str):
        self.mode = mode.strip().lower()
        if self.mode not in ("observe", "enforce", "off"):
            raise RuntimeError("REQUEST_BUDGETS_MODE must be observe, enforce or off")
        try:
            limits = json.loads(raw) if raw.strip() else None
        except ValueError:
            raise RuntimeError("REQUEST_BUDGETS_PER_MINUTE requires valid JSON") from None
        if raw.strip() or self.mode == "enforce":
            if (not isinstance(limits, dict) or set(limits) != set(WORK)
                    or any(not isinstance(pair, list) or len(pair) != 2
                           or not all(type(n) is int and n > 0 for n in pair)
                           or pair[0] > pair[1] for pair in limits.values())):
                raise RuntimeError("REQUEST_BUDGETS_PER_MINUTE requires [account, dealership] positive integer limits "
                                   "for all, pdf, export, ocr and lookup, with dealership at least account")
        self.limits = limits
        self.minute = None
        self.counts = {}
        self.peaks = {k: [0, 0] for k in WORK}
        self.over = self.full = 0

    def charge(self, user: dict, method: str, path: str, now: float) -> int:
        """Seconds to wait, or zero. Only authenticated identities can reach this code."""
        if (self.mode == "off" or user.get("role") != "dealer"
                or path.startswith(("/api/auth/", "/api/operations/", "/api/billing/"))):
            return 0
        minute = int(now // 60)
        if self.minute != minute:
            self.counts.clear()
            self.minute = minute
        kind = work_kind(method, path)
        account = user["id"]
        dealership = user.get("dealership_id")
        keys = [(category, slot, value) for category in (("all", kind) if kind else ("all",))
                for slot, value in enumerate((account, dealership)) if value]
        wait = max(1, math.ceil((minute + 1) * 60 - now))
        remaining = MAX_KEYS - len(self.counts)
        if remaining < len(keys) and sum(k not in self.counts for k in keys) > remaining:
            self.full += 1  # never evict active windows to make room for new identities
            return wait if self.mode == "enforce" else 0
        if self.limits and any(self.counts.get(k, 0) >= self.limits[k[0]][k[1]] for k in keys):
            self.over += 1
            if self.mode == "enforce":
                return wait
        for key in keys:
            category, slot, _ = key
            self.counts[key] = n = self.counts.get(key, 0) + 1
            self.peaks[category][slot] = max(self.peaks[category][slot], n)
        return 0

    async def admit(self, user, method, path, now, *, count_reads):
        """Returns minute wait, hourly wait, first hourly finding (kind or None)."""
        if not scale_store.enabled():
            return self.charge(user, method, path, now), 0, None
        from core import shared_limits
        keys = []
        if (self.mode != "off" and user.get("role") == "dealer"
                and not path.startswith(("/api/auth/", "/api/operations/", "/api/billing/"))):
            work = work_kind(method, path)
            keys = [(category, slot, value) for category in (("all", work) if work else ("all",))
                    for slot, value in enumerate((user["id"], user.get("dealership_id"))) if value]
        kind = None
        if count_reads and MODE != "off" and user.get("role") != "admin":
            kind = classify(path, method)
        if not keys and not kind:
            return 0, 0, None
        wait, over, full, hourly, first, *counts = await shared_limits.admit(
            self, keys, MAX_KEYS, user["id"], kind, BUDGETS.get(kind, 0), MODE, WINDOW_S)
        self.over += over
        self.full += full
        for (category, slot, _), n in zip(keys, counts):
            self.peaks[category][slot] = max(self.peaks[category][slot], n)
        return wait, hourly if MODE == "enforce" else 0, kind if first else None

    def summary(self):
        where = "shared windows, local observations since start" if scale_store.enabled() else "local instance since start"
        return {"scope": where + ", fixed minute windows", "mode": self.mode,
                "order": ["account", "dealership"], "limits": self.limits, "peaks": self.peaks,
                "over_limit": self.over, "capacity_exceeded": self.full}


work_budgets = RequestBudgets(os.getenv("REQUEST_BUDGETS_MODE", "observe"), os.getenv("REQUEST_BUDGETS_PER_MINUTE", ""))
