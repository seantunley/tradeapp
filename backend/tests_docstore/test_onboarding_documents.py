"""Supporting documents on a dealer application (#728): what a file may be, where it is kept (sealed in private R2,
against the fake S3 server of test_r2_storage), who can add, remove and read one, and how long it is kept (the
owner's choice, 15 Dec 2026: with the application, except an accepted one's, which stay on the dealership's file
until an admin removes them)."""
import io
from datetime import datetime, timedelta, timezone

import pytest

import docstore
from test_api_core import URL, auth, run  # noqa: F401
from test_r2_storage import fake  # noqa: F401  (the fixture)

needs_db = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
DRAFT = "/api/access-requests/draft"
DOCS = DRAFT + "/documents"
APPLICATION = {
    "first_name": "Test", "surname": "Dealer", "dealership": "Example Motors", "email": "dealer@example.com",
    "mobile": "0821234567", "province": "Western Cape", "role": "Dealer principal",
    "onboarding": {"registered_name": "Example Motors Pty Ltd", "entity_type": "company",
                   "company_reg_no": "2020/123456/07", "vat_registered": "no", "address": "1 Test Road",
                   "regions": ["Western Cape"], "notifications": "email", "privacy_acknowledged": True,
                   "application_declaration": True},
}


def _pdf(text="Proof of address: 1 Test Road", **kw) -> bytes:
    from reportlab.pdfgen import canvas
    out = io.BytesIO()
    c = canvas.Canvas(out, **kw)
    c.drawString(72, 720, text)
    c.save()
    return out.getvalue()


def _active_pdf(name=b"/JavaScript", key=b"/JS") -> bytes:
    return (b"%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R /OpenAction 3 0 R >> endobj\n"
            b"2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n"
            b"3 0 obj << /S " + name + b" " + key + b" (app.alert(1)) >> endobj\n"
            b"trailer << /Root 1 0 R >>\n%%EOF\n")


def _png(secret=b"taken-at -33.92,18.42") -> bytes:
    from PIL import Image, PngImagePlugin
    info = PngImagePlugin.PngInfo()
    info.add_text("Comment", secret.decode())
    out = io.BytesIO()
    Image.new("RGB", (3000, 1500), (200, 30, 30)).save(out, "PNG", pnginfo=info)
    return out.getvalue()


# ----------------------------------------------------------------------------- what a file may be (no database)

def test_a_plain_pdf_is_kept_as_it_is():
    from core.onboarding_documents import inspect
    pdf = _pdf()
    assert inspect(pdf) == (pdf, "application/pdf")


@pytest.mark.parametrize("raw", [
    _active_pdf(), _active_pdf(name=b"/Launch", key=b"/F"), _active_pdf(name=b"/GoTo", key=b"/J#53"),
    _active_pdf(name=b"/Java#53cript", key=b"/D"), _active_pdf(name=b"/GoTo", key=b"/AA"),
])
def test_a_pdf_with_active_content_is_refused(raw):
    from core.onboarding_documents import Refused, inspect
    with pytest.raises(Refused, match="active content"):
        inspect(raw)


def test_a_password_protected_pdf_is_refused():
    from core.onboarding_documents import Refused, inspect
    with pytest.raises(Refused, match="password"):
        inspect(_pdf(encrypt="secret"))


def test_an_image_is_saved_again_as_a_plain_smaller_jpeg():
    from PIL import Image
    from core.onboarding_documents import IMAGE_EDGE, inspect
    raw = _png()
    out, typ = inspect(raw)
    assert typ == "image/jpeg" and out[:3] == b"\xff\xd8\xff"
    assert b"taken-at" not in out and b"Exif" not in out
    with Image.open(io.BytesIO(out)) as im:
        assert max(im.size) == IMAGE_EDGE and im.format == "JPEG"


@pytest.mark.parametrize("raw, message", [
    (b"", "No file"), (b"GIF89a" + bytes(range(100)), "PDF, JPEG or PNG"), (b"<html><script>", "PDF, JPEG or PNG"),
    (b"MZ" + bytes(range(100)), "PDF, JPEG or PNG"), (b"\xff\xd8\xff" + bytes(range(250)) * 2, "couldn't be read"),
    (b"%PDF-1.7\n" + bytes(range(200)), "couldn't be read"),
])
def test_anything_else_is_refused_by_its_own_bytes(raw, message):
    from core.onboarding_documents import Refused, inspect
    with pytest.raises(Refused, match=message):
        inspect(raw)


