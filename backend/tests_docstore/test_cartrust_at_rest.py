"""#466, #470, #471 and the reviews of #472 (owner, 7 December 2026): dealers see owners' names, initials, dates and
status, never ID or passport numbers, contact details, addresses or report links; Kredo's original PDF and the
certificate are for admins only; stored personal data is sealed at rest.

The callback is kept as a strict allowlist of plain metadata with everything else (links removed) sealed; the
supplier's PDF, certificate and the derived owner history are sealed. The certificate is stored on its own fences and
retried only for a delivery that matched its order, under its own lease. Reports stored before are sealed by a
leased, resumable, verified migration, trash entries included. The admin list carries no report bytes."""
import asyncio
import base64
import hashlib
import hmac
import json
import time

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

ID_NUMBER = "8001015009087"
LINK = "https://secret-bucket.s3.amazonaws.com/r.pdf?X-Amz-Signature=abc"
CT = json.dumps({"ownership": {"OwnerID": ID_NUMBER, "PreviousOwnerID": "7001015009088", "OwnerName": "Jane Owner",
                               "Phone": "0821234567", "pdf_download_url": LINK},
                 "pdf_sections": [{"heading": "Links", "rows": [["See " + LINK]]}], "marker": "CT-SENTINEL"})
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
    """An ownership report as stored before #466: plain payload, plain PDF, a plain owner history, a link and Kredo's
    full acknowledgement."""
    return {"status": "completed", "ordered_at": "2026-12-07T11:00:00+00:00", "completed_at": "2026-12-07T11:01:00+00:00",
            "last_callback_at": "2026-12-07T11:01:00+00:00", "pdf_url": "https://secret-bucket.s3.amazonaws.com/r.pdf",
            "pdf_b64": base64.b64encode(REPORT_PDF).decode(), "ack": {"client_guid": "g-old", "message": "for Jane"},
            "ownership_status": "populated",
            "ownership_summary": {"count": 1, "timeline": [{"name": "Jane Owner", "kind": "current"}]},
            "callback_payload": {"client_guid": "g-old", "id_number": ID_NUMBER, "certificate_download_url": LINK,
                                 "cartrust_json": CT, "request_id": "r-1"}, **more}


def test_the_payload_is_a_strict_allowlist_with_links_removed_and_everything_else_sealed():
    from core import field_crypto
    from services.cartrust_store import (LINK_REMOVED, SAFE_META, envelope_ok, open_summary, payload_content,
                                         seal_payload, seal_summary)
    kept = seal_payload(supplier_callback())
    assert set(kept) <= SAFE_META | {"sealed"} and envelope_ok(kept)
    plain = json.dumps({k: v for k, v in kept.items() if k != "sealed"})
    for secret in (ID_NUMBER, "Jane Owner", "0821234567", "bucket", "CT-SENTINEL", "fe1:not-ours"):
        assert secret not in plain
    content = payload_content(kept)
    assert content["owner"] == {"name": "Jane Owner", "cell": "0821234567"}
    assert content["sealed"] == "fe1:not-ours"  # what the supplier sends is sealed, never taken as already sealed
    for dropped in ("id_number", "OwnerID", "PreviousOwnerID", "download_url", "certificate_download_url"):
        assert dropped not in content
    inner = json.loads(content["cartrust_json"])  # links removed inside the report JSON too, the rest intact
    assert "pdf_download_url" not in inner["ownership"] and inner["ownership"]["OwnerName"] == "Jane Owner"
    assert inner["pdf_sections"][0]["rows"][0][0] == f"See {LINK_REMOVED}" and "secret-bucket" not in json.dumps(inner)
    # A SAFE_META field of the wrong shape is sealed with the rest, never kept plain.
    odd = seal_payload({"client_guid": "g 1 with spaces", "status": {"nested": "Jane Owner"}, "created_at": "Jane",
                        "document_type": "x" * 100, "request_id": "r-1"})
    assert set(odd) == {"request_id", "sealed"} and payload_content(odd)["status"] == {"nested": "Jane Owner"}
    # A stored envelope of any other shape is not opened.
    assert payload_content({**kept, "owner": "Jane Owner"}) == {}
    assert payload_content({**kept, "sealed": kept["sealed"][:-8] + "AAAAAAAA"}) == {}  # corrupt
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


