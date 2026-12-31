"""Accepting and declining dealer applications in Cockpit > Accounts > Applications (#724)."""
import asyncio
import uuid

import docstore
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

DETAILS = {"registered_name": "Platinum Wheels (Pty) Ltd", "entity_type": "company", "company_reg_no": "2020/123456/07",
           "vat_registered": "yes", "vat_no": "4123456789", "tax_no": "1234567890", "address": "1 Main Road, Sandton",
           "regions": ["Gauteng"], "website": "platwheels.co.za", "accounts_contact_name": "Accounts Person",
           "accounts_contact_phone": "0110000000", "accounts_contact_email": "accounts@platwheels.co.za"}


async def _application(db, *, full=True, email="jacques@platwheels.co.za", dealership="Platinum Wheels", **extra):
    from core.onboarding import seal_data
    row_id = str(uuid.uuid4())
    doc = {"id": row_id, "status": "new", "first_name": "Jacques", "surname": "Hayes", "dealership": dealership,
           "email": email, "mobile": "+27824414666", "province": "Gauteng", "role": "Dealer principal",
           "referral_code": None, "created_at": "2026-12-15T15:00:53+00:00", "purge_at": "2099-01-01T00:00:00+00:00",
           **extra}
    if full:
        doc["onboarding_details_enc"] = seal_data(DETAILS, row_id, "submitted")
    await db.access_requests.insert_one(doc)
    return row_id


def _prepare(monkeypatch, db):
    import governance
    monkeypatch.setattr(governance, "_db", db)
    return docstore.prepare(db, ["access_requests", "users", "dealerships", "audit_events"])


def test_accept_creates_the_dealership_and_dealer_once(monkeypatch):
    async def scenario(api, tokens, db):
        await _prepare(monkeypatch, db)
        admin = auth(tokens["admin"])
        ref = await _application(db, referral_code="REF1")
        await db.users.update_one({"id": "ub"}, {"$set": {"referral_code": "REF1"}})
        path = f"/api/admin/onboarding/{ref}/accept"
        assert (await api.post(path, json={})).status_code == 401
        assert (await api.post(path, headers=auth(tokens["a"]), json={})).status_code == 403
        # Two Accepts at once (two tabs, or two admins): one creates, the other finds it decided.
        first, second = await asyncio.gather(
            api.post(path, headers=admin, json={"manager": True, "cover_agent": True}),
            api.post(path, headers=admin, json={"manager": True, "cover_agent": True}))
        codes = sorted([first.status_code, second.status_code])
        done = first if first.status_code == 200 else second
        assert codes == [200, 404], codes
        body = done.json()
        assert "no-store" in done.headers["cache-control"]
        assert len(body["password"]) == 16 and body["user"]["email"] == "jacques@platwheels.co.za"
        site = await db.dealerships.find_one({"id": body["dealership"]["id"]}, {"_id": 0})
        assert site["name"] == "Platinum Wheels" and site["province"] == "Gauteng" and site["address"] == "1 Main Road, Sandton"
        assert (site["company_reg_no"], site["vat_no"], site["website"]) == ("2020/123456/07", "4123456789", "platwheels.co.za")
        assert site["accounts_contact"]["email"] == "accounts@platwheels.co.za" and site["active"] is True
        assert "1234567890" not in str(site)  # the tax number stays in the sealed application
        user = await db.users.find_one({"id": body["user"]["id"]}, {"_id": 0})
        assert user["role"] == "dealer" and user["dealership_id"] == site["id"] and user["active"] is True
        assert user["dealer_info"] == {"first_name": "Jacques", "last_name": "Hayes", "phone": "+27824414666",
                                       "job_title": "Dealer principal"}
        assert (user["is_manager"], user["is_cover_agent"], user["is_pricing_agent"]) == (True, True, True)
        assert user["referred_by_user_id"] == "ub" and user["referral_code"] and user["password_hash"] != body["password"]
        row = await db.access_requests.find_one({"id": ref}, {"_id": 0})
        assert (row["status"], row["user_id"], row["dealership_id"], row["decided_by_admin_id"]) == (
            "accepted", user["id"], site["id"], "adm")
        assert await db.dealerships.count_documents({}) == 3 and await db.users.count_documents({}) == 4
        # The new dealer signs in with the generated password.
        login = await api.post("/api/auth/login", json={"email": "jacques@platwheels.co.za", "password": body["password"]})
        assert login.status_code == 200, login.text
        # It leaves the Applications list, and can't be declined afterwards.
        listed = await api.get("/api/admin/dealer-directory/applications", headers=admin)
        assert ref not in listed.text
        assert (await api.post(f"/api/admin/onboarding/{ref}/decline", headers=admin, json={"reason": "x"})).status_code == 404
        named = {e["event"] for e in await db.audit_events.find({"op": "event"}, {"_id": 0, "event": 1}).to_list(None)}
        assert {"dealership.created", "user.created", "application.accepted"} <= named

    run(monkeypatch, scenario)


