"""Real ASGI + disposable Postgres. No external delivery or issue creation."""
import asyncio
import base64
import io

from PIL import Image

from test_api_core import auth, pytestmark  # noqa: F401
from test_threat import strong, with_governance

ROOT = "/api/helpdesk/tickets"
NEW = {"category": "bug", "subject": "Unusual image", "message": "Private customer text"}
AGENT = "helpdesk_agent"
MANAGER = "helpdesk_manager"


async def team(db):
    for uid, role in (("agent", AGENT), ("lead", MANAGER), ("other", AGENT)):
        await db.users.insert_one({"id": uid, "email": uid + "@example.org", "role": role,
                                   "dealer_info": {"first_name": uid}, "active": True})
    return strong("agent", role=AGENT), strong("lead", role=MANAGER)


def image():
    f = io.BytesIO()
    Image.new("RGB", (20, 18)).save(f, "PNG")
    return base64.b64encode(f.getvalue()).decode()


async def submit(api, a, **kw):
    r = await api.post(ROOT, headers=a, json={**NEW, **kw})
    assert r.status_code == 200, r.text
    return r.json()


def test_isolation_notes_concurrent_claims_resolution_and_alerts(monkeypatch):
    async def scenario(api, tokens, db):
        a, b = auth(tokens["a"]), auth(tokens["b"])
        agent, lead = await team(db)
        first = await submit(api, a, screenshot=image())
        path = ROOT + "/" + first["id"]
        pic = path + "/attachments/" + first["events"][0]["id"]
        assert (await api.get(pic, headers=b)).status_code == 404
        assert (await api.get(path, headers=b)).status_code == 404
        assert (await api.get(path, headers=auth(tokens["admin"]))).status_code == 403
        assert not (await api.get(ROOT, headers=b)).json()["tickets"]
        assert (await api.get(pic, headers=agent)).content.startswith(b"\xff\xd8")
        assert (await api.get(ROOT + "?view=unassigned", headers=lead)).json()["counts"]["bug"] == 1
        assert "requester" not in first and "issue_number" not in first
        assert await db.notify_outbox.count_documents({"channel": "helpdesk_email"}) == 4
        assert await db.alerts.count_documents({"user_id": "ua"}) == 1
        for k, v in (("internal", True), ("priority", "high"), ("status", "resolved"), ("assignee_id", "agent")):
            assert (await api.post(path, headers=a, json={"version": 1, k: v})).status_code == 403
        claim = {"version": 1, "assignee_id": "agent"}
        replies = await asyncio.gather(*(api.post(path, headers=agent, json=claim) for _ in range(2)))
        assert sorted(r.status_code for r in replies) == [200, 409]
        note = {"version": 2, "internal": True, "message": "Staff only", "screenshot": image()}
        assert (await api.post(path, headers=strong("other", role=AGENT), json=note)).status_code == 403
        private = (await api.post(path, headers=agent, json=note)).json()
        eid = private["events"][-1]["id"]
        assert (await api.get(path + "/attachments/" + eid, headers=a)).status_code == 404
        after = (await api.get(path, headers=a)).json()
        assert "Staff only" not in str(after) and after["version"] == 2
        assert await db.alerts.count_documents({"user_id": "ua"}) == 2
        resolve = {"version": 3, "status": "resolved", "message": "Fixed now"}
        assert (await api.post(path, headers=agent, json=resolve)).json()["status"] == "resolved"
        reopen = {"version": 3, "reopen": True}
        assert (await api.post(path, headers=a, json=reopen)).json()["status"] == "open"
        assert await db.audit_events.count_documents({"event": "helpdesk.changed"}) == 5
        assert await db.alerts.count_documents({"user_id": "ua"}) == 4
        for coll in ("audit_events", "helpdesk_events", "notify_outbox", "alerts"):
            assert "Staff only" not in str(await db[coll].find({}).to_list(None))
        await db.users.update_one({"id": "ub"}, {"$set": {"dealership_id": "DA"}})
        assert (await api.get(path, headers=b)).status_code == 404
    with_governance(monkeypatch, scenario)


