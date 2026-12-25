"""Dealer applications after #968: "Needs information" with the applicant's answer (#724), and the applicant's
receipt, a one-time link to continue on another device and the optional email check (#727). Through the app and the
outbox with a faked mail server, as test_notification_emails does."""
import re

from test_api_core import auth
from test_notification_emails import _email_on, _switch_email_on
from test_notifications_stage1 import _drain, _install, db_only
from test_onboarding_decisions import _application, _prepare
from test_threat import with_governance

DRAFT = "/api/access-requests/draft"
REPLY = "/api/access-requests/reply"
APPLICATION = {
    "first_name": "Test", "surname": "Dealer", "dealership": "Example Motors", "email": "dealer@example.com",
    "mobile": "0821234567", "province": "Western Cape", "role": "Dealer principal",
    "onboarding": {"registered_name": "Example Motors Pty Ltd", "entity_type": "company",
                   "company_reg_no": "2020/123456/07", "vat_registered": "no", "tax_no": "1234567890",
                   "address": "1 Test Road", "regions": ["Western Cape"], "notifications": "email",
                   "privacy_acknowledged": True, "application_declaration": True},
}
FIELDS = {k: v for k, v in APPLICATION.items() if k != "onboarding"} | APPLICATION["onboarding"]


async def _start(api, **fields):
    start = await api.post(DRAFT, json={"action": "start", "data": {**FIELDS, **fields}})
    assert start.status_code == 200, start.text
    return start.json()


def _secret(cap, name):
    """The one-time secret in the last email's link fragment."""
    found = re.search(name + r"=([a-f0-9]{64})", cap.messages[-1].html)
    assert found, cap.messages[-1].html
    return found.group(1)


@db_only
def test_needs_information_round_trip(monkeypatch):
    mail, cap = _email_on(monkeypatch)

    async def scenario(api, tokens, db):
        from test_threat import strong
        await _prepare(monkeypatch, db)
        await _install(api)
        await _switch_email_on(db)
        admin = strong()
        ref = await _application(db)
        path = f"/api/admin/onboarding/{ref}/request-info"
        assert (await api.post(path, json={"message": "x"})).status_code == 401
        assert (await api.post(path, headers=auth(tokens["a"]), json={"message": "x"})).status_code == 403
        assert (await api.post(path, headers=admin, json={"message": "<b>"})).status_code == 422
        asked = await api.post(path, headers=admin, json={"message": "Please upload proof of address.\nThanks."})
        assert asked.status_code == 200, asked.text
        assert asked.json() == {"status": "needs_info", "applicant_emailed": True}
        await _drain()
        outbox = await db.notify_outbox.find_one({"id": {"$regex": "^info:"}}, {"_id": 0})
        msg = cap.messages[-1]
        # The email carries no question and no live link in the queue; the link's secret is in the fragment.
        assert "proof of address" not in msg.html and "token=" not in str(outbox)
        assert "https://app.tradeapp.example/application-reply#token=" in msg.html
        grant = _secret(cap, "token")
        row = await db.access_requests.find_one({"id": ref}, {"_id": 0})
        assert row["status"] == "needs_info" and grant not in str(row) and "proof of address" not in str(row)
        # It is listed as waiting, and can be filtered.
        waiting = (await api.get("/api/admin/dealer-directory/applications?status=needs_info", headers=admin)).json()
        assert [a["id"] for a in waiting["applications"]] == [ref]
        fresh = (await api.get("/api/admin/dealer-directory/applications?status=new", headers=admin)).json()
        assert ref not in str(fresh)
        # The applicant reads the question and answers once.
        read = await api.post(REPLY, json={"action": "read", "token": grant})
        assert read.status_code == 200 and read.json()["question"] == "Please upload proof of address.\nThanks."
        assert read.json()["reference"] == "AP-" + ref[:8].upper() and "no-store" in read.headers["cache-control"]
        assert (await api.post(REPLY, json={"action": "send", "token": grant, "message": ""})).status_code == 422
        sent = await api.post(REPLY, json={"action": "send", "token": grant, "message": "Uploaded it, see attached."})
        assert sent.status_code == 200, sent.text
        again = await api.post(REPLY, json={"action": "send", "token": grant, "message": "Again"})
        assert again.status_code == 404 and (await api.post(REPLY, json={"action": "read", "token": grant})).status_code == 404
        detail = (await api.get(f"/api/admin/onboarding/{ref}", headers=admin)).json()
        assert detail["status"] == "new" and len(detail["history"]) == 1
        entry = detail["history"][0]
        assert entry["message"].startswith("Please upload") and entry["reply"] == "Uploaded it, see attached."
        listed = (await api.get("/api/admin/dealer-directory/applications?status=new", headers=admin)).json()
        assert [a["answered"] for a in listed["applications"] if a["id"] == ref] == [True]
        support = await db.notify_outbox.find_one({"id": {"$regex": "^access-request-reply:"}}, {"_id": 0})
        assert "Example" not in str(support) and "Uploaded it" not in str(support)
        named = {e["event"] for e in await db.audit_events.find({"op": "event"}, {"_id": 0, "event": 1}).to_list(None)}
        assert {"application.info_requested", "application.info_received"} <= named
        # Asked again, then declined while waiting: the new link stops working.
        await api.post(path, headers=admin, json={"message": "One more thing"})
        await _drain()
        second = _secret(cap, "token")
        declined = await api.post(f"/api/admin/onboarding/{ref}/decline", headers=admin, json={"reason": "No"})
        assert declined.status_code == 200
        assert (await api.post(REPLY, json={"action": "read", "token": second})).status_code == 404

    with_governance(monkeypatch, scenario)