def test_a_file_over_the_limit_is_refused(monkeypatch):
    from core import onboarding_documents as documents
    monkeypatch.setattr(documents, "MAX_BYTES", 1000)
    with pytest.raises(documents.Refused, match="larger than"):
        documents.inspect(b"%PDF-" + b"0" * 1000)


# ----------------------------------------------------------------------------- the API, with a database

def _quiet(monkeypatch, db):
    import governance
    from core import notify_outbox
    monkeypatch.setattr(governance, "_db", db)
    monkeypatch.setattr(notify_outbox, "kick", lambda: None)
    return docstore.prepare(db, ["access_requests", "notify_outbox", "audit_events", "users", "dealerships"])


async def _draft(api):
    start = await api.post(DRAFT, json={"action": "start"})
    assert start.status_code == 200, start.text
    return start.json()


def _upload(api, token, data, kind="address"):
    return api.post(DOCS + "?kind=" + kind, content=data,
                    headers={"X-Draft-Token": token, "Content-Type": "application/octet-stream"})


async def _submit(api, token, ids, revision=0):
    sent = await api.post("/api/access-requests", json={**APPLICATION, "draft_token": token, "draft_revision": revision,
                                                         "document_ids": ids})
    assert sent.status_code == 201, sent.text
    from core.db import db
    from core.onboarding import token_hash
    return (await db.access_requests.find_one({"draft_token_hash": token_hash(token)}, {"_id": 0, "id": 1}))["id"]


@needs_db
def test_without_r2_the_step_stays_informational(monkeypatch):
    for k in ("R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET", "R2_ENDPOINT"):
        monkeypatch.delenv(k, raising=False)

    async def scenario(api, tokens, db):
        await _quiet(monkeypatch, db)
        start = await _draft(api)
        assert start["documents_available"] is False and start["documents"] == []
        refused = await _upload(api, start["token"], _pdf())
        assert refused.status_code == 503 and "continue without" in refused.text
    run(monkeypatch, scenario)


