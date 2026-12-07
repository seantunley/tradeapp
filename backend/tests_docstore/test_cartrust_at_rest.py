"""#466, #470, #471 and the review of #472 (owner, 7 December 2026): dealers see owners' names, initials, dates and
status, never ID or passport numbers, contact details, addresses or report links; Kredo's original PDF and the
certificate are for admins only; stored personal data is sealed at rest.

The callback is kept as an allowlist of plain metadata with everything else sealed; no link is kept; the supplier's
PDF, certificate and the derived owner history are sealed. The certificate is stored on its own fences, retried on a
duplicate, never replaced by a failure. Reports stored before are sealed by a bounded, resumable, verified migration.
The admin list carries no report bytes."""
import base64
import hashlib
import hmac
import json
import time

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

ID_NUMBER = "8001015009087"
LINK = "https://secret-bucket.s3.amazonaws.com/r.pdf?X-Amz-Signature=abc"
CT = json.dumps({"ownership": {"OwnerID": ID_NUMBER, "PreviousOwnerID": "7001015009088", "OwnerName": "Jane Owner",
                               "Phone": "0821234567"}, "pdf_sections": [], "report_link": LINK, "marker": "CT-SENTINEL"})
REPORT_PDF, CERT_PDF = b"%PDF-1.4 report", b"%PDF-1.4 certificate"
FORBIDDEN_KEYS = {"id_number", "cartrust_json", "pdf_b64", "certificate_b64", "callback_payload", "download_url",
                  "certificate_download_url", "pdf_url", "ack", "sealed"}
FORBIDDEN_TEXT = (ID_NUMBER, "7001015009088", "0821234567", "secret-bucket", "CT-SENTINEL",
                  base64.b64encode(REPORT_PDF).decode(), "fe1:")


def leaks(value, path="") -> list:
    """Every forbidden key or value in a response, with where it is."""
    out = []
    if isinstance(value, dict):
        for k, v in value.items():
            if k in FORBIDDEN_KEYS:
                out.append(f"{path}.{k}")
            out += leaks(v, f"{path}.{k}")
    elif isinstance(value, list):
        for i, v in enumerate(value):
            out += leaks(v, f"{path}[{i}]")
    elif isinstance(value, str) and any(t in value for t in FORBIDDEN_TEXT):
        out.append(f"{path}={value[:40]}")
    return out


def supplier_callback(guid="g-1", **more) -> dict:
    """A callback shaped like Kredo's real one (7 December 2026), with nested personal data, extra fields and links."""
    return {"client_guid": guid, "status": "completed", "request_id": "r-1", "transaction_id": "t-1",
            "created_at": "2026-12-07T13:34:27Z", "document_type": "cartrust", "file_type": "pdf",
            "content_type": "application/pdf", "download_url_expires_in_seconds": 3600, "id_number": ID_NUMBER,
            "OwnerID": ID_NUMBER, "PreviousOwnerID": "7001015009088", "filename": "TA-000001 Jane Owner.pdf",
            "certificate_filename": "cert Jane Owner.pdf", "owner": {"name": "Jane Owner", "cell": "0821234567"},
            "sealed": "fe1:not-ours", "cartrust_json": CT,
            "download_url": "https://bucket.s3.amazonaws.com/report.pdf?sig=1",
            "certificate_download_url": "https://bucket.s3.amazonaws.com/certificate.pdf?sig=2", **more}


def legacy_report(**more) -> dict:
    """An ownership report as stored before #466: plain payload, plain PDF, a plain owner history and a link."""
    return {"status": "completed", "ordered_at": "2026-12-07T11:00:00+00:00", "completed_at": "2026-12-07T11:01:00+00:00",
            "last_callback_at": "2026-12-07T11:01:00+00:00", "pdf_url": "https://secret-bucket.s3.amazonaws.com/r.pdf",
            "pdf_b64": base64.b64encode(REPORT_PDF).decode(), "ack": {"client_guid": "g-old"},
            "ownership_status": "populated",
            "ownership_summary": {"count": 1, "timeline": [{"name": "Jane Owner", "kind": "current"}]},
            "callback_payload": {"client_guid": "g-old", "id_number": ID_NUMBER, "certificate_download_url": LINK,
                                 "cartrust_json": CT, "request_id": "r-1"}, **more}