@db_only
def test_asking_without_email_still_marks_it_and_says_so(monkeypatch):
    async def scenario(api, tokens, db):
        from test_threat import strong
        await _prepare(monkeypatch, db)
        ref = await _application(db)
        short = await _application(db, full=False, email="short@example.com", dealership="Short Motors")
        res = await api.post(f"/api/admin/onboarding/{ref}/request-info", headers=strong(), json={"message": "Why?"})
        assert res.json() == {"status": "needs_info", "applicant_emailed": False}
        refused = await api.post(f"/api/admin/onboarding/{short}/request-info", headers=strong(), json={"message": "?"})
        assert refused.status_code == 400
        accepted = await api.post(f"/api/admin/onboarding/{ref}/accept", headers=strong(), json={})
        assert accepted.status_code == 200, accepted.text  # still decidable while waiting

    with_governance(monkeypatch, scenario)


@db_only
def test_receipt_once_with_a_short_reference_and_no_details(monkeypatch):
    mail, cap = _email_on(monkeypatch)

    async def scenario(api, tokens, db):
        await _prepare(monkeypatch, db)
        await _install(api)
        await _switch_email_on(db)
        start = await _start(api)
        payload = {**APPLICATION, "draft_token": start["token"], "draft_revision": 0, "document_ids": []}
        first = await api.post("/api/access-requests", json=payload)
        repeat = await api.post("/api/access-requests", json=payload)
        assert first.status_code == 201 and repeat.json()["reference"] == first.json()["reference"]
        assert first.json()["receipt"] is True
        await _drain()
        row = await db.access_requests.find_one({"email": "dealer@example.com"}, {"_id": 0, "id": 1})
        receipts = await db.notification_deliveries.find({"event": "application_received"}, {"_id": 0}).to_list(5)
        return first.json()["reference"], row["id"], receipts

    ref, row_id, receipts = with_governance(monkeypatch, scenario)
    assert ref == "AP-" + row_id[:8].upper() and len(receipts) == 1 and receipts[0]["status"] == "accepted"
    msg = cap.messages[-1]
    assert msg.subject == "We have your TradeApp application" and ref in msg.text and "Example Motors" in msg.text
    assert "1234567890" not in msg.html and "0821234567" not in msg.html


