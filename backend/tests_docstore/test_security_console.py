"""Operations console, Security (routes/security_ops.py, routes/security_operators.py): only a security operator with a
passkey or authenticator-code sign-in in the last 10 minutes can act (no password fallback), the operator is
re-checked under a lock, another admin needs a second operator's approval, and every change commits with its reason
in the audit record. The overview pages without skipping findings that share a time, and says when a list is cut."""
import asyncio
import time

from test_api_core import URL, auth, pytestmark  # noqa: F401  (pytestmark: skip without a database)
from test_threat import CONFIRM, as_dealer, detection_on, passkey, strong, with_governance  # noqa: F401

USERS = "/api/operations/security/users"


async def add_admin(db, uid, operator=True):
    await db.users.insert_one({"id": uid, "email": f"{uid}@example.com", "role": "admin", "active": True,
                               "security_operator": operator})


def test_security_console_is_admin_only(monkeypatch):
    async def scenario(api, tokens, db):
        return [(await api.request(m, u, headers=as_dealer(tokens), json={**CONFIRM, "enabled": True, "target_id": "ub",
                                                                        "action": "lock"})).status_code for m, u in (
            ("GET", "/api/operations/security"), ("POST", f"{USERS}/ub/unlock"),
            ("POST", "/api/operations/security/addresses/1.2.3.4/release"),
            ("POST", "/api/operations/security/events/e1/close"), ("POST", "/api/operations/security/approvals"),
            ("PUT", "/api/admin/users/ub/security-operator"))]

    assert with_governance(monkeypatch, scenario) == [403] * 6


def test_actions_need_a_reason_and_a_recent_passkey_or_authenticator_code(monkeypatch):
    async def scenario(api, tokens, db):
        url = f"{USERS}/ua/sign-out"
        no_body = (await api.post(url, headers=strong())).status_code
        blank = (await api.post(url, headers=strong(), json={"reason": "  "})).status_code
        too_long = (await api.post(url, headers=strong(), json={"reason": "x" * 501})).status_code
        # A password session, even with the right password sent again, is not enough: there is no fallback.
        password = await api.post(url, headers=auth(tokens["admin"]), json={**CONFIRM, "password": "Correct-Horse-1"})
        old = (await api.post(url, headers=strong(age=3600), json=CONFIRM)).status_code
        pwd_amr = (await api.post(url, headers=strong(amr=("pwd",)), json=CONFIRM)).status_code
        otp = (await api.post(url, headers=strong(amr=("pwd", "otp")), json=CONFIRM)).status_code
        hwk = (await api.post(url, headers=strong(), json=CONFIRM)).status_code
        audited = await db.audit_events.find({"event": "security.sign-out"}, {"_id": 0}).to_list(None)
        return no_body, blank, too_long, password, old, pwd_amr, otp, hwk, audited

    no_body, blank, too_long, password, old, pwd_amr, otp, hwk, audited = with_governance(monkeypatch, scenario)
    assert no_body == 422 and blank == 422 and too_long == 422
    assert password.status_code == 403 and password.json() == {"step_up": "mfa",
                                                                "detail": "Confirm with your passkey or authenticator code"}
    assert old == 403 and pwd_amr == 403 and otp == 200 and hwk == 200
    assert len(audited) == 2 and audited[0]["details"]["reason"] == CONFIRM["reason"]


def test_only_a_security_operator_acts_and_a_revoked_one_is_refused_at_once(monkeypatch):
    async def scenario(api, tokens, db):
        await add_admin(db, "adm2", operator=False)
        not_operator = await api.post(f"{USERS}/ua/sign-out", headers=strong("adm2"), json=CONFIRM)
        # Granting: another admin, strong sign-in, a reason; never yourself; only to an admin.
        own = (await api.put("/api/admin/users/adm/security-operator", headers=strong(),
                             json={"enabled": False, "reason": "r"})).status_code
        weak = (await api.put("/api/admin/users/adm2/security-operator", headers=auth(tokens["admin"]),
                              json={"enabled": True, "reason": "r"})).status_code
        dealer = (await api.put("/api/admin/users/ua/security-operator", headers=strong(),
                                json={"enabled": True, "reason": "r"})).status_code
        grant = (await api.put("/api/admin/users/adm2/security-operator", headers=strong(),
                               json={"enabled": True, "reason": "on call"})).status_code
        acts = (await api.post(f"{USERS}/ua/sign-out", headers=strong("adm2"), json=CONFIRM)).status_code
        # adm2's session stays open, but the permission is re-read on every action.
        revoke = (await api.put("/api/admin/users/adm2/security-operator", headers=strong(),
                                json={"enabled": False, "reason": "off call"})).status_code
        revoked = (await api.post(f"{USERS}/ua/sign-out", headers=strong("adm2"), json=CONFIRM)).status_code
        await db.users.update_one({"id": "adm"}, {"$set": {"security_locked_at": "2026-12-01T00:00:00+00:00"}})
        locked_actor = (await api.post(f"{USERS}/ua/sign-out", headers=strong(), json=CONFIRM)).status_code
        audit = await db.audit_events.find({"event": {"$in": ["security.operator_granted", "security.operator_removed"]}},
                                           {"_id": 0}).sort("at", 1).to_list(None)
        return not_operator, own, weak, dealer, grant, acts, revoke, revoked, locked_actor, audit

    not_operator, own, weak, dealer, grant, acts, revoke, revoked, locked_actor, audit = with_governance(monkeypatch, scenario)
    assert not_operator.status_code == 403 and "operator" in not_operator.json()["detail"]
    assert own == 400 and weak == 403 and dealer == 409 and grant == 200 and acts == 200
    assert revoke == 200 and revoked == 403
    assert locked_actor == 401  # a locked admin's session is refused before anything else
    assert [a["event"] for a in audit] == ["security.operator_granted", "security.operator_removed"]
    assert audit[0]["details"]["reason"] == "on call"


