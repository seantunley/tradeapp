"""Process-local inbound measurements. Source hints are diagnostic only, never credentials."""
from __future__ import annotations

import time

from billing.config import WEBHOOK_PATH
from core import ops_telemetry, ops_workflows

_CALLBACKS = {"/api/kredo/cartrust/callback": "cartrust", WEBHOOK_PATH: "lago"}
_GROUPS = {"web": ("web",), "mobile": ("ios", "android"), "webhooks": ("cartrust", "lago")}


def classify(method, template, headers, origins):
    # Only matched deliveries qualify. Never let a client label override a callback or count a preflight as one.
    if method == "POST" and template in _CALLBACKS:
        return _CALLBACKS[template]
    if not template or method == "OPTIONS" or template in _CALLBACKS:
        return "other"
    platform = headers.get("x-tradeapp-platform")
    if platform in ("ios", "android"):
        return platform
    if platform is not None:
        return "other"
    # Existing PWAs already send browser fetch metadata or cookie transport. No extra web preflight.
    if (headers.get("x-session-transport") == "cookie" or headers.get("origin") in origins
            or (headers.get("sec-fetch-site") == "same-origin"
                and headers.get("sec-fetch-mode") in ("cors", "same-origin"))):
        return "web"
    # Earlier native releases use these HTTP stacks. Require an app session hint as well.
    # Never retain the header, token, network address or device identifier.
    if headers.get("authorization", "").startswith("Bearer "):
        agent = headers.get("user-agent", "")
        if agent.startswith("okhttp/") or (agent.startswith("Dalvik/") and "Android" in agent):
            return "android"
        if agent.startswith(("TradeApp/", "TradeAPP/", "Expo/")) and "CFNetwork/" in agent:
            return "ios"
    return "other"


_ROUTE_LIMIT = 5


class Inbound:
    def __init__(self):
        self.meter = ops_telemetry.Meter()
        self.last = {}
        self.web_peaks: dict[int, dict[str, tuple[float, int, float]]] = {}

    def _peak(self, route, status, elapsed, now):
        # Five distinct route peaks per minute suffice for the five slowest over any window.
        minute = int(now // 60)
        rows = self.web_peaks.get(minute)
        if rows is None:
            self.web_peaks = {m: values for m, values in self.web_peaks.items()
                              if minute - self.meter.window < m <= minute}
            rows = self.web_peaks[minute] = {}
        if route in rows:
            if elapsed <= rows[route][0]:
                return
        elif len(rows) >= _ROUTE_LIMIT:
            smallest = min(rows, key=rows.get)
            if elapsed <= rows[smallest][0]:
                return
            del rows[smallest]
        rows[route] = elapsed, status, now

    def slowest_web(self, minutes, now):
        end = int(now // 60)
        peaks = {}
        for minute, rows in self.web_peaks.items():
            if end - minutes < minute <= end:
                for route, peak in rows.items():
                    if route not in peaks or peak[0] > peaks[route][0]:
                        peaks[route] = peak
        return [{"route": route, "peak_ms": round(ms, 1), "status": status,
                 "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(at))}
                for route, (ms, status, at) in sorted(peaks.items(), key=lambda item: -item[1][0])[:_ROUTE_LIMIT]]

    def record(self, request, template, origins, status, elapsed, now):
        source = classify(request.method, template, request.headers, origins)
        self.last[source] = now
        if source == "web" and request.method in ("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"):
            # Only the registered FastAPI template, never request URLs, identifiers or query strings.
            self._peak(f"{request.method} {template}", status, elapsed, now)
        if source in _GROUPS["webhooks"]:
            state = request.scope.get("state", {})
            if 400 <= status < 500 and not state.get("webhook_verified"):
                source += "_unverified"
            elif state.get("webhook_duplicate"):
                source += "_duplicate"
        self.meter.add(source, status, elapsed, now)

    def readings(self, minutes, now, thresholds, *, history=0, client=None):

        def summary(keys, callbacks):
            duplicates = tuple(k + "_duplicate" for k in keys) if callbacks else ()
            row = self.meter.combined(minutes, now, keys + duplicates)
            # Grade only verified rejections and server errors. Public probes must neither
            # supply latency samples nor dilute a genuine failure with extra traffic.
            failures = row["server_errors"] + (row["client_errors"] if callbacks else 0)
            grade = ops_workflows.assess({**row, "server_errors": failures}, thresholds)
            last = max((self.last.get(k, 0) for k in keys), default=0)
            row.update(status=grade["status"], p95_ms=grade["p95_ms"],
                       last_at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(last)) if last else None)
            if (grade["status"] in ("degraded", "failed") and grade["p95_ms"] is not None
                    and failures / row["requests"] < thresholds["api_error_rate"]["warn"]):
                row["latency_only"] = True
            if callbacks:
                row["duplicates"] = self.meter.combined(minutes, now, duplicates)["requests"]
                rejected = self.meter.combined(minutes, now, tuple(k + "_unverified" for k in keys))["requests"]
                row["unverified_4xx"] = rejected
                row["client_errors"] += rejected
                row["requests"] += rejected
                row["per_minute"] = round(row["requests"] / minutes, 1)
            return row

        result = {}
        for group, keys in _GROUPS.items():
            callbacks = group == "webhooks"
            row = result[group] = summary(keys, callbacks)
            if len(keys) > 1:
                parts = {k: summary((k,), callbacks) for k in keys}
                # A busy, healthy platform must not mask a failing peer.
                issues = [part for part in (row, *parts.values()) if part["status"] in ("failed", "degraded")]
                if issues:
                    row["status"] = "failed" if any(p["status"] == "failed" for p in issues) else "degraded"
                    if all(p.get("latency_only") for p in issues):
                        row["latency_only"] = True
                        worst = max(p["p95_ms"] for p in issues)
                        if worst > (row["p95_ms"] or 0):
                            row["worst_peer_p95_ms"] = worst
                    else:
                        row.pop("latency_only", None)
                if history:
                    row["breakdown"] = parts
            if not history:
                continue
            if group == "web":
                row["slowest_routes"] = self.slowest_web(minutes, now)
            # Align with series.api without repeating timestamps or computing unused minute percentiles.
            all_keys = keys
            if callbacks:
                all_keys += tuple(k + suffix for k in keys for suffix in ("_duplicate", "_unverified"))
            row["history"] = self.meter.counts(all_keys, history, now)
            if client is not None and not callbacks:
                screens = tuple(k for k in ops_workflows.HOME if k.split("/")[0] in keys)
                sample = ops_workflows.assess(client.combined(minutes, now, screens), thresholds, screen=True)
                row["home"] = {"samples": sample["requests"], "p95_ms": sample["p95_ms"]}
        return result


inbound = Inbound()