def test_audit_failure_rolls_everything_back_and_rejects_bad_files(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        a = auth(tokens["a"])
        for img in ("not base64", "YQ=="):
            assert (await api.post(ROOT, headers=a, json={**NEW, "screenshot": img})).status_code == 422
        original = governance.record

        async def refuse(event, *args, **kwargs):
            if event == "helpdesk.changed":
                raise RuntimeError("audit unavailable")
            await original(event, *args, **kwargs)

        monkeypatch.setattr(governance, "record", refuse)
        assert (await api.post(ROOT, headers=a, json={**NEW, "screenshot": image()})).status_code == 500
        for coll in ("helpdesk_tickets", "helpdesk_events", "helpdesk_images", "notify_outbox", "alerts"):
            assert await db[coll].count_documents({}) == 0
    with_governance(monkeypatch, scenario)


def test_public_does_not_bind_accounts_or_grant_access(monkeypatch):
    async def scenario(api, tokens, db):
        lead = (await team(db))[1]
        form = {"category": "mfa", "message": "Locked out", "email": "a@example.com"}
        for status in (200, 200, 429):
            r = await api.post("/api/helpdesk/public", json=form)
            assert r.status_code == status, r.text
            if status == 200:
                assert r.json() == {"ok": True}
        assert (await api.get(ROOT, headers=auth(tokens["a"]))).json()["tickets"] == []
        assert (await api.get(ROOT, headers=lead)).json()["counts"]["new"] == 2
        assert (await api.post("/api/helpdesk/public", json={**form, "category": "bug"})).status_code == 422
        assert await db.alerts.count_documents({}) == 0
    with_governance(monkeypatch, scenario)


def test_reviewed_issues_are_private_and_retry_safe(monkeypatch):
    async def scenario(api, tokens, db):
        from routes import helpdesk_issues as issues
        from fastapi import HTTPException
        a = auth(tokens["a"])
        agent, lead = await team(db)
        tid = (await submit(api, a))["id"]
        path = ROOT + "/" + tid
        review = {"version": 1, "title": "Broken image", "description": "Photo does not render."}
        monkeypatch.delenv("HELPDESK_GITHUB_TOKEN", raising=False)
        assert (await api.post(path + "/issue", headers=lead, json=review)).status_code == 503
        calls = []

        async def remote(number=None, payload=None):
            calls.append((number, payload))
            if payload and payload["title"] == "No response":
                raise HTTPException(502, "unknown")
            return (number, "closed") if number else (172, "open")

        monkeypatch.setattr(issues, "configured", lambda: True)
        monkeypatch.setattr(issues, "remote", remote)
        for unauthorized in (a, agent, auth(tokens["admin"])):
            assert (await api.post(path + "/issue", headers=unauthorized, json=review)).status_code == 403
        assert (await api.post(path + "/issue", headers=lead, json={**review, "title": "a@example.org"})).status_code == 422
        r = await api.post(path + "/issue", headers=lead, json=review)
        assert r.status_code == 200, r.text
        assert r.json()["issue_number"] == 172
        assert calls == [(None, {"title": review["title"], "body": review["description"], "labels": ["bug"]})]
        assert (await api.post(path + "/issue", headers=lead, json=review)).status_code == 409
        sync = await api.post(path + "/sync", headers=lead, json={"version": r.json()["version"]})
        assert sync.json()["issue_state"] == "closed" and sync.json()["status"] == "new"
        visible = (await api.get(path, headers=a)).json()
        assert "issue_number" not in visible and visible["version"] == 1 and len(visible["events"]) == 1
        assert await db.alerts.count_documents({"user_id": "ua"}) == 1
        second = await submit(api, a, category="feature")
        path = ROOT + "/" + second["id"]
        assert (await api.post(path + "/issue", headers=lead, json={**review, "title": "No response"})).status_code == 502
        assert (await api.post(path + "/issue", headers=lead, json={**review, "version": 2})).status_code == 409
        assert calls[-1][1]["labels"] == ["feature"] and len(calls) == 3
        linked = await api.post(path + "/link", headers=lead, json={"version": 2, "number": 9})
        assert linked.json()["issue_number"] == 9
    with_governance(monkeypatch, scenario)


def test_delivery_rechecks_suspension_and_staff_access(monkeypatch):
    async def scenario(api, tokens, db):
        from core import helpdesk, util
        calls = []

        async def deliver(**kw):
            calls.append(kw)
            return True

        monkeypatch.setattr(util, "send_email", deliver)
        await team(db)
        t = await submit(api, auth(tokens["a"]))
        assert await helpdesk.push_allowed(["ua"], t["id"])
        async def mail(uid):
            row = await db.notify_outbox.find_one({"channel": "helpdesk_email", "to": uid})
            return await helpdesk.send_notice(uid, row["payload"])
        assert await mail("ua") and await mail("lead")
        assert len(calls) == 2 and NEW["message"] not in str(calls)
        await db.users.update_one({"id": "lead"}, {"$set": {"active": False}})
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"active": False}})
        assert not await helpdesk.push_allowed(["ua"], t["id"])
        assert await mail("ua") and await mail("lead") and len(calls) == 2
    with_governance(monkeypatch, scenario)


