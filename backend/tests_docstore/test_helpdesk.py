"""Real ASGI + disposable Postgres. No external delivery or issue creation."""
import asyncio
import json
from types import SimpleNamespace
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
    return f.getvalue()


def uploads(fields, data):
    return {"files": {"screenshot": ("support.jpg", data, "image/jpeg")}, "data": {"fields": json.dumps(fields)}}


def fake_store(monkeypatch):
    from core import photo_store, storage
    blobs = {}

    async def put_many(batch):
        blobs.update(batch)

    async def get(key):
        return blobs.get(key)

    monkeypatch.setattr(storage, "MEDIA_STORE", "r2")
    monkeypatch.setattr(storage, "configuration_problem", lambda: None)
    monkeypatch.setattr(photo_store, "BLOBS", SimpleNamespace(put_many=put_many, get=get, COLL="photo_blobs"))
    return blobs


async def submit(api, a, **kw):
    pic = kw.pop("screenshot", None)
    fields = {**NEW, **kw}
    r = await api.post(ROOT, headers=a, **(uploads(fields, pic) if pic else {"json": fields}))
    assert r.status_code == 200, r.text
    return r.json()


def test_isolation_notes_concurrent_claims_resolution_and_alerts(monkeypatch):
    async def scenario(api, tokens, db):
        a, b = auth(tokens["a"]), auth(tokens["b"])
        agent, lead = await team(db)
        blobs = fake_store(monkeypatch)
        first = await submit(api, a, screenshot=image())
        row = await db.helpdesk_images.find_one({"ticket_id": first["id"]})
        key = row["image_ref"]["original"]["key"]
        assert blobs[key][0].startswith(b"\xff\xd8") and "data" not in row
        from core import media_refs
        assert key in media_refs.keys(row[media_refs.ROW_REFS["helpdesk_images"]], strict=True)
        assert not await db.photo_blobs.count_documents({})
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
        assert await db.alerts.count_documents({"user_id": "ua"}) == 0
        for k, v in (("internal", True), ("priority", "high"), ("status", "resolved"), ("assignee_id", "agent")):
            assert (await api.post(path, headers=a, json={"version": 1, k: v})).status_code == 403
        claim = {"version": 1, "assignee_id": "agent"}
        replies = await asyncio.gather(*(api.post(path, headers=agent, json=claim) for _ in range(2)))
        assert sorted(r.status_code for r in replies) == [200, 409]
        note = {"version": 2, "internal": True, "message": "Staff only"}
        assert (await api.post(path, headers=strong("other", role=AGENT), **uploads(note, image()))).status_code == 403
        private = (await api.post(path, headers=agent, **uploads(note, image()))).json()
        eid = private["events"][-1]["id"]
        assert (await api.get(path + "/attachments/" + eid, headers=a)).status_code == 404
        after = (await api.get(path, headers=a)).json()
        assert "Staff only" not in str(after) and after["version"] == 1
        assert await db.alerts.count_documents({"user_id": "ua"}) == 0
        resolve = {"version": 3, "status": "resolved", "message": "Fixed now"}
        assert (await api.post(path, headers=agent, json=resolve)).json()["status"] == "resolved"
        reopen = {"version": 2, "reopen": True}
        assert (await api.post(path, headers=a, json=reopen)).json()["status"] == "open"
        assert await db.audit_events.count_documents({"event": "helpdesk.changed"}) == 5
        assert await db.alerts.count_documents({"user_id": "ua"}) == 1
        for coll in ("audit_events", "helpdesk_events", "notify_outbox", "alerts"):
            assert "Staff only" not in str(await db[coll].find({}).to_list(None))
        await db.users.update_one({"id": "ub"}, {"$set": {"dealership_id": "DA"}})
        assert (await api.get(path, headers=b)).status_code == 404
    with_governance(monkeypatch, scenario)


def test_the_same_message_sent_again_opens_one_ticket(monkeypatch):
    async def scenario(api, tokens, db):
        a, b = auth(tokens["a"]), auth(tokens["b"])
        await team(db)
        key = {"Idempotency-Key": "attempt-0001"}
        first, twin = await asyncio.gather(*(submit(api, {**a, **key}) for _ in range(2)))
        assert twin == first and len(first["events"]) == 1
        assert await db.notify_outbox.count_documents({"channel": "helpdesk_email"}) == 4  # one ticket's mail
        # Another message, another dealer and an older app without a key each open their own.
        ids = {t["id"] for t in [first, await submit(api, {**a, **key}, message="Something else"),
                                 await submit(api, {**b, **key}), await submit(api, a), await submit(api, a)]}
        assert len(ids) == 5 and await db.helpdesk_tickets.count_documents({}) == 5
        await db.helpdesk_tickets.update_many({"requester_id": "ub"}, {"$set": {"requester_id": "ua"}})
        for _ in range(5):
            await submit(api, a)
        assert (await api.post(ROOT, headers=a, json=NEW)).status_code == 429
        assert (await submit(api, {**a, **key}))["id"] == first["id"]  # at the day's limit a repeat still gets its ticket
    with_governance(monkeypatch, scenario)