def _fake_downloads(monkeypatch, mode: dict, calls: list):
    from routes import cartrust as kredo

    async def fetch(_ref, url):
        which = "certificate" if "certificate" in url else "report"
        calls.append(which)
        if mode.get(f"{which}_gate"):
            await mode[f"{which}_gate"].wait()
        state = mode.get(which, "ok")
        if state == "busy":
            raise kredo.CartrustPdfUnavailable("storage answered 503")
        if state == "refused":
            raise kredo.CartrustPdfRefused("The report storage answered 403.")
        pdf = CERT_PDF if which == "certificate" else REPORT_PDF
        return {"pdf_b64": base64.b64encode(pdf).decode(), "size_bytes": len(pdf)}
    monkeypatch.setattr(kredo, "_fetch_and_host_cartrust_pdf", fetch)


async def _order(db, sub_id="sub-b", guid="g-1", status="pending", vin=None):
    await db.submissions.update_one({"id": sub_id}, {"$set": {"reports.kredo_cartrust": {
        "status": status, "ordered_at": "2026-12-07T13:30:49+00:00", "ack": {"client_guid": guid},
        **({"vin": vin} if vin else {})}}})


def test_a_callback_is_sealed_and_only_the_right_admin_opens_the_suppliers_documents(monkeypatch):
    _keyed(monkeypatch)

    async def scenario(api, tokens, db):
        from core import field_crypto
        from routes import cartrust_reports
        _fake_downloads(monkeypatch, {}, [])
        await _order(db)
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
        for bad in (good[:-10] + "AAAAAAAAAA", field_crypto.seal(base64.b64encode(CERT_PDF).decode(), field_crypto.CARTRUST_PDF), None):
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust.certificate_b64": bad}})
            r.setdefault("bad", []).append((await api.get(f"{pdf}?certificate=1", headers=admin)).status_code)
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust.certificate_b64": good}})
        # A certificate replaced while it was being opened: the identity check after it refuses the old one (409).
        real = cartrust_reports._opened_in_slot

        async def replaced_meanwhile(b64, field):
            out = await real(b64, field)
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust.certificate_signed_at": 9e9}})
            return out
        monkeypatch.setattr(cartrust_reports, "_opened_in_slot", replaced_meanwhile)
        r["replaced"] = (await api.get(f"{pdf}?certificate=1", headers=admin)).status_code
        monkeypatch.setattr(cartrust_reports, "_opened_in_slot", real)
        # Every slot busy: 503, never queued.
        taken = [cartrust_reports._render_slots.acquire(blocking=False) for _ in range(cartrust_reports.RENDER_SLOTS)]
        r["busy"] = (await api.get(f"{pdf}?original=1", headers=admin)).status_code
        for t in taken:
            if t:
                cartrust_reports._render_slots.release()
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
    assert r["replaced"] == 409 and r["busy"] == 503 and r["demoted"] == 403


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


