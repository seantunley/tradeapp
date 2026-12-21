"""Compare authenticated hot paths on disposable stores. Only work and payload budgets gate CI."""
import asyncio
import base64
import io
import os
import random
import uuid
from datetime import datetime, timedelta, timezone
from statistics import median
from time import perf_counter, time

import asyncpg
import pytest
from PIL import Image

import docstore
import governance
from core import live_changes, scale_store, session_family
from core.auth import sign_token
from services import home_analytics, home_rollups
from test_api_core import auth, pytestmark, run  # noqa: F401


def _cars():
    rng = random.Random(1304)
    now = datetime.now(timezone.utc)
    for i in range(180):
        data = io.BytesIO()
        Image.frombytes("RGB", (160, 120), rng.randbytes(160 * 120 * 3)).save(data, "JPEG")
        yield {"id": f"card-{i}", "reference": f"TEST-{i}", "dealership_id": "DB", "dealer_id": "ub",
               "created_at": (now - timedelta(seconds=i + 1)).isoformat(), "status": "pending",
               "make_name": "Fixture", "seeking_cover": True, "year": 2024,
               "thumbnail": "data:image/jpeg;base64," + base64.b64encode(data.getvalue()).decode()}


def test_capacity_costs(monkeypatch):
    if not os.getenv("TEST_SCALE_REDIS_URL"):
        pytest.skip("Needs disposable Redis")
    monkeypatch.delenv("TRADEAPP_SCALE_REDIS_URL", raising=False)
    monkeypatch.setenv("TRADEAPP_SCALE_NAMESPACE", "cost-" + uuid.uuid4().hex)
    monkeypatch.setattr(home_analytics, "_make_cache", {})
    monkeypatch.setattr(live_changes, "_profiles", live_changes._profiles.copy())
    reads, signals = [], []

    def watch(method):
        async def measured(conn, sql, *args, **kwargs):
            if sql.lstrip().upper().startswith(("SELECT", "WITH")):
                reads.append(1)
            return await method(conn, sql, *args, **kwargs)
        return measured

    async def scenario(api, _tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.delete_one({"id": "sub-b"})
        cars = list(_cars())
        await db.submissions.insert_many(cars)
        await db.cover_offers.insert_many([
            {"id": "offer-" + c["id"], "submission_id": c["id"], "agent_user_id": "ua", "price_zar": 100000,
             "created_at": c["created_at"], "updated_at": c["created_at"], "status": "active"} for c in cars[60:120]])
        await db.cover_declines.insert_many([
            {"submission_id": c["id"], "agent_user_id": "ua", "declined_at": c["created_at"]} for c in cars[120:]])

        async def signed_in(uid, email):
            fid, sid = session_family.new_id(), session_family.new_id()
            await db.session_families.insert_one({"id": fid, "user_id": uid, "deadline": time() + 3600,
                                                  "current_sid": sid, "revoked_at": None})
            return auth(sign_token(uid, email, "dealer", amr=("pwd", "otp"), fid=fid, sid=sid))

        agent = await signed_in("ua", "a@example.com")
        owner = await signed_in("ub", "b@example.com")
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        for name in ("fetch", "fetchrow", "fetchval", "fetchmany"):
            monkeypatch.setattr(asyncpg.Connection, name, watch(getattr(asyncpg.Connection, name)))

        async def measure(name, paths, headers=agent, samples=5, follow=None):
            timings, queries, mgets = [], [], []
            for i in range(samples + 1):
                reads.clear()
                signals.clear()
                start = perf_counter()
                responses = await asyncio.gather(*(api.get(path, headers=headers) for path in paths))
                if follow:
                    responses.append(await api.get(follow, headers=headers))
                elapsed = 1000 * (perf_counter() - start)
                for response in responses:
                    response.raise_for_status()
                if i:  # omit handler, pool and store warm-up
                    timings.append(elapsed)
                    queries.append(len(reads))
                    mgets.append(len(signals))
            body = sum(len(r.content) for r in responses)
            wire = sum(r.num_bytes_downloaded for r in responses)
            accept = sum(len(r.request.headers["accept"]) for r in responses)
            print(f"{name} (n={samples}) median {median(timings):.2f} ms, {median(queries)} SQL reads, "
                  f"{median(mgets)} MGET, {body} JSON bytes, {wire} encoded body bytes, {accept} Accept bytes")
            return [r.json() for r in responses], wire, queries

        try:
            # Authenticate normally to register this exact family for the single-process poll.
            (await api.get("/api/dealer/home-analytics", headers=agent)).raise_for_status()
            local, _, counts = await measure("poll local", ["/api/changes"], samples=20)
            # The local poll must neither wake PostgreSQL nor outlive revocation.
            assert local[0]["version"] and max(counts) == 0
            revoked = await signed_in("ub", "b@example.com")
            (await api.get("/api/dealer/home-analytics", headers=revoked)).raise_for_status()
            assert (await api.get("/api/changes", headers=revoked)).json()["version"]
            await db.session_families.update_many({"user_id": "ub"}, {"$set": {"deadline": time() + 7200}})
            assert (await api.get("/api/changes", headers=revoked)).json()["version"]
            with monkeypatch.context() as expired:
                expired.setattr(session_family, "_now", lambda: time() + 3700)
                assert (await api.get("/api/changes", headers=revoked)).json() == {"version": None}
            with pytest.raises(RuntimeError, match="rollback"):
                async with docstore.transaction(db):
                    await db.session_families.update_many({"user_id": "ub"}, {"$set": {"revoked_at": time()}})
                    raise RuntimeError("rollback")
            assert (await api.get("/api/changes", headers=revoked)).json()["version"]
            await db.session_families.update_many({"user_id": "ub"}, {"$set": {"revoked_at": time()}})
            assert (await api.get("/api/changes", headers=revoked)).json() == {"version": None}
            owner = await signed_in("ub", "b@example.com")
            monkeypatch.setenv("TRADEAPP_SCALE_REDIS_URL", os.environ["TEST_SCALE_REDIS_URL"])
            client = scale_store.redis_client()
            original = client.mget

            async def mget(*args, **kwargs):
                signals.append(1)
                return await original(*args, **kwargs)

            monkeypatch.setattr(client, "mget", mget)
            shared, _, counts = await measure("poll shared", ["/api/changes"], samples=20)
            assert shared[0]["version"] and max(counts) <= 3

            full = ["/api/cover/submissions?worklist=1&personal=1", "/api/cover/mine", "/api/cover/declined-submissions"]
            pages = [path + ("&" if "?" in path else "?") + "window=40" for path in full]
            first = {**agent, "Accept": "application/json; thumbs=v1"}
            inline, inline_bytes, _ = await measure("Give Cover inline", full, first)
            cards, cards_bytes, _ = await measure("Give Cover first pages", pages, first)
            for before, after in zip(inline, cards, strict=True):
                assert len(before["submissions"]) == 60
                assert len(after["submissions"]) == 40 and after["has_more"]
                assert after["total"] == 60
                assert all(row.get("thumbnail_pending") and not row.get("thumbnail") for row in after["submissions"])
                assert {row["id"] for row in after["submissions"]} <= {row["id"] for row in before["submissions"]}
            visible = [r["id"] for r in cards[0]["submissions"][:12]]
            pictures = ["/api/cover/thumbnails?" + "&".join("ids=" + sid for sid in visible)]
            _, combined, _ = await measure("Give Cover pages then 12 pictures", pages, first, follow=pictures[0])
            assert combined < inline_bytes
            cold, image_bytes, _ = await measure("12 pictures", pictures, first)
            rows = cold[0]["submissions"]
            expected = {r["id"]: r["thumbnail"] for r in inline[0]["submissions"]}
            assert [r["id"] for r in rows] == visible
            assert all(r["thumbnail"] and r["thumbnail"] == expected[r["id"]] for r in rows)
            known = {**agent, "Accept": ".".join([first["Accept"], *(r["thumbnail_key"] for r in rows)])}
            warm, repeat_bytes, _ = await measure("12 pictures reused", pictures, known)
            assert [r["thumbnail_key"] for r in warm[0]["submissions"]] == [r["thumbnail_key"] for r in rows]
            assert all(r["thumbnail"] is None for r in warm[0]["submissions"])
            assert cards_bytes + image_bytes < inline_bytes and repeat_bytes + len(known["Accept"]) < image_bytes

            path = ["/api/dealer/home-analytics"]
            with monkeypatch.context() as direct:
                # Same shared-mode authentication, scope and leaderboard in both runs.
                direct.setattr(home_rollups, "read", home_analytics._compute)
                raw, _, before = await measure("Home direct", path, owner)
            reused, _, after = await measure("Home rollup", path, owner)
            assert not raw[0]["partial"] and raw[0]["current"] == reused[0]["current"]
            assert median(after) < median(before)
        finally:
            await home_rollups.close()
            await scale_store.close()

    run(monkeypatch, scenario)
