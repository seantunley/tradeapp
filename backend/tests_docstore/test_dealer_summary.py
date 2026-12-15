"""#1086: the Accounts person page reads one dealer by id, not their dealership's whole roster."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def test_summary_reads_one_dealer_without_photos_or_secrets(monkeypatch):
    from test_open_car_fast import PIC

    async def scenario(api, tokens, db):
        adm = auth(tokens["admin"])
        path = "/api/admin/dealers/ub/summary"
        await db.users.update_one({"id": "ub"}, {"$set": {
            "sa_id_number_enc": "sensitive", "private_marker": "private", "is_manager": True,
            "dealer_info": {"first_name": "Bea", "last_name": "B", "phone": "082", "job_title": "Sales",
                            "id_number_enc": "sealed"},
            "company_info": {"company_name": "B Motors", "company_address": "1 Main Rd"}}})
        await db.submissions.insert_one({"id": "elsewhere", "dealer_id": "ub", "dealership_id": "DA"})
        first = await api.get(path, headers=adm)
        assert first.status_code == 200, first.text
        dealer = first.json()["dealer"]
        assert dealer["submission_count"] == 2  # lifetime, every dealership (as the list counts it)
        assert dealer["dealership"]["name"] == "B Motors" and dealer["dealership_id"] == "DB"
        assert dealer["dealer_info"] == {"first_name": "Bea", "last_name": "B", "phone": "082", "job_title": "Sales"}
        assert dealer["company_info"]["company_address"] == "1 Main Rd"
        assert dealer["is_manager"] is True and dealer["active"] is True and dealer["archived_at"] is None
        assert dealer["has_photos"] is False
        for secret in ("private_marker", "sensitive", "sealed", "password", "role"):
            assert secret not in first.text

        saved = await api.post("/api/admin/dealers/ub/photos", headers=adm, json={"profile_pic": PIC})
        assert saved.status_code == 200, saved.text
        again = await api.get(path, headers=adm)
        assert again.json()["dealer"]["has_photos"] is True
        assert "profile_pic" not in again.text and "data:image" not in again.text  # presence only, no payload

        await db.users.update_one({"id": "ub"}, {"$set": {"archived_at": "2026-01-01"}})
        assert (await api.get(path, headers=adm)).json()["dealer"]["archived_at"] == "2026-01-01"

        assert (await api.get("/api/admin/dealers/adm/summary", headers=adm)).status_code == 404  # not a dealer
        assert (await api.get("/api/admin/dealers/nobody/summary", headers=adm)).status_code == 404
        assert (await api.get(path, headers=auth(tokens["a"]))).status_code == 403  # a dealer (ub is archived by now)
    run(monkeypatch, scenario)
