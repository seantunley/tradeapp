"""User Manager: every button the admin screen offers (mobile/src/features/dealers) does what it says, and every
security control takes effect at once, including on sessions that are already signed in."""
import asyncio

import pytest
from core.auth import hash_password
from test_api_core import RECENT, URL, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

GOOD = "Correct-Horse-1"
NEW = "A-new-strong-pass-7"
VALID_SA_ID = "8001015009087"


async def me(api, token):
    return (await api.get("/api/auth/me", headers=auth(token))).status_code


async def login(api, email, password):
    return (await api.post("/api/auth/login", json={"email": email, "password": password})).status_code


def test_suspend_archive_and_password_reset_end_open_sessions(monkeypatch):
    async def scenario(api, tokens, db):
        adm, out = auth(tokens["admin"]), {}
        # Suspend / reactivate one dealer
        await api.post("/api/admin/dealers/ua/active", json={"active": False}, headers=adm)
        out["suspended"] = (await me(api, tokens["a"]), await login(api, "a@example.com", GOOD))
        await api.post("/api/admin/dealers/ua/active", json={"active": True}, headers=adm)
        out["reactivated"] = (await me(api, tokens["a"]), await login(api, "a@example.com", GOOD))
        # Suspend / reactivate the whole dealership
        await api.patch("/api/admin/dealerships/DB", json={"active": False}, headers=adm)
        out["dealership suspended"] = (await me(api, tokens["b"]), await login(api, "b@example.com", GOOD))
        await api.patch("/api/admin/dealerships/DB", json={"active": True}, headers=adm)
        out["dealership reactivated"] = (await me(api, tokens["b"]), await login(api, "b@example.com", GOOD))
        # Archive / restore
        await api.post("/api/admin/dealers/ua/archive", headers=adm)
        listed = (await api.get("/api/admin/dealers", headers=adm)).json()
        out["archived"] = (await me(api, tokens["a"]), await login(api, "a@example.com", GOOD),
                           any(d.get("id") == "ua" for d in listed.get("dealers", listed if isinstance(listed, list) else [])))
        await api.post("/api/admin/dealers/ua/restore", headers=adm)
        fresh = (await api.post("/api/auth/login", json={"email": "a@example.com", "password": GOOD})).json()["token"]
        out["restored"] = (await me(api, fresh),)
        # Password reset by an admin: new password works, old one doesn't, open sessions end
        await api.post("/api/admin/dealers/ua/password", json={"new_password": NEW}, headers=adm)
        out["password reset"] = (await me(api, fresh), await login(api, "a@example.com", GOOD),
                                 await login(api, "a@example.com", NEW))
        return out

    out = run(monkeypatch, scenario)
    assert out["suspended"] == (401, 403)             # open session ended, sign-in refused
    assert out["reactivated"] == (401, 200)            # a fresh sign-in is needed: the old session stays ended
    assert out["dealership suspended"] == (401, 403)  # every user of the dealership
    assert out["dealership reactivated"] == (401, 200)
    assert out["archived"] == (401, 403, False)       # hidden from the list too
    assert out["restored"] == (200,)
    assert out["password reset"] == (401, 401, 200)


def test_permission_toggles_take_effect_immediately(monkeypatch):
    async def scenario(api, tokens, db):
        adm, a, out = auth(tokens["admin"]), auth(tokens["a"]), {}
        out["before"] = ((await api.get("/api/cover/submissions", headers=a)).status_code,
                         (await api.post("/api/suppliers", json={"name": "Panel Pro"}, headers=a)).status_code)
        await api.patch("/api/admin/users/ua/permissions", json={"is_cover_agent": True, "is_manager": True}, headers=adm)
        out["granted"] = ((await api.get("/api/cover/submissions", headers=a)).status_code,
                          (await api.post("/api/suppliers", json={"name": "Panel Pro"}, headers=a)).status_code)
        await api.patch("/api/admin/users/ua/permissions", json={"is_cover_agent": False, "is_manager": False}, headers=adm)
        out["removed"] = ((await api.get("/api/cover/submissions", headers=a)).status_code,
                          (await api.post("/api/suppliers", json={"name": "Panel Pro"}, headers=a)).status_code)
        return out

    out = run(monkeypatch, scenario)
    assert out["before"] == (403, 403) and out["granted"] == (200, 200) and out["removed"] == (403, 403)


