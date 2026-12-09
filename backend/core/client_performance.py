"""Bounded, opt-in, local-instance RUM. No URL, identity, body, token or arbitrary text in measurements."""
import os
import time
from collections import OrderedDict
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from core.ops_telemetry import Meter

meter = Meter()
MAX_USERS = 5000
MAX_BATCHES_PER_USER = 6
MAX_BATCHES_PER_MINUTE = 200
_users = OrderedDict()
_server = [0, 0]

class Event(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    platform: Literal["web", "ios", "android"]
    kind: Literal["screen", "api"]
    target: Literal["home", "submissions", "cover_queue", "cover_history", "vehicle", "changes", "vehicle_covers", "app_config"]
    cohort: Literal["first", "warm", "network"]
    outcome: Literal["ok", "failed", "cancelled", "refused"]
    ms: float = Field(ge=0, le=120000, allow_inf_nan=False)

class Batch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    events: list[Event] = Field(min_length=1, max_length=16)

def enabled():
    return os.getenv("CLIENT_PERF_ENABLED", "").lower() == "true"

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
    if row[1] >= MAX_BATCHES_PER_USER or _server[1] >= MAX_BATCHES_PER_MINUTE:
        return False
    row[1] += 1
    _server[1] += 1
    return True

def record(batch: Batch):
    for event in batch.events:
        key = "/".join((event.platform, event.kind, event.target, event.cohort, event.outcome))
        meter.add(key, {"ok": 200, "failed": 500, "cancelled": 499, "refused": 403}[event.outcome], event.ms)
