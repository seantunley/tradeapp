"""A small Lago API client (paths and fields checked against lago-api v1.57.0; the retry and batch handling is the
reviewed one from the trial, PR #329).

Tight timeouts, a few retries with backoff for network errors, 429 and 5xx, and never the key or a response body in a
log or an error message. A call Lago answers with a 4xx raises LagoRefused (that call is wrong or not allowed); one it
could not answer raises LagoError (an outage: the pass stops, sync.py)."""
from __future__ import annotations

import asyncio

import httpx

CONNECT_S, TOTAL_S = 5.0, 15.0
ATTEMPTS, BACKOFF_S = 3, 1.0
BATCH_MAX = 100  # Events::CreateBatchService::MAX_LENGTH (LAGO_EVENTS_BATCH_MAX_LENGTH, default 100)


class LagoError(Exception):
    """Lago could not be reached, or failed. The message is a class or a status, never a body."""


class LagoRefused(LagoError):
    """Lago answered, and refused this call (4xx). Not an outage: the next call may be fine."""


class Lago:
    def __init__(self, url: str, key: str, transport: httpx.AsyncBaseTransport | None = None):
        # One client per sync pass. Collect affected payers across all accepted batches.
        self.changed_payers: set[str] = set()
        self._http = httpx.AsyncClient(base_url=f"{url}/api/v1", headers={"Authorization": f"Bearer {key}"},
                                       timeout=httpx.Timeout(TOTAL_S, connect=CONNECT_S), transport=transport,
                                       follow_redirects=False)

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        await self._http.aclose()

    async def request(self, method: str, path: str, body: dict | None = None, attempts: int = ATTEMPTS) -> httpx.Response:
        """One call, retried on network errors, 429 and 5xx. Any other answer is returned to the caller. A call that is
        not safe to repeat (it creates something Lago has no idempotency key for) passes attempts=1."""
        error = "unknown"
        for attempt in range(attempts):
            try:
                r = await asyncio.wait_for(self._http.request(method, path, json=body), TOTAL_S)
                if r.status_code != 429 and r.status_code < 500:
                    return r
                error = f"HTTP {r.status_code}"
            except (httpx.HTTPError, asyncio.TimeoutError) as e:
                error = type(e).__name__
            if attempt + 1 < attempts:
                await asyncio.sleep(BACKOFF_S * 2 ** attempt)
        raise LagoError(error)

    async def ok(self, method: str, path: str, body: dict | None = None, attempts: int = ATTEMPTS) -> dict:
        r = await self.request(method, path, body, attempts)
        if r.status_code != 200:
            raise LagoRefused(f"HTTP {r.status_code}")
        return r.json()

    async def find(self, path: str, root: str) -> dict | None:
        """GET one object, or None when Lago has none (404)."""
        r = await self.request("GET", path)
        if r.status_code == 404:
            return None
        if r.status_code != 200:
            raise LagoRefused(f"HTTP {r.status_code}")
        return r.json().get(root) or {}

    async def send_events(self, events: list[dict]) -> tuple[int, int, list[tuple[dict, str]]]:
        """POST /events/batch (at most BATCH_MAX). Returns (new, already there, [(rejected event, reason)]).

        Lago rolls the whole batch back when any event is invalid, and answers 422 with error_details keyed by the
        event's index. A transaction_id it already has (value_already_exist) was sent before, perhaps by a retry
        whose first answer was lost: Lago has it once. Events with other errors are returned with Lago's reason
        (field names and error codes only) for the caller's ledger, and the rest are sent again (Lago checks
        duplicates only once the batch is otherwise valid, so this can take two rounds)."""
        seen, rejected = 0, []
        for _ in range(3):
            r = await self.request("POST", "/events/batch", {"events": events})
            if r.status_code == 200:
                return len(events), seen, rejected
            details = _error_details(r) if r.status_code == 422 else None
            bad = {i for i in details or {} if 0 <= i < len(events)}
            if not bad:
                raise LagoError(f"HTTP {r.status_code}")
            for i in bad:
                if details[i] == {"transaction_id": ["value_already_exist"]}:
                    seen += 1
                else:
                    rejected.append((events[i], _reason(details[i])))
            events = [e for i, e in enumerate(events) if i not in bad]
            if not events:
                return 0, seen, rejected
        raise LagoError("HTTP 422")


def _reason(detail) -> str:
    """Lago's error for one event as "field: code, code; ...": its field names and error codes, nothing else."""
    if not isinstance(detail, dict):
        return "invalid"
    return "; ".join(f"{str(k)[:40]}: {', '.join(str(c)[:40] for c in (v if isinstance(v, list) else [v]))}"
                     for k, v in list(detail.items())[:5])[:300]


def _error_details(r: httpx.Response) -> dict[int, dict] | None:
    """Lago's per-event validation errors, by index, or None when the answer isn't that shape."""
    try:
        details = r.json().get("error_details")
        return {int(k): v for k, v in details.items()} if isinstance(details, dict) and details else None
    except (ValueError, AttributeError, TypeError):
        return None
