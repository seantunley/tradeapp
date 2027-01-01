"""Platform switches. Always read the authoritative row for privileged work."""
from typing import Literal, get_args

from core.db import db

Feature = Literal["cross_checks", "recon_voice", "live_video", "learning", "recording_intelligence"]
ROW = "ava-features"


async def read():
    row = await db.operations_settings.find_one({"_id": ROW})
    if row is None:
        return {"features": dict.fromkeys(get_args(Feature), True), "revision": 0}
    # Never turn a damaged or incomplete entry back on implicitly.
    return {"features": {name: row["features"].get(name) is True for name in get_args(Feature)},
            "revision": row["revision"]}


async def features():
    return (await read())["features"]


async def is_enabled(name: Feature):
    return (await features())[name]