@needs_db
def test_upload_is_sealed_private_bounded_and_fixed_once_sent(monkeypatch, fake):  # noqa: F811
    from core import onboarding_documents as documents
    monkeypatch.setattr(documents, "MAX_FILES", 2)

    async def scenario(api, tokens, db):
        await _quiet(monkeypatch, db)
        start = await _draft(api)
        token = start["token"]
        assert start["documents_available"] is True
        # The capability travels only in its header; anything else is the same as no draft.
        assert (await api.post(DOCS + "?kind=address", content=_pdf())).status_code == 404
        assert (await _upload(api, "a" * 64, _pdf())).status_code == 404
        assert (await _upload(api, token, _pdf(), kind="passport")).status_code == 400
        assert (await _upload(api, token, _active_pdf())).status_code == 422
        pdf = _pdf()
        first = await _upload(api, token, pdf)
        assert first.status_code == 201, first.text
        assert "no-store" in first.headers["cache-control"]
        doc = first.json()["document"]
        assert set(doc) == {"id", "kind", "label", "type", "size", "uploaded_at"}
        assert doc["kind"] == "address" and doc["type"] == "application/pdf" and doc["size"] == len(pdf)
        row = await db.access_requests.find_one({"status": "draft"})
        name = f"applications/{row['id']}/{doc['id']}"
        stored = fake.objects[name][0]
        assert stored.startswith(b"fe1:") and b"%PDF" not in stored and b"Test Road" not in stored  # sealed
        assert token not in str(fake.requests)  # the capability never reaches storage
        image = await _upload(api, token, _png(), kind="registration")
        assert image.status_code == 201 and image.json()["document"]["type"] == "image/jpeg"
        full = await _upload(api, token, pdf)
        assert full.status_code == 409 and "hold 2" in full.text
        assert len(fake.objects) == 2  # a refused upload leaves nothing behind
        read = await api.post(DRAFT, json={"action": "read", "token": token})
        assert [d["id"] for d in read.json()["documents"]] == [doc["id"], image.json()["document"]["id"]]
        # Remove one: the record now, the file too.
        gone = await api.post(DOCS + "/delete", json={"token": token, "id": doc["id"]})
        assert gone.status_code == 200 and [d["kind"] for d in gone.json()["documents"]] == ["registration"]
        assert name not in fake.objects
        assert (await api.post(DOCS + "/delete", json={"token": token, "id": doc["id"]})).status_code == 404
        # Once sent, the documents can't change.
        ref = await _submit(api, token, [image.json()["document"]["id"]])
        assert (await _upload(api, token, pdf)).status_code in (404, 409)
        kept = image.json()["document"]["id"]
        assert (await api.post(DOCS + "/delete", json={"token": token, "id": kept})).status_code in (404, 409)
        final = await db.access_requests.find_one({"id": ref})
        assert [d["id"] for d in final["documents"]] == [kept]
        # Admins only, from the application under review; every read audited.
        path = f"/api/admin/onboarding/{ref}/documents/{kept}"
        assert (await api.get(path)).status_code == 401
        assert (await api.get(path, headers=auth(tokens["a"]))).status_code == 403
        detail = await api.get(f"/api/admin/onboarding/{ref}", headers=auth(tokens["admin"]))
        assert [d["id"] for d in detail.json()["documents"]] == [kept]
        assert "sha256" not in detail.text
        got = await api.get(path, headers=auth(tokens["admin"]))
        assert got.status_code == 200 and got.content[:3] == b"\xff\xd8\xff"
        assert got.headers["content-type"] == "image/jpeg" and got.headers["content-disposition"].startswith("attachment")
        assert "no-store" in got.headers["cache-control"] and "sandbox" in got.headers["content-security-policy"]
        assert (await api.get(f"/api/admin/onboarding/{ref}/documents/{'0' * 32}", headers=auth(tokens["admin"]))).status_code == 404
        assert await db.audit_events.count_documents({"event": "onboarding.document_viewed"}) == 1
    run(monkeypatch, scenario)


@needs_db
def test_discard_deletes_the_files_at_once(monkeypatch, fake):  # noqa: F811
    async def scenario(api, tokens, db):
        await _quiet(monkeypatch, db)
        start = await _draft(api)
        assert (await _upload(api, start["token"], _pdf())).status_code == 201
        assert len(fake.objects) == 1
        out = await api.post(DRAFT, json={"action": "discard", "token": start["token"], "revision": 0})
        assert out.json() == {"discarded": True}
        assert fake.objects == {}
        assert "documents" not in await db.access_requests.find_one({"id": {"$exists": True}})
    run(monkeypatch, scenario)


@needs_db
def test_accepted_dealers_keep_their_documents_and_the_rest_go_with_the_application(monkeypatch, fake):  # noqa: F811
    from routes import access_requests

    async def scenario(api, tokens, db):
        await _quiet(monkeypatch, db)
        admin = auth(tokens["admin"])
        refs = {}
        for who in ("accepted", "declined"):
            start = await _draft(api)
            filed = await _upload(api, start["token"], _pdf(), kind="registration")
            assert filed.status_code == 201
            payload = {**APPLICATION, "email": f"{who}@example.com", "dealership": f"{who.title()} Motors"}
            sent = await api.post("/api/access-requests", json={**payload, "draft_token": start["token"], "draft_revision": 0,
                                                                "document_ids": [filed.json()["document"]["id"]]})
            assert sent.status_code == 201, sent.text
            refs[who] = (await db.access_requests.find_one({"email": f"{who}@example.com"}, {"_id": 0, "id": 1}))["id"]
        accepted = await api.post(f"/api/admin/onboarding/{refs['accepted']}/accept", headers=admin, json={})
        assert accepted.status_code == 200, accepted.text
        site_id = accepted.json()["dealership"]["id"]
        declined = await api.post(f"/api/admin/onboarding/{refs['declined']}/decline", headers=admin, json={"reason": "Not a dealer"})
        assert declined.status_code == 200
        # The accepted dealership's file lists it; admins only.
        listing = f"/api/admin/dealerships/{site_id}/verification-documents"
        assert (await api.get(listing, headers=auth(tokens["a"]))).status_code == 403
        filed = (await api.get(listing, headers=admin)).json()["documents"]
        assert [d["kind"] for d in filed] == ["registration"]
        got = await api.get(f"{listing}/{filed[0]['id']}", headers=admin)
        assert got.status_code == 200 and got.content.startswith(b"%PDF")
        # A daily purge of both applications: the declined one's file goes, the accepted one's stays on file.
        past = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
        await db.access_requests.update_many({}, {"$set": {"purge_at": past}})
        fake.objects["applications/" + refs["declined"] + "/" + "f" * 32] = (b"fe1:orphan", "application/pdf")
        await access_requests.purge_expired()
        assert await db.access_requests.count_documents({}) == 0
        assert [k.split("/")[1] for k in fake.objects] == [refs["accepted"]]
        assert (await api.get(f"{listing}/{filed[0]['id']}", headers=admin)).status_code == 200
        # Until an admin removes it.
        removed = await api.post(f"{listing}/{filed[0]['id']}/delete", headers=admin)
        assert removed.status_code == 200 and removed.json()["documents"] == []
        assert fake.objects == {}
        assert await db.audit_events.count_documents({"event": "dealership.document_removed"}) == 1
        assert (await api.get(f"{listing}/{filed[0]['id']}", headers=admin)).status_code == 404
    run(monkeypatch, scenario)