def test_accept_into_existing_dealership_and_name_clash(monkeypatch):
    async def scenario(api, tokens, db):
        await _prepare(monkeypatch, db)
        admin = auth(tokens["admin"])
        # A short request (no full application) whose dealership name is already taken, in another case.
        ref = await _application(db, full=False, dealership="a motors", email="new@amotors.co.za")
        clash = await api.post(f"/api/admin/onboarding/{ref}/accept", headers=admin, json={})
        assert clash.status_code == 409, clash.text
        assert clash.json()["dealership_id"] == "DA" and clash.json()["dealership_name"] == "A Motors"
        assert await db.dealerships.count_documents({}) == 2 and await db.users.count_documents({}) == 3
        joined = await api.post(f"/api/admin/onboarding/{ref}/accept", headers=admin, json={"dealership_id": "DA"})
        assert joined.status_code == 200, joined.text
        assert joined.json()["dealership"] == {"id": "DA", "name": "A Motors"}
        user = await db.users.find_one({"email": "new@amotors.co.za"}, {"_id": 0})
        assert user["dealership_id"] == "DA" and user["is_manager"] is False and user["is_cover_agent"] is False
        assert await db.dealerships.count_documents({}) == 2
        # An email that already has an account is refused; nothing is created.
        taken = await _application(db, email="A@example.com", dealership="Fresh Motors")
        refused = await api.post(f"/api/admin/onboarding/{taken}/accept", headers=admin, json={})
        assert refused.status_code == 409 and "already has an account" in refused.json()["detail"]
        assert await db.dealerships.count_documents({"name": "Fresh Motors"}) == 0
        # A switched-off dealership can't be chosen.
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"active": False}})
        other = await _application(db, email="third@example.com", dealership="Third Motors")
        off = await api.post(f"/api/admin/onboarding/{other}/accept", headers=admin, json={"dealership_id": "DB"})
        assert off.status_code == 409
        assert (await api.post(f"/api/admin/onboarding/{other}/accept", headers=admin,
                               json={"dealership_id": "DA", "extra": 1})).status_code == 422

    run(monkeypatch, scenario)


def test_accept_with_a_corrected_email_and_dealership_name(monkeypatch):
    async def scenario(api, tokens, db):
        await _prepare(monkeypatch, db)
        admin = auth(tokens["admin"])
        ref = await _application(db, email="jacques@platwheels.co.zq", dealership="Platnum Wheels")
        path = f"/api/admin/onboarding/{ref}/accept"
        for wrong in ({"email": "not an address"}, {"dealership": "P"}, {"dealership": "Two\nLines"}, {"dealership": "<b>Bold</b>"}):
            assert (await api.post(path, headers=admin, json=wrong)).status_code == 422, wrong
        # The corrected address and name meet the same checks as the application's own.
        taken = await api.post(path, headers=admin, json={"email": "A@example.com"})
        clash = await api.post(path, headers=admin, json={"dealership": "a motors"})
        assert taken.status_code == 409 and "already has an account" in taken.json()["detail"]
        assert clash.status_code == 409 and clash.json()["dealership_id"] == "DA"
        row = await db.access_requests.find_one({"id": ref}, {"_id": 0})
        assert (row["status"], row["email"], row["dealership"]) == ("new", "jacques@platwheels.co.zq", "Platnum Wheels")
        done = await api.post(path, headers=admin, json={"email": " Jacques@platwheels.co.za ", "dealership": "Platinum Wheels"})
        assert done.status_code == 200, done.text
        assert done.json()["user"]["email"] == "jacques@platwheels.co.za" and done.json()["dealership"]["name"] == "Platinum Wheels"
        user = await db.users.find_one({"id": done.json()["user"]["id"]}, {"_id": 0})
        assert user["email"] == "jacques@platwheels.co.za" and user["company_info"]["company_name"] == "Platinum Wheels"
        row = await db.access_requests.find_one({"id": ref}, {"_id": 0})
        assert (row["email"], row["dealership"]) == ("jacques@platwheels.co.za", "Platinum Wheels")
        [event] = await db.audit_events.find({"event": "application.accepted"}, {"_id": 0}).to_list(None)
        assert event["details"]["corrected"] == ["dealership", "email"] and "platwheels" not in str(event).lower()
        # Sent back as they were, nothing counts as corrected.
        same = await _application(db, email="Same@example.com", dealership="Same Motors")
        await api.post(f"/api/admin/onboarding/{same}/accept", headers=admin, json={"email": "same@example.com", "dealership": "Same Motors"})
        [event] = await db.audit_events.find({"event": "application.accepted", "entity_id": same}, {"_id": 0}).to_list(None)
        assert "corrected" not in event["details"]

    run(monkeypatch, scenario)


