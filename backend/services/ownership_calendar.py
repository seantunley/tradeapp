"""Supplier-local service windows. Store instants in UTC, civil days in Johannesburg."""
from datetime import date, datetime, time, timedelta, timezone
from zlib import crc32

from pydantic import BaseModel, ConfigDict, Field, model_validator

from core.util import SAST

CALENDAR_ID = "ownership-service-calendar"
WAIT = timedelta(minutes=15)


class Hours(BaseModel):
    model_config = ConfigDict(extra="forbid")
    start: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    end: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")

    @model_validator(mode="after")
    def valid(self):
        if self.end <= self.start or datetime.strptime(self.end, "%H:%M") - datetime.strptime(self.start, "%H:%M") < 2 * WAIT:
            raise ValueError("Each service window must allow at least 30 minutes on the same day")
        return self


class Calendar(BaseModel):
    model_config = ConfigDict(extra="forbid")
    weekdays: Hours | None = Hours(start="08:00", end="17:00")
    saturday: Hours | None = Hours(start="08:00", end="13:00")
    sunday: Hours | None = None
    closed_dates: list[date] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def available(self):
        if not (self.weekdays or self.saturday or self.sunday):
            raise ValueError("At least one service window is required")
        return self

    def window(self, day: date):
        hours = self.weekdays if day.weekday() < 5 else self.saturday if day.weekday() == 5 else self.sunday
        if not hours or day in self.closed_dates:
            return None
        return tuple(datetime.combine(day, time.fromisoformat(t), SAST).astimezone(timezone.utc)
                     for t in (hours.start, hours.end))

    def is_open(self, at: datetime) -> bool:
        window = self.window(at.astimezone(SAST).date())
        return bool(window and window[0] <= at < window[1])

    def next_open(self, at: datetime) -> datetime:
        day = at.astimezone(SAST).date()
        while True:
            window = self.window(day)
            if window and window[0] > at:
                return window[0]
            day += timedelta(days=1)

    def schedule(self, since: datetime, key: str = "") -> tuple[datetime, datetime | None]:
        """A check needs a continuous 15-minute window. Closing time is exclusive."""
        window = self.window(since.astimezone(SAST).date())
        if window and window[0] <= since and since + WAIT < window[1]:
            return since + WAIT, None
        opening = self.next_open(since)
        # Stable across retries and replicas. Do not bunch all overnight work at 08:15.
        spread = crc32(key.encode()) % 300 if key else 0
        return opening + WAIT + timedelta(seconds=spread), opening


async def read_calendar(db) -> tuple[Calendar, int]:
    row = await db.operations_settings.find_one({"id": CALENDAR_ID}, {"_id": 0, "calendar": 1, "revision": 1}) or {}
    return Calendar.model_validate(row.get("calendar", {})), row.get("revision", 0)


def plan(calendar: Calendar, revision: int, since: datetime, key: str, phase: int) -> dict:
    """Phase 0 describes an outstanding original order, never permission to order again."""
    due, resumes = calendar.schedule(since, key)
    if phase == 0 and not resumes:
        # First delivery can take 30 minutes. Avoid polling through closing.
        window = calendar.window(since.astimezone(SAST).date())
        if window and due + WAIT > window[1]:
            due, resumes = calendar.schedule(window[1], key)
    return {"open": phase != 0, "phase": phase, "since": since.isoformat(),
            "calendar_revision": revision, "due_at": due.isoformat(),
            "resumes_at": resumes.isoformat() if resumes else None,
            "deadline_at": (due + WAIT).isoformat()}