async def _sent_with(api, token, ids, revision=0):
    return await api.post("/api/access-requests", json={**APPLICATION, "draft_token": token, "draft_revision": revision,
                                                         "document_ids": ids})


@needs_db
def test_a_removal_whose_delete_failed_is_swept_before_the_purge_and_a_sibling_survives(monkeypatch, fake):  # noqa: F811
    """#728 review: once accepted, the dealership alone names the files, so a file an admin removed is not kept alive
    by the accepted application while it waits for its 180-day purge."""
    from core import onboarding_documents as documents

    async def scenario(api, tokens, db):
        await _quiet(monkeypatch, db)
        admin = auth(tokens["admin"])
        start = await _draft(api)
        ids = [(await _upload(api, start["token"], _pdf(), kind=k)).json()["document"]["id"] for k in ("registration", "address")]
        ref = await _submit(api, start["token"], ids)
        site = (await api.post(f"/api/admin/onboarding/{ref}/accept", headers=admin, json={})).json()["dealership"]["id"]
        assert "documents" not in await db.access_requests.find_one({"id": ref})  # the dealership owns them now
        listing = f"/api/admin/dealerships/{site}/verification-documents"
        fake.fail = {ids[0]: 3}  # every attempt at deleting the removed file fails (botocore retries 3 times)
        assert (await api.post(f"{listing}/{ids[0]}/delete", headers=admin)).status_code == 200
        assert f"applications/{ref}/{ids[0]}" in fake.objects  # the record went; the file is left for the sweep
        fake.fail = {}
        assert await documents.sweep(db) == 1  # the next healthy sweep, with the application still there
        assert list(fake.objects) == [f"applications/{ref}/{ids[1]}"]
        assert await db.access_requests.count_documents({"id": ref}) == 1
        assert (await api.get(f"{listing}/{ids[1]}", headers=admin)).status_code == 200
    run(monkeypatch, scenario)


@needs_db
def test_a_document_is_never_sent_without_its_view_record(monkeypatch, fake):  # noqa: F811
    from routes import onboarding as routes

    async def scenario(api, tokens, db):
        await _quiet(monkeypatch, db)
        admin = auth(tokens["admin"])
        starts = [await _draft(api) for _ in range(2)]
        doc_ids = [(await _upload(api, s["token"], _pdf())).json()["document"]["id"] for s in starts]
        refs = []
        for i, s in enumerate(starts):
            sent = await api.post("/api/access-requests", json={**APPLICATION, "email": f"d{i}@example.com",
                                                                "dealership": f"Dealer {i} Motors", "draft_token": s["token"],
                                                                "draft_revision": 0, "document_ids": [doc_ids[i]]})
            refs.append((await db.access_requests.find_one({"email": f"d{i}@example.com"}, {"_id": 0, "id": 1}))["id"])
        site = (await api.post(f"/api/admin/onboarding/{refs[1]}/accept", headers=admin, json={})).json()["dealership"]["id"]
        paths = [f"/api/admin/onboarding/{refs[0]}/documents/{doc_ids[0]}",
                 f"/api/admin/dealerships/{site}/verification-documents/{doc_ids[1]}"]
        real = routes.governance.record

        async def failing(event, *a, **kw):
            if event == "onboarding.document_viewed":
                raise RuntimeError("audit store unavailable")
            return await real(event, *a, **kw)
        monkeypatch.setattr(routes.governance, "record", failing)
        for path in paths:
            got = await api.get(path, headers=admin)
            assert got.status_code == 500 and b"%PDF" not in got.content
        monkeypatch.setattr(routes.governance, "record", real)
        for path in paths:
            got = await api.get(path, headers=admin)
            assert got.status_code == 200 and got.content.startswith(b"%PDF")
        assert await db.audit_events.count_documents({"event": "onboarding.document_viewed"}) == 2
    run(monkeypatch, scenario)