def test_another_admin_needs_a_second_operators_approval(monkeypatch):
    async def scenario(api, tokens, db):
        await add_admin(db, "adm2")
        await add_admin(db, "adm3")
        lock = f"{USERS}/adm2/lock"
        self_lock = (await api.post(f"{USERS}/adm/lock", headers=strong(), json=CONFIRM)).status_code
        unapproved = (await api.post(lock, headers=strong(), json=CONFIRM)).status_code
        # Approving yourself: neither approving an action on your own account, nor naming yourself as the second.
        own_account = (await api.post("/api/operations/security/approvals", headers=strong("adm2"),
                                      json={"target_id": "adm2", "action": "lock", "reason": "r"})).status_code
        await api.post("/api/operations/security/approvals", headers=strong(),
                       json={"target_id": "adm2", "action": "lock", "reason": "r"})
        self_approved = (await api.post(lock, headers=strong(), json={**CONFIRM, "second_approver_id": "adm"})).status_code
        weak_approval = (await api.post("/api/operations/security/approvals", headers=auth(tokens["admin"]),
                                        json={"target_id": "adm2", "action": "lock", "reason": "r"})).status_code
        ok = await api.post("/api/operations/security/approvals", headers=strong("adm3"),
                            json={"target_id": "adm2", "action": "sign-out", "reason": "compromised laptop"})
        wrong_action = (await api.post(lock, headers=strong(), json={**CONFIRM, "second_approver_id": "adm3"})).status_code
        signout = f"{USERS}/adm2/sign-out"
        approved = (await api.post(signout, headers=strong(), json={**CONFIRM, "second_approver_id": "adm3"})).status_code
        reused = (await api.post(signout, headers=strong(), json={**CONFIRM, "second_approver_id": "adm3"})).status_code
        await api.post("/api/operations/security/approvals", headers=strong("adm3"),
                       json={"target_id": "adm2", "action": "lock", "reason": "r"})
        await db.security_approvals.update_many({}, {"$set": {"expires_at": "2026-01-01T00:00:00+00:00"}})
        expired = (await api.post(lock, headers=strong(), json={**CONFIRM, "second_approver_id": "adm3"})).status_code
        audit = await db.audit_events.find_one({"event": "security.sign-out"}, {"_id": 0})
        return self_lock, unapproved, own_account, self_approved, weak_approval, ok, wrong_action, approved, reused, expired, audit

    (self_lock, unapproved, own_account, self_approved, weak_approval, ok, wrong_action, approved, reused, expired,
     audit) = with_governance(monkeypatch, scenario)
    assert self_lock == 400 and unapproved == 409 and own_account == 400 and self_approved == 409
    assert weak_approval == 403 and ok.status_code == 200
    assert wrong_action == 409 and approved == 200 and reused == 409 and expired == 409
    assert audit["details"]["second_approver_id"] == "adm3" and audit["details"]["approval_id"] == ok.json()["approval_id"]


def test_two_admins_locking_each_other_at_once_never_both_win(monkeypatch):
    async def scenario(api, tokens, db):
        await add_admin(db, "adm2")
        await add_admin(db, "adm3")
        for target in ("adm", "adm2"):
            await api.post("/api/operations/security/approvals", headers=strong("adm3"),
                           json={"target_id": target, "action": "lock", "reason": "r"})
        body = {**CONFIRM, "second_approver_id": "adm3"}
        race = await asyncio.gather(api.post(f"{USERS}/adm2/lock", headers=strong("adm"), json=body),
                                    api.post(f"{USERS}/adm/lock", headers=strong("adm2"), json=body))
        locked = await db.users.count_documents({"role": "admin", "security_locked_at": {"$nin": [None, ""]}})
        return sorted(r.status_code for r in race), locked, await db.audit_events.count_documents({"event": "security.lock"})

    race, locked, audited = with_governance(monkeypatch, scenario)
    assert race[0] == 200 and race[1] in (401, 403) and locked == 1 and audited == 1


