"""#834: adding a user needs no ID number (one given is still checked and sealed), and a dealership's address is kept
on separate lines with the joined one-line address every reader uses written beside it."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_user_manager import NEW

LINES = {"street": " 123  Main Road ", "street2": "", "suburb": "Bryanston", "city": "Johannesburg", "postal_code": "2191"}


def test_user_without_id_number_and_address_on_lines(monkeypatch):
    async def scenario(api, tokens, db):
        adm = auth(tokens["admin"])
        user = {"email": "noid@example.com", "password": NEW,
                "dealer_info": {"first_name": "Nia", "last_name": "Cole", "phone": "0820000000"}}
        no_id = (await api.post("/api/admin/dealerships/DA/users", json=user, headers=adm)).status_code
        blank = (await api.post("/api/admin/dealerships/DA/users", json={**user, "email": "blank@example.com",
                                                                          "sa_id_number": ""}, headers=adm)).status_code
        bad = (await api.post("/api/admin/dealerships/DA/users", json={**user, "email": "bad@example.com",
                                                                        "sa_id_number": "1234"}, headers=adm)).status_code
        created = await db.users.find_one({"email": "noid@example.com"}, {"_id": 0})
        made = (await api.post("/api/admin/dealerships", json={"name": "Lines Motors", "address_lines": LINES,
                                                               "province": "Gauteng"}, headers=adm)).json()["dealership"]
        patched = (await api.patch(f"/api/admin/dealerships/{made['id']}", json={"address_lines": {**LINES, "street2": "Unit 4"}},
                                   headers=adm)).status_code
        after = await db.dealerships.find_one({"id": made["id"]}, {"_id": 0})
        return no_id, blank, bad, created, made, patched, after

    no_id, blank, bad, created, made, patched, after = run(monkeypatch, scenario)
    assert (no_id, blank, bad) == (200, 200, 400)
    assert created["sa_id_number_enc"] is None and "sa_id_number" not in created
    assert made["address"] == "123 Main Road, Bryanston, Johannesburg, 2191" and made["province"] == "Gauteng"
    assert made["address_lines"]["street"] == "123 Main Road"
    assert patched == 200 and after["address"] == "123 Main Road, Unit 4, Bryanston, Johannesburg, 2191"
    assert after["address_lines"]["street2"] == "Unit 4"


def test_one_line_address_update_replaces_the_lines(monkeypatch):
    """#837 review: an older caller sends only `address`. The saved lines would then be stale (and the edit form would
    send them back), so they are cleared; an update with no address leaves both alone, however long the old one is."""
    async def scenario(api, tokens, db):
        adm = auth(tokens["admin"])
        made = (await api.post("/api/admin/dealerships", json={"name": "Old Caller Motors", "address_lines": LINES},
                               headers=adm)).json()["dealership"]
        url = f"/api/admin/dealerships/{made['id']}"
        await api.patch(url, json={"address": "9 New Street, Sandton"}, headers=adm)
        moved = await db.dealerships.find_one({"id": made["id"]}, {"_id": 0})
        long_address = "Unit 12, " + "Very Long Business Park Name " * 5 + "Sandton"
        await api.patch(url, json={"address": long_address}, headers=adm)
        unrelated = (await api.patch(url, json={"vat_no": "4123456789"}, headers=adm)).status_code
        kept = await db.dealerships.find_one({"id": made["id"]}, {"_id": 0})
        return moved, unrelated, kept, long_address

    moved, unrelated, kept, long_address = run(monkeypatch, scenario)
    assert moved["address"] == "9 New Street, Sandton" and "address_lines" not in moved
    assert unrelated == 200 and kept["address"] == long_address and len(long_address) > 120


def test_a_managers_own_address_change_drops_the_stale_lines(monkeypatch):
    """#1612: the dealer's own form has a one-line address. Changing it left the old lines for the admin form to show
    and send back; the form sends every field, so an unchanged address keeps them."""
    async def scenario(api, tokens, db):
        import server
        url = "/api/my-dealership"
        await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True}})
        manager = auth(server.sign_token("ua", "a@example.com", "dealer", amr=("pwd", "otp")))
        await api.patch("/api/admin/dealerships/DA", headers=auth(tokens["admin"]), json={"address_lines": LINES})
        before = await db.dealerships.find_one({"id": "DA"}, {"_id": 0})
        same = await api.patch(url, headers=manager, json={"address": before["address"], "contact_phone": "012"})
        kept = await db.dealerships.find_one({"id": "DA"}, {"_id": 0})
        moved = await api.patch(url, headers=manager, json={"address": "9 New Street, Sandton"})
        return before, same.status_code, kept, moved.status_code, await db.dealerships.find_one({"id": "DA"}, {"_id": 0})

    before, same, kept, moved, after = run(monkeypatch, scenario)
    assert same == 200 and kept["address_lines"] == before["address_lines"] and kept["contact_phone"] == "012"
    assert moved == 200 and after["address"] == "9 New Street, Sandton" and "address_lines" not in after


def test_the_province_can_be_cleared(monkeypatch):
    """#1612: choosing the picked province again sends "", which refused the whole form."""
    async def scenario(api, tokens, db):
        adm, url = auth(tokens["admin"]), "/api/admin/dealerships/DA"
        assert (await api.patch(url, headers=adm, json={"province": "Gauteng"})).status_code == 200
        untouched = (await api.patch(url, headers=adm, json={"province": None, "vat_no": "1"})).json()["dealership"]["province"]
        cleared = await api.patch(url, headers=adm, json={"province": "", "name": "A Motors"})
        made = await api.post("/api/admin/dealerships", headers=adm, json={"name": "No Province Motors", "province": ""})
        wrong = await api.patch(url, headers=adm, json={"province": "Atlantis"})
        return untouched, cleared, await db.dealerships.find_one({"id": "DA"}, {"_id": 0}), made, wrong.status_code

    untouched, cleared, saved, made, wrong = run(monkeypatch, scenario)
    assert untouched == "Gauteng" and cleared.status_code == 200 and saved["province"] is None
    assert made.status_code == 200 and "province" not in made.json()["dealership"] and wrong == 422


def test_an_emptied_box_clears_the_vat_number_registration_and_accounts_contact(monkeypatch):
    """#1499: an emptied box ("") clears what was saved, so invoices stop using it. A null still changes nothing: an
    older form sends null for every box its read left blank."""
    contact = {"accounts_contact_name": "Jane", "accounts_contact_phone": "082", "accounts_contact_email": "jane@old.example"}

    async def scenario(api, tokens, db):
        adm, url = auth(tokens["admin"]), "/api/admin/dealerships/DA"

        async def saved(body):
            assert (await api.patch(url, headers=adm, json=body)).status_code == 200
            return await db.dealerships.find_one({"id": "DA"}, {"_id": 0, "vat_no": 1, "company_reg_no": 1, "accounts_contact": 1})

        filled = await saved({"vat_no": "4520123456", "company_reg_no": "2020/1", **contact})
        nulls = await saved({"name": "A Motors", "vat_no": None, "company_reg_no": None, **dict.fromkeys(contact)})
        email = await saved({"accounts_contact_email": ""})
        cleared = await saved({"vat_no": " ", "company_reg_no": "", **dict.fromkeys(contact, "")})
        return filled, nulls, email, cleared

    filled, nulls, email, cleared = run(monkeypatch, scenario)
    assert nulls == filled and filled["vat_no"] == "4520123456"
    assert email["accounts_contact"] == {"name": "Jane", "phone": "082", "email": None}
    assert cleared == {"vat_no": None, "company_reg_no": None, "accounts_contact": {"name": None, "phone": None, "email": None}}
