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