def test_a_permission_that_is_not_true_or_false_is_refused(monkeypatch):
    """#1089: "false", 0 and null were read as bool(...), so "false" granted the permission."""
    async def scenario(api, tokens, db):
        adm, url = auth(tokens["admin"]), "/api/admin/users/ua/permissions"
        codes = [(await api.patch(url, json={"is_manager": bad}, headers=adm)).status_code for bad in ("false", 0, None)]
        stored = await db.users.find_one({"id": "ua"}, {"_id": 0, "is_manager": 1})
        return codes, stored

    codes, stored = run(monkeypatch, scenario)
    assert codes == [400, 400, 400] and not stored.get("is_manager")


def test_overlapping_permission_changes_both_stick(monkeypatch):
    """#1085: two admins (or two tabs) change different flags on the same person at the same moment. Each request
    holds its transaction open a moment after writing, so the other one's read lands inside it: without the locked
    read both merged onto the same old pair and the later write undid the earlier one."""
    from core import business_events
    real_emit = business_events.emit

    async def slow_emit(*args, **kwargs):
        await real_emit(*args, **kwargs)
        await asyncio.sleep(0.3)  # still inside the change's transaction

    monkeypatch.setattr(business_events, "emit", slow_emit)

    async def scenario(api, tokens, db):
        adm = auth(tokens["admin"])
        url = "/api/admin/users/ua/permissions"
        first, second = await asyncio.gather(api.patch(url, json={"is_manager": True}, headers=adm),
                                             api.patch(url, json={"is_cover_agent": True}, headers=adm))
        stored = await db.users.find_one({"id": "ua"}, {"_id": 0, "is_manager": 1, "is_cover_agent": 1,
                                                        "is_pricing_agent": 1})
        return {"codes": (first.status_code, second.status_code), "stored": stored,
                "later": (first.json(), second.json())}

    out = run(monkeypatch, scenario)
    assert out["codes"] == (200, 200)
    assert out["stored"] == {"is_manager": True, "is_cover_agent": True, "is_pricing_agent": True}
    # whichever ran second reports the combined result it wrote
    assert {"is_manager": True, "is_cover_agent": True} in [{k: r[k] for k in ("is_manager", "is_cover_agent")}
                                                            for r in out["later"]]


def test_create_dealership_invite_and_edit_user(monkeypatch):
    async def scenario(api, tokens, db):
        adm, out = auth(tokens["admin"]), {}
        r = await api.post("/api/admin/dealerships", json={"name": "C Motors"}, headers=adm)
        out["create"] = r.status_code
        did = (r.json().get("dealership") or r.json()).get("id")
        user = {"email": "new@example.com", "password": NEW, "sa_id_number": VALID_SA_ID,
                "dealer_info": {"first_name": "Nia", "last_name": "Cole", "phone": "0820000000"}}
        out["weak password"] = (await api.post(f"/api/admin/dealerships/{did}/users", json={**user, "password": "short"},
                                               headers=adm)).status_code
        out["bad id"] = (await api.post(f"/api/admin/dealerships/{did}/users", json={**user, "sa_id_number": "123"},
                                        headers=adm)).status_code
        out["invite"] = (await api.post(f"/api/admin/dealerships/{did}/users", json=user, headers=adm)).status_code
        out["duplicate"] = (await api.post(f"/api/admin/dealerships/{did}/users", json=user, headers=adm)).status_code
        created = await db.users.find_one({"email": "new@example.com"})
        out["in dealership"] = created and created.get("dealership_id") == did
        out["signs in"] = await login(api, "new@example.com", NEW)
        uid = created["id"]
        out["edit"] = (await api.patch(f"/api/admin/dealers/{uid}", json={"first_name": "Nina"}, headers=adm)).status_code
        out["edited"] = (await db.users.find_one({"id": uid}))["dealer_info"]["first_name"]
        out["email taken"] = (await api.patch(f"/api/admin/dealers/{uid}", json={"email": "a@example.com"},
                                              headers=adm)).status_code
        return out

    out = run(monkeypatch, scenario)
    assert out["create"] == 200
    assert out["weak password"] == 400 and out["bad id"] == 400
    assert out["invite"] == 200 and out["duplicate"] == 409 and out["in dealership"]
    assert out["signs in"] == 200
    assert out["edit"] == 200 and out["edited"] == "Nina" and out["email taken"] == 409


