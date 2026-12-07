"""#466, #470, #471 (owner, 7 December 2026): no personal data and no report links reach a dealer; the stored report
keeps no ID number and no link, and its JSON, the supplier's PDF and the certificate are sealed at rest; the certificate
is fetched beside the report (a failed one doesn't hold the report up) and only admins open it, as the supplier's
original; reports stored before this are cleaned and sealed at start-up; the admin list carries no report bytes."""
import base64
import hashlib
import hmac
import json
import time

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

ID_NUMBER = "8001015009087"
LINK = "https://secret-bucket.s3.amazonaws.com/r.pdf?X-Amz-Signature=abc"
OWNER = "OWNER-SENTINEL"
CT_JSON = json.dumps({"ownership": {"owner_name": OWNER, "id_number": ID_NUMBER}})
REPORT_PDF, CERT_PDF = b"%PDF-1.4 report", b"%PDF-1.4 certificate"
FORBIDDEN_KEYS = {"id_number", "cartrust_json", "pdf_b64", "certificate_b64", "callback_payload", "download_url",
                  "certificate_download_url", "pdf_url", "ack"}
FORBIDDEN_TEXT = (ID_NUMBER, "secret-bucket", OWNER, base64.b64encode(REPORT_PDF).decode(), "fe1:")


def leaks(value, path="") -> list:
    """Every forbidden key or value in a response, with where it is."""
    out = []
    if isinstance(value, dict):
        for k, v in value.items():
            if k in FORBIDDEN_KEYS or str(k).lower().endswith("url") and "report" in path:
                out.append(f"{path}.{k}")
            out += leaks(v, f"{path}.{k}")
    elif isinstance(value, list):
        for i, v in enumerate(value):
            out += leaks(v, f"{path}[{i}]")
    elif isinstance(value, str) and any(t in value for t in FORBIDDEN_TEXT):
        out.append(f"{path}={value[:40]}")
    return out


def legacy_report(**more) -> dict:
    """An ownership report as stored before #466: plain JSON, plain PDF, the ID number and links."""
    return {"status": "completed", "ordered_at": "2026-12-07T11:00:00+00:00", "completed_at": "2026-12-07T11:01:00+00:00",
            "last_callback_at": "2026-12-07T11:01:00+00:00", "pdf_url": "https://secret-bucket.s3.amazonaws.com/r.pdf",
            "pdf_b64": base64.b64encode(REPORT_PDF).decode(), "ack": {"client_guid": "g-old"},
            "callback_payload": {"client_guid": "g-old", "id_number": ID_NUMBER, "certificate_download_url": LINK,
                                 "cartrust_json": CT_JSON, "request_id": "r-1"}, **more}


def test_kept_drops_id_numbers_and_links_and_seals_the_json():
    from core import field_crypto
    from routes.cartrust import _kept
    kept = _kept({"client_guid": "g", "id_number": ID_NUMBER, "ID_Number": ID_NUMBER, "certificate_download_url": LINK,
                  "downloadUrl": LINK, "cartrust_json": CT_JSON, "request_id": "r-1", "transaction_id": "t-1"})
    assert set(kept) == {"client_guid", "cartrust_json", "request_id", "transaction_id"}
    assert kept["cartrust_json"].startswith("fe1:") and _kept(kept) == kept  # idempotent
    assert field_crypto.open_text(kept["cartrust_json"], field_crypto.CARTRUST_JSON) == CT_JSON
    assert field_crypto.open_text(kept["cartrust_json"], field_crypto.CARTRUST_PDF) is None  # bound to its field
    assert field_crypto.open_text(CT_JSON, field_crypto.CARTRUST_JSON) == CT_JSON  # plain, from before: as it is