def test_the_certificate_is_retried_once_at_a_time_and_never_replaced_by_a_failure(monkeypatch):
    _keyed(monkeypatch)

    async def scenario(api, tokens, db):
        mode, calls = {"certificate": "busy"}, []
        _fake_downloads(monkeypatch, mode, calls)
        await _order(db)
        report = lambda: db.submissions.find_one({"id": "sub-b"})  # noqa: E731
        cb = "/api/kredo/cartrust/callback"
        body = json.dumps(supplier_callback()).encode()
        headers = _sign(body)
        first = await api.post(cb, content=body, headers=headers)
        r = {"first": (first.status_code, (await report())["reports"]["kredo_cartrust"]["status"],
                       (await report())["reports"]["kredo_cartrust"].get("certificate_error"))}
        # Two retries at once: one holds the certificate lease and fetches; the other is told to retry later.
        mode.update(certificate="ok", certificate_gate=asyncio.Event())
        calls.clear()
        racing = [asyncio.create_task(api.post(cb, content=body, headers=headers)) for _ in range(2)]
        await asyncio.sleep(0.3)
        mode["certificate_gate"].set()
        r["racing"] = (sorted([(await asyncio.wait_for(t, 20)).status_code for t in racing]), calls.count("certificate"),
                       bool((await report())["reports"]["kredo_cartrust"].get("certificate_b64")))
        mode.pop("certificate_gate")
        r["after"] = (await api.post(cb, content=body, headers=headers)).json()  # stored: nothing more to fetch
        # A later delivery whose certificate is refused: the stored certificate stays, with no error.
        mode["certificate"] = "refused"
        body2 = json.dumps(supplier_callback(request_id="r-2")).encode()
        await api.post(cb, content=body2, headers=_sign(body2))
        kept = (await report())["reports"]["kredo_cartrust"]
        r["kept"] = (bool(kept.get("certificate_b64")), kept.get("certificate_error"))
        # A completed report, a later delivery whose report is refused but whose certificate comes: stored anyway.
        await db.submissions.update_one({"id": "sub-b"}, {"$unset": {"reports.kredo_cartrust.certificate_b64": ""}})
        mode.update(certificate="ok", report="refused")
        body3 = json.dumps(supplier_callback(request_id="r-3")).encode()
        late = await api.post(cb, content=body3, headers=_sign(body3))
        r["certificate only"] = (late.status_code, bool((await report())["reports"]["kredo_cartrust"].get("certificate_b64")))
        return r

    r = run(monkeypatch, scenario)
    assert r["first"] == (503, "completed", "The certificate couldn't be downloaded just now.")  # applied; retry asked
    assert r["racing"] == ([200, 503], 1, True)
    assert r["after"] == {"ok": True, "duplicate": True}
    assert r["kept"] == (True, None)
    assert r["certificate only"] == (200, True)


def test_only_a_delivery_that_matched_its_order_ever_gets_a_certificate_retry(monkeypatch):
    """Review of #472: a quarantined (no order, or another VIN) or failed delivery, replayed after an order with its
    guid appears or completes, never attaches a certificate; a pending one whose order was re-ordered is void."""
    _keyed(monkeypatch)

    async def scenario(api, tokens, db):
        mode, calls = {}, []
        _fake_downloads(monkeypatch, mode, calls)
        cb = "/api/kredo/cartrust/callback"
        for i in range(4):
            await db.submissions.insert_one({"id": f"s-{i}", "dealership_id": "DB", "dealer_id": "ub"})

        async def send(payload):
            body = json.dumps(payload).encode()
            headers = _sign(body)
            first = (await api.post(cb, content=body, headers=headers)).json()
            return first, body, headers

        async def replay(body, headers):
            calls.clear()
            code = (await api.post(cb, content=body, headers=headers)).status_code
            return code, calls.count("certificate")

        async def certificate(sub_id):
            doc = await db.submissions.find_one({"id": sub_id})
            return bool((((doc or {}).get("reports") or {}).get("kredo_cartrust") or {}).get("certificate_b64"))

        r = {}
        # 1. No order at first: quarantined; then an order with that guid appears, completed, with no certificate.
        first, body, headers = await send(supplier_callback(guid="g-late"))
        await _order(db, "s-0", "g-late", status="completed")
        r["no order at first"] = (first.get("quarantined"), await replay(body, headers), await certificate("s-0"))
        # 2. Another VIN: quarantined; the order completes later.
        await _order(db, "s-1", "g-vin", vin="WVWZZZ1KZAW000001")
        first, body, headers = await send(supplier_callback(guid="g-vin", vin="AHTKB3CD702614573"))
        await db.submissions.update_one({"id": "s-1"}, {"$set": {"reports.kredo_cartrust.status": "completed"}})
        r["another VIN"] = (first.get("quarantined"), await replay(body, headers), await certificate("s-1"))
        # 3. A failed report.
        await _order(db, "s-2", "g-fail")
        first, body, headers = await send(supplier_callback(guid="g-fail", status="failed"))
        await db.submissions.update_one({"id": "s-2"}, {"$set": {"reports.kredo_cartrust.status": "completed"}})
        r["failed"] = (first.get("status"), await replay(body, headers), await certificate("s-2"))
        # 4. Pending, then re-ordered (a new guid): the retry is void.
        mode["certificate"] = "busy"
        await _order(db, "s-3", "g-old")
        _first, body, headers = await send(supplier_callback(guid="g-old"))
        await db.submissions.update_one({"id": "s-3"}, {"$set": {"reports.kredo_cartrust.ack.client_guid": "g-new"}})
        mode["certificate"] = "ok"
        r["re-ordered"] = (await replay(body, headers), await certificate("s-3"))
        return r

    r = run(monkeypatch, scenario)
    assert r["no order at first"] == (True, (200, 0), False)
    assert r["another VIN"] == (True, (200, 0), False)
    assert r["failed"] == ("failed", (200, 0), False)
    assert r["re-ordered"] == ((200, 0), False)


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