def test_audit_failure_rolls_everything_back_and_rejects_bad_files(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        a = auth(tokens["a"])
        for img in ("not base64", "YQ=="):
            assert (await api.post(ROOT, headers=a, json={**NEW, "screenshot": img})).status_code == 422
        from core import storage
        monkeypatch.setattr(storage, "MEDIA_STORE", "postgres")
        assert (await api.post(ROOT, headers=a, **uploads(NEW, image()))).status_code == 503
        fake_store(monkeypatch)
        for data in (b"not an image", b"x" * (2 * 1024 * 1024 + 1)):
            assert (await api.post(ROOT, headers=a, **uploads(NEW, data))).status_code == 422
        original = governance.record

        async def refuse(event, *args, **kwargs):
            if event == "helpdesk.changed":
                raise RuntimeError("audit unavailable")
            await original(event, *args, **kwargs)

        monkeypatch.setattr(governance, "record", refuse)
        assert (await api.post(ROOT, headers=a, **uploads(NEW, image()))).status_code == 500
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

        async def remote(number=None, payload=None, *, preview=False):
            if preview:
                return {"number": number, "state": "open", "title": "Preview title"}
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
        assert await db.alerts.count_documents({"user_id": "ua"}) == 0
        second = await submit(api, a, category="feature")
        path = ROOT + "/" + second["id"]
        assert (await api.post(path + "/issue", headers=lead, json={**review, "title": "No response"})).status_code == 502
        assert (await api.post(path + "/issue", headers=lead, json={**review, "version": 2})).status_code == 409
        assert calls[-1][1]["labels"] == ["feature"] and len(calls) == 3
        linked = await api.post(path + "/link", headers=lead, json={"version": 2, "number": 9})
        assert linked.json()["issue_number"] == 9
        fields = {"version": linked.json()["version"], "number": 10}
        assert (await api.post(path + "/link", headers=agent, json=fields)).status_code == 403
        assert (await api.post(path + "/preview", headers=agent, json=fields)).status_code == 403
        preview = await api.post(path + "/preview", headers=lead, json=fields)
        assert preview.json()["title"] == "Preview title"
        updated = (await api.post(path + "/link", headers=lead, json=fields)).json()
        assert updated["issue_number"] == 10 and "#9" in updated["events"][-1]["action"]
        assert (await api.post(path + "/unlink", headers=lead, json={"version": fields["version"]})).status_code == 409
        unlinked = (await api.post(path + "/unlink", headers=lead, json={"version": updated["version"]})).json()
        assert not unlinked["issue_number"] and unlinked["events"][-1]["internal"]
        assert len((await api.get(path, headers=a)).json()["events"]) == 1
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


def test_staff_devices_hear_about_tickets_and_show_nothing_private(monkeypatch):
    """#1562: who is told, what a locked phone shows, the switch, the check at delivery and who may open it."""
    async def scenario(api, tokens, db):
        import push_direct
        from core import notify_outbox
        rang = []

        async def phone(client, token, title, body, extra):
            rang.append((token, title, body, extra))
            return True
        monkeypatch.setattr(push_direct, "_send_fcm", phone)

        async def told():
            rang.clear()
            for row in await db.notify_outbox.find({"channel": "helpdesk_push", "status": "pending"}).to_list(None):
                assert await notify_outbox.SENDERS["helpdesk_push"](row["to"], row["payload"])
                await db.notify_outbox.update_one({"id": row["id"]}, {"$set": {"status": "sent"}})
            return {(token, title) for token, title, _, _ in rang}

        a, other = auth(tokens["a"]), strong("other", role=AGENT)
        agent, lead = await team(db)
        for device, headers in (("agent", agent), ("lead", lead), ("other", other), ("dealer", a)):
            r = await api.post("/api/register-push", headers=headers, json={"platform": "android", "device_token": device})
            assert r.status_code == 201, r.text
        t = await submit(api, a)
        path = ROOT + "/" + t["id"]
        assert await told() == {(who, "New support ticket") for who in ("agent", "lead", "other")}
        assert {body for _, _, body, _ in rang} == {"Tap to see it."} and {x["app"] for *_, x in rang} == {"helpdesk"}
        assert not any(private in str(rang) for private in (NEW["subject"], NEW["message"], t["id"]))
        event = "/api/push/events/" + rang[0][3]["event_id"]
        assert (await api.get(event, headers=agent)).json()["action_url"] == "/helpdesk?ticket=" + t["id"]
        assert (await api.get(event, headers=a)).status_code == 404
        # Taking a ticket yourself is no news to anyone's phone. A reply goes to the assignee and the managers.
        await api.post(path, headers=agent, json={"version": 1, "assignee_id": "agent"})
        assert await told() == set()
        await api.post(path, headers=a, json={"version": 1, "message": "One more thing"})
        assert await told() == {("agent", "A dealer replied"), ("lead", "A dealer replied")}
        # Given to somebody else: that person only. Naming them again with a new priority assigns nothing.
        await api.post(path, headers=lead, json={"version": 3, "assignee_id": "other"})
        assert await told() == {("other", "Ticket assigned to you")}
        r = await api.post(path, headers=lead, json={"version": 4, "assignee_id": "other", "priority": "high"})
        assert r.json()["priority"] == "high" and await told() == set()
        # A device that hasn't registered for 30 days is left out; the app registers it at every start and sign-in.
        await db.push_tokens.update_one({"device_token": "other"}, {"$set": {"updated_at": "2026-01-01T00:00:00+00:00"}})
        await api.post(path, headers=lead, json={"version": 5, "assignee_id": ""})
        await api.post(path, headers=lead, json={"version": 6, "assignee_id": "other"})
        assert await told() == set()
        await api.post("/api/register-push", headers=other, json={"platform": "android", "device_token": "other"})
        await api.post(path, headers=lead, json={"version": 7, "assignee_id": ""})
        await api.post(path, headers=lead, json={"version": 8, "assignee_id": "other"})
        assert await told() == {("other", "Ticket assigned to you")}
        # The switch is the staff's own, and only theirs. Someone suspended after the notice was queued gets nothing.
        choices = "/api/notifications/preferences"
        assert list((await api.get(choices, headers=other)).json()["catalog"]) == ["helpdesk_tickets"]
        for headers in (a, auth(tokens["admin"])):
            assert "helpdesk_tickets" not in (await api.get(choices, headers=headers)).json()["catalog"]
        await api.put(choices, headers=other, json={"preferences": {"helpdesk_tickets": False}})
        await api.post(path, headers=a, json={"version": 2, "message": "Any news?"})
        await db.users.update_one({"id": "lead"}, {"$set": {"active": False}})
        assert await told() == set()
        assert not await db.alerts.count_documents({"user_id": {"$in": ["agent", "lead", "other"]}})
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
        # Repository visibility is controlled by the owner, outside the helpdesk.
        assert [(req.method, str(req.url)) for req in requests] == [("POST", issues.URL)]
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


def test_staff_correct_the_category_but_never_strand_a_linked_issue(monkeypatch):
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        agent, _ = await team(db)
        tid = (await submit(api, a, category="general"))["id"]
        path = ROOT + "/" + tid
        assert (await api.post(path, headers=a, json={"version": 1, "category": "bug"})).status_code == 403
        note = {"version": 1, "category": "bug", "internal": True, "message": "A note"}
        assert (await api.post(path, headers=agent, json=note)).status_code == 422
        r = await api.post(path, headers=agent, json={"version": 1, "category": "bug"})
        assert r.status_code == 200 and r.json()["category"] == "bug"
        last = r.json()["events"][-1]
        assert last["internal"] and last["action"] == "Category changed from general to bug"
        assert (await api.post(path, headers=agent, json={"version": 1, "category": "billing"})).status_code == 409
        seen = (await api.get(path, headers=a)).json()
        assert seen["category"] == "bug" and seen["version"] == 1 and len(seen["events"]) == 1
        # Linked, or a request to the issue service not settled yet: it stays something an issue can be linked to.
        for held in ({"issue_number": 9}, {"issue_number": None, "issue_claim": "c"}):
            await db.helpdesk_tickets.update_one({"id": tid}, {"$set": held})
            v = (await api.get(path, headers=agent)).json()["version"]
            assert (await api.post(path, headers=agent, json={"version": v, "category": "billing"})).status_code == 409
            other = "feature" if held["issue_number"] else "bug"
            assert (await api.post(path, headers=agent, json={"version": v, "category": other})).json()["category"] == other
    with_governance(monkeypatch, scenario)


def test_private_assignment_priority_and_combined_reply(monkeypatch):
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        _, lead = await team(db)
        ticket = await submit(api, a)
        path = ROOT + "/" + ticket["id"]
        query = {"id": ticket["id"]}
        due = "2020-01-01T00:00:00+00:00"
        await db.helpdesk_tickets.update_one(query, {"$set": {"due_at": due}})
        for version, change in enumerate(({"assignee_id": "agent"}, {"priority": "high"}), 1):
            result = await api.post(path, headers=lead, json={"version": version, **change})
            assert result.json()["overdue"] and result.json()["status"] == "open"
            assert (await db.helpdesk_tickets.find_one(query))["due_at"] == due
        visible = (await api.get(path, headers=a)).json()
        assert visible["version"] == 1 and "priority" not in visible and len(visible["events"]) == 1
        assert not await db.alerts.count_documents({"user_id": "ua"})
        result = await api.post(path, headers=lead, json={"version": 3, "priority": "low", "message": "Please try now"})
        assert result.json()["events"][-2]["internal"]
        visible = (await api.get(path, headers=a)).json()
        assert visible["status"] == "waiting" and "Priority" not in str(visible)
        assert visible["version"] == 2 and await db.alerts.count_documents({"user_id": "ua"}) == 1
        assert (await db.helpdesk_tickets.find_one(query))["due_at"] != due
        await api.post(path, headers=a, json={"version": 2, "message": "Thanks for checking"})
        assert await db.alerts.count_documents({"user_id": "ua"}) == 1
    with_governance(monkeypatch, scenario)