def test_delete_dealer_ends_access(monkeypatch):
    async def scenario(api, tokens, db):
        adm = auth(tokens["admin"])
        with_subs = (await api.delete("/api/admin/dealers/ub", headers=adm)).status_code  # has a submission
        gone = (await api.delete("/api/admin/dealers/ua", headers=adm)).status_code
        return with_subs, gone, await me(api, tokens["a"]), await login(api, "a@example.com", GOOD)

    with_subs, gone, session, signin = run(monkeypatch, scenario)
    assert with_subs == 409          # dealers with history are archived, never deleted
    assert gone == 200 and session == 401 and signin == 401


def test_user_manager_is_admin_only(monkeypatch):
    """Every /api/admin route refuses a dealer, a cover agent and a manager."""
    from test_tenancy import all_routes, fill
    monkeypatch.setenv("REWARDS_ENABLED", "1")  # the rewards module's admin routes are checked too, not just absent (#440)
    monkeypatch.setenv("PUBLIC_VALUATION_ENABLED", "1")  # and the public valuation module's (#1459)

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True, "is_manager": True}})
        opened = []
        for method, path in all_routes():
            if path.startswith("/api/admin"):
                r = await api.request(method, fill(path), headers=auth(tokens["a"]), json={} if method != "GET" else None)
                if r.status_code not in (401, 403, 422):
                    opened.append((method, path, r.status_code))
        return opened

    assert run(monkeypatch, scenario) == []


# ---- PR #83 review: revocation survives restore, credential-bound sessions, central dealership state
def test_restoring_never_revives_old_sessions(monkeypatch):
    async def scenario(api, tokens, db):
        adm, old_a, old_b, out = auth(tokens["admin"]), tokens["a"], tokens["b"], {}
        await api.post("/api/admin/dealers/ua/active", json={"active": False}, headers=adm)
        await api.post("/api/admin/dealers/ua/active", json={"active": True}, headers=adm)
        out["reactivated, old token"] = await me(api, old_a)
        fresh = (await api.post("/api/auth/login", json={"email": "a@example.com", "password": GOOD})).json()["token"]
        await api.post("/api/admin/dealers/ua/archive", headers=adm)
        await api.post("/api/admin/dealers/ua/restore", headers=adm)
        out["restored, old token"] = await me(api, fresh)
        await api.patch("/api/admin/dealerships/DB", json={"active": False}, headers=adm)
        await api.patch("/api/admin/dealerships/DB", json={"active": True}, headers=adm)
        out["dealership back, old token"] = await me(api, old_b)
        out["fresh sign-in works"] = await login(api, "b@example.com", GOOD)
        return out

    out = run(monkeypatch, scenario)
    assert out["reactivated, old token"] == 401 and out["restored, old token"] == 401
    assert out["dealership back, old token"] == 401 and out["fresh sign-in works"] == 200


def test_sessions_are_bound_to_the_password_they_were_issued_under(monkeypatch):
    async def scenario(api, tokens, db):
        token = (await api.post("/api/auth/login", json={"email": "a@example.com", "password": GOOD})).json()["token"]
        before = await me(api, token)
        # a reset that lands just after this sign-in verified the old password (no sessions_valid_from change)
        await db.users.update_one({"id": "ua"}, {"$set": {"password_hash": "$2b$12$someoneelsesnewhashxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"}})
        return before, await me(api, token)

    before, after = run(monkeypatch, scenario)
    assert before == 200 and after == 401


def test_download_grants_and_reset_links(monkeypatch):
    import jwt as pyjwt
    from core.config import JWT_SECRET

    async def scenario(api, tokens, db):
        adm = auth(tokens["admin"])
        await api.post("/api/admin/dealers/ua/password", json={"new_password": NEW}, headers=adm)
        fresh = (await api.post("/api/auth/login", json={"email": "a@example.com", "password": NEW})).json()["token"]
        grant = (await api.post("/api/auth/download-grant", json={"path": "/api/my-dealership/invoice-details.pdf"},
                                headers=auth(fresh))).json()
        url = grant.get("url") or f"/api/my-dealership/invoice-details.pdf?access_token={grant.get('token')}"
        downloaded = (await api.get(url)).status_code
        reset_like = pyjwt.encode({"sub": "ua", "type": "pwreset", "jti": "x"}, JWT_SECRET, algorithm="HS256")
        return downloaded, await me(api, reset_like)

    downloaded, reset_as_session = run(monkeypatch, scenario)
    assert downloaded != 401 and reset_as_session == 401