@db_only
def test_a_resume_link_moves_the_draft_once(monkeypatch):
    mail, cap = _email_on(monkeypatch)

    async def scenario(api, tokens, db):
        await _prepare(monkeypatch, db)
        await _install(api)
        await _switch_email_on(db)
        start = await _start(api, email="")
        old = start["token"]
        no_address = await api.post(DRAFT, json={"action": "send_link", "token": old})
        assert no_address.status_code == 422
        saved = await api.post(DRAFT, json={"action": "save", "token": old, "revision": 0, "step": 1,
                                            "data": {**FIELDS, "email": "Dealer@Example.com"}})
        assert saved.status_code == 200
        assert (await api.post(DRAFT, json={"action": "send_link", "token": old})).json() == {"sent": True}
        assert (await api.post(DRAFT, json={"action": "send_link", "token": old})).status_code == 429  # a minute apart
        await _drain()
        assert mail.sent == ["dealer@example.com"]
        assert "https://app.tradeapp.example/onboarding#resume=" in cap.messages[-1].html
        grant = _secret(cap, "resume")
        row = await db.access_requests.find_one({"draft_token_hash": {"$exists": True}}, {"_id": 0})
        assert "dealer@example.com" not in str(row).lower() and grant not in str(row)
        moved = await api.post(DRAFT, json={"action": "resume", "grant": grant})
        assert moved.status_code == 200, moved.text
        body = moved.json()
        assert body["token"] != old and body["step"] == 1 and body["data"]["email"] == "Dealer@Example.com"
        assert body["verified_email"] == "Dealer@Example.com"  # the link proved the address
        assert (await api.post(DRAFT, json={"action": "read", "token": old})).status_code == 404
        assert (await api.post(DRAFT, json={"action": "resume", "grant": grant})).status_code == 404
        assert (await api.post(DRAFT, json={"action": "read", "token": body["token"]})).status_code == 200
        with_token = await api.post(DRAFT, json={"action": "resume", "grant": grant, "token": body["token"]})
        assert with_token.status_code == 400

    with_governance(monkeypatch, scenario)


@db_only
def test_email_check_is_off_by_default_and_enforced_when_on(monkeypatch):
    mail, cap = _email_on(monkeypatch)

    async def scenario(api, tokens, db):
        await _prepare(monkeypatch, db)
        await _install(api)
        await _switch_email_on(db)
        start = await _start(api)
        assert start["email_verification"] is False
        monkeypatch.setenv("ONBOARDING_EMAIL_VERIFICATION", "true")
        token = start["token"]
        read = (await api.post(DRAFT, json={"action": "read", "token": token})).json()
        assert read["email_verification"] is True and read["verified_email"] == ""
        payload = {**APPLICATION, "draft_token": token, "draft_revision": 0, "document_ids": []}
        assert (await api.post("/api/access-requests", json=payload)).status_code == 422
        assert (await api.post(DRAFT, json={"action": "send_code", "token": token})).json() == {"sent": True}
        await _drain()
        code = re.search(r"is (\d{6})\.", cap.messages[-1].text).group(1)
        row = await db.access_requests.find_one({"draft_token_hash": {"$exists": True}}, {"_id": 0})
        assert code not in str({k: v for k, v in row.items() if k != "draft_payload_enc"})
        wrong = "000000" if code != "000000" else "111111"
        bad = await api.post(DRAFT, json={"action": "verify_email", "token": token, "code": wrong})
        assert bad.status_code == 400
        tries = (await db.access_requests.find_one({"id": row["id"]}, {"_id": 0, "email_code_tries": 1}))
        assert tries["email_code_tries"] == 1  # a wrong code is counted, though the request was refused
        good = await api.post(DRAFT, json={"action": "verify_email", "token": token, "code": code})
        assert good.status_code == 200 and good.json()["verified_email"] == "dealer@example.com"
        assert (await api.post(DRAFT, json={"action": "verify_email", "token": token, "code": code})).status_code == 400
        sent = await api.post("/api/access-requests", json=payload)
        assert sent.status_code == 201, sent.text
        detail = (await api.get(f"/api/admin/onboarding/{row['id']}", headers=auth(tokens["admin"]))).json()
        assert detail["email_confirmed"] is True

    with_governance(monkeypatch, scenario)


@db_only
def test_a_code_stops_after_five_wrong_tries(monkeypatch):
    mail, cap = _email_on(monkeypatch)

    async def scenario(api, tokens, db):
        await _prepare(monkeypatch, db)
        await _install(api)
        await _switch_email_on(db)
        token = (await _start(api))["token"]
        await api.post(DRAFT, json={"action": "send_code", "token": token})
        await _drain()
        code = re.search(r"is (\d{6})\.", cap.messages[-1].text).group(1)
        wrong = "000000" if code != "000000" else "111111"
        for _ in range(5):
            await api.post(DRAFT, json={"action": "verify_email", "token": token, "code": wrong})
        late = await api.post(DRAFT, json={"action": "verify_email", "token": token, "code": code})
        assert late.status_code == 400 and "run out" in late.json()["detail"]

    with_governance(monkeypatch, scenario)


def _no_gap(monkeypatch):
    from core import onboarding
    monkeypatch.setattr(onboarding, "SEND_GAP_S", 0)


async def _save_email(api, token, email):
    revision = (await api.post(DRAFT, json={"action": "read", "token": token})).json()["revision"]
    saved = await api.post(DRAFT, json={"action": "save", "token": token, "revision": revision, "step": 1,
                                        "data": {**FIELDS, "email": email}})
    assert saved.status_code == 200, saved.text


