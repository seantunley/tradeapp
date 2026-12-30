"""Operations console, Security (routes/security_ops.py, routes/security_operators.py): only a security operator with a
passkey or authenticator-code sign-in in the last 10 minutes can act (no password fallback), the operator is
re-checked under a lock, another admin needs a second operator's approval, and every change commits with its reason
in the audit record. The overview pages without skipping findings that share a time, and says when a list is cut."""
import asyncio
import time

from test_api_core import URL, pytestmark  # noqa: F401  (pytestmark: skip without a database)
from test_threat import CONFIRM, as_dealer, detection_on, passkey, strong, with_governance  # noqa: F401

USERS = "/api/operations/security/users"
APPROVE = "/api/operations/security/approvals"


def approval(action, reason="r"):
    """adm3's approval for adm to take `action` on adm2."""
    return {"target_id": "adm2", "action": action, "actor_id": "adm", "reason": reason}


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
        password = await api.post(url, headers=strong(age=3600), json={**CONFIRM, "password": "Correct-Horse-1"})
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
    assert old == 403 and otp == 200 and hwk == 200
    assert pwd_amr == 401  # an admin session without a second factor isn't a session at all (#80)
    assert len(audited) == 2 and audited[0]["details"]["reason"] == CONFIRM["reason"]


def test_only_a_security_operator_acts_and_a_revoked_one_is_refused_at_once(monkeypatch):
    async def scenario(api, tokens, db):
        await add_admin(db, "adm2", operator=False)
        not_operator = await api.post(f"{USERS}/ua/sign-out", headers=strong("adm2"), json=CONFIRM)
        # Granting: another admin, strong sign-in, a reason; never yourself; only to an admin.
        own = (await api.put("/api/admin/users/adm/security-operator", headers=strong(),
                             json={"enabled": False, "reason": "r"})).status_code
        weak = (await api.put("/api/admin/users/adm2/security-operator", headers=strong(age=3600),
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
        own_account = (await api.post(APPROVE, headers=strong("adm2"), json=approval("lock"))).status_code
        own_action = (await api.post(APPROVE, headers=strong(), json=approval("lock"))).status_code  # adm, for adm
        self_approved = (await api.post(lock, headers=strong(), json={**CONFIRM, "second_approver_id": "adm"})).status_code
        weak_approval = (await api.post(APPROVE, headers=strong(age=3600),
                                        json={**approval("lock"), "actor_id": "adm3"})).status_code
        ok = await api.post(APPROVE, headers=strong("adm3"), json=approval("sign-out", reason="compromised laptop"))
        wrong_action = (await api.post(lock, headers=strong(), json={**CONFIRM, "second_approver_id": "adm3"})).status_code
        signout = f"{USERS}/adm2/sign-out"
        approved = (await api.post(signout, headers=strong(), json={**CONFIRM, "second_approver_id": "adm3"})).status_code
        reused = (await api.post(signout, headers=strong(), json={**CONFIRM, "second_approver_id": "adm3"})).status_code
        audit = await db.audit_events.find_one({"event": "security.sign-out"}, {"_id": 0})
        return (self_lock, unapproved, own_account, own_action, self_approved, weak_approval, ok, wrong_action, approved,
                reused, audit)

    (self_lock, unapproved, own_account, own_action, self_approved, weak_approval, ok, wrong_action, approved, reused,
     audit) = with_governance(monkeypatch, scenario)
    assert self_lock == 400 and unapproved == 409 and own_account == 400 and own_action == 400 and self_approved == 409
    assert weak_approval == 403 and ok.status_code == 200 and ok.json()["actor_id"] == "adm"
    assert wrong_action == 409 and approved == 200 and reused == 409
    assert audit["details"]["second_approver_id"] == "adm3" and audit["details"]["approval_id"] == ok.json()["approval_id"]


def test_an_admins_two_factor_is_reset_only_by_two_operators(monkeypatch):
    async def scenario(api, tokens, db):
        for uid in ("adm2", "adm3"):
            await add_admin(db, uid)
        await db.passkeys.insert_one({"id": "pk", "user_id": "adm2", "name": "Phone"})
        url, body = f"{USERS}/adm2/reset-factors", {**CONFIRM, "second_approver_id": "adm3"}

        async def kept():
            return await db.passkeys.count_documents({"user_id": "adm2"}) == 1
        alone = await api.delete("/api/admin/users/adm2/mfa", headers=strong())
        assert alone.status_code == 409 and "two security operators" in alone.json()["detail"] and await kept()
        assert (await api.post(url, headers=strong(), json=CONFIRM)).status_code == 409 and await kept()
        await api.post(APPROVE, headers=strong("adm3"), json=approval("sign-out"))  # an approval of something else
        assert (await api.post(url, headers=strong(), json=body)).status_code == 409 and await kept()
        assert (await api.post(f"{USERS}/adm/reset-factors", headers=strong(), json=CONFIRM)).status_code == 400  # own
        await api.post(APPROVE, headers=strong("adm3"), json=approval("reset-factors"))
        assert (await api.post(url, headers=strong(), json=body)).status_code == 200 and not await kept()
        assert (await db.users.find_one({"id": "adm2"}))["session_gen"] == 1  # signed out everywhere
        named = await db.audit_events.find_one({"event": "security.reset-factors"}, {"_id": 0})
        assert named["details"]["second_approver_id"] == "adm3" and named["entity_id"] == "adm2"
        assert await db.audit_events.count_documents({"event": "auth.mfa_reset", "entity_id": "adm2"}) == 1
    with_governance(monkeypatch, scenario)


def test_an_approval_is_for_one_actor_one_approver_session_and_expires(monkeypatch):
    async def scenario(api, tokens, db):
        for uid in ("adm2", "adm3", "adm4"):
            await add_admin(db, uid)
        lock, body = f"{USERS}/adm2/lock", {**CONFIRM, "second_approver_id": "adm3"}
        await api.post(APPROVE, headers=strong("adm3"), json=approval("lock"))  # for adm to act
        other_actor = (await api.post(lock, headers=strong("adm4"), json=body)).status_code
        # The approver signs out (or is signed out) after approving: the approval goes with that session.
        await db.users.update_one({"id": "adm3"}, {"$set": {"sessions_valid_from": time.time() + 1}})
        signed_out = (await api.post(lock, headers=strong(), json=body)).status_code
        await db.users.update_one({"id": "adm3"}, {"$unset": {"sessions_valid_from": ""}})
        await api.post(APPROVE, headers=strong("adm3"), json=approval("lock"))
        await db.users.update_one({"id": "adm3"}, {"$set": {"password_hash": "changed"}})
        new_password = (await api.post(lock, headers=strong(), json=body)).status_code
        await db.users.update_one({"id": "adm3"}, {"$unset": {"password_hash": ""}})
        await db.security_approvals.delete_many({})
        await api.post(APPROVE, headers=strong("adm3"), json=approval("lock"))
        await db.security_approvals.update_many({}, {"$set": {"expires_at": time.time() - 1}})
        expired = (await api.post(lock, headers=strong(), json=body)).status_code
        left = await db.security_approvals.count_documents({})
        await api.post(APPROVE, headers=strong("adm3"), json=approval("lock"))
        still_good = (await api.post(lock, headers=strong(), json=body)).status_code
        return other_actor, signed_out, new_password, expired, left, still_good

    other_actor, signed_out, new_password, expired, left, still_good = with_governance(monkeypatch, scenario)
    assert other_actor == 409 and signed_out == 409 and new_password == 409
    assert expired == 409 and left == 0  # refused, and deleted even though the refusal rolled back
    assert still_good == 200


def test_an_approval_ends_when_the_approver_signs_out(monkeypatch):
    """Signing out ends that one sign-in, not every session, so the approval is checked against the sign-in it was
    given in. A new approval, given after signing in again, works while the old one is still listed."""
    async def scenario(api, tokens, db):
        import secrets
        import docstore
        from core import session_family
        from core.auth import sign_token
        for uid in ("adm2", "adm3"):
            await add_admin(db, uid)

        async def signed_in():
            fid, sid = session_family.new_id(), secrets.token_urlsafe(8)
            await docstore.prepare(db, ["session_families"])
            async with docstore.transaction(db):
                await session_family.begin(fid, "adm3", sid, 1800, ("pwd", "otp"), time.time())
            return {"Authorization": "Bearer " + sign_token("adm3", "adm3@example.com", "admin", amr=("pwd", "otp"),
                                                            fid=fid, sid=sid)}

        def lock():
            return api.post(f"{USERS}/adm2/lock", headers=strong(), json={**CONFIRM, "second_approver_id": "adm3"})
        first = await signed_in()
        approved = (await api.post(APPROVE, headers=first, json=approval("lock"))).status_code
        assert (await api.post("/api/auth/logout", headers=first)).status_code == 200
        signed_out = await lock()
        again = (await api.post(APPROVE, headers=await signed_in(), json=approval("lock"))).status_code
        return approved, signed_out, again, (await lock()).status_code, (await lock()).status_code

    approved, signed_out, again, locked, reused = with_governance(monkeypatch, scenario)
    assert approved == again == 200
    assert signed_out.status_code == 409 and "end if the approver signs out" in signed_out.json()["detail"]
    assert locked == 200 and reused == 409


def test_the_actor_is_checked_again_under_the_lock(monkeypatch):
    """Anything that changes between the pre-checks (session, step-up) and the lock refuses: the sign-in going
    stale, a hold, a lock, a sign-out or a password change committed by someone else in that gap."""
    import docstore
    import core.auth
    from datetime import datetime, timedelta, timezone

    class Later(datetime):  # 20 seconds on
        @classmethod
        def now(cls, tz=None):
            return datetime.now(tz) + timedelta(seconds=20)

    async def scenario(api, tokens, db):
        real_lock, gap = docstore.lock, {}

        async def lock_after_gap(key):
            if gap.get("change"):  # committed on another connection, before this transaction's lock and re-read
                outside = docstore._TX_CONN.set(None)
                try:
                    await gap.pop("change")()
                finally:
                    docstore._TX_CONN.reset(outside)
            await real_lock(key)

        monkeypatch.setattr(docstore, "lock", lock_after_gap)
        adm = await db.users.find_one({"id": "adm"}, {"_id": 0})
        pwv = core.auth.password_version(adm.get("password_hash"))
        later = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()

        async def attempt(change, age=0):
            gap["change"] = change
            r = await api.post(f"{USERS}/ua/sign-out", headers=strong(age=age, pwv=pwv), json=CONFIRM)
            await db.users.update_one({"id": "adm"}, {"$set": {"password_hash": adm.get("password_hash")},
                                                      "$unset": {"security_hold_until": "", "security_locked_at": "",
                                                                 "sessions_valid_from": ""}})
            return r.status_code

        def set_adm(**fields):
            return lambda: db.users.update_one({"id": "adm"}, {"$set": fields})

        async def clock_moves():
            monkeypatch.setattr(core.auth, "datetime", Later)

        out = {"control": await attempt(None)}
        out["auth_time lapses"] = await attempt(clock_moves, age=590)
        monkeypatch.setattr(core.auth, "datetime", datetime)
        out["held"] = await attempt(set_adm(security_hold_until=later))
        out["locked"] = await attempt(set_adm(security_locked_at="2026-12-01T00:00:00+00:00"))
        out["signed out"] = await attempt(set_adm(sessions_valid_from=time.time() + 1))
        out["password changed"] = await attempt(set_adm(password_hash="changed"))
        out["no longer operator"] = await attempt(set_adm(security_operator=False))
        out["audited"] = await db.audit_events.count_documents({"event": "security.sign-out"})
        return out

    out = with_governance(monkeypatch, scenario)
    assert out.pop("control") == 200 and out.pop("audited") == 1
    assert out == {k: 403 for k in out}, out


def test_two_admins_locking_each_other_at_once_never_both_win(monkeypatch):
    async def scenario(api, tokens, db):
        await add_admin(db, "adm2")
        await add_admin(db, "adm3")
        for target, actor in (("adm", "adm2"), ("adm2", "adm")):
            await api.post(APPROVE, headers=strong("adm3"),
                           json={"target_id": target, "action": "lock", "actor_id": actor, "reason": "r"})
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
        weak = (await api.post(url, headers=strong(age=3600), json=CONFIRM)).status_code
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


def test_overview_answers_as_the_stored_documents_do(monkeypatch):
    """The overview is written in SQL (#1444): its counts, page order, e-mails and restricted people are what the
    documents themselves say, odd ones included."""
    from datetime import datetime, timedelta, timezone

    async def scenario(api, tokens, db):
        now = datetime.now(timezone.utc)
        second = (now - timedelta(minutes=5)).replace(microsecond=0)
        times = [second, second + timedelta(milliseconds=5), second + timedelta(milliseconds=50), second,
                 second - timedelta(seconds=1), now - timedelta(minutes=50), now - timedelta(minutes=70),
                 now - timedelta(days=3)]
        await db.security_events.insert_many([
            {"id": f"e{n}", "at": at, "signal": "rate", "severity": "medium", "status": "open" if n % 2 else "closed",
             "path": "/api/x\x00" if n == 1 else "/api/x", "user_id": ("ua", "gone", None)[n % 3]}
            for n, at in enumerate(times)])
        await db.security_events.insert_many([{"id": "no-time", "status": "open"},
                                              {"id": "text-time", "status": "open", "at": now.isoformat()}])
        later, earlier = (now + timedelta(hours=1)).isoformat(), (now - timedelta(hours=1)).isoformat()
        await db.users.insert_many([{"id": f"r{n}", "email": f"r{n}@example.com", "role": "dealer", "phone": "1", **fields}
                                    for n, fields in enumerate([
            {"security_locked_at": earlier}, {"security_locked_at": ""}, {"security_locked_at": None},
            {"security_hold_until": later}, {"security_hold_until": earlier}, {"security_hold_until": 9e99},
            {"security_locked_at": earlier, "security_hold_until": later, "dealership_id": "d\x001"}])])
        await db.users.insert_one({"email": "no-id@example.com", "security_locked_at": earlier})
        pages, cursor = [], ""
        while cursor is not None:
            r = await api.get("/api/operations/security", params={"hours": 1, "limit": 2, "cursor": cursor},
                              headers=strong())
            pages.append(r.json())
            cursor = pages[-1]["next_cursor"]
        return pages, await db.security_events.find({}, {"_id": 0}).to_list(None), await db.users.find(
            {}, {"_id": 0}).to_list(None), now.replace(tzinfo=None)

    pages, events, users, now = with_governance(monkeypatch, scenario)
    window = [e for e in events if isinstance(e.get("at"), datetime) and e["at"] >= now - timedelta(hours=1)]
    window.sort(key=lambda e: (e["at"], e["id"]), reverse=True)
    seen = [e for p in pages for e in p["events"]]
    assert [e["id"] for e in seen] == [e["id"] for e in window] == ["e2", "e1", "e3", "e0", "e4", "e5"]
    emails = {u["id"]: u["email"] for u in users if "id" in u}
    assert [(e["path"], e["email"]) for e in seen] == [(e["path"], emails.get(e["user_id"])) for e in window]
    fields = ("id", "email", "role", "dealership_id", "security_locked_at", "security_hold_until")
    people = [{k: u[k] for k in fields if k in u} for name in (None, "r0", "r3", "r6")
              for u in users if u.get("id") == name]
    assert len(people) == 4 and people[3]["dealership_id"] == "d\x001"
    for page in pages:
        assert page["restricted_users"] == people
        assert {k: page["summary"][k] for k in ("events", "open", "locked_users", "held_users")} == {
            "events": 6, "open": 3, "locked_users": 3, "held_users": 1}


def test_concurrent_actions_and_stale_sessions(monkeypatch):
    async def scenario(api, tokens, db):
        session = strong()
        both = await asyncio.gather(api.post(f"{USERS}/ua/lock", headers=session, json=CONFIRM),
                                    api.post(f"{USERS}/ua/sign-out", headers=session, json=CONFIRM))
        user = await db.users.find_one({"id": "ua"}, {"_id": 0})
        audited = await db.audit_events.count_documents({"event": {"$in": ["security.lock", "security.sign-out"]}})
        # Replay the accepted token after revocation, regardless of how long the write takes.
        await db.users.update_one({"id": "adm"}, {"$set": {"sessions_valid_from": time.time()}})
        stale = (await api.post(f"{USERS}/ua/unlock", headers=session, json=CONFIRM)).status_code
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
