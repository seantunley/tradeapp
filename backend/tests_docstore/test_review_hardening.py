"""December 2026 code review (#157-#162): each fix, exercised through the real app."""
import asyncio
import csv
import io
import time

import pytest
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_lifecycle import CAR

DATA = "data:image/jpeg;base64," + "A" * 600
LEGACY = "https://res.cloudinary.com/tradeapp/image/upload/v1733000000/fourbuy/submissions/x/front.jpg"


async def _ready(db):
    await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                     "company_info": {"company_name": "A Motors"}}})


def test_photo_values_are_images_never_addresses(monkeypatch):
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await _ready(db)
        post = lambda photos, **more: api.post("/api/submissions", headers=a, json={**CAR, "photos": photos, **more})  # noqa: E731
        r = {name: (await post(photos)).status_code for name, photos in {
            "http address": {"front": "http://127.0.0.1:9/x"}, "https elsewhere": {"front": "https://example.com/x.jpg"},
            "host look-alike": {"front": "https://res.cloudinary.com.evil.example/x.jpg"},
            "credentials": {"front": "https://u:p@res.cloudinary.com/x.jpg"}, "file": {"front": "file:///etc/passwd"},
            "not an image": {"front": "data:text/html;base64,AAAA"}, "too many": {f"p{i}": DATA for i in range(13)},
            "too large": {"front": "data:image/jpeg;base64," + "A" * (8 * 1024 * 1024)},
            "data url": {"front": DATA}, "raw base64": {"front": "A" * 600}, "legacy link": {"front": LEGACY}, "empty slot": {"front": None},
        }.items()}
        r["recon link"] = (await post({}, reconditioning_items=[{"label": "x", "amount_zar": 1, "photos": ["http://127.0.0.1:9/x"]}])).status_code
        r["disc link"] = (await post({}, license_disk_photo="http://127.0.0.1:9/x")).status_code
        return r

    r = run(monkeypatch, scenario)
    refused = ["http address", "https elsewhere", "host look-alike", "credentials", "file", "not an image", "too many", "too large",
               "recon link", "disc link"]
    assert {k: r[k] for k in refused} == {k: 422 for k in refused}
    assert [r[k] for k in ("data url", "raw base64", "legacy link", "empty slot")] == [200] * 4


def test_pdf_never_fetches_a_stored_address(monkeypatch):
    """A record already holding an address (stored before the check) makes no request when its PDF is built."""
    calls = []

    async def scenario(api, tokens, db):
        from core import pdf_support
        pdf_support._PDF_HTTP_CLIENT = None
        real = pdf_support.httpx.AsyncClient

        class Spy(real):
            async def send(self, request, **kw):
                calls.append(str(request.url))
                return await super().send(request, **kw)
        monkeypatch.setattr(pdf_support.httpx, "AsyncClient", Spy)
        await db.submissions.insert_one({"id": "old", "reference": "TA-1", "dealership_id": "DA", "dealer_id": "ua", "status": "pending",
                                         "year": 2020, "make_name": "VW", "model_name": "Polo", "created_at": "2026-12-01T00:00:00+00:00",
                                         "photos": {"front": "http://127.0.0.1:9/internal", "rear": "https://example.com/x.jpg"},
                                         "reconditioning_items": [{"label": "x", "amount_zar": 1, "photo": "http://169.254.169.254/latest"}]})
        r = await api.get("/api/submissions/old/valuation.pdf", headers=auth(tokens["a"]))
        from core.media_safety import fetchable_image_url
        return r.status_code, r.content[:4], fetchable_image_url(LEGACY)

    code, head, legacy = run(monkeypatch, scenario)
    assert (code, head, calls, legacy) == (200, b"%PDF", [], LEGACY)