def test_password_reset_for_another_admin_is_refused_unchanged(monkeypatch):
    """#252: a reset the app sent for one admin, arriving on another admin's session, changes nothing."""
    async def scenario(api, tokens, db):
        adm = auth(tokens["admin"])
        url = "/api/admin/dealers/ua/password"
        other = await api.post(url, json={"new_password": NEW, "expected_actor_id": "someone-else"}, headers=adm)
        unchanged = (await me(api, tokens["a"]), await login(api, "a@example.com", GOOD))
        own = await api.post(url, json={"new_password": None, "expected_actor_id": "adm"}, headers=adm)
        audited = await db.audit_events.count_documents({"event": "admin.dealer_password_reset", "entity_id": "ua"})
        return other.status_code, unchanged, own.status_code, own.json(), audited

    other, unchanged, own, body, audited = run(monkeypatch, scenario)
    assert audited == 1                                   # the reset is audited with the change
    assert other == 409 and unchanged == (200, 200)      # nothing changed: the session and the password still work
    assert own == 200 and len(body["password"]) >= 16   # the right admin: generated and returned once


def test_password_reset_rechecks_admin_and_dealer_before_writing(monkeypatch):
    """#252 re-review: the reset's slow checks (breach lookup, hashing) run before the write. An admin signed out or
    demoted meanwhile, or a dealer changed meanwhile, is caught under the rows' locks: refused, nothing written."""
    import routes.admin_dealers as admin_dealers
    from core.auth import end_sessions

    async def scenario(api, tokens, db):
        adm, out = auth(tokens["admin"]), {}
        cases = {  # signed out last: it ends the admin's session for good
            "admin demoted": ("adm", {"$set": {"role": "dealer"}}),
            "dealer promoted": ("ua", {"$set": {"role": "admin"}}),
            "admin signed out": ("adm", end_sessions()),
        }
        for name, (who, change) in cases.items():
            async def meanwhile(_pw, who=who, change=change):
                await db.users.update_one({"id": who}, change)
            monkeypatch.setattr(admin_dealers, "validate_new_password", meanwhile)
            before = (await db.users.find_one({"id": "ua"}))["password_hash"]
            r = await api.post("/api/admin/dealers/ua/password", json={"new_password": NEW}, headers=adm)
            after = await db.users.find_one({"id": "ua"})
            audited = await db.audit_events.count_documents({"event": "admin.dealer_password_reset"})
            out[name] = (r.status_code, after["password_hash"] == before, audited)
            await db.users.update_one({"id": who}, {"$set": {"role": "admin" if who == "adm" else "dealer"}})
        return out

    out = run(monkeypatch, scenario)
    assert out["admin signed out"][0] == 401 and out["admin signed out"][1:] == (True, 0)
    assert out["admin demoted"][0] == 403 and out["admin demoted"][1:] == (True, 0)
    assert out["dealer promoted"][0] == 409 and out["dealer promoted"][1:] == (True, 0)


def test_a_suspended_dealership_blocks_members_whatever_their_own_flag(monkeypatch):
    async def scenario(api, tokens, db):
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"active": False}})   # member flag still active
        return await me(api, tokens["b"]), await login(api, "b@example.com", GOOD)

    session, signin = run(monkeypatch, scenario)
    assert session == 401 and signin in (401, 403)