def test_the_payload_is_an_allowlist_with_everything_else_sealed():
    from core import field_crypto
    from services.cartrust_store import SAFE_META, open_summary, payload_content, seal_payload, seal_summary
    kept = seal_payload(supplier_callback())
    assert set(kept) <= SAFE_META | {"sealed"} and kept["sealed"].startswith("fe1:")
    for secret in (ID_NUMBER, "Jane Owner", "0821234567", "bucket", "CT-SENTINEL", "fe1:not-ours"):
        assert secret not in json.dumps({k: v for k, v in kept.items() if k != "sealed"})
    content = payload_content(kept)
    assert content["cartrust_json"] == CT and content["owner"] == {"name": "Jane Owner", "cell": "0821234567"}
    assert content["sealed"] == "fe1:not-ours"  # what the supplier sends is sealed, never taken as already sealed
    for dropped in ("id_number", "OwnerID", "PreviousOwnerID", "download_url", "certificate_download_url"):
        assert dropped not in content
    assert payload_content({**kept, "sealed": kept["sealed"][:-8] + "AAAAAAAA"}).get("cartrust_json") is None  # corrupt
    assert payload_content({"client_guid": "g", "cartrust_json": CT})["cartrust_json"] == CT  # plain, from before
    summary = {"count": 2, "timeline": [{"name": "Jane Owner"}]}
    sealed = seal_summary(summary)
    assert sealed.startswith("fe1:") and open_summary(sealed) == summary and open_summary(summary) == summary
    assert open_summary(field_crypto.seal(json.dumps(summary), field_crypto.CARTRUST_PDF)) is None  # another kind


def _sign(body: bytes) -> dict:
    from routes import cartrust as kredo
    ts = str(int(time.time()))
    sig = base64.b64encode(hmac.new(b"test-shared-secret", f"{ts}.".encode() + body, hashlib.sha256).digest()).decode()
    return {kredo.CARTRUST_HMAC_HEADER: sig, kredo.CARTRUST_TIMESTAMP_HEADER: ts}


def _keyed(monkeypatch):
    monkeypatch.setenv("KREDO_API_KEY", "test-shared-secret")
    for k in ("KREDO_CALLBACK_SECRET", "KREDO_CARTRUST_SKIP_HMAC", "KREDO_CARTRUST_LEGACY_SIGNATURES", "KREDO_CALLBACK_IPS"):
        monkeypatch.delenv(k, raising=False)


def test_a_callback_is_sealed_and_only_the_right_admin_opens_the_suppliers_documents(monkeypatch):
    _keyed(monkeypatch)

    async def scenario(api, tokens, db):
        from routes import cartrust as kredo

        async def fetch(_ref, url):
            pdf = CERT_PDF if "certificate" in url else REPORT_PDF
            return {"pdf_b64": base64.b64encode(pdf).decode(), "size_bytes": len(pdf)}
        monkeypatch.setattr(kredo, "_fetch_and_host_cartrust_pdf", fetch)
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust": {
            "status": "pending", "ordered_at": "2026-12-07T13:30:49+00:00", "ack": {"client_guid": "g-1"}}}})
        body = json.dumps(supplier_callback()).encode()
        r = {"applied": (await api.post("/api/kredo/cartrust/callback", content=body, headers=_sign(body))).json()}
        stored = (await db.submissions.find_one({"id": "sub-b"}))["reports"]["kredo_cartrust"]
        rest = json.dumps({k: v for k, v in stored.items() if k not in ("callback_payload", "pdf_b64", "certificate_b64")})
        r["stored"] = (sorted(stored["callback_payload"]), "pdf_url" in stored, stored["pdf_b64"][:4],
                       stored["certificate_b64"][:4], "certificate_filename" in stored,
                       [t for t in (ID_NUMBER, "bucket", "Jane Owner", "0821234567", "CT-SENTINEL") if t in rest])
        admin, dealer, other = auth(tokens["admin"]), auth(tokens["b"]), auth(tokens["a"])
        pdf = "/api/kredo/cartrust/pdf/sub-b"
        r["admin"] = ((await api.get(f"{pdf}?certificate=1", headers=admin)).content,
                      (await api.get(f"{pdf}?original=1", headers=admin)).content)
        r["dealer"] = ((await api.get(f"{pdf}?certificate=1", headers=dealer)).status_code,
                       (await api.get(f"{pdf}?certificate=1", headers=other)).status_code)  # another dealership
        detail = (await api.get("/api/submissions/sub-b", headers=admin)).json()["submission"]["reports"]["kredo_cartrust"]
        r["flags"] = (detail.get("has_original_pdf"), detail.get("has_certificate"))
        # Bad ciphertext: corrupt, sealed as another kind, or none: 404, never a crash or the wrong bytes.
        good = stored["certificate_b64"]
        from core import field_crypto
        for bad in (good[:-10] + "AAAAAAAAAA", field_crypto.seal(base64.b64encode(CERT_PDF).decode(), field_crypto.CARTRUST_PDF), None):
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust.certificate_b64": bad}})
            r.setdefault("bad", []).append((await api.get(f"{pdf}?certificate=1", headers=admin)).status_code)
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust.certificate_b64": good}})
        await db.users.update_one({"id": "adm"}, {"$set": {"role": "dealer"}})  # demoted, with an admin token
        r["demoted"] = (await api.get(f"{pdf}?certificate=1", headers=admin)).status_code
        return r

    r = run(monkeypatch, scenario)
    assert r["applied"]["status"] == "completed"
    assert r["stored"] == (["client_guid", "content_type", "created_at", "document_type", "file_type", "request_id",
                            "sealed", "status", "transaction_id"], False, "fe1:", "fe1:", False, [])
    assert r["admin"] == (CERT_PDF, REPORT_PDF)  # opened from the sealed copies
    assert r["dealer"] == (403, 403)
    assert r["flags"] == (True, True)
    assert r["bad"] == [404, 404, 404]
    assert r["demoted"] == 403