@db_only
def test_a_link_to_an_old_address_proves_nothing_about_the_new_one(monkeypatch):
    """#1264 review P1: a resume link sent to A must not move the draft, or confirm B, once the address is B."""
    mail, cap = _email_on(monkeypatch)
    _no_gap(monkeypatch)

    async def scenario(api, tokens, db):
        await _prepare(monkeypatch, db)
        await _install(api)
        await _switch_email_on(db)
        monkeypatch.setenv("ONBOARDING_EMAIL_VERIFICATION", "true")
        token = (await _start(api, email="a@example.com"))["token"]
        assert (await api.post(DRAFT, json={"action": "send_link", "token": token})).json() == {"sent": True}
        await _drain()
        old_link = _secret(cap, "resume")
        # Saved as B: the link to A is revoked in the same write, before any new email is asked for.
        await _save_email(api, token, "b@example.com")
        refused = await api.post(DRAFT, json={"action": "resume", "grant": old_link})
        assert refused.status_code == 404  # the save revoked it
        # A code for B asked for (and queued, not entered): the link to A is revoked outright.
        assert (await api.post(DRAFT, json={"action": "send_code", "token": token})).json() == {"sent": True}
        row = await db.access_requests.find_one({"draft_token_hash": {"$exists": True}}, {"_id": 0})
        assert "resume_grant_hash" not in row and "email_verified_fp" not in row
        # Back to A: the old link still proves nothing, and nothing confirmed B.
        await _save_email(api, token, "a@example.com")
        assert (await api.post(DRAFT, json={"action": "resume", "grant": old_link})).status_code == 404
        read = (await api.post(DRAFT, json={"action": "read", "token": token})).json()
        assert read["verified_email"] == ""
        await _drain()  # the code for B: its address is no longer the draft's, so it is not sent
        assert mail.sent == ["a@example.com"]
        skipped = await db.notification_deliveries.find_one({"event": "application_email_code"}, {"_id": 0})
        assert skipped["status"] == "skipped"
        # A link used twice at once: exactly one wins.
        import asyncio
        assert (await api.post(DRAFT, json={"action": "send_link", "token": token})).json() == {"sent": True}
        await _drain()
        fresh = _secret(cap, "resume")
        both = await asyncio.gather(api.post(DRAFT, json={"action": "resume", "grant": fresh}),
                                    api.post(DRAFT, json={"action": "resume", "grant": fresh}))
        assert sorted(r.status_code for r in both) == [200, 404]

    with_governance(monkeypatch, scenario)


@db_only
def test_changing_the_address_and_back_never_revives_old_links_or_codes(monkeypatch):
    """#1264 review: A to B to A with no email asked for in between: A's delivered link and code, and an email for A
    still queued, all stay dead, and the address is no longer confirmed. A used request can't be minted again."""
    mail, cap = _email_on(monkeypatch)
    _no_gap(monkeypatch)

    async def scenario(api, tokens, db):
        from core import onboarding
        await _prepare(monkeypatch, db)
        await _install(api)
        await _switch_email_on(db)
        token = (await _start(api, email="a@example.com"))["token"]
        await api.post(DRAFT, json={"action": "send_code", "token": token})
        await _drain()
        code = re.search(r"is (\d{6})\.", cap.messages[-1].text).group(1)
        await api.post(DRAFT, json={"action": "send_link", "token": token})
        await _drain()
        link = _secret(cap, "resume")
        await api.post(DRAFT, json={"action": "send_link", "token": token})  # queued, not yet sent
        await _save_email(api, token, "b@example.com")
        await _save_email(api, token, "a@example.com")
        assert (await api.post(DRAFT, json={"action": "verify_email", "token": token, "code": code})).status_code == 400
        assert (await api.post(DRAFT, json={"action": "resume", "grant": link})).status_code == 404
        sent = len(cap.messages)
        await _drain()
        assert len(cap.messages) == sent  # the queued email for A is skipped
        # Confirmed, then A to B to A: the confirmation is gone too.
        await api.post(DRAFT, json={"action": "send_code", "token": token})
        await _drain()
        code = re.search(r"is (\d{6})\.", cap.messages[-1].text).group(1)
        ok = await api.post(DRAFT, json={"action": "verify_email", "token": token, "code": code})
        assert ok.json()["verified_email"] == "a@example.com"
        await _save_email(api, token, "b@example.com")
        await _save_email(api, token, "a@example.com")
        assert (await api.post(DRAFT, json={"action": "read", "token": token})).json()["verified_email"] == ""
        # A used link's request is spent.
        await api.post(DRAFT, json={"action": "send_link", "token": token})
        await _drain()
        row = await db.access_requests.find_one({"draft_token_hash": {"$exists": True}}, {"_id": 0})
        request, delivery = row["resume_request"], row["resume_claim"]["delivery"]
        assert (await api.post(DRAFT, json={"action": "resume", "grant": _secret(cap, "resume")})).status_code == 200
        assert await onboarding.issue_link(row["id"], "a@example.com", "resume", request, delivery) is None

    with_governance(monkeypatch, scenario)