def test_group_editor_choices_are_projected_scoped_and_admin_only(monkeypatch):
    async def scenario(api, tokens, db):
        adm = auth(tokens["admin"])
        path = "/api/admin/dealers?group_choices=true"
        assert (await api.get(path, headers=auth(tokens["a"]))).status_code == 403
        listing = (await api.get(path, headers=adm)).json()["dealers"]
        assert sorted(listing, key=lambda row: row["id"]) == [
            {"id": "ua", "email": "a@example.com"}, {"id": "ub", "email": "b@example.com"}]
        assert (await api.get(path + "&dealership_id=DB", headers=adm)).json()["dealers"] == [
            {"id": "ub", "email": "b@example.com"}]
        await db.users.update_one({"id": "ua"}, {"$set": {"archived_at": "2026-12-17T10:00:00Z"}})
        assert (await api.get(path + "&include_archived=true", headers=adm)).json()["dealers"] == [
            {"id": "ub", "email": "b@example.com"}]

    run(monkeypatch, scenario)


@pytest.mark.parametrize("by", ["admin", "self", "archive", "archive, then restore"])
def test_a_removed_dealers_covers_close_and_the_owners_hear(monkeypatch, by):
    """Review M14 (#1499). Removing a dealer who only gives covers, or that dealer deleting their own account, left their
    covers open with no name or phone, and the owner could still sell to them. Now they close, the owner is told, and
    changing an outcome later doesn't bring them back. A dealer with vehicles of their own is archived instead: the same,
    until they are restored; then a cover an outcome had settled follows that outcome again."""
    async def scenario(api, tokens, db):
        import docstore
        import governance
        import server
        monkeypatch.setattr(governance, "_db", db)
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)  # the trail, as at server start
        car = {"dealership_id": "DB", "dealer_id": "ub", "status": "priced", "year": 2021, "make_name": "VW", "model_name": "Polo",
               "created_at": RECENT}
        await db.submissions.insert_many([{**car, "id": s, "reference": f"TA-{s}"} for s in ("open", "sold", "gone")])
        await db.submissions.update_one({"id": "gone"}, {"$set": {"retracted": True}})
        await db.users.insert_many([{"id": u, "email": f"{u}@example.com", "role": "dealer", "dealership_id": "DA", "active": True,
                                     "is_cover_agent": True, "password_hash": hash_password(GOOD)} for u in ("leaver", "stays")])
        cover = {"price_zar": 150000, "created_at": RECENT, "updated_at": RECENT, "agent_dealership_id": "DA"}
        await db.cover_offers.insert_many([
            {**cover, "id": f"{sid}-{who}", "submission_id": sid, "agent_user_id": who, "status": "active"}
            for sid in ("open", "sold", "gone") for who in ("leaver", "stays")])
        await db.cover_offers.update_one({"id": "open-leaver"}, {"$unset": {"status": ""}})  # an old cover: open too
        b, sub = auth(tokens["b"]), {"done": True, "sold": True, "sale_price_zar": 150000}
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        sold = await api.patch("/api/submissions/sold/deal", headers=b, json={
            **sub, "buyer": {"kind": "cover", "cover_id": "sold-leaver", "expected_price_zar": 150000, "expected_version": RECENT}})
        assert sold.status_code == 200, sold.text
        if by == "admin":
            gone = await api.delete("/api/admin/dealers/leaver", headers=auth(tokens["admin"]))
        elif by != "self":
            await db.submissions.insert_one({**car, "id": "own", "reference": "TA-own", "dealer_id": "leaver", "dealership_id": "DA"})
            assert (await api.delete("/api/admin/dealers/leaver", headers=auth(tokens["admin"]))).status_code == 409
            gone = await api.post("/api/admin/dealers/leaver/archive", headers=auth(tokens["admin"]))
        else:
            me_ = auth(server.sign_token("leaver", "leaver@example.com", "dealer", amr=("pwd", "otp")))
            gone = await api.request("DELETE", "/api/auth/me", headers=me_, json={"password": GOOD})
        assert gone.status_code == 200, gone.text
        state = lambda: db.cover_offers.find({}, {"_id": 0, "id": 1, "status": 1}).to_list(None)  # noqa: E731
        after = {c["id"]: c.get("status") for c in await state()}
        refused = await api.patch("/api/submissions/open/deal", headers=b, json={
            **sub, "buyer": {"kind": "cover", "cover_id": "open-leaver", "expected_price_zar": 150000, "expected_version": RECENT}})
        told = await db.notify_outbox.find({"payload.title": "A cover has closed"}, {"_id": 0}).to_list(None)
        alerts = (await api.get("/api/alerts", headers=b)).json()["items"]
        if by == "archive, then restore":
            assert (await api.post("/api/admin/dealers/leaver/restore", headers=auth(tokens["admin"]))).status_code == 200
            assert {c["id"]: c.get("status") for c in await state()} == after  # restoring reopens nothing by itself
        await api.patch("/api/submissions/sold/deal", headers=b, json={"done": None})
        reopened = {c["id"]: c["status"] for c in await state() if c["id"].startswith("sold")}
        log = (await api.get("/api/submissions/open/deal-log", headers=b)).json()["entries"]
        return after, refused.status_code, told, [a["title"] for a in alerts], reopened, [e["what"] for e in log]

    after, refused, told, alerts, reopened, log = run(monkeypatch, scenario)
    assert after == {"open-leaver": "closed", "open-stays": "active", "sold-leaver": "accepted", "sold-stays": "closed",
                     "gone-leaver": "closed", "gone-stays": "active"}
    assert refused == 409
    assert [(t["to"], t["payload"]["message"], t["payload"]["dealership_id"]) for t in told] == [
        (["ub"], "The cover of R150,000 on 2021 VW Polo has closed, because that dealer's TradeApp account was closed.", "DB")]
    assert "A cover has closed" in alerts
    assert reopened == {"sold-leaver": "active" if by == "archive, then restore" else "closed", "sold-stays": "active"}
    assert any(w.startswith("Cover from ") and w.endswith(" closed") for w in log), log