def test_a_vin_orders_certificate_is_for_admins_only(monkeypatch):
    """The second endpoint (#471): a standalone VIN order's certificate. Its own dealer and another are refused; an
    admin opens it; a corrupt one is a 404."""
    async def scenario(api, tokens, db):
        from core import field_crypto
        from services.cartrust_store import seal_pdf
        cert = seal_pdf(base64.b64encode(CERT_PDF).decode(), field_crypto.CARTRUST_CERT)
        await db.vin_report_orders.insert_one({"id": "o-c", "user_id": "ua", "report_type": "kredo_cartrust",
                                               "status": "completed", "vin": "WVWZZZ1KZAW000001", "make": "VW",
                                               "result_data": {**legacy_report(), "certificate_b64": cert}})
        url = "/api/vin-reports/o-c/pdf?certificate=1"
        r = [(await api.get(url, headers=auth(tokens[who]))).status_code for who in ("a", "b")]
        admin = await api.get(url, headers=auth(tokens["admin"]))
        await db.vin_report_orders.update_one({"id": "o-c"}, {"$set": {"result_data.certificate_b64": cert[:-10] + "A" * 10}})
        corrupt = (await api.get(url, headers=auth(tokens["admin"]))).status_code
        return r, admin.status_code, admin.content, corrupt

    dealers, code, content, corrupt = run(monkeypatch, scenario)
    assert dealers == [403, 403] and (code, content) == (200, CERT_PDF) and corrupt == 404


def test_the_certificate_is_retried_and_never_replaced_by_a_failure(monkeypatch):
    _keyed(monkeypatch)

    async def scenario(api, tokens, db):
        from routes import cartrust as kredo
        mode = {"certificate": "busy", "report": "ok"}

        async def fetch(_ref, url):
            if "certificate" in url:
                if mode["certificate"] == "busy":
                    raise kredo.CartrustPdfUnavailable("storage answered 503")
                if mode["certificate"] == "refused":
                    raise kredo.CartrustPdfRefused("The report storage answered 403.")
                return {"pdf_b64": base64.b64encode(CERT_PDF).decode(), "size_bytes": len(CERT_PDF)}
            if mode["report"] == "refused":
                raise kredo.CartrustPdfRefused("The report storage answered 403.")
            return {"pdf_b64": base64.b64encode(REPORT_PDF).decode(), "size_bytes": len(REPORT_PDF)}
        monkeypatch.setattr(kredo, "_fetch_and_host_cartrust_pdf", fetch)
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust": {
            "status": "pending", "ordered_at": "2026-12-07T13:30:49+00:00", "ack": {"client_guid": "g-1"}}}})
        report = lambda: db.submissions.find_one({"id": "sub-b"})  # noqa: E731
        body = json.dumps(supplier_callback()).encode()
        headers = _sign(body)
        first = await api.post("/api/kredo/cartrust/callback", content=body, headers=headers)
        r = {"first": (first.status_code, (await report())["reports"]["kredo_cartrust"]["status"],
                       (await report())["reports"]["kredo_cartrust"].get("certificate_error"))}
        mode["certificate"] = "ok"
        again = await api.post("/api/kredo/cartrust/callback", content=body, headers=headers)  # Kredo's retry
        r["retried"] = (again.json(), bool((await report())["reports"]["kredo_cartrust"].get("certificate_b64")))
        # A later delivery whose certificate is refused: the stored certificate stays, with no error.
        mode["certificate"] = "refused"
        body2 = json.dumps(supplier_callback(request_id="r-2")).encode()
        await api.post("/api/kredo/cartrust/callback", content=body2, headers=_sign(body2))
        kept = (await report())["reports"]["kredo_cartrust"]
        r["kept"] = (bool(kept.get("certificate_b64")), kept.get("certificate_error"))
        # A completed report, a later delivery whose report is refused but whose certificate comes: stored anyway.
        await db.submissions.update_one({"id": "sub-b"}, {"$unset": {"reports.kredo_cartrust.certificate_b64": ""}})
        mode.update(certificate="ok", report="refused")
        body3 = json.dumps(supplier_callback(request_id="r-3")).encode()
        late = await api.post("/api/kredo/cartrust/callback", content=body3, headers=_sign(body3))
        r["certificate only"] = (late.status_code, bool((await report())["reports"]["kredo_cartrust"].get("certificate_b64")),
                                 (await report())["reports"]["kredo_cartrust"]["status"])
        return r

    r = run(monkeypatch, scenario)
    assert r["first"] == (503, "completed", "The certificate couldn't be downloaded just now.")  # applied; retry asked
    assert r["retried"] == ({"ok": True, "duplicate": True}, True)  # the duplicate fetched the certificate
    assert r["kept"] == (True, None)
    assert r["certificate only"] == (200, True, "completed")


