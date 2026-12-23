"""Real-app onboarding boundaries, using the existing isolated Postgres test harness."""
from datetime import datetime, timedelta, timezone

import docstore
from test_api_core import auth, pytestmark, run  # noqa: F401


def test_draft_submit_is_idempotent_and_admin_only(monkeypatch):
    from core import notify_outbox
    monkeypatch.setattr(notify_outbox, "kick", lambda: None)

    async def scenario(api, tokens, db):
        import governance
        monkeypatch.setattr(governance, "_db", db)
        await docstore.prepare(db, ["access_requests", "notify_outbox", "audit_events"])
        path = "/api/access-requests/draft"
        start = await api.post(path, json={"action": "start"})
        assert start.status_code == 200, start.text
        token = start.json()["token"]
        assert len(token) == 64
        row = await db.access_requests.find_one({"status": "draft"})
        assert row["draft_token_hash"] != token
        assert row["draft_payload_enc"].startswith("fe1:")
        data = {**start.json()["data"], "first_name": "Test", "tax_no": "1234567890"}
        saved = await api.post(path, json={"action": "save", "token": token, "revision": 0, "step": 1, "data": data})
        assert saved.status_code == 200, saved.text
        assert saved.json()["revision"] == 1
        assert (await api.post(path, json={"action": "read", "token": "a" * 64})).status_code == 404
        resumed = await api.post(path, json={"action": "read", "token": token})
        assert resumed.json()["data"]["tax_no"] == "1234567890"
        assert "no-store" in resumed.headers["cache-control"].split(", ")
        stale = await api.post(path, json={"action": "save", "token": token, "revision": 0, "step": 2, "data": data})
        assert stale.status_code == 409
        stale_delete = await api.post(path, json={"action": "discard", "token": token, "revision": 0})
        assert stale_delete.status_code == 409
        newer = await api.post(path, json={"action": "read", "token": token})
        assert newer.json()["revision"] == 1
        assert newer.json()["data"]["first_name"] == "Test"
        # #1499: a save whose answer was lost doesn't block the next one from the same window; another window's does.
        lost = lambda m, revision, step: api.post(path, headers={"Idempotency-Key": m}, json={  # noqa: E731
            "action": "save", "token": token, "revision": revision, "step": step, "data": data})
        assert [(await lost(f"window-a.{n}", 1, n)).json() for n in (1, 2)] == [{"revision": 2}, {"revision": 3}]
        for late in (await lost("window-a.1", 1, 5), await lost("window-b.1", 1, 5), await api.post(
                path, headers={"Idempotency-Key": "window-b.2"}, json={"action": "discard", "token": token, "revision": 1})):
            assert late.status_code == 409
        assert (await api.post(path, json={"action": "read", "token": token})).json()["step"] == 2
        assert "1234567890" not in str(await db.access_requests.find_one({"id": row["id"]}))
        payload = {
            "first_name": "Test", "surname": "Dealer", "dealership": "Example Motors", "email": "dealer@example.com",
            "mobile": "0821234567", "province": "Western Cape", "role": "Dealer principal",
            "draft_token": token, "draft_revision": 3,
            "onboarding": {"registered_name": "Example Motors Pty Ltd", "entity_type": "company",
                           "company_reg_no": "2020/123456/07", "vat_registered": "no", "tax_no": "1234567890",
                           "address": "1 Test Road", "regions": ["Western Cape"], "notifications": "email",
                           "privacy_acknowledged": True, "application_declaration": True},
        }
        endpoint = "/api/access-requests"
        invalid = await api.post(endpoint, json={**payload, "draft_revision": 0})
        assert invalid.status_code == 409
        sent = await api.post(endpoint, json=payload)
        assert sent.status_code == 201, sent.text
        assert sent.json()["reference"] == "AP-" + row["id"][:8].upper()  # a short reference, no detail (#727)
        ref = row["id"]
        repeat = await api.post(endpoint, json=payload)
        assert repeat.status_code == 201 and repeat.json()["reference"] == sent.json()["reference"]
        assert await db.access_requests.count_documents({}) == 1
        assert await db.notify_outbox.count_documents({"id": "access-request:" + ref}) == 1
        final = await db.access_requests.find_one({"id": ref})
        assert final["status"] == "new" and "draft_payload_enc" not in final
        assert "1234567890" not in str(final)
        assert await db.users.count_documents({}) == 3
        assert await db.dealerships.count_documents({}) == 2
        detail = "/api/admin/onboarding/" + ref
        assert (await api.get(detail)).status_code == 401
        assert (await api.get(detail, headers=auth(tokens["a"]))).status_code == 403
        assert (await api.get("/api/admin/onboarding", headers=auth(tokens["a"]))).status_code == 403
        other = await api.post(path, json={"action": "start"})
        assert other.status_code == 200
        queue = await api.get("/api/admin/onboarding", headers=auth(tokens["admin"]))
        assert queue.status_code == 200, queue.text
        assert "no-store" in queue.headers["cache-control"]
        assert [app["id"] for app in queue.json()["applications"]] == [ref]
        assert "1234567890" not in queue.text and "draft_token_hash" not in queue.text
        assert "onboarding_details_enc" not in queue.text
        # Cockpit > Accounts > Applications marks it as a full application and never lists the open draft.
        await docstore.prepare(db, ["users"])
        directory = await api.get("/api/admin/dealer-directory/applications", headers=auth(tokens["admin"]))
        assert directory.status_code == 200, directory.text
        listed = {app["id"]: app for app in directory.json()["applications"]}
        assert list(listed) == [ref] and listed[ref]["full_application"] is True
        assert "1234567890" not in directory.text and "draft_token_hash" not in directory.text
        admin =await api.get(detail, headers=auth(tokens["admin"]))
        assert admin.status_code == 200, admin.text
        assert admin.json()["application"]["tax_no"] == "1234567890"
        assert "no-store" in admin.headers["cache-control"].split(", ")
        assert token not in admin.text
        assert "1234567890" not in str(await db.notify_outbox.find_one({"id": "access-request:" + ref}))

    run(monkeypatch, scenario)


