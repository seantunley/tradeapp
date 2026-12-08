"""#469 review: the admin's car detail says whether Kredo's original ownership PDF is stored (has_original_pdf), so the
cockpit offers it only then; a dealer's detail never carries the PDF, the flag or the callback."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def test_the_original_pdf_flag_reaches_the_admin_detail_only(monkeypatch):
    async def scenario(api, tokens, db):
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust": {
            "status": "completed", "pdf_b64": "JVBERi0xLjQK", "callback_payload": {"id_number": "x"}}}})
        admin = (await api.get("/api/submissions/sub-b", headers=auth(tokens["admin"]))).json()["submission"]
        dealer = (await api.get("/api/submissions/sub-b", headers=auth(tokens["b"]))).json()["submission"]
        await db.submissions.update_one({"id": "sub-b"}, {"$unset": {"reports.kredo_cartrust.pdf_b64": ""}})
        none = (await api.get("/api/submissions/sub-b", headers=auth(tokens["admin"]))).json()["submission"]
        return admin["reports"]["kredo_cartrust"], dealer["reports"]["kredo_cartrust"], none["reports"]["kredo_cartrust"]

    admin, dealer, none = run(monkeypatch, scenario)
    assert admin["has_original_pdf"] is True and none["has_original_pdf"] is False
    assert not {"pdf_b64", "callback_payload", "has_original_pdf"} & set(dealer)