def test_issue_transport_rejects_pr_and_redirects_and_never_includes_ticket_fields(monkeypatch):
    import httpx
    import pytest
    from fastapi import HTTPException
    from routes import helpdesk_issues as issues

    async def check():
        requests = []
        replies = [
            httpx.Response(201, json={"number": 17, "url": issues.URL + "/17", "state": "open"}),
            httpx.Response(200, json={"number": 17, "url": issues.URL + "/17", "state": "open", "pull_request": {}}),
            httpx.Response(302, headers={"Location": "https://example.invalid/other"}),
            httpx.Response(403),
        ]

        def handler(request):
            requests.append(request)
            return replies.pop(0)

        original = httpx.AsyncClient
        monkeypatch.setattr(issues, "configured", lambda: "synthetic")
        monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: original(transport=httpx.MockTransport(handler), **kw))
        assert await issues.remote(payload={"title": "Synthetic example"}) == (17, "open")
        for _ in range(2):
            with pytest.raises(HTTPException):
                await issues.remote(number=17)
        with pytest.raises(issues.Refused):
            await issues.remote(payload={"title": "Test rejection"})
        assert len(requests) == 4 and all(req.url.host == "api.github.com" for req in requests)
        assert all(NEW["message"].encode() not in req.content for req in requests)
    asyncio.run(check())


def test_staff_watermark_read_audit_quota_and_body_limit(monkeypatch):
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        agent, lead = await team(db)
        endpoint = "/api/helpdesk/updates"
        assert (await api.get(endpoint, headers=a)).status_code == 403
        assert (await api.get(endpoint, headers=agent)).json() == {"latest": None}
        t = await submit(api, a)
        assert (await api.get(endpoint, headers=lead)).json() == {"latest": t["updated_at"]}
        path = ROOT + "/" + t["id"]
        assert (await api.get(path, headers=agent)).status_code == 200
        assert await db.audit_events.count_documents({"event": "helpdesk.viewed", "actor_id": "agent"}) == 1
        public = "/api/helpdesk/public"
        assert (await api.post(public, json={"message": "x" * 20000})).status_code == 413
        from core import turnstile
        monkeypatch.setattr(turnstile, "IS_PRODUCTION", True)
        monkeypatch.setattr(turnstile, "TURNSTILE_SECRET", "")
        form = {"category": "password", "message": "Cannot reset", "email": "dealer@example.org"}
        assert (await api.post(public, json=form)).status_code == 503
    with_governance(monkeypatch, scenario)