def test_the_migration_is_leased_resumable_verified_and_done_only_when_clean(monkeypatch):
    """Reviews of #472: bounded steps; unverifiable values (a payload that isn't an object, a sealed value too large or
    that doesn't open, beside extra plain fields or not) block "done" until resolved; a malformed envelope that opens is
    sealed again; the lease is claimed fenced, renewed and taken over cleanly; a same-status summary refresh and a
    restore landing during a pass are never overwritten; trash is sealed too."""
    async def scenario(api, tokens, db):
        from core import field_crypto
        from services import cartrust_store as store
        monkeypatch.setattr(store, "CLEAN_PASS_AFTER_S", 0)
        step = lambda **kw: asyncio.wait_for(store.migrate_step(db, **kw), 30)  # noqa: E731  (never hangs)
        for i in range(3):
            await db.submissions.insert_one({"id": f"m-{i}", "dealership_id": "DB", "photos": {"front": "x" * 1000},
                                             "reports": {"kredo_cartrust": legacy_report()}})
        good = store.seal_payload({"client_guid": "g-env", "cartrust_json": CT})
        await db.submissions.insert_many([
            {"id": "m-env", "reports": {"kredo_cartrust": {"callback_payload": {**good, "owner": "Jane Owner"}}}},
            {"id": "m-not-object", "reports": {"kredo_cartrust": {"callback_payload": "Jane Owner 8001015009087"}}},
            {"id": "m-unreadable", "reports": {"kredo_cartrust": {"pdf_b64": "fe1:00000000:AAAA"}}},
            {"id": "m-oversized", "reports": {"kredo_cartrust": {"callback_payload": {
                "client_guid": "g", "sealed": "fe1:" + "A" * (store.MAX_SEALED + 10)}}}}])
        await db.vin_report_orders.insert_one({"id": "o-2", "report_type": "kredo_cartrust", "status": "completed",
                                               "result_data": legacy_report()})
        await db.cartrust_unmatched_callbacks.insert_many([
            {"id": "q-1", "payload": legacy_report()["callback_payload"], "resolved": False},
            {"id": "q-bad", "payload": {"client_guid": "g", "sealed": "fe1:00000000:AAAA"}, "resolved": False}])
        await db.trash.insert_one({"id": "t-1", "collection": "submissions", "bundle": [
            {"collection": "submissions", "documents": [{"_id": "x", "id": "m-gone",
                                                         "reports": {"kredo_cartrust": legacy_report()}}]}]})
        await db.trash.insert_one({"id": "t-restored", "collection": "submissions", "bundle": [
            {"collection": "submissions", "documents": [{"_id": "y", "id": "m-back",
                                                         "reports": {"kredo_cartrust": legacy_report()}}]}]})
        r = {"bounded": await step(max_records=2)}
        # Another replica holds a live lease: nothing is done. Once it has expired, the lease is claimed again and
        # the step goes on from the checkpoint that was saved (never a stale one).
        await db.migrations.update_one({"id": store.MIGRATION_ID}, {"$set": {"lease_owner": "other",
                                                                             "lease_until": "2999-01-01T00:00:00+00:00"}})
        r["leased"] = (await step(max_records=50))["pass"]["changed"]
        await db.migrations.update_one({"id": store.MIGRATION_ID}, {"$set": {"lease_until": "2000-01-01T00:00:00+00:00"}})
        # During the pass: a same-status refresh of m-2's owner history, a restore of t-restored, and a takeover.
        refreshed = {"count": 2, "timeline": [{"name": "Jane Owner", "kind": "previous"}, {"name": "John New", "kind": "current"}]}
        real_change = store._change_one

        async def change_one(db_, me, generation, coll, doc_id):
            if doc_id == "m-2":  # after the narrow read, before the lock: the same-status refresh lands
                await db.submissions.update_one({"id": "m-2"}, {"$set": {"reports.kredo_cartrust.ownership_summary": refreshed}})
            if doc_id == "t-restored":  # restored from the trash meanwhile: the entry is gone
                await db.trash.delete_one({"id": "t-restored"})
            return await real_change(db_, me, generation, coll, doc_id)
        monkeypatch.setattr(store, "_change_one", change_one)
        resumed = await step(max_records=50)
        r["resumed"] = resumed["last_pass"]["changed"]  # this pass, from the saved checkpoint: 2 earlier + 5 now
        monkeypatch.setattr(store, "_change_one", real_change)
        # A takeover in the middle of a step: its next record write is refused, and it stops.
        steal_once = {"armed": True}

        async def steal(db_, me, generation, coll, doc_id):
            if steal_once["armed"]:
                steal_once["armed"] = False
                await db.migrations.update_one({"id": store.MIGRATION_ID}, {"$set": {"lease_owner": "thief"}})
            return await real_change(db_, me, generation, coll, doc_id)
        await db.submissions.insert_one({"id": "m-late", "reports": {"kredo_cartrust": legacy_report()}})
        monkeypatch.setattr(store, "_change_one", steal)
        await db.migrations.update_one({"id": store.MIGRATION_ID}, {"$set": {
            "pass": {**store._fresh_pass(store.datetime.now(store.timezone.utc)), "checkpoint": {}}}})
        taken = await step(max_records=50)
        r["takeover"] = (taken.get("lease_owner"),
                         (await db.submissions.find_one({"id": "m-late"}))["reports"]["kredo_cartrust"]["pdf_b64"][:4])
        monkeypatch.setattr(store, "_change_one", real_change)
        await db.migrations.update_one({"id": store.MIGRATION_ID}, {"$set": {"lease_until": None}})
        # Steps to the end: done is blocked while unverifiable values remain.
        for _ in range(8):
            state = await step(max_records=50)
        r["blocked"] = (state.get("done"), sorted(state["last_pass"]["invalid_ids"]), state["last_pass"]["verified"])
        # Resolved (deleted): the next clean pass is done.
        await db.submissions.delete_many({"id": {"$in": ["m-not-object", "m-unreadable", "m-oversized"]}})
        await db.cartrust_unmatched_callbacks.delete_one({"id": "q-bad"})
        for _ in range(8):
            state = await step(max_records=50)
            if state.get("done"):
                break
        r["done"] = state.get("done")
        subs = [(await db.submissions.find_one({"id": f"m-{i}"}))["reports"]["kredo_cartrust"] for i in range(3)]
        order = (await db.vin_report_orders.find_one({"id": "o-2"}))["result_data"]
        trashed = (await db.trash.find_one({"id": "t-1"}))["bundle"][0]["documents"][0]["reports"]["kredo_cartrust"]
        r["sealed"] = [(sorted(x["callback_payload"]), "pdf_url" in x, x["pdf_b64"][:4], x["ownership_summary"][:4],
                        x["ack"]) for x in (*subs, order, trashed)]
        r["refreshed kept"] = store.open_summary(subs[2]["ownership_summary"]) == refreshed
        env = (await db.submissions.find_one({"id": "m-env"}))["reports"]["kredo_cartrust"]["callback_payload"]
        r["envelope"] = (sorted(env), store.payload_content(env).get("owner"))
        r["quarantine"] = sorted((await db.cartrust_unmatched_callbacks.find_one({"id": "q-1"}))["payload"])
        return r

    r = run(monkeypatch, scenario)
    assert r["bounded"]["pass"]["changed"] == 2 and r["bounded"]["pass"]["checkpoint"]["submissions"] == "m-1"
    assert r["leased"] == 2                     # the other replica's live lease held
    assert r["resumed"] == 7                     # m-2, m-env, o-2, q-1, t-1 after the 2 before; t-restored was gone
    assert r["takeover"] == ("thief", base64.b64encode(REPORT_PDF).decode()[:4])  # refused after the takeover
    assert r["blocked"] == (False, ["cartrust_unmatched_callbacks:q-bad", "submissions:m-not-object",
                                    "submissions:m-oversized", "submissions:m-unreadable"], False)
    assert r["done"] is True
    assert r["sealed"] == [(["client_guid", "request_id", "sealed"], False, "fe1:", "fe1:", {"client_guid": "g-old"})] * 5
    assert r["refreshed kept"] is True           # the refresh that landed meanwhile was sealed, not overwritten
    assert r["envelope"] == (["client_guid", "sealed"], "Jane Owner")  # extra plain field sealed in
    assert r["quarantine"] == ["client_guid", "request_id", "sealed"]