@db_only
def test_send_counts_outlive_a_decision_and_the_purge(monkeypatch):
    """#1264 review: an application decided or purged within the day still counts its emails to the daily limits."""
    mail, cap = _email_on(monkeypatch)
    _no_gap(monkeypatch)

    async def scenario(api, tokens, db):
        from test_threat import strong
        from routes.access_requests import purge_expired
        await _prepare(monkeypatch, db)
        await _install(api)
        await _switch_email_on(db)
        first = (await _start(api))["token"]
        for _ in range(3):
            assert (await api.post(DRAFT, json={"action": "send_code", "token": first})).status_code == 200
        payload = {**APPLICATION, "draft_token": first, "draft_revision": 0, "document_ids": []}
        assert (await api.post("/api/access-requests", json=payload)).status_code == 201
        row = await db.access_requests.find_one({"email": "dealer@example.com"}, {"_id": 0, "id": 1})
        declined = await api.post(f"/api/admin/onboarding/{row['id']}/decline", headers=strong(), json={"reason": "No"})
        assert declined.status_code == 200, declined.text
        await db.access_requests.update_one({"id": row["id"]}, {"$set": {"purge_at": "2000-01-01T00:00:00+00:00"}})
        await purge_expired()
        assert await db.access_requests.find_one({"id": row["id"]}, {"_id": 0, "id": 1}) is None
        kept = await db.access_requests.find_one({"status": "send_log"}, {"_id": 0})
        assert len(kept["email_send_log"]) == 3 and set(kept) <= {"id", "status", "created_at", "email_send_log",
                                                                    "last_send_at", "purge_at"}
        second = (await _start(api))["token"]
        assert [(await api.post(DRAFT, json={"action": "send_code", "token": second})).status_code
                for _ in range(3)] == [200, 200, 429]  # 3 + 2 = 5 to this address
        # Email-count rows are not applications: a full day's worth leaves submissions open.
        from routes.access_requests import ALL_PER_DAY
        await db.access_requests.insert_many([{**kept, "id": f"{kept['id'][:-4]}{i:04d}"} for i in range(ALL_PER_DAY)])
        payload = {**APPLICATION, "email": "other@example.com", "draft_token": second, "draft_revision": 0,
                   "document_ids": []}
        assert (await api.post("/api/access-requests", json=payload)).status_code == 201
        # A kept application whose sends are all a day old loses its send log at the daily run.
        other = await db.access_requests.find_one({"email": "other@example.com"}, {"_id": 0, "id": 1, "email_send_log": 1})
        assert len(other["email_send_log"]) == 2
        await db.access_requests.update_one({"id": other["id"]}, {"$set": {"last_send_at": "2000-01-01T00:00:00+00:00"}})
        await purge_expired()
        assert "email_send_log" not in await db.access_requests.find_one({"id": other["id"]}, {"_id": 0})

    with_governance(monkeypatch, scenario)