def test_a_callback_with_a_certificate_is_sealed_and_only_admins_open_the_suppliers_documents(monkeypatch):
    monkeypatch.setenv("KREDO_API_KEY", "test-shared-secret")
    for k in ("KREDO_CALLBACK_SECRET", "KREDO_CARTRUST_SKIP_HMAC", "KREDO_CARTRUST_LEGACY_SIGNATURES", "KREDO_CALLBACK_IPS"):
        monkeypatch.delenv(k, raising=False)

    async def scenario(api, tokens, db):
        from core import field_crypto
        from routes import cartrust as kredo
        cert_fails = {"now": False}

        async def fetch(_ref, url):
            if "certificate" in url:
                if cert_fails["now"]:
                    raise kredo.CartrustPdfRefused("The report storage answered 403.")
                return {"pdf_b64": base64.b64encode(CERT_PDF).decode(), "size_bytes": len(CERT_PDF)}
            return {"pdf_b64": base64.b64encode(REPORT_PDF).decode(), "size_bytes": len(REPORT_PDF)}
        monkeypatch.setattr(kredo, "_fetch_and_host_cartrust_pdf", fetch)

        def callback(guid):
            body = json.dumps({"client_guid": guid, "status": "completed", "id_number": ID_NUMBER,
                               "download_url": "https://bucket.s3.amazonaws.com/report.pdf?sig=1",
                               "certificate_download_url": "https://bucket.s3.amazonaws.com/certificate.pdf?sig=2",
                               "certificate_filename": "certificate.pdf", "cartrust_json": CT_JSON}).encode()
            ts = str(int(time.time()))
            sig = base64.b64encode(hmac.new(b"test-shared-secret", f"{ts}.".encode() + body, hashlib.sha256).digest()).decode()
            return api.post("/api/kredo/cartrust/callback", content=body,
                            headers={kredo.CARTRUST_HMAC_HEADER: sig, kredo.CARTRUST_TIMESTAMP_HEADER: ts})

        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust": {
            "status": "pending", "ordered_at": "2026-12-07T13:30:49+00:00", "ack": {"client_guid": "g-1"}}}})
        r = {"applied": (await callback("g-1")).json().get("status")}
        stored = (await db.submissions.find_one({"id": "sub-b"}))["reports"]["kredo_cartrust"]
        cb = stored["callback_payload"]
        r["stored"] = (sorted(k for k in cb if k.endswith("url") or k == "id_number"), cb["cartrust_json"][:4],
                       stored["pdf_b64"][:4], stored["certificate_b64"][:4], stored.get("certificate_error"),
                       stored.get("certificate_filename"))
        r["opens"] = field_crypto.open_text(stored["certificate_b64"], field_crypto.CARTRUST_CERT) == \
            base64.b64encode(CERT_PDF).decode()

        admin, dealer = auth(tokens["admin"]), auth(tokens["b"])
        pdf = "/api/kredo/cartrust/pdf/sub-b"
        r["admin"] = ((await api.get(f"{pdf}?certificate=1", headers=admin)).content,
                      (await api.get(f"{pdf}?original=1", headers=admin)).content)
        r["dealer"] = ((await api.get(f"{pdf}?certificate=1", headers=dealer)).status_code,)

        # Another order whose certificate can't be fetched: the report still completes; the certificate is missing.
        cert_fails["now"] = True
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust": {
            "status": "pending", "ordered_at": "2026-12-07T13:40:00+00:00", "ack": {"client_guid": "g-2"}}}})
        r["no certificate"] = ((await callback("g-2")).json().get("status"),
                               (await db.submissions.find_one({"id": "sub-b"}))["reports"]["kredo_cartrust"].get(
                                   "certificate_error"),
                               (await api.get(f"{pdf}?certificate=1", headers=admin)).status_code)
        return r

    r = run(monkeypatch, scenario)
    assert r["applied"] == "completed"
    assert r["stored"] == ([], "fe1:", "fe1:", "fe1:", None, "certificate.pdf")  # no ID number, no link; all sealed
    assert r["opens"] is True
    assert r["admin"] == (CERT_PDF, REPORT_PDF)  # opened from the sealed copies
    assert r["dealer"] == (403,)
    assert r["no certificate"] == ("completed", "The report storage answered 403.", 404)