def test_reset_link_host_logging_and_timing(monkeypatch, caplog):
    sent = []

    async def scenario(api, tokens, db):
        import routes.auth as ra

        async def slow(to, link, **_):
            await asyncio.sleep(0.4)
            sent.append(link)
        monkeypatch.setattr(ra, "_send_password_reset_email", slow)
        monkeypatch.delenv("APP_BASE_URL", raising=False)
        monkeypatch.setattr("core.config.IS_PRODUCTION", True)
        evil = {"Origin": "https://evil.example"}
        with caplog.at_level("INFO"):
            await api.post("/api/auth/forgot-password", json={"email": "b@example.com"}, headers=evil)
            await asyncio.sleep(0.5)
            no_base = list(sent)
            monkeypatch.setenv("APP_BASE_URL", "https://app.example")
            t = time.perf_counter()
            await api.post("/api/auth/forgot-password", json={"email": "b@example.com"}, headers=evil)
            known = time.perf_counter() - t
            await asyncio.sleep(0.5)
        return no_base, known, [m for m in caplog.messages if "token=" in m or "evil.example" in m]

    no_base, known, leaked = run(monkeypatch, scenario)
    assert no_base == []                                            # production, no APP_BASE_URL: nothing sent anywhere
    assert len(sent) == 1 and sent[0].startswith("https://app.example/reset-password?token=")
    assert known < 0.3                                              # the reply doesn't wait for the e-mail
    assert leaked == []                                             # neither the token nor the caller's host is logged


def test_only_a_manager_changes_bank_details(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        a = auth(tokens["a"])
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"bank_name": "First", "contact_phone": "011"}})
        r = {"staff bank": (await api.patch("/api/my-dealership", headers=a, json={"bank_name": "Other", "bank_account_no": "62000000001"})).status_code,
             "staff contact": (await api.patch("/api/my-dealership", headers=a, json={"contact_phone": "012", "bank_name": "First"})).status_code}
        r["after staff"] = (await db.dealerships.find_one({"id": "DA"}))["bank_name"], (await db.dealerships.find_one({"id": "DA"}))["contact_phone"]
        await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True}})
        m = auth(server.sign_token("ua", "a@example.com", "dealer", amr=("pwd", "otp")))
        r["manager bank"] = (await api.patch("/api/my-dealership", headers=m, json={"bank_name": "Other"})).status_code
        r["after manager"] = (await db.dealerships.find_one({"id": "DA"}))["bank_name"]
        return r

    r = run(monkeypatch, scenario)
    assert r == {"staff bank": 403, "staff contact": 200, "after staff": ("First", "012"), "manager bank": 200, "after manager": "Other"}


def test_cover_rules(monkeypatch):
    pushes = []

    async def scenario(api, tokens, db):
        import server
        from routes import cover

        async def push(users, kind, data=None):
            pushes.append((users, data["title"]))
        monkeypatch.setattr(cover, "send_push_gated", push)
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        a = auth(server.sign_token("ua", "a@example.com", "dealer", amr=("pwd", "otp")))
        base = {"dealership_id": "DB", "dealer_id": "ub", "year": 2020, "make_name": "VW", "model_name": "Polo"}
        await db.submissions.insert_many([
            {**base, "id": "s-old", "reference": "TA-OLD", "status": "priced", "price": 1, "created_at": "2025-01-01T00:00:00+00:00"},
            {**base, "id": "s-ret", "reference": "TA-RET", "status": "pending", "retracted": True, "created_at": "2026-12-01T00:00:00+00:00"},
            {**base, "id": "s-live", "reference": "TA-LIVE", "status": "pending", "created_at": "2026-12-02T00:00:00+00:00"}])
        cover_ = lambda sid, **body: api.post(f"/api/submissions/{sid}/covers", headers=a, json=body)  # noqa: E731
        r = {"archived": (await cover_("s-old", price_zar=50000)).status_code, "retracted": (await cover_("s-ret", price_zar=50000)).status_code}
        for name, price in {"R1": 1, "huge": 10**15, "fraction": 99.9, "true": True, "text": "50000"}.items():
            r[name] = (await cover_("s-live", price_zar=price)).status_code
        r["long note"] = (await cover_("s-live", price_zar=200000, note="x" * 1001)).status_code
        r["covers so far"] = await db.cover_offers.count_documents({"agent_user_id": "ua"})
        r["placed"] = (await cover_("s-live", price_zar=200000, note="ok")).status_code
        r["raised"] = (await cover_("s-live", price_zar=210000)).status_code
        r["lowered"] = (await cover_("s-live", price_zar=150000)).status_code
        r["covers"] = await db.cover_offers.count_documents({"agent_user_id": "ua"})
        r["fee rows"] = await db.report_orders.count_documents({})
        return r

    r = run(monkeypatch, scenario)
    assert r == {"archived": 409, "retracted": 409, "R1": 400, "huge": 400, "fraction": 422, "true": 422, "text": 422, "long note": 422,
                 "covers so far": 0, "placed": 200, "raised": 200, "lowered": 200, "covers": 1, "fee rows": 0}
    assert [title for _, title in pushes] == ["New Cover Offer", "Cover reduced"] and pushes[1][0] == ["ub"]