@db_only
def test_only_the_newest_request_gets_a_working_link_or_code(monkeypatch):
    """#1264 review P2: an older email still queued, a duplicate, or a retry by another delivery mints nothing."""
    mail, cap = _email_on(monkeypatch)
    _no_gap(monkeypatch)

    async def scenario(api, tokens, db):
        from core import onboarding
        await _prepare(monkeypatch, db)
        await _install(api)
        await _switch_email_on(db)
        token = (await _start(api))["token"]
        for _ in range(2):  # two asks before anything goes: only the second email is sent
            assert (await api.post(DRAFT, json={"action": "send_link", "token": token})).json() == {"sent": True}
        await _drain()
        assert len(cap.messages) == 1
        statuses = sorted(d["status"] for d in await db.notification_deliveries.find(
            {"event": "application_resume"}, {"_id": 0, "status": 1}).to_list(5))
        assert statuses == ["accepted", "skipped"]
        row = await db.access_requests.find_one({"draft_token_hash": {"$exists": True}}, {"_id": 0})
        request, delivery = row["resume_request"], row["resume_claim"]["delivery"]
        # Another delivery for the same request gets nothing; the claiming delivery's own retry may mint again.
        assert await onboarding.issue_link(row["id"], "dealer@example.com", "resume", request, "other") is None
        assert await onboarding.issue_link(row["id"], "dealer@example.com", "resume", "stale", delivery) is None
        again = await onboarding.issue_link(row["id"], "dealer@example.com", "resume", request, delivery)
        assert again and (await api.post(DRAFT, json={"action": "resume", "grant": _secret(cap, "resume")})).status_code == 404
        assert (await api.post(DRAFT, json={"action": "resume", "grant": again})).status_code == 200
        # Codes: the older of two queued codes is never sent.
        token = (await _start(api, email="c@example.com"))["token"]
        for _ in range(2):
            assert (await api.post(DRAFT, json={"action": "send_code", "token": token})).json() == {"sent": True}
        await _drain()
        assert mail.sent.count("c@example.com") == 1

    with_governance(monkeypatch, scenario)


@db_only
def test_a_reply_link_is_bound_to_the_newest_question(monkeypatch):
    """#1264 review P2: a question's email still queued when a newer question is asked is never sent."""
    mail, cap = _email_on(monkeypatch)

    async def scenario(api, tokens, db):
        from test_threat import strong
        await _prepare(monkeypatch, db)
        await _install(api)
        await _switch_email_on(db)
        admin = strong()
        ref = await _application(db)
        path = f"/api/admin/onboarding/{ref}/request-info"
        await api.post(path, headers=admin, json={"message": "First question"})
        await api.post(path, headers=admin, json={"message": "Second question"})
        await _drain()
        assert len(cap.messages) == 1  # the first question's email is not sent: its link would answer the second
        grant = _secret(cap, "token")
        read = await api.post(REPLY, json={"action": "read", "token": grant})
        assert read.json()["question"] == "Second question"
        # A third question replaces the link; the delivered one stops working.
        await api.post(path, headers=admin, json={"message": "Third question"})
        assert (await api.post(REPLY, json={"action": "read", "token": grant})).status_code == 404
        await _drain()
        third = _secret(cap, "token")
        assert (await api.post(REPLY, json={"action": "send", "token": third, "message": "Done"})).status_code == 200
        assert (await api.post(REPLY, json={"action": "send", "token": third, "message": "Again"})).status_code == 404

    with_governance(monkeypatch, scenario)


@db_only
def test_daily_email_limits_count_every_send(monkeypatch):
    """#1264 review P2: per address 5 and per caller 10 a day, across drafts; changing the saved address or asking
    from another draft never hides an earlier send."""
    mail, cap = _email_on(monkeypatch)
    _no_gap(monkeypatch)

    async def scenario(api, tokens, db):
        await _prepare(monkeypatch, db)
        await _install(api)
        await _switch_email_on(db)

        async def send(token):
            return (await api.post(DRAFT, json={"action": "send_code", "token": token})).status_code

        first = (await _start(api, email="a@example.com"))["token"]
        second = (await _start(api, email="a@example.com"))["token"]
        assert [await send(first) for _ in range(3)] == [200, 200, 200]
        assert [await send(second) for _ in range(2)] == [200, 200]  # the 5th to A
        assert await send(second) == 429  # the 6th to A, from another draft
        await _save_email(api, second, "c@example.com")
        assert await send(second) == 200  # C is a new address: sends 6 from this caller
        await _save_email(api, second, "a@example.com")
        assert await send(second) == 429  # switching back doesn't forget A's five
        third = (await _start(api, email="d@example.com"))["token"]
        assert [await send(third) for _ in range(4)] == [200, 200, 200, 200]  # the 10th from this caller
        assert await send(third) == 429  # the 11th

    with_governance(monkeypatch, scenario)


@db_only
def test_without_email_nothing_is_promised(monkeypatch):
    async def scenario(api, tokens, db):
        await _prepare(monkeypatch, db)
        token = (await _start(api))["token"]
        assert (await api.post(DRAFT, json={"action": "send_link", "token": token})).status_code == 503
        assert (await api.post(DRAFT, json={"action": "send_code", "token": token})).status_code == 503

    with_governance(monkeypatch, scenario)