def test_decline_records_the_reason_and_creates_nothing(monkeypatch):
    async def scenario(api, tokens, db):
        await _prepare(monkeypatch, db)
        admin = auth(tokens["admin"])
        ref = await _application(db)
        path = f"/api/admin/onboarding/{ref}/decline"
        assert (await api.post(path, headers=auth(tokens["a"]), json={"reason": "No"})).status_code == 403
        assert (await api.post(path, headers=admin, json={"reason": "  "})).status_code == 422
        assert (await api.post(path, headers=admin, json={"reason": "two\nlines"})).status_code == 422
        declined = await api.post(path, headers=admin, json={"reason": "Not a registered dealer"})
        assert declined.status_code == 200, declined.text
        row = await db.access_requests.find_one({"id": ref}, {"_id": 0})
        assert (row["status"], row["decline_reason"], row["decided_by_admin_id"]) == ("declined", "Not a registered dealer", "adm")
        assert await db.users.count_documents({}) == 3 and await db.dealerships.count_documents({}) == 2
        assert (await api.post(f"/api/admin/onboarding/{ref}/accept", headers=admin, json={})).status_code == 404
        assert ref not in (await api.get("/api/admin/dealer-directory/applications", headers=admin)).text

    run(monkeypatch, scenario)


def test_a_declined_application_is_listed_apart_and_reopened_whole(monkeypatch):
    import notifications

    async def scenario(api, tokens, db):
        await _prepare(monkeypatch, db)
        sent = []

        async def ready(channel):
            return True

        async def notify(event, *, key, **kw):
            sent.append((event, key))
            return key

        monkeypatch.setattr(notifications, "ready", ready)
        monkeypatch.setattr(notifications, "notify", notify)
        await docstore.prepare(db, notifications.TABLES)
        admin, listing = auth(tokens["admin"]), "/api/admin/dealer-directory/applications"
        ref = await _application(db)
        before = await db.access_requests.find_one({"id": ref}, {"_id": 0})
        path = f"/api/admin/onboarding/{ref}"
        assert (await api.post(path + "/reopen", headers=admin)).status_code == 404  # it is open
        await api.post(path + "/decline", headers=admin, json={"reason": "No such dealer"})
        [shown] = (await api.get(listing + "?status=declined", headers=admin)).json()["applications"]
        assert (shown["id"], shown["status"], shown["decline_reason"]) == (ref, "declined", "No such dealer") and shown["decided_at"]
        assert (await api.post(path + "/reopen")).status_code == 401
        assert (await api.post(path + "/reopen", headers=auth(tokens["a"]))).status_code == 403
        codes = [r.status_code for r in await asyncio.gather(*(api.post(path + "/reopen", headers=admin) for _ in range(2)))]
        assert sorted(codes) == [200, 404]
        after = await db.access_requests.find_one({"id": ref}, {"_id": 0})
        assert after.pop("reopened_at") and after == before  # nothing it said was lost, and its purge date stays
        assert (await api.get(listing + "?status=declined", headers=admin)).json()["applications"] == []
        assert [a["id"] for a in (await api.get(listing, headers=admin)).json()["applications"]] == [ref]
        # Declined again: the applicant is told again, not matched to the first email's key.
        await api.post(path + "/decline", headers=admin, json={"reason": "Still no"})
        assert [e for e, _ in sent] == ["application_declined"] * 2 and len({k for _, k in sent}) == 2
        # Past its purge date it is neither listed nor reopened, even before the daily purge deletes it.
        await db.access_requests.update_one({"id": ref}, {"$set": {"purge_at": "2026-01-01T00:00:00+00:00"}})
        assert (await api.get(listing + "?status=declined", headers=admin)).json()["applications"] == []
        assert (await api.post(path + "/reopen", headers=admin)).status_code == 404
        named = [e["event"] for e in await db.audit_events.find({"op": "event"}, {"_id": 0, "event": 1}).to_list(None)]
        assert named.count("application.reopened") == 1

    run(monkeypatch, scenario)


def test_expired_applications_are_hidden_and_cannot_be_decided(monkeypatch):
    async def scenario(api, tokens, db):
        await _prepare(monkeypatch, db)
        admin = auth(tokens["admin"])
        past = "2026-01-01T00:00:00+00:00"
        full = await _application(db, purge_at=past)
        short = await _application(db, full=False, email="short@example.com", dealership="Short Motors", purge_at=past)
        listed = (await api.get("/api/admin/dealer-directory/applications", headers=admin)).text
        assert full not in listed and short not in listed
        for ref in (full, short):
            assert (await api.post(f"/api/admin/onboarding/{ref}/accept", headers=admin, json={})).status_code == 404
            assert (await api.post(f"/api/admin/onboarding/{ref}/decline", headers=admin, json={"reason": "x"})).status_code == 404
        assert await db.users.count_documents({}) == 3 and await db.dealerships.count_documents({}) == 2

    run(monkeypatch, scenario)


