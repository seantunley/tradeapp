"""Bounded, opt-in, local-instance RUM. No URL, identity, body, token or arbitrary text in measurements."""
import os
import time
from collections import OrderedDict
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from core.ops_telemetry import Meter

meter = Meter(track_workflows=True)
MAX_USERS = 5000
MAX_BATCHES_PER_USER = 6
MAX_BATCHES_PER_MINUTE = 200
FIRST_BATCH_RESERVE = 50
_users = OrderedDict()
_server = [0, 0]

class Event(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    platform: Literal["web", "ios", "android"]
    kind: Literal["screen", "api", "navigation", "paint_approx", "phase"]
    target: Literal["home", "submissions", "cover_queue", "cover_history", "vehicle", "changes", "vehicle_covers", "app_config", "auth_bootstrap", "cover_preview", "cover_detail", "cover_declined", "cover_home_history", "vehicle_media", "received_covers_batch", "change_wait", "history", "desk_access", "desk_receiving", "desk_giving", "market_search",
                    "session_check", "home_analytics", "home_ticker", "cover_report", "owner_report", "gallery"]
    cohort: Literal["first", "warm", "network", "bootstrap", "js_startup", "document_fcp", "first_authenticated", "background", "optional", "visible_loading", "image_load", "list_started", "list_joined",
                    "pdf_headers", "pdf_ready", "viewer_load", "photo_wait"]
    outcome: Literal["ok", "failed", "cancelled", "refused"]
    ms: float = Field(ge=0, le=120000, allow_inf_nan=False)
    status_family: Literal["1xx", "2xx", "3xx", "4xx", "5xx", "no_response"] | None = None

    @model_validator(mode="after")
    def validate_dimensions(self):
        if self.kind == "api" and self.cohort != "network":
            raise ValueError("API measurements require the network cohort")
        if self.kind in ("screen", "navigation", "paint_approx") and self.cohort not in ("first", "warm"):
            raise ValueError("Screen/navigation measurements require first or warm cohort")
        if self.kind != "api" and self.status_family is not None:
            raise ValueError("Only API measurements may report HTTP status")
        if self.kind == "phase" and self.cohort in ("first", "warm", "network"):
            raise ValueError("Phase measurements require a named phase")
        report = self.target in ("cover_report", "owner_report")
        if report or self.cohort in ("pdf_headers", "pdf_ready", "viewer_load"):
            if not report or self.kind != "phase" or self.cohort not in ("pdf_headers", "pdf_ready", "viewer_load"):
                raise ValueError("Report timings require a report stage and target")
        if self.target == "gallery" or self.cohort == "photo_wait":
            if self.target != "gallery" or self.kind != "phase" or self.cohort != "photo_wait":
                raise ValueError("Photo wait requires a gallery selection")
        if self.target in ("session_check", "home_analytics", "home_ticker") and self.kind != "api":
            raise ValueError("These timings require an API request")
        return self

class Batch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    events: list[Event] = Field(min_length=1, max_length=16)

def enabled():
    return os.getenv("CLIENT_PERF_ENABLED", "").lower() == "true"


def snapshot(*, detail: bool):
    """Only the Performance panel needs to merge and transfer the per-dimension histograms."""
    collecting = enabled()
    return {"enabled": collecting, "scope": "local instance, sampled, last 15 minutes",
            "rows": meter.summary(15) if collecting and detail else []}


def admit(user_id: str, now=None):
    minute = int((time.time() if now is None else now) // 60)
    if _server[0] != minute:
        _server[:] = [minute, 0]
    row = _users.get(user_id)
    if row is None or row[0] != minute:
        row = _users[user_id] = [minute, 0]
    _users.move_to_end(user_id)
    while len(_users) > MAX_USERS:
        _users.popitem(last=False)
    ceiling = MAX_BATCHES_PER_MINUTE - FIRST_BATCH_RESERVE if row[1] else MAX_BATCHES_PER_MINUTE
    if row[1] >= MAX_BATCHES_PER_USER or _server[1] >= ceiling:
        return False
    row[1] += 1
    _server[1] += 1
    return True

def record(batch: Batch):
    for event in batch.events:
        key = "/".join((event.platform, event.kind, event.target, event.cohort, event.outcome))
        if event.status_family is not None:
            key += "/" + event.status_family
        meter.add(key, {"ok": 200, "failed": 500, "cancelled": 499, "refused": 403}[event.outcome], event.ms)