def test_a_certificate_retry_is_fenced_on_its_lease_and_records_what_it_wrote(monkeypatch):
    """Third review of #472: a retry whose lease expired loses to the one that took over (nothing written); at the last
    attempt two retries race and one fetches; a delivery past the limit gives up only with no live lease; an order
    re-ordered during the download is recorded as void."""
    _keyed(monkeypatch)

    async def scenario(api, tokens, db):
        from routes import cartrust as kredo
        mode, calls = {"certificate": "busy"}, []
        _fake_downloads(monkeypatch, mode, calls)
        await _order(db)
        cb = "/api/kredo/cartrust/callback"
        body = json.dumps(supplier_callback()).encode()
        headers = _sign(body)
        await api.post(cb, content=body, headers=headers)  # applied; certificate pending
        key = kredo._delivery_key(kredo._canonical(kredo._callback_payload(json.loads(body))), headers[kredo.CARTRUST_TIMESTAMP_HEADER])
        deliveries = db.cartrust_callback_deliveries
        state = lambda: deliveries.find_one({"_id": key}, {"_id": 0, "certificate": 1})  # noqa: E731
        r = {}
        # The last attempt: two at once, one fetches, the other is told to retry.
        await deliveries.update_one({"_id": key}, {"$set": {"certificate.attempts": kredo.CERTIFICATE_RETRIES - 1}})
        mode.update(certificate="busy", certificate_gate=asyncio.Event())
        calls.clear()
        racing = [asyncio.create_task(api.post(cb, content=body, headers=headers)) for _ in range(2)]
        await asyncio.sleep(0.3)
        mode["certificate_gate"].set()
        r["last attempt"] = (sorted([(await asyncio.wait_for(t, 20)).status_code for t in racing]),
                             calls.count("certificate"))
        mode.pop("certificate_gate")
        # Past the limit while another retry holds a live lease: it doesn't give up under it.
        await deliveries.update_one({"_id": key}, {"$set": {"certificate.lease_token": "other",
                                                            "certificate.lease_until": "2999-01-01T00:00:00+00:00"}})
        live = await api.post(cb, content=body, headers=headers)
        r["live lease"] = (live.status_code, (await state())["certificate"]["state"])
        await deliveries.update_one({"_id": key}, {"$set": {"certificate.lease_until": None}})
        r["gave up"] = ((await api.post(cb, content=body, headers=headers)).status_code,
                        (await state())["certificate"]["state"])
        # A retry whose lease ran out while it downloaded: the one that took over decides; nothing of the first lands.
        await deliveries.update_one({"_id": key}, {"$set": {"certificate.state": "pending", "certificate.attempts": 0,
                                                            "certificate.lease_until": None}})
        mode["certificate"] = "ok"
        real_fetch = kredo._fetch_and_host_cartrust_pdf

        async def slow_then_taken_over(ref, url):
            out = await real_fetch(ref, url)
            await deliveries.update_one({"_id": key}, {"$set": {"certificate.lease_token": "newer"}})
            return out
        monkeypatch.setattr(kredo, "_fetch_and_host_cartrust_pdf", slow_then_taken_over)
        expired = await api.post(cb, content=body, headers=headers)
        doc = await db.submissions.find_one({"id": "sub-b"})
        r["lease lost"] = (expired.status_code, bool(doc["reports"]["kredo_cartrust"].get("certificate_b64")))
        # Re-ordered during the download: nothing matches; the retry records void, not stored.
        await deliveries.update_one({"_id": key}, {"$set": {"certificate.lease_token": None, "certificate.lease_until": None}})

        async def reordered(ref, url):
            out = await real_fetch(ref, url)
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust.ack.client_guid": "g-new"}})
            return out
        monkeypatch.setattr(kredo, "_fetch_and_host_cartrust_pdf", reordered)
        await api.post(cb, content=body, headers=headers)
        doc = await db.submissions.find_one({"id": "sub-b"})
        r["void"] = ((await state())["certificate"]["state"], bool(doc["reports"]["kredo_cartrust"].get("certificate_b64")))
        return r

    r = run(monkeypatch, scenario)
    assert r["last attempt"] == ([503, 503], 1)  # one fetched (and may pass again: 503), the other refused the lease
    assert r["live lease"] == (503, "pending")
    assert r["gave up"] == (200, "gave_up")
    assert r["lease lost"] == (503, False)
    assert r["void"] == ("void", False)