def test_no_dealer_response_carries_personal_data_links_or_report_bytes(monkeypatch):
    """Legacy (plain) and sealed reports alike: the dealer's car, list, report status and VIN orders, and the admin
    list (#470), carry no ID number, link, owner name, raw JSON, PDF or certificate."""
    async def scenario(api, tokens, db):
        from routes.cartrust import _kept
        sealed = legacy_report()
        sealed["callback_payload"] = _kept(sealed["callback_payload"])
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust": legacy_report()}})
        await db.submissions.insert_one({"id": "sub-b2", "reference": "TA-10", "dealership_id": "DB", "dealer_id": "ub",
                                         "status": "priced", "created_at": "2026-12-07T10:00:00+00:00",
                                         "reports": {"kredo_cartrust": sealed}})
        await db.vin_report_orders.insert_one({"id": "o-1", "user_id": "ua", "report_type": "kredo_cartrust",
                                               "status": "completed", "vin": "WVWZZZ1KZAW000001", "make": "VW",
                                               "result_data": legacy_report()})
        b, a = auth(tokens["b"]), auth(tokens["a"])
        responses = {
            "car": (await api.get("/api/submissions/sub-b", headers=b)).json(),
            "sealed car": (await api.get("/api/submissions/sub-b2", headers=b)).json(),
            "my list": (await api.get("/api/submissions/my", headers=b)).json(),
            "status": (await api.get("/api/kredo/cartrust/status/sub-b", headers=b)).json(),
            "vin orders": (await api.get("/api/vin-reports/mine", headers=a)).json(),
            "vin order": (await api.get("/api/vin-reports/o-1", headers=a)).json(),
            "admin list": (await api.get("/api/admin/submissions", headers=auth(tokens["admin"]))).json(),
        }
        return {name: leaks(body) for name, body in responses.items()}, responses

    found, responses = run(monkeypatch, scenario)
    assert all(not v for v in found.values()), found
    assert responses["car"]["submission"]["reports"]["kredo_cartrust"]["status"] == "completed"  # the state still shows


def test_reports_stored_before_sealing_are_cleaned_and_sealed_at_start_up(monkeypatch):
    async def scenario(api, tokens, db):
        from core import field_crypto
        from routes.cartrust import seal_stored_reports
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust": legacy_report()}})
        await db.vin_report_orders.insert_one({"id": "o-2", "user_id": "ua", "report_type": "kredo_cartrust",
                                               "status": "completed", "result_data": legacy_report()})
        await db.cartrust_unmatched_callbacks.insert_one({"id": "q-1", "payload": legacy_report()["callback_payload"]})
        first, again = await seal_stored_reports(), await seal_stored_reports()
        sub = (await db.submissions.find_one({"id": "sub-b"}))["reports"]["kredo_cartrust"]
        order = (await db.vin_report_orders.find_one({"id": "o-2"}))["result_data"]
        quarantined = (await db.cartrust_unmatched_callbacks.find_one({"id": "q-1"}))["payload"]
        return (first, again,
                [(sorted(r["callback_payload"]), r["callback_payload"]["cartrust_json"][:4], r["pdf_b64"][:4])
                 for r in (sub, order)],
                sorted(quarantined), field_crypto.open_text(sub["callback_payload"]["cartrust_json"],
                                                            field_crypto.CARTRUST_JSON) == CT_JSON)

    first, again, reports, quarantined, opens = run(monkeypatch, scenario)
    assert first == 3 and again == 0  # idempotent
    assert reports == [(["cartrust_json", "client_guid", "request_id"], "fe1:", "fe1:")] * 2
    assert quarantined == ["cartrust_json", "client_guid", "request_id"] and opens
