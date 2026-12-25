"""#489 and the review of #492: the TradeAPP Trust Report is sealed when it is built, and it fails closed.

A sealed PDF verifies; change one character of it and it no longer does. A certificate that is configured but cannot
be used (wrong passphrase, not a PKCS#12 file, not base64, expired) fails the build: the report never says "sealed"
without being sealed, and a stored unsealed copy is never served in its place. A server that must seal never builds an
unsealed report. With no certificate, where that is allowed, the report is unsealed and says nothing of a seal."""
import asyncio
import base64
import io
import os
from datetime import datetime, timedelta, timezone

import pytest

from test_api_core import URL, auth, run

SUB = {"reference": "TA-000321", "year": 2021, "make_name": "Suzuki", "model_name": "Jimny", "mileage": 88000,
       "photos": {}}
VAL = "/api/submissions/sub-b/valuation.pdf"
needs_db = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def _env():
    for key, value in (("JWT_SECRET", "test-only"), ("ADMIN_PASSWORD", "test-only"), ("DB_NAME", "unused"),
                       ("DATABASE_URL", "postgresql://unused")):
        os.environ.setdefault(key, value)


def _build(sub=SUB, **kw):
    _env()
    from pdf_valuation import build_valuation_pdf
    return build_valuation_pdf(dict(sub), reports=kw.pop("reports", []), **kw)


def _text(pdf: bytes) -> str:
    import pdfplumber
    with pdfplumber.open(io.BytesIO(pdf)) as doc:
        return "\n".join(p.extract_text() or "" for p in doc.pages)


def _signatures(pdf: bytes) -> list:
    from pyhanko.pdf_utils.reader import PdfFileReader
    return PdfFileReader(io.BytesIO(pdf)).embedded_signatures


@pytest.fixture
def certificate(monkeypatch):
    _env()
    from scripts.make_pdf_seal import make
    p12, password = make()
    monkeypatch.setenv("PDF_SEAL_P12_BASE64", p12)
    monkeypatch.setenv("PDF_SEAL_PASSWORD", password)
    return p12, password


@pytest.fixture
def no_certificate(monkeypatch):
    _env()
    monkeypatch.delenv("PDF_SEAL_P12_BASE64", raising=False)
    monkeypatch.delenv("PDF_SEAL_ALLOW_UNSIGNED", raising=False)


def _stage(monkeypatch, env: str, stage: str):
    from core import pdf_seal
    monkeypatch.setattr(pdf_seal, "APP_ENV", env)
    monkeypatch.setattr(pdf_seal, "APP_STAGE", stage)


# ---------------------------------------------------------------- the seal

def test_a_sealed_report_verifies_and_any_change_breaks_the_seal(certificate):
    from core import pdf_seal

    async def scenario():
        pdf = await _build()
        changed = pdf.replace(b"TA-000321", b"TA-000329", 1)  # one character of the reference, same length
        appended = pdf + b"\n% added after sealing\n"
        return pdf, changed, await pdf_seal.check(pdf), await pdf_seal.check(changed), await pdf_seal.check(appended)

    pdf, changed, sealed, after_change, after_append = asyncio.run(scenario())
    assert changed != pdf
    assert sealed is True
    assert after_change is False and after_append is False
    text = _text(pdf)
    assert "TradeApp Trust Report" in text and "Digitally sealed by TradeApp" in text


def test_the_seal_certifies_the_document_with_no_changes_allowed(certificate):
    from pyhanko.sign.fields import MDPPerm
    sig = _signatures(asyncio.run(_build()))[0]
    assert sig.field_name == "TradeAPPSeal" and sig.docmdp_level == MDPPerm.NO_CHANGES


def test_another_certificate_is_not_our_seal(certificate, monkeypatch):
    from core import pdf_seal
    from scripts.make_pdf_seal import make

    async def scenario():
        pdf = await _build()
        other, password = make()
        monkeypatch.setenv("PDF_SEAL_P12_BASE64", other)
        monkeypatch.setenv("PDF_SEAL_PASSWORD", password)
        return await pdf_seal.check(pdf)

    assert asyncio.run(scenario()) is False