def test_one_size_limit_for_sealed_pdfs_up_to_the_download_cap():
    """Fourth review of #472: the download cap, the reader, the route and the migration share one size source. A PDF
    at the 10 MiB cap, sealed, opens everywhere; one just over it is refused everywhere."""
    from core import field_crypto
    from routes import cartrust, cartrust_reports
    from services import cartrust_ownership, cartrust_store as store
    assert cartrust.CARTRUST_PDF_MAX_BYTES == cartrust_ownership.MAX_PDF_BYTES == store.MAX_PDF_BYTES
    assert cartrust_reports.MAX_PDF_B64 == store.MAX_PDF_B64 and cartrust_reports.MAX_SEALED_PDF == store.MAX_SEALED_PDF
    for size, ok in ((store.MAX_PDF_BYTES, True), (store.MAX_PDF_BYTES - 1, True), (store.MAX_PDF_BYTES + 3, False)):
        raw = b"%PDF" + b"\0" * (size - 4)
        sealed = store.seal_pdf(base64.b64encode(raw).decode(), field_crypto.CARTRUST_PDF)
        assert (len(sealed) <= store.MAX_SEALED_PDF) is ok, size
        assert store._opens_as_pdf_b64(sealed, field_crypto.CARTRUST_PDF) is ok, size
        assert (cartrust_reports._decode(sealed) == raw) is ok, size