@needs_db
def test_a_review_made_before_another_window_changed_the_documents_is_refused(monkeypatch, fake):  # noqa: F811
    """#728 review: two windows share a draft revision; one adds or removes a file; the other's submission, naming the
    files it showed, gets 409 and must reload. Naming the current files sends."""
    async def scenario(api, tokens, db):
        await _quiet(monkeypatch, db)
        start = await _draft(api)
        token = start["token"]
        first = (await _upload(api, token, _pdf())).json()
        assert [d["id"] for d in first["documents"]] == [first["document"]["id"]]
        shown = [first["document"]["id"]]  # what window A reviewed
        added = (await _upload(api, token, _pdf(), kind="other")).json()  # window B adds one
        assert len(added["documents"]) == 2
        refused = await _sent_with(api, token, shown)
        assert refused.status_code == 409 and "Reload" in refused.text
        removed = await api.post(DOCS + "/delete", json={"token": token, "id": shown[0]})  # window B removes A's file
        assert refused.status_code == 409 and removed.status_code == 200
        assert (await _sent_with(api, token, shown)).status_code == 409
        now = [d["id"] for d in removed.json()["documents"]]
        assert now == [added["document"]["id"]]
        # An older client that leaves the list out, or sends null, saw no files: refused while the draft holds one.
        for left_out in (await api.post("/api/access-requests", json={**APPLICATION, "draft_token": token,
                                                                      "draft_revision": 0}),
                         await _sent_with(api, token, None)):
            assert left_out.status_code == 409 and "Reload" in left_out.text
        sent = await _sent_with(api, token, now)
        assert sent.status_code == 201, sent.text
    run(monkeypatch, scenario)


@needs_db
def test_a_draft_without_files_sends_with_the_list_left_out_or_null(monkeypatch, fake):  # noqa: F811
    """#728 review: older clients send no document_ids; a draft holding no files still goes through."""
    async def scenario(api, tokens, db):
        await _quiet(monkeypatch, db)
        for i, extra in enumerate(({}, {"document_ids": None}, {"document_ids": []})):
            start = await _draft(api)
            sent = await api.post("/api/access-requests", json={**APPLICATION, "email": f"n{i}@example.com",
                                                                "dealership": f"None {i} Motors",
                                                                "draft_token": start["token"], "draft_revision": 0,
                                                                **extra})
            assert sent.status_code == 201, sent.text
    run(monkeypatch, scenario)


@needs_db
def test_sweep_leaves_an_open_draft_alone(monkeypatch, fake):  # noqa: F811
    from core import onboarding_documents as documents

    async def scenario(api, tokens, db):
        await _quiet(monkeypatch, db)
        start = await _draft(api)
        row = await db.access_requests.find_one({"status": "draft"})
        # An upload still being recorded: in R2, not yet on the row.
        fake.objects[f"applications/{row['id']}/{'a' * 32}"] = (b"fe1:x", "application/pdf")
        fake.objects[f"applications/{'0' * 8}-0000-0000-0000-{'0' * 12}/{'b' * 32}"] = (b"fe1:x", "application/pdf")
        assert await documents.sweep(db) == 1
        assert list(fake.objects) == [f"applications/{row['id']}/{'a' * 32}"]
        assert start["token"]
    run(monkeypatch, scenario)