def test_without_a_certificate_the_report_is_unsealed_and_does_not_say_otherwise(no_certificate):
    from core import pdf_seal
    pdf = asyncio.run(_build())
    assert pdf_seal.configured() is False and pdf_seal.identity() == "" and pdf_seal.required() is False
    assert _signatures(pdf) == []
    text = _text(pdf)
    assert "sealed" not in text.lower()
    # #491: every report carries the terms, in TradeAPP's name and never the source service's.
    assert "TERMS AND CONDITIONS" in text and "11. This agreement shall be governed" in text
    assert "kredo" not in text.lower() and "cartrust" not in text.lower()


def test_the_seal_is_part_of_a_stored_copys_fingerprint(certificate, monkeypatch):
    from core.pdf_support import _compute_valuation_pdf_etag
    sealed = _compute_valuation_pdf_etag(SUB, [], [], expired=False)
    monkeypatch.delenv("PDF_SEAL_P12_BASE64")
    assert _compute_valuation_pdf_etag(SUB, [], [], expired=False) != sealed  # switched off or on: rebuilt


# ---------------------------------------------------------------- failing closed (review of #492)

def _garbage_p12() -> str:
    return base64.b64encode(b"this is not a PKCS#12 file" * 8).decode()


@pytest.mark.parametrize("broken", ["wrong passphrase", "not a PKCS#12 file", "not base64", "expired"])
def test_a_certificate_that_cannot_be_used_fails_the_build(certificate, monkeypatch, broken):
    """Never "no seal": pyHanko returns None for a file it cannot open, and that used to read as unconfigured, so the
    pages said "digitally sealed" over an unsigned PDF."""
    from core import pdf_seal
    from core.pdf_support import _compute_valuation_pdf_etag
    from scripts.make_pdf_seal import make
    if broken == "wrong passphrase":
        monkeypatch.setenv("PDF_SEAL_PASSWORD", "not-the-passphrase")
    elif broken == "not a PKCS#12 file":
        monkeypatch.setenv("PDF_SEAL_P12_BASE64", _garbage_p12())
    elif broken == "not base64":
        monkeypatch.setenv("PDF_SEAL_P12_BASE64", "@@@ not base64 @@@")
    else:
        p12, password = make(years=1, starts=datetime.now(timezone.utc) - timedelta(days=800))
        monkeypatch.setenv("PDF_SEAL_P12_BASE64", p12)
        monkeypatch.setenv("PDF_SEAL_PASSWORD", password)

    assert pdf_seal.configured() is True
    with pytest.raises(pdf_seal.SealError):
        asyncio.run(_build())
    with pytest.raises(pdf_seal.SealError):
        pdf_seal.signer()
    with pytest.raises(pdf_seal.SealError):
        pdf_seal.identity()  # so the fingerprint, and with it any stored unsealed copy, is never reached
    with pytest.raises(pdf_seal.SealError):
        _compute_valuation_pdf_etag(SUB, [], [], expired=False)
    with pytest.raises(pdf_seal.SealError):
        asyncio.run(pdf_seal.seal(b"%PDF-1.4"))
    with pytest.raises(pdf_seal.SealError):
        asyncio.run(pdf_seal.check(b"%PDF-1.4"))


def test_a_seal_that_does_not_verify_is_not_returned(certificate, monkeypatch):
    from core import pdf_seal

    async def never(pdf):
        return False

    monkeypatch.setattr(pdf_seal, "check", never)
    with pytest.raises(pdf_seal.SealError, match="did not verify"):
        asyncio.run(_build())


def test_signing_that_fails_is_not_served_unsigned(certificate, monkeypatch):
    from core import pdf_seal
    from pyhanko.sign import signers

    async def boom(self, *a, **k):
        raise RuntimeError("the signer broke")

    monkeypatch.setattr(signers.PdfSigner, "async_sign_pdf", boom)
    with pytest.raises(pdf_seal.SealError):
        asyncio.run(_build())


def test_seal_refuses_when_nothing_is_configured(no_certificate):
    from core import pdf_seal
    with pytest.raises(pdf_seal.SealError):
        asyncio.run(pdf_seal.seal(b"%PDF-1.4"))  # never hands back its input as if it were sealed


@pytest.mark.parametrize("env,stage,flag,allowed", [
    ("development", "production", "", True),    # a local run
    ("test", "production", "", True),           # the tests
    ("production", "production", "", False),    # the commercial service
    ("production", "production", "true", False),  # the commercial service: the flag is ignored
    ("production", "development", "", False),   # the hosted development server: not by accident
    ("production", "development", "true", True),  # the hosted development server: by an explicit choice
])
def test_an_unsealed_report_is_built_only_where_that_is_allowed(no_certificate, monkeypatch, env, stage, flag, allowed):
    from core import pdf_seal
    _stage(monkeypatch, env, stage)
    if flag:
        monkeypatch.setenv("PDF_SEAL_ALLOW_UNSIGNED", flag)
    assert pdf_seal.unsigned_allowed() is allowed and pdf_seal.required() is (not allowed)
    if allowed:
        assert _signatures(asyncio.run(_build())) == []
    else:
        with pytest.raises(pdf_seal.SealError, match="must seal"):
            asyncio.run(_build())