def test_metadata_only_callbacks_are_valid_and_the_migration_reaches_clean(monkeypatch):
    """Fourth review of #472: a callback (or quarantined one) that holds only safe metadata, or nothing, is already as
    it should be: never rewritten, never counted, so repeated passes reach a verified clean pass."""
    async def scenario(api, tokens, db):
        from services import cartrust_store as store
        monkeypatch.setattr(store, "CLEAN_PASS_AFTER_S", 0)
        await db.submissions.insert_many([
            {"id": "md-1", "reports": {"kredo_cartrust": {"status": "failed",
                                                         "callback_payload": {"client_guid": "g-1", "status": "failed"}}}},
            {"id": "md-2", "reports": {"kredo_cartrust": {"status": "failed", "callback_payload": {}}}}])
        await db.cartrust_unmatched_callbacks.insert_one({"id": "qm-1", "payload": {"client_guid": "g-2"}})
        passes = []
        for _ in range(4):
            state = await asyncio.wait_for(store.migrate_step(db, max_records=50), 30)
            passes.append((state.get("last_pass") or {}).get("changed"))
            if state.get("done"):
                break
        stored = ((await db.submissions.find_one({"id": "md-1"}))["reports"]["kredo_cartrust"]["callback_payload"],
                  (await db.submissions.find_one({"id": "md-2"}))["reports"]["kredo_cartrust"]["callback_payload"],
                  (await db.cartrust_unmatched_callbacks.find_one({"id": "qm-1"}))["payload"])
        return state.get("done"), passes, stored

    done, passes, stored = run(monkeypatch, scenario)
    assert done is True and passes == [0]  # the first pass is already clean and verified
    assert stored == ({"client_guid": "g-1", "status": "failed"}, {}, {"client_guid": "g-2"})