def test_closing_a_finding_needs_a_reason_and_strong_sign_in_and_is_audited(monkeypatch):
    async def scenario(api, tokens, db):
        from datetime import datetime, timezone
        await db.security_events.insert_one({"id": "e1", "at": datetime.now(timezone.utc), "signal": "rate",
                                             "severity": "medium", "status": "open", "path": "/api/x", "ip": "1.2.3.4"})
        url = "/api/operations/security/events/e1/close"
        no_reason = (await api.post(url, headers=strong())).status_code
        weak = (await api.post(url, headers=auth(tokens["admin"]), json=CONFIRM)).status_code
        ok = (await api.post(url, headers=strong(), json=CONFIRM)).status_code
        again = (await api.post(url, headers=strong(), json=CONFIRM)).status_code
        ev = await db.security_events.find_one({"id": "e1"}, {"_id": 0})
        audit = await db.audit_events.find({"event": "security.event_closed"}, {"_id": 0}).to_list(None)
        return no_reason, weak, ok, again, ev, audit

    no_reason, weak, ok, again, ev, audit = with_governance(monkeypatch, scenario)
    assert no_reason == 422 and weak == 403 and ok == 200 and again == 404
    assert ev["status"] == "closed" and ev["closed_by"] == "adm" and ev["closed_reason"] == CONFIRM["reason"]
    assert len(audit) == 1 and audit[0]["details"]["reason"] == CONFIRM["reason"]


def test_overview_counts_are_exact_and_paging_skips_no_tied_findings(monkeypatch):
    async def scenario(api, tokens, db):
        from datetime import datetime, timedelta, timezone
        t0 = datetime.now(timezone.utc).replace(microsecond=0)
        # 260 findings in 26 distinct times: ten share each time, so a page boundary always falls inside a tie.
        await db.security_events.insert_many([
            {"id": f"e{n:03d}", "at": t0 - timedelta(seconds=n // 10), "signal": "rate", "severity": "medium",
             "status": "open" if n % 2 else "closed", "path": "/api/x", "ip": "203.0.113.1"} for n in range(260)])
        await db.users.insert_many([{"id": f"lk{n}", "email": f"lk{n}@example.com", "role": "dealer",
                                     "security_locked_at": "2026-12-01T00:00:00+00:00"} for n in range(205)])
        h, seen, pages, cursor = strong(), [], 0, None
        while True:
            r = await api.get("/api/operations/security", params={"limit": 75, **({"cursor": cursor} if cursor else {})},
                              headers=h)
            body = r.json()
            seen += [e["id"] for e in body["events"]]
            pages += 1
            cursor = body["next_cursor"]
            if not cursor:
                break
        too_big = (await api.get("/api/operations/security?limit=500", headers=h)).status_code
        bad = (await api.get("/api/operations/security?cursor=nonsense", headers=h)).status_code
        return r, body, seen, pages, too_big, bad

    r, body, seen, pages, too_big, bad = with_governance(monkeypatch, scenario)
    assert body["summary"]["events"] == 260 and body["summary"]["open"] == 130  # not capped at the page size
    assert len(seen) == 260 and len(set(seen)) == 260 and pages == 4  # none skipped, none repeated
    assert body["summary"]["locked_users"] == 205 and len(body["restricted_users"]) == 200
    assert body["truncated"] == {"restricted_users": True, "blocked_addresses": False}
    assert body["mode"] == "enforce"
    assert "no-store" in r.headers["cache-control"] and too_big == 422 and bad == 422


def test_concurrent_actions_and_stale_sessions(monkeypatch):
    async def scenario(api, tokens, db):
        both = await asyncio.gather(api.post(f"{USERS}/ua/lock", headers=strong(), json=CONFIRM),
                                    api.post(f"{USERS}/ua/sign-out", headers=strong(), json=CONFIRM))
        user = await db.users.find_one({"id": "ua"}, {"_id": 0})
        audited = await db.audit_events.count_documents({"event": {"$in": ["security.lock", "security.sign-out"]}})
        await db.users.update_one({"id": "adm"}, {"$set": {"sessions_valid_from": time.time() + 1}})
        stale = (await api.post(f"{USERS}/ua/unlock", headers=strong(), json=CONFIRM)).status_code
        return [r.status_code for r in both], user, audited, stale

    both, user, audited, stale = with_governance(monkeypatch, scenario)
    assert both == [200, 200] and user["security_locked_at"] and user["sessions_valid_from"] and audited == 2
    assert stale == 401  # an admin session ended elsewhere can't act


def test_the_audit_record_commits_with_the_change(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        real = governance.record

        async def failing(event, *a, **k):
            if event.startswith("security."):
                raise RuntimeError("audit store unavailable")
            return await real(event, *a, **k)

        monkeypatch.setattr(governance, "record", failing)
        code = (await api.post(f"{USERS}/ua/lock", headers=strong(), json=CONFIRM)).status_code
        return code, await db.users.find_one({"id": "ua"}, {"_id": 0})

    code, user = with_governance(monkeypatch, scenario)
    assert code == 500 and not user.get("security_locked_at")  # no audit record, no lock