def test_switching_a_dealership_on_leaves_a_user_suspended_on_their_own(monkeypatch):
    """Review L31 (#1499). A user the dealership's switch had turned off kept its mark when an admin then switched them on
    or off on their own, so switching the dealership on brought back someone the admin had suspended."""
    async def scenario(api, tokens, db):
        adm = auth(tokens["admin"])
        await db.users.insert_many([{"id": u, "email": f"{u}@example.com", "role": "dealer", "dealership_id": "DB", "active": True}
                                    for u in ("suspended", "left alone")])
        switch = lambda on: api.patch("/api/admin/dealerships/DB", json={"active": on}, headers=adm)  # noqa: E731
        await switch(False)
        for on in (True, False):  # let in on their own, then suspended on their own
            assert (await api.post("/api/admin/dealers/suspended/active", json={"active": on}, headers=adm)).status_code == 200
        await switch(True)
        return {u["id"]: u["active"] for u in await db.users.find({"dealership_id": "DB"}, {"_id": 0}).to_list(None)}

    assert run(monkeypatch, scenario) == {"ub": True, "left alone": True, "suspended": False}


@pytest.mark.parametrize("name, file", [("O’Brien – Sons Motors", "O_Brien_Sons_Motors"), ('A "B"\r\nMotors', "A_B_Motors"), ("汽车", "company")])
def test_invoice_details_download_whatever_the_dealership_is_called(monkeypatch, name, file):
    """Review M38 (#1499). A curly apostrophe or a long dash in the name can't go in a header, so the PDF never came."""
    async def scenario(api, tokens, db):
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"name": name}})
        r = await api.get("/api/my-dealership/invoice-details.pdf", headers=auth(tokens["a"]))
        return r.status_code, r.headers.get("content-disposition"), r.content[:5]

    assert run(monkeypatch, scenario) == (200, f'inline; filename="{file}_invoice_details.pdf"', b"%PDF-")


def test_invoice_details_print_what_was_typed(monkeypatch):
    """Review L17 (#1499). The PDF read "<" and "&" in the dealer's own words as markup and dropped or changed them."""
    import io
    import pdfplumber
    typed = {"name": "Smith <and> Sons & Co", "website": "https://a.example/?x=1&lt=2", "address": "1 Main <b>Rd\nUnit <4>, A&amp;B",
             "invoice_notes": "Pay <7 days\nQuote R&D no."}

    async def scenario(api, tokens, db):
        await db.dealerships.update_one({"id": "DA"}, {"$set": typed})
        return (await api.get("/api/my-dealership/invoice-details.pdf", headers=auth(tokens["a"]))).content

    with pdfplumber.open(io.BytesIO(run(monkeypatch, scenario))) as doc:
        text = doc.pages[0].extract_text()
    for line in (line for value in typed.values() for line in value.split("\n")):
        assert line in text, text