def test_a_server_that_must_seal_seals(certificate, monkeypatch):
    from core import pdf_seal
    _stage(monkeypatch, "production", "production")
    assert pdf_seal.required() is False  # it has its certificate
    assert asyncio.run(pdf_seal.check(asyncio.run(_build()))) is True


# ---------------------------------------------------------------- the routes and the stored copy

@needs_db
def test_the_download_fails_and_stores_nothing_when_the_certificate_breaks(certificate, monkeypatch):
    """A good certificate: sealed, stored, served. Then it breaks: 500, and the sealed copy stored earlier is not
    served on the strength of a fingerprint that can no longer be worked out."""
    from core import pdf_seal
    monkeypatch.setenv("STORED_DOCUMENTS_ENABLED", "1")

    async def scenario(api, tokens, db):
        good = await api.get(VAL, headers=auth(tokens["b"]))
        sealed = await pdf_seal.check(good.content)
        stored = await db.stored_documents.count_documents({})
        monkeypatch.setenv("PDF_SEAL_PASSWORD", "not-the-passphrase")
        bad = await api.get(VAL, headers=auth(tokens["b"]))
        return good.status_code, sealed, stored, bad.status_code, bad.content[:5], \
            await db.stored_documents.count_documents({})

    good, sealed, stored, bad, body, stored_after = run(monkeypatch, scenario)
    assert (good, sealed, stored) == (200, True, 1)
    assert bad == 500 and body != b"%PDF-" and stored_after == 1


@needs_db
def test_a_broken_certificate_never_stores_or_serves_a_first_copy(certificate, monkeypatch):
    monkeypatch.setenv("STORED_DOCUMENTS_ENABLED", "1")
    monkeypatch.setenv("PDF_SEAL_P12_BASE64", _garbage_p12())

    async def scenario(api, tokens, db):
        r = await api.get(VAL, headers=auth(tokens["b"]))
        return r.status_code, r.content[:5], await db.stored_documents.count_documents({})

    status, body, stored = run(monkeypatch, scenario)
    assert status == 500 and body != b"%PDF-" and stored == 0