def test_verified_start_capacity_and_resume(monkeypatch):
    from routes import onboarding
    from test_turnstile_forms import WEB, configured

    configured(monkeypatch)
    monkeypatch.setattr(onboarding, "STARTS_PER_DAY", 2)
    monkeypatch.setattr(onboarding, "VERIFIED_RESERVE", 1)

    async def scenario(api, tokens, db):
        import governance
        monkeypatch.setattr(governance, "_db", db)
        await docstore.prepare(db, ["access_requests", "notify_outbox", "audit_events"])
        path = "/api/access-requests/draft"
        start = {"action": "start"}
        invalid = {**WEB, "X-Turnstile-Token": "good-login"}
        valid = {**WEB, "X-Turnstile-Token": "good-access_request"}
        assert (await api.post(path, json=start, headers=WEB)).status_code in (400, 403)
        assert (await api.post(path, json=start, headers=invalid)).status_code == 403
        assert await db.access_requests.count_documents({}) == 0
        assert (await api.post(path, json=start)).status_code == 200
        assert (await api.post(path, json=start)).status_code == 429
        web = await api.post(path, json=start, headers=valid)
        assert web.status_code == 200, web.text
        assert (await api.post(path, json=start, headers=valid)).status_code == 429
        resume = {"action": "read", "token": web.json()["token"]}
        assert (await api.post(path, json=resume, headers=WEB)).status_code == 200

    run(monkeypatch, scenario)


def test_expired_and_discarded_drafts_are_inaccessible(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        monkeypatch.setattr(governance, "_db", db)
        await docstore.prepare(db, ["access_requests", "notify_outbox", "audit_events"])
        path = "/api/access-requests/draft"
        started = await api.post(path, json={"action": "start"})
        assert started.status_code == 200, started.text
        token = started.json()["token"]
        discarded = await api.post(path, json={"action": "discard", "token": token})
        assert discarded.status_code == 200
        assert (await api.post(path, json={"action": "read", "token": token})).status_code == 404
        row = await db.access_requests.find_one({"status": "discarded"})
        assert "draft_payload_enc" not in row and "draft_token_hash" not in row
        second = await api.post(path, json={"action": "start"})
        assert second.status_code == 200
        await db.access_requests.update_one({"status": "draft"}, {"$set": {
            "purge_at": (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat(),
        }})
        assert (await api.post(path, json={"action": "read", "token": second.json()["token"]})).status_code == 404

    run(monkeypatch, scenario)