def test_a_decision_whose_application_changed_rolls_back_everything(monkeypatch):
    from routes import onboarding
    real, calls = onboarding.open_filter, []

    def changed_after_read(now):  # the read sees the row open; the decision's update finds it gone
        calls.append(now)
        return real(now) if len(calls) == 1 else {"status": "gone"}

    async def scenario(api, tokens, db):
        await _prepare(monkeypatch, db)
        ref = await _application(db)
        monkeypatch.setattr(onboarding, "open_filter", changed_after_read)
        res = await api.post(f"/api/admin/onboarding/{ref}/accept", headers=auth(tokens["admin"]), json={})
        assert res.status_code == 409, res.text
        assert await db.users.count_documents({}) == 3 and await db.dealerships.count_documents({}) == 2
        assert (await db.access_requests.find_one({"id": ref}))["status"] == "new"
        named = {e["event"] for e in await db.audit_events.find({"op": "event"}, {"_id": 0, "event": 1}).to_list(None)}
        assert not named & {"dealership.created", "user.created", "application.accepted"}

    run(monkeypatch, scenario)


def test_accept_into_a_dealership_racing_its_suspension_leaves_no_active_user_there(monkeypatch):
    async def scenario(api, tokens, db):
        await _prepare(monkeypatch, db)
        admin = auth(tokens["admin"])
        ref = await _application(db, dealership="A Motors")
        accepted, switched = await asyncio.gather(
            api.post(f"/api/admin/onboarding/{ref}/accept", headers=admin, json={"dealership_id": "DA"}),
            api.patch("/api/admin/dealerships/DA", headers=admin, json={"active": False}))
        assert switched.status_code == 200, switched.text
        assert accepted.status_code in (200, 409), accepted.text
        # Either order: acceptance first, then the switch-off cascade disables the new user; or the switch-off first,
        # and acceptance refuses the dealership.
        active = await db.users.count_documents({"dealership_id": "DA", "active": True})
        assert active == 0, active

    run(monkeypatch, scenario)


def test_one_name_across_accept_create_and_rename(monkeypatch):
    async def scenario(api, tokens, db):
        await _prepare(monkeypatch, db)
        admin = auth(tokens["admin"])
        ref = await _application(db, dealership="Race Motors")
        accepted, created = await asyncio.gather(
            api.post(f"/api/admin/onboarding/{ref}/accept", headers=admin, json={}),
            api.post("/api/admin/dealerships", headers=admin, json={"name": "race motors"}))
        assert sorted([accepted.status_code, created.status_code]) == [200, 409], (accepted.text, created.text)
        assert await db.dealerships.count_documents({"name": {"$regex": "^race motors$", "$options": "i"}}) == 1
        # A rename onto a taken name is refused; renaming to its own name in another case is not.
        assert (await api.patch("/api/admin/dealerships/DB", headers=admin, json={"name": "A MOTORS"})).status_code == 409
        assert (await api.patch("/api/admin/dealerships/DA", headers=admin, json={"name": "A MOTORS"})).status_code == 200

    run(monkeypatch, scenario)


def test_names_compare_ignoring_spacing_and_case_across_routes(monkeypatch):
    async def scenario(api, tokens, db):
        await _prepare(monkeypatch, db)
        admin = auth(tokens["admin"])
        made = await api.post("/api/admin/dealerships", headers=admin, json={"name": "  Race   Motors "})
        assert made.status_code == 200 and made.json()["dealership"]["name"] == "Race Motors"  # stored canonical
        ref = await _application(db, dealership="race motors", email="race@example.com")
        clash = await api.post(f"/api/admin/onboarding/{ref}/accept", headers=admin, json={})
        assert clash.status_code == 409 and clash.json()["dealership_name"] == "Race Motors"
        # A legacy name stored with odd spacing still counts, and isn't rewritten or merged.
        await db.dealerships.insert_one({"id": "DL", "name": " Old\t Town  Cars", "active": True})
        other = await _application(db, dealership="Old Town Cars", email="old@example.com")
        legacy = await api.post(f"/api/admin/onboarding/{other}/accept", headers=admin, json={})
        assert legacy.status_code == 409 and legacy.json()["dealership_id"] == "DL"
        assert (await api.post("/api/admin/dealerships", headers=admin, json={"name": "OLD TOWN CARS"})).status_code == 409
        assert (await api.patch("/api/admin/dealerships/DB", headers=admin, json={"name": "old  town cars"})).status_code == 409
        assert (await db.dealerships.find_one({"id": "DL"}))["name"] == " Old\t Town  Cars"
        assert await db.dealerships.count_documents({}) == 4

    run(monkeypatch, scenario)