def test_request_size_limit(monkeypatch):
    async def scenario(api, tokens, db):
        import server
        monkeypatch.setattr(server, "MAX_REQUEST_BYTES", 1000)
        big = await api.post("/api/public/license-disk/decode", content=b"x" * 2000, headers={"content-type": "application/json"})

        async def chunks():
            yield b"x" * 10
        unbounded = await api.post("/api/public/license-disk/decode", content=chunks(), headers={"content-type": "application/json"})
        small = await api.post("/api/auth/login", json={"email": "a@example.com", "password": "Correct-Horse-1"})
        return big.status_code, big.json()["detail"], unbounded.status_code, small.status_code

    assert run(monkeypatch, scenario) == (413, "That request is too large. Please use smaller photos.", 411, 200)


def test_pdf_text_is_not_markup_and_errors_say_nothing(monkeypatch):
    async def scenario(api, tokens, db):
        import pypdfium2 as pdfium  # already a runtime dependency (PDF rendering)
        a = auth(tokens["a"])
        await _ready(db)
        made = await api.post("/api/submissions", headers=a, json={
            **CAR, "colour": '<font size="30">BIG</font>', "derivative": '<img src="http://127.0.0.1:9/x"/>'})
        sid = made.json()["id"]
        stored = await db.submissions.find_one({"id": sid})
        typed = await api.get(f"/api/submissions/{sid}/valuation.pdf", headers=a)
        # A record written before the check: an image tag in a field no longer fails the document.
        await db.submissions.update_one({"id": sid}, {"$set": {"colour": 'Blue<img src="http://127.0.0.1:9/x" width="5" height="5"/>'}})
        legacy = await api.get(f"/api/submissions/{sid}/valuation.pdf", headers=a)
        pdf = pdfium.PdfDocument(typed.content)
        text = " ".join(pdf[i].get_textpage().get_text_range() for i in range(len(pdf)))

        async def boom(*a, **k):
            raise RuntimeError("<para>secret internals</para>")
        from routes import submission_pdfs
        monkeypatch.setattr(submission_pdfs, "_build_valuation_pdf", boom)
        # Changed, so a new version is built (an unchanged car is served its stored copy, #383).
        await db.submissions.update_one({"id": sid}, {"$set": {"mileage": 12345}})
        failed = await api.get(f"/api/submissions/{sid}/valuation.pdf", headers=a)
        return stored["colour"], typed.status_code, "‹font" in text, legacy.status_code, failed.status_code, failed.text

    colour, typed, literal, legacy, failed, body = run(monkeypatch, scenario)
    assert "<" not in colour and (typed, literal, legacy, failed) == (200, True, 200, 500)
    assert "secret" not in body and "para" not in body


def test_csv_cells_are_text_not_formulas(monkeypatch):
    async def scenario(api, tokens, db):
        await db.stock_items.insert_one({"id": "st1", "dealership_id": "DA", "stock_number": "S1", "submission_id": "x", "make_name": "=HYPERLINK(\"http://x\")",
                                         "colour": "+1+1", "model_name": "Polo", "sold": False})
        r = await api.get("/api/stock/export.csv", headers=auth(tokens["a"]))
        return r.status_code, list(csv.reader(io.StringIO(r.text)))

    code, rows = run(monkeypatch, scenario)
    assert code == 200 and rows[1][3].startswith("'=") and rows[1][9] == "'+1+1" and rows[1][4] == "Polo"


def test_vendor_callback_freshness():
    import base64
    import hashlib
    import hmac
    import os
    os.environ["KREDO_API_KEY"] = "k"
    from routes.cartrust import _verify_cartrust_signature
    body = b'{"vin":"X"}'

    def signed(ts):
        return base64.b64encode(hmac.new(b"k", f"{ts}.".encode() + body, hashlib.sha256).digest()).decode()
    now = int(time.time())
    assert _verify_cartrust_signature(body, signed(now), timestamp=str(now))
    assert _verify_cartrust_signature(body, signed(now * 1000), timestamp=str(now * 1000))        # milliseconds
    assert not _verify_cartrust_signature(body, signed(now - 3600), timestamp=str(now - 3600))    # a replay, an hour on
    assert not _verify_cartrust_signature(body, signed(now), timestamp=str(now - 1))              # timestamp not the signed one