@needs_db
def test_the_three_editions_are_sealed_separately_and_only_the_dealer_file_prints_covers(certificate, monkeypatch):
    from core import pdf_seal, stored_documents

    monkeypatch.setenv("STORED_DOCUMENTS_ENABLED", "1")
    offer = VAL.replace("valuation.pdf", "valuation-with-offer.pdf")
    dealer_file = VAL.replace("valuation.pdf", "valuation-dealer-file.pdf")

    async def scenario(api, tokens, db):
        owner, other = auth(tokens["b"]), auth(tokens["a"])
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "deal": {"done": True, "purchase_price_zar": 255321},
        }})
        initial = await api.get(offer, headers=owner)
        assert initial.status_code == 409 and "standard Trust Report" in initial.json()["detail"]
        await db.users.update_one({"id": "ua"}, {"$set": {
            "dealer_info": {"first_name": "Lesedi", "last_name": "Moloi", "phone": "0821234567"}, "is_cover_agent": True,
        }})
        await db.cover_offers.insert_many([
            {"id": f"cover-{i:02d}", "submission_id": "sub-b", "agent_user_id": "ua" if i == 0 else f"historical-{i}",
             "agent_dealership_id": "DA", "agent_name": f"Historical agent {i}", "price_zar": 278004 + i,
             "created_at": "2026-12-09T10:18:00Z", "status": "declined" if i == 0 else "active"}
            for i in range(55)
        ])
        assert (await api.get(dealer_file, headers=other)).status_code == 403
        assert (await api.get(offer, headers=other)).status_code == 403

        # A recorded buy-in never supplies an offer, including for an older completed deal.
        internal = await api.get(dealer_file, headers=owner)
        assert internal.status_code == 200 and await pdf_seal.check(internal.content) is True
        text_without_offer = _text(internal.content)
        assert "COVERS RECEIVED" in text_without_offer and "278,058" in text_without_offer
        assert "OFFER TO PURCHASE" not in text_without_offer and "255,321" not in text_without_offer
        # The availability badge works even when the dealer starts with the internal copy.
        assert await stored_documents.submissions_with_trust_report(["sub-b"]) == {"sub-b"}

        saved = await api.patch("/api/submissions/sub-b/deal", headers=owner, json={"dealer_offer_zar": 249123})
        assert saved.status_code == 200, saved.text
        assert saved.json()["deal"]["purchase_price_zar"] == 255321
        internal = await api.get(dealer_file, headers=owner)
        customer_offer = await api.get(offer, headers=owner)
        standard = await api.get(VAL, headers=owner)
        for response in (standard, customer_offer, internal):
            assert response.status_code == 200 and "no-store" in response.headers["cache-control"]
            assert await pdf_seal.check(response.content) is True
            assert len(_signatures(response.content)) == 1
        assert "_Dealer_File.pdf" in internal.headers["content-disposition"]
        assert "_Customer_Offer.pdf" in customer_offer.headers["content-disposition"]
        for path in (offer, dealer_file):
            assert (await api.get(path, headers=owner)).content == (customer_offer.content if path == offer else internal.content)
        assert (await db.stored_documents.count_documents({"audience": "owner"})) == 4

        text = [_text(response.content) for response in (standard, customer_offer, internal)]
        for copy in text:
            assert "VEHICLE DETAILS" in copy and "TERMS AND CONDITIONS" in copy and "Digitally sealed by TradeApp" in copy
            assert "255,321" not in copy and "0821234567" not in copy
        assert "OFFER TO PURCHASE" not in text[0]
        assert all("OFFER TO PURCHASE" in copy and "249,123" in copy for copy in text[1:])
        assert all("Lesedi Moloi" not in copy and "278,004" not in copy and "COVERS RECEIVED" not in copy for copy in text[:2])
        assert all("internal record" not in copy.lower() for copy in text[:2])
        assert "internal use only" in text[2].lower()
        assert all("DEALER USE ONLY" not in copy for copy in text[:2])
        import pdfplumber
        with pdfplumber.open(io.BytesIO(internal.content)) as doc:
            assert all("CONFIDENTIAL — DEALER USE ONLY" in page.extract_text() for page in doc.pages)
        assert all(value in text[2] for value in ("A Motors", "Lesedi Moloi", "278,004", "Declined", "278,058"))

        await db.cover_offers.update_one({"id": "cover-00"}, {"$set": {"price_zar": 280777}})
        changed = await api.get(dealer_file, headers=owner)
        assert changed.status_code == 200 and "280,777" in _text(changed.content)
        assert await pdf_seal.check(changed.content) is True
        assert (await api.get(offer, headers=owner)).content == customer_offer.content

        # A skip is honoured even if a different manager records an offer before the PDF request runs.
        skipped = await api.get(dealer_file, params={"include_offer": "false"}, headers=owner)
        assert skipped.status_code == 200 and await pdf_seal.check(skipped.content) is True
        skipped_text = _text(skipped.content)
        assert "CONFIDENTIAL — DEALER USE ONLY" in skipped_text
        assert "COVERS RECEIVED" in skipped_text and "280,777" in skipped_text
        assert "OFFER TO PURCHASE" not in skipped_text and "249,123" not in skipped_text

    run(monkeypatch, scenario)


def test_the_public_link_builds_under_the_shared_admission(no_certificate, monkeypatch):
    """The public report link signs and lays out a PDF like any other build, so it takes a build slot like any other
    (review of #492): a full queue answers 503 and builds nothing."""
    import inspect
    from core import stored_documents
    from routes import public_valuation
    source = inspect.getsource(public_valuation.public_valuation_pdf)
    assert "admitted_build(" in source and "await _build_valuation_pdf(" not in source

    async def scenario():
        built = []

        async def build():
            built.append(1)
            return b"%PDF-"

        monkeypatch.setattr(stored_documents, "MAX_WAITING", 0)
        from fastapi import HTTPException
        with pytest.raises(HTTPException) as refused:
            await stored_documents._build(build)
        return refused.value.status_code, built

    assert asyncio.run(scenario()) == (503, [])


# ---------------------------------------------------------------- what the report never prints