def test_no_dealer_response_carries_identifiers_links_or_report_bytes(monkeypatch):
    """Legacy (plain) and sealed reports alike: the dealer's car, list, report status and VIN orders, and the admin
    list (#470)."""
    async def scenario(api, tokens, db):
        from services.cartrust_store import seal_payload, seal_summary
        sealed = legacy_report()
        sealed["callback_payload"] = seal_payload(sealed["callback_payload"])
        sealed["ownership_summary"] = seal_summary(sealed["ownership_summary"])
        del sealed["pdf_url"]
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
    sealed_view = responses["sealed car"]["submission"]["reports"]["kredo_cartrust"]
    assert sealed_view["status"] == "completed" and sealed_view["ownership_summary"]["count"] == 1  # opened for the view


def test_the_migration_is_bounded_resumable_verified_and_loses_races(monkeypatch):
    async def scenario(api, tokens, db):
        from services import cartrust_store as store
        for i in range(3):
            await db.submissions.insert_one({"id": f"m-{i}", "dealership_id": "DB",
                                             "reports": {"kredo_cartrust": legacy_report()}})
        await db.vin_report_orders.insert_one({"id": "o-2", "report_type": "kredo_cartrust", "result_data": legacy_report()})
        await db.cartrust_unmatched_callbacks.insert_one({"id": "q-1", "payload": legacy_report()["callback_payload"]})
        await db.submissions.insert_one({"id": "m-bad", "reports": {"kredo_cartrust": {"pdf_b64": "fe1:00000000:AAAA"}}})
        r = {"first run": await store.seal_stored_reports(db, batch=1, max_batches=2)}
        r["checkpoint"] = (await db.migrations.find_one({"id": store.MIGRATION_ID}))
        for _ in range(10):
            await store.seal_stored_reports(db, batch=2, max_batches=50)
        r["state"] = await db.migrations.find_one({"id": store.MIGRATION_ID}, {"_id": 0})
        r["after done"] = await store.seal_stored_reports(db)
        sub = (await db.submissions.find_one({"id": "m-0"}))["reports"]["kredo_cartrust"]
        order = (await db.vin_report_orders.find_one({"id": "o-2"}))["result_data"]
        q = (await db.cartrust_unmatched_callbacks.find_one({"id": "q-1"}))["payload"]
        r["sealed"] = [(sorted(x["callback_payload"]), "pdf_url" in x, x["pdf_b64"][:4], x["ownership_summary"][:4])
                       for x in (sub, order)] + [sorted(q)]
        r["bad"] = (await db.submissions.find_one({"id": "m-bad"}))["reports"]["kredo_cartrust"]["pdf_b64"]
        # A stale read loses: the record changed after it was read, so the write doesn't land.
        await db.submissions.insert_one({"id": "m-race", "reports": {"kredo_cartrust": legacy_report()}})
        stale = await db.submissions.find_one({"id": "m-race"}, {"_id": 0})
        await db.submissions.update_one({"id": "m-race"}, {"$set": {"reports.kredo_cartrust.pdf_b64": "UERGLW5ldw=="}})
        counts = {"changed": 0, "invalid": 0, "lost_race": 0}
        await store._seal_row(db, "submissions", "reports.kredo_cartrust.", stale, counts)
        r["race"] = (counts, (await db.submissions.find_one({"id": "m-race"}))["reports"]["kredo_cartrust"]["pdf_b64"])
        return r

    r = run(monkeypatch, scenario)
    assert r["first run"]["changed"] <= 2  # bounded: at most max_batches x batch records in one run
    assert r["checkpoint"]["submissions"] not in ("", "done")  # resumed from here next time
    assert r["state"]["passes"] == 2 and r["after done"] == {"changed": 0, "invalid": 0, "lost_race": 0}
    assert r["sealed"][:2] == [(["client_guid", "request_id", "sealed"], False, "fe1:", "fe1:")] * 2
    assert r["sealed"][2] == ["client_guid", "request_id", "sealed"]
    assert r["bad"] == "fe1:00000000:AAAA"  # can't be opened: counted, left as it is
    assert r["race"] == ({"changed": 0, "invalid": 0, "lost_race": 1}, "UERGLW5ldw==")
