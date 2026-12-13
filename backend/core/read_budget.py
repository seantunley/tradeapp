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
Operations console under Security). The API runs ONE worker, so the counters are exact; with more workers or replicas
each would count its own share (an account could read N times the budget before being stopped) and the windows would
reset on every restart. That is the same scope as core/threat.py: move both to the database or Redis together.

READ_BUDGETS_MODE: "observe" (default: only record the finding), "enforce" (answer 429) or "off". Observe first: the
budgets are a guess until a week of findings from real use shows no dealer near them (#897).
READ_BUDGET_LISTS, _DETAILS, _PHOTOS, _REPORTS: reads an hour for each kind."""
from __future__ import annotations

import math
import os
import re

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

# Every kind's paths, first match wins (a list before a record: /submissions/my is not a car). GET only.
_RULES = tuple((kind, re.compile(rx)) for kind, rx in (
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


def classify(path: str) -> str | None:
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
