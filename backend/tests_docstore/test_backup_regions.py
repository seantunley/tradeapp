"""Location is optional metadata. Inventory and retry have separate failure semantics."""
import asyncio
from os import environ
from unittest.mock import AsyncMock, patch

from core import backup_providers as sources

NOW = 1800000000


def test_neon_location_and_schedule_are_from_the_project_and_branch():
    async def request(method, url, token):
        if url.endswith("/snapshots"):
            return {"snapshots": []}
        if url.endswith("/backup_schedule"):
            return {"schedule": [{"retention_seconds": 604800}]}
        return {"project": {"region_id": "aws-eu-central-1", "history_retention_seconds": 21600}}

    with patch.dict(environ, BACKUP_NEON_OPS_PROJECT="unit", BACKUP_NEON_OPS_BRANCH="test",
                    BACKUP_NEON_OPS_TOKEN="unit"), patch.object(sources, "request", request):
        data, events = asyncio.run(sources.neon("ops", NOW))
    assert not events
    assert data["location"] == "Frankfurt"
    assert data["retention_days"] == 7 and data["history"] == 21600
    assert sources.source_region(sources.NEON_REGIONS, "unexpected provider text") == {}
    assert sources.source_region(sources.RAILWAY_REGIONS, {"unknown": True}) == {}


def test_railway_reads_source_region_in_the_inventory_query():
    request = AsyncMock(return_value={"data": {"copies": [], "plans": [],
                                               "volumeInstance": {"region": "europe-west4-drams3a"}}})
    with patch.dict(environ, BACKUP_RAILWAY_TOKEN="unit", BACKUP_RAILWAY_REDIS_VOLUME="cache"), \
            patch.object(sources, "request", request):
        data, events = asyncio.run(sources.railway("redis", NOW))
    assert data == {"location": "Amsterdam", "latest": None, "count": 0, "schedules": 0}
    assert not events and request.await_count == 1
    assert request.await_args.kwargs["json"] == {"query": sources.LOCATED_VOLUME, "variables": {"v": "cache"}}


def test_railway_retries_only_inventory_when_location_is_unavailable():
    for rejected in (sources.Denied(), {"errors": [{"message": "field unavailable"}]}):
        request = AsyncMock(side_effect=[rejected, {"data": {"copies": [{"id": "db", "createdAt": NOW}],
                                                             "plans": [{"kind": "DAILY"}]}}])
        with patch.dict(environ, BACKUP_RAILWAY_TOKEN="unit", BACKUP_RAILWAY_BILLING_VOLUME="billing"), \
                patch.object(sources, "request", request):
            data, events = asyncio.run(sources.railway("billing", NOW))
        assert data == {"latest": NOW, "count": 1, "schedules": 1}
        assert len(events) == 1
        assert [call.kwargs["json"]["query"] for call in request.await_args_list] == [
            sources.LOCATED_VOLUME, sources.VOLUME]


def test_railway_capture_has_no_region_lookup_or_retry():
    request = AsyncMock(side_effect=sources.Denied())
    with patch.dict(environ, BACKUP_RAILWAY_RETRY_TOKEN="unit", BACKUP_RAILWAY_REDIS_VOLUME="cache"), \
            patch.object(sources, "request", request):
        try:
            asyncio.run(sources.railway("redis", NOW, retry=True))
        except sources.Denied:
            pass
        else:
            raise AssertionError("Denied capture must fail")
    assert request.await_count == 1
    assert request.await_args.kwargs["json"]["query"] == sources.RETRY