def test_the_report_prints_no_offer_and_no_covers(no_certificate):
    """Owner, 7 December 2026: the valuation comes first and drives the covers, so it never shows them."""
    sub = {**SUB, "deal": {"dealer_offer_zar": 123456}}
    covers = [{"id": "c1", "price_zar": 654321, "agent_label": "Bob · B Motors",
               "created_at": "2026-12-01T00:00:00+00:00"}]
    text = _text(asyncio.run(_build(sub, cover_offers=covers))).upper()
    assert "COVER" not in text.replace("TRADE COVER", "") and "OFFER PRICES" in text  # only the closing note's wording
    assert "MY OFFER" not in text and "123,456" not in text and "654,321" not in text and "B MOTORS" not in text


def test_report_panel_numbers_follow_layout_even_when_seat_marked_first(no_certificate, monkeypatch):
    from pdf_valuation import panels

    badges = []
    draw = panels._badge

    def record(canvas, x, y, number, color):
        badges.append(number)
        draw(canvas, x, y, number, color)

    monkeypatch.setattr(panels, "_badge", record)
    text = _text(asyncio.run(_build({**SUB, "unseen": False, "marked_panels": [
        {"panel": "right_front_seat", "state": "Torn"}, {"panel": "left_headlight", "state": "Cracked"},
    ]})))
    assert text.index("Left headlight") < text.index("Right front seat")
    assert badges == [1, 1, 2, 2]  # diagram and legend for each part


def test_panel_other_redacts_contacts_before_wrapping_and_reuses_layout(no_certificate):
    from pdf_valuation.panels import _layout

    marks = [
        {"panel": "bonnet", "state": "Other", "other": "Loose latch test@example.com"},
        {"panel": "left_front_rim", "state": "Other", "other": "Missing cap 082 123 4567"},
        {"panel": "engine", "state": "Misfire", "additional_states": ["Other"], "other": "Check loom 0012345678901"},
        {"panel": "body_other_2", "state": "Other", "other": "Badge missing 082 123 4567"},
    ]
    _layout.cache_clear()
    text = _text(asyncio.run(_build({**SUB, "unseen": False, "marked_panels": marks})))
    assert _layout.cache_info().misses == 1
    assert "OTHER FINDINGS" in text
    for description in ("Loose latch", "Missing cap", "Check loom", "Badge missing"):
        assert description + " [hidden]" in text
    assert "test@example.com" not in text and "082 123 4567" not in text and "0012345678901" not in text
    assert marks[0]["other"] == "Loose latch test@example.com"


def test_report_maps_inspected_panels_without_any_photo_links(no_certificate):
    sub = {**SUB, "unseen": False, "panel_photos": {"bonnet": "private-capture"},
           "marked_panels": [{"panel": "bonnet", "state": "Dents", "additional_states": ["Scratches"], "recon_zar": 2350, "microns": 180}]}
    text = _text(asyncio.run(_build(sub)))
    assert "BODY PANELS" in text and "Bonnet" in text and "Scratches, Dents · 180 µm" in text
    assert "R 2 350" in text and "private-capture" not in text
    from models.submission import MAP_PARTS, PANELS, PART_STATES
    from pdf_valuation.panels import _layout
    layout = _layout()
    assert [part for view in ("panels", "interior", "dashboard") for part in layout[view]] == list(MAP_PARTS)
    assert {state for key in MAP_PARTS for state in PART_STATES[key]} <= set(layout["colors"])
    full = _text(asyncio.run(_build({**sub, "marked_panels": [
        {"panel": key, "state": PART_STATES[key][0], "additional_states": [s for s in PART_STATES[key][1:] if s != "No issues found"],
         "other": ("Loose mount" if key == "suspension" else "W" * 120) if "Other" in PART_STATES[key] else None,
         **({"tread_mm": 2.5} if key == "left_front_tyre" else {})}
        for key in PANELS]})))
    assert "Right taillight" in full and "Right front seat" in full and "Steering wheel" in full
    assert "Left front tyre" in full and "Spare rim" in full and "Tread 2.5 mm" in full
    assert "DETAILING" in full and "Underbody wash" in full and "Headlight polish" in full
    assert "Suspension" in full and "Loose mount" in full and "Brakes" in full
    assert "private-capture" not in full
    broken = {**sub, "marked_panels": [{"panel": "bonnet", "state": "UNKNOWN"}]}
    assert "BODY PANELS" not in _text(asyncio.run(_build(broken)))
    assert "BODY PANELS" not in _text(asyncio.run(_build({**sub, "unseen": True})))
