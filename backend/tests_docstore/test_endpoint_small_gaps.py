"""The small gaps the endpoint sweep found (#1510): each caller gets only what is theirs, a supplier is paid once for
the same question, and an odd value is refused instead of ending in an error."""
from datetime import datetime, timedelta, timezone

from billing import webhooks
from pdf_safety import SafeParagraph
from test_api_core import auth, pytestmark, run  # noqa: F401
from test_lifecycle import CAR

VIN = "WVWZZZ1KZAW000001"


def test_company_details_show_only_the_form_and_a_manager_changes_what_invoices_print(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        a, url = auth(tokens["a"]), "/api/my-dealership"
        await db.dealerships.update_one({"id": "DA"}, {"$set": {
            "address": "1 Main Road", "contact_phone": "011", "admin_note": "SECRET-NOTE", "accounts_contact": "SECRET-CONTACT",
            "verification_documents": [{"name": "SECRET-DOC"}]}})
        out = {"read": (await api.get(url, headers=a)).text}
        out["staff"] = [(await api.patch(url, headers=a, json=body)).status_code for body in (
            {"address": "2 Other Road"}, {"contact_email": "me@example.com"}, {"invoice_notes": "Pay here instead"})]
        # The form sends every field: an unchanged address doesn't stop a new phone number.
        saved = await api.patch(url, headers=a, json={"address": "1 Main Road", "contact_phone": "012"})
        out["phone"], out["saved"] = saved.json()["dealership"]["contact_phone"], saved.text
        await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True}})
        m = auth(server.sign_token("ua", "a@example.com", "dealer", amr=("pwd", "otp")))
        out["manager"] = (await api.patch(url, headers=m, json={"address": "2 Other Road"})).json()["dealership"]["address"]
        return out

    r = run(monkeypatch, scenario)
    assert "SECRET" not in r["read"] + r["saved"] and "1 Main Road" in r["read"]
    assert r["staff"] == [403, 403, 403] and r["phone"] == "012" and r["manager"] == "2 Other Road"


def test_the_same_vin_report_within_a_day_is_the_stored_one(monkeypatch):
    from routes import vin_reports
    calls, found = [], {"claim-history": {"result": {"claim": [{}]}}}

    class Supplier:
        answer = found

        async def vin_history(self, vin):
            calls.append(vin)
            return self.answer

    monkeypatch.setattr(vin_reports, "get_kredo_client", Supplier)

    async def scenario(api, tokens, db):
        async def order(who="a", vin=VIN, **more):
            r = await api.post("/api/vin-reports/order", headers=auth(tokens[who]),
                               json={"make": "VW", "vin": vin, "report_type": "vin_history", **more})
            return r.status_code, len(calls)

        out = [await order(), await order(), await order(request_id="another-press")]  # paid once
        out.append(await order("b"))                                                    # another dealership's own order
        await db.vin_report_orders.update_many({"user_id": "ua"}, {"$set": {
            "ordered_at": (datetime.now(timezone.utc) - timedelta(days=1, minutes=1)).isoformat()}})
        out.append(await order())                                                       # a day later: looked up again
        monkeypatch.setattr(Supplier, "answer", {"claim-history": {"result": {}}})
        out += [await order(vin=VIN[:-1] + "2"), await order(vin=VIN[:-1] + "2")]       # "nothing found" is kept too
        return out

    assert run(monkeypatch, scenario) == [(200, 1), (200, 1), (200, 1), (200, 2), (200, 3), (404, 4), (404, 4)]


def test_a_repeated_submission_never_returns_the_stored_supplier_report(monkeypatch):
    async def scenario(api, tokens, db):
        await db.submissions.insert_one({
            "id": "sub-a", "dealership_id": "DA", "dealer_id": "ua", "idempotency_key": "k-1",
            "reports": {"kredo_cartrust": {"status": "completed", "raw": "SUPPLIER-MARK"}}})
        return await api.post("/api/submissions", headers={**auth(tokens["a"]), "Idempotency-Key": "k-1"}, json=CAR)

    r = run(monkeypatch, scenario)
    assert r.status_code == 200 and r.json()["id"] == "sub-a" and r.json()["duplicate"] and "SUPPLIER-MARK" not in r.text


def test_odd_values_are_refused_and_the_catalogue_needs_a_session(monkeypatch):
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        return [(await api.get(path, headers=h)).status_code for path, h in (
            ("/api/vehicles/options", {}), ("/api/vehicles/options", a),
            ("/api/vin-reports/mine?limit=99999999999999999999", a), ("/api/vin-reports/mine?limit=0", a),
            ("/api/history?since=0001-01-01", a), ("/api/reports/catalog", a), ("/api/kredo/makes", a))]

    assert run(monkeypatch, scenario) == [401, 200, 422, 422, 200, 404, 404]


def test_an_odd_signature_or_markup_is_not_an_error():
    assert webhooks.signature_ok(b"{}", "\u00e9", "key") is False
    assert SafeParagraph("<para></para>", _style()) is not None


def _style():
    from reportlab.lib.styles import getSampleStyleSheet
    return getSampleStyleSheet()["Normal"]
