"""SEC-03: SA ID numbers and bank account numbers are sealed (AES-256-GCM) before they are stored, shown masked, opened
only for the dealer's own invoice-details PDF, and any plain value left from before is sealed at start-up."""
import io

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_security_phase1 import _production_import
from test_user_manager import NEW, VALID_SA_ID

ACCOUNT = "62012345678"


def test_seal_is_bound_to_its_field_and_rotates(monkeypatch):
    from core import field_crypto as fc
    sealed = fc.seal(ACCOUNT, "bank_account_no")
    assert ACCOUNT not in sealed and sealed.startswith("fe1:")
    assert fc.reveal(sealed, "bank_account_no") == ACCOUNT
    assert fc.reveal(sealed, "sa_id_number") is None  # moved to another field: won't open
    old = fc.KEYS[0]
    monkeypatch.setattr(fc, "KEYS", [b"n" * 32, old])  # rotated: the new key seals, the old still opens
    assert fc.reveal(sealed, "bank_account_no") == ACCOUNT and fc.seal("x", "f").split(":")[1] != sealed.split(":")[1]
    monkeypatch.setattr(fc, "KEYS", [b"n" * 32])  # the old key removed
    assert fc.reveal(sealed, "bank_account_no") is None


def test_bank_account_is_sealed_masked_and_printed_only_for_the_dealer(monkeypatch):
    import pdfplumber

    async def scenario(api, tokens, db):
        import server
        await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True}})  # bank details are a manager's to change (#159)
        a = auth(server.sign_token("ua", "a@example.com", "dealer", amr=("pwd", "otp")))
        saved = (await api.patch("/api/my-dealership", json={"bank_account_no": ACCOUNT}, headers=a)).json()["dealership"]
        stored = await db.dealerships.find_one({"id": "DA"}, {"_id": 0})
        shown = (await api.get("/api/my-dealership", headers=a)).json()["dealership"]
        await api.patch("/api/my-dealership", json={"bank_account_no": shown["bank_account_no"]}, headers=a)  # unchanged
        kept = await db.dealerships.find_one({"id": "DA"}, {"_id": 0})
        admin = (await api.get("/api/admin/dealerships/DA", headers=auth(tokens["admin"]))).json()["dealership"]
        listed = (await api.get("/api/admin/dealerships", headers=auth(tokens["admin"]))).json()["dealerships"]
        pdf = await api.get("/api/my-dealership/invoice-details.pdf", headers=a)
        return saved, stored, shown, kept, admin, next(d for d in listed if d["id"] == "DA"), pdf

    saved, stored, shown, kept, admin, listed, pdf = run(monkeypatch, scenario)
    assert "bank_account_no" not in stored and ACCOUNT not in str(stored) and stored["bank_account_no_last4"] == "5678"
    assert saved["bank_account_no"] == shown["bank_account_no"] == admin["bank_account_no"] == "•••• 5678"
    assert listed["bank_account_no"] == "•••• 5678"
    assert not any("bank_account_no_enc" in d for d in (shown, admin, listed))
    assert kept["bank_account_no_enc"] == stored["bank_account_no_enc"]  # the masked value sent back changes nothing
    with pdfplumber.open(io.BytesIO(pdf.content)) as doc:
        assert ACCOUNT in "".join(p.extract_text() or "" for p in doc.pages)


def test_audit_trail_never_keeps_id_or_bank_numbers(monkeypatch):
    """With the audit hook on: plain values written, the start-up migration that seals them, and an older entry that
    still holds them all end with none of them (plain, sealed or last 4) on the trail."""
    from test_governance import run as run_audited
    from core import field_crypto as fc

    async def scenario(db, governance):
        await db.users.insert_one({"id": "u1", "email": "u1@example.com", "sa_id_number": VALID_SA_ID,
                                   "dealer_info": {"first_name": "Nia", "id_number": "770101"}})
        await db.dealerships.insert_one({"id": "d1", "name": "D1", "bank_account_no": ACCOUNT})
        await db.audit_events.insert_one({"id": "old", "collection": "users", "op": "update", "changes": {
            "sa_id_number": [None, VALID_SA_ID], "dealer_info": [{}, {"first_name": "Nia", "id_number": "770101"}]}})
        sealed = await fc.migrate(db)
        scrubbed, again = await governance.scrub_history(db), await governance.scrub_history(db)
        return sealed, scrubbed, again, await db.audit_events.find({}, {"_id": 0}).to_list(None)

    sealed, scrubbed, again, trail = run_audited(monkeypatch, scenario)
    assert sealed == 3 and (scrubbed, again) == (1, 0)
    text = str(trail)
    assert VALID_SA_ID not in text and "770101" not in text and ACCOUNT not in text and "fe1:" not in text
    updates = [e["changes"] for e in trail if e.get("op") == "update" and e["id"] != "old"]
    assert any(c.get("sa_id_number") == "[REDACTED]" for c in updates)  # the change is still on record
    assert any(c.get("bank_account_no_last4") == "[REDACTED]" for c in updates)
    assert next(e for e in trail if e["id"] == "old")["changes"]["dealer_info"] == [{}, {"first_name": "Nia", "id_number": "[REDACTED]"}]


def test_id_numbers_are_sealed_at_invite_and_old_plain_values_at_start_up(monkeypatch):
    from core import field_crypto as fc

    async def scenario(api, tokens, db):
        adm = auth(tokens["admin"])
        user = {"email": "new@example.com", "password": NEW, "sa_id_number": VALID_SA_ID,
                "dealer_info": {"first_name": "Nia", "last_name": "Cole", "phone": "0820000000", "id_number": "x"}}
        invited = (await api.post("/api/admin/dealerships/DA/users", json=user, headers=adm)).status_code
        created = await db.users.find_one({"email": "new@example.com"}, {"_id": 0})
        listed = (await api.get("/api/admin/dealerships/DA", headers=adm)).json()["dealership"]["users"]
        await db.users.update_one({"id": "ub"}, {"$set": {"sa_id_number": VALID_SA_ID, "dealer_info.id_number": "770101"}})
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"bank_account_no": ACCOUNT}})
        first, again = await fc.migrate(db), await fc.migrate(db)
        ub = await db.users.find_one({"id": "ub"}, {"_id": 0})
        dealership = await db.dealerships.find_one({"id": "DB"}, {"_id": 0})
        return invited, created, listed, first, again, ub, dealership

    invited, created, listed, first, again, ub, dealership = run(monkeypatch, scenario)
    assert invited == 200 and "sa_id_number" not in created and "id_number" not in created["dealer_info"]
    assert fc.reveal_record(created["sa_id_number_enc"], "users", created, "sa_id_number") == VALID_SA_ID
    assert not any("sa_id_number_enc" in u or "sa_id_number" in u for u in listed)
    assert (first, again) == (3, 0)  # idempotent
    assert "sa_id_number" not in ub and "id_number" not in ub["dealer_info"]
    assert fc.reveal_record(ub["sa_id_number_enc"], "users", ub, "sa_id_number") == VALID_SA_ID
    assert fc.reveal_record(ub["dealer_info"]["id_number_enc"], "users", ub, "dealer_info.id_number") == "770101"
    assert "bank_account_no" not in dealership and dealership["bank_account_no_last4"] == "5678"


def test_production_requires_the_field_key():
    no_key = _production_import("postgresql://u:p@db.example:5432/x?sslmode=verify-full", FIELD_ENCRYPTION_KEY="")
    assert no_key.returncode != 0 and "FIELD_ENCRYPTION_KEY" in no_key.stderr


def test_bank_copy_from_another_dealership_does_not_produce_a_partial_document(monkeypatch):
    monkeypatch.setenv("RECORD_ENCRYPTION_V2", "on")
    from core import field_crypto as fc

    async def scenario(api, tokens, db):
        sealed = fc.seal_record(ACCOUNT, "dealerships", {"id": "DB"}, "bank_account_no")
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"bank_account_no_enc": sealed}})
        response = await api.get("/api/my-dealership/invoice-details.pdf", headers=auth(tokens["a"]))
        assert response.status_code == 503 and ACCOUNT not in response.text and sealed not in response.text

    run(monkeypatch, scenario)


def test_apply_is_bounded_resumable_and_does_not_overwrite_a_concurrent_edit(monkeypatch):
    monkeypatch.setenv("RECORD_ENCRYPTION_V2", "on")
    from test_governance import run as run_audited
    from core import field_crypto as fc, key_rotation as rotation

    async def scenario(db, governance):
        for key in ("one", "two"):
            await db.dealerships.insert_one({"id": key, "bank_account_no_enc": fc.seal(ACCOUNT, "bank_account_no")})
        monkeypatch.setattr(fc, "KEYS", [b"n" * 32, fc.KEYS[0]])
        preview = await rotation.scan(db)
        assert preview["field_key_2"] == preview["needs_update"] == 2 and not preview["updated"]
        first = await rotation.scan(db, apply=True, limit=1)
        assert first["updated"] == first["partial"] == 1
        saved = await db.dealerships.find_one({"id": "one"})
        replace = rotation._replace

        async def raced(db, coll, original, updated):
            await db.dealerships.update_one({"id": "two"}, {"$set": {"bank_account_no_enc": fc.seal("edit", "bank_account_no")}})
            return await replace(db, coll, original, updated)
        monkeypatch.setattr(rotation, "_replace", raced)
        assert (await rotation.scan(db, apply=True))["conflict"] == 1
        monkeypatch.setattr(rotation, "_replace", replace)
        assert (await rotation.scan(db, apply=True))["updated"] == 1
        monkeypatch.setattr(fc, "KEYS", [fc.KEYS[0]])
        assert not (await rotation.scan(db, apply=True))["needs_update"]
        assert saved == await db.dealerships.find_one({"id": "one"})
        fresh = await db.dealerships.find_one({"id": "two"})
        assert fc.reveal_record(fresh["bank_account_no_enc"], "dealerships", fresh, "bank_account_no") == "edit"
        assert await db.audit_events.count_documents({"event": "security.keys_rewrapped"}) == 2

    run_audited(monkeypatch, scenario)


def test_rotation_covers_every_store_the_app_seals(monkeypatch):
    """S10 of #1499: applications, external buyers, the cockpit's notification keys and the cost book were never
    looked at, so the check said nothing was left on a key they still needed."""
    monkeypatch.setenv("RECORD_ENCRYPTION_V2", "on")
    monkeypatch.setenv("COST_OWNER_USER_ID", "adm")
    from test_api_core import run
    from core import field_crypto as fc, key_rotation as rotation, onboarding, outside_sales as sales
    from core.running_costs import store as costs
    from notifications import settings as ns

    async def scenario(api, tokens, db):
        old, new = b"o" * 32, b"n" * 32
        person = {"name": "B", "person": "P", "email": "b@example.test", "mobile": "+27821234567"}
        monkeypatch.setattr(fc, "KEYS", [old])
        application = {"id": "app1", "status": "new", "draft_payload_enc": onboarding.seal_data({"a": 1}, "app1", "draft"),
                       "contact_email_enc": onboarding.seal_text("b@example.test", "app1", "contact"),
                       "onboarding_details_enc": onboarding.seal_data({"company": "X"}, "app1", "submitted"),
                       "info_requests": [{"id": "q", "message_enc": onboarding.seal_text("Which?", "app1", "info:q"),
                                          "reply_enc": onboarding.seal_text("This.", "app1", "reply:q")}]}
        await db.access_requests.insert_one(dict(application))
        await db.trash.insert_one({"id": "t", "bundle": [{"collection": "access_requests", "documents": [application]}]})
        await db.outside_contacts.insert_one({"id": "c1", "tenant": "DA", "contact_enc": sales.seal(person, "contact_enc/c1"),
                                              "fingerprint": sales.contact_fingerprint("DA", person, old)})
        await db.outside_sales.insert_many([{"id": "s1", "tenant": "DA", "buyer_enc": sales.seal(person, "buyer_enc/s1")},
                                            {"id": "s2", "tenant": "DA", "buyer_enc": None}])
        await db.outside_blocks.insert_one({"_id": sales.suppression_key("b@example.test", old), "since": "2026-12-01"})
        await db[ns.COLL].insert_one({**ns.default(), "providers": {
            "postmark": {"source": "cockpit", "generation": 2, "from_address": "a@b.c",
                         "server_token_enc": ns.seal("postmark", 2, "made-up")}, "bulksms": {"source": "removed"}}})
        await costs.write({"revision": 1})
        await db.operations_settings.insert_one({"id": "thresholds", "payload": "not sealed"})
        monkeypatch.setattr(fc, "KEYS", [new, old])
        first = await rotation.scan(db, apply=True)
        # five in the application, five in its trashed copy, a contact, a buyer, a provider's key and the cost book
        assert first["field_key_2"] == 14 and first["updated"] == 6 and not first["invalid"], dict(first)
        after = await rotation.scan(db)
        assert after["field_key_1"] == 14 and not after["field_key_2"] and not after["needs_update"]
        # what is only a one-way code can't be moved: the run says so while an earlier key is listed
        assert any("1 outside buyers' requests" in text for text in await rotation.unchecked(db, "field"))
        monkeypatch.setattr(fc, "KEYS", [new])
        for row in (await db.access_requests.find_one({"id": "app1"}),
                    (await db.trash.find_one({"id": "t"}))["bundle"][0]["documents"][0]):
            assert onboarding.open_data(row["onboarding_details_enc"], "app1", "submitted") == {"company": "X"}
            assert onboarding.open_text(row["info_requests"][0]["reply_enc"], "app1", "reply:q") == "This."
        contact = await db.outside_contacts.find_one({"id": "c1"})
        assert sales.read(contact, "contact_enc") == person
        assert contact["fingerprint"] == sales.contact_fingerprint("DA", person, new)
        assert sales.read(await db.outside_sales.find_one({"id": "s1"}), "buyer_enc") == person
        sender, state = ns.active("postmark", await ns.load())
        assert state == "ok" and sender.server_token == "made-up"
        assert await costs.read() == {"revision": 1}
        assert (await db.operations_settings.find_one({"id": "thresholds"}))["payload"] == "not sealed"

    run(monkeypatch, scenario)


def test_rotation_covers_pending_factors_credentials_and_the_revocation_queue(monkeypatch):
    monkeypatch.setenv("RECORD_ENCRYPTION_V2", "on")
    from test_governance import run as run_audited
    from core import key_rotation as rotation, mfa
    from core.keyrings import FactorKeys
    from cryptography.fernet import Fernet
    from services import ai_settings

    async def scenario(db, governance):
        old, new, a, b = (Fernet.generate_key().decode() for _ in range(4))
        factor = FactorKeys(old, "")
        monkeypatch.setattr(mfa, "_KEYS", FactorKeys(new + "," + old, ""))
        await db.user_mfa.insert_one({"user_id": "one", "totp_secret": factor.seal(b"1" * 20),
                                      "pending_totp_secret": factor.seal(b"2" * 20), "totp_last_step": 9})
        monkeypatch.setenv("AI_TOKEN_ENCRYPTION_KEY", a)
        queue = [{"access": "canary"}]
        await db.ai_settings.insert_one({"id": "ai", "anthropic": {"api_key_enc": ai_settings.encrypt("canary")},
                                         "chatgpt": {"token_enc": ai_settings.encrypt({"refresh": "canary"})},
                                         "chatgpt_login": {"login_token_enc": ai_settings.encrypt({"user_code": "canary"})},
                                         "revoke_backlog_enc": ai_settings.encrypt(queue)})
        monkeypatch.setenv("AI_TOKEN_ENCRYPTION_KEY", b + "," + a)
        totals = await rotation.scan(db, apply=True)
        assert totals["mfa_key_2"] == 2 and totals["credentials_key_2"] == 4 and totals["updated"] == 2
        monkeypatch.setattr(mfa, "_KEYS", FactorKeys(new, ""))
        monkeypatch.setenv("AI_TOKEN_ENCRYPTION_KEY", b)
        after = await rotation.scan(db)
        assert not after["invalid"] and not after["needs_update"]
        item = await db.user_mfa.find_one({"user_id": "one"})
        assert mfa._open(item["totp_secret"]) == b"1" * 20 and mfa._open(item["pending_totp_secret"]) == b"2" * 20
        assert item["totp_last_step"] == 9
        saved = await db.ai_settings.find_one({"id": "ai"})
        assert ai_settings.decrypt(saved["revoke_backlog_enc"]) == queue
        assert saved["revoke_backlog_enc"] not in str(await db.audit_events.find({}).to_list(None))

    run_audited(monkeypatch, scenario)


def test_trash_upgrades_plain_fields_and_refuses_a_different_tenant_atomically(monkeypatch):
    monkeypatch.setenv("RECORD_ENCRYPTION_V2", "on")
    import pytest
    import trash
    from test_governance import run as run_audited
    from core import field_crypto as fc

    async def scenario(db, governance):
        await db.users.insert_one({"id": "one", "dealership_id": "shop", "sa_id_number": VALID_SA_ID})
        first = await trash.move_to_trash(db, "users", {"id": "one"}, label="user", reason="test")
        await trash.restore(db, first["id"])
        restored = await db.users.find_one({"id": "one"})
        assert "sa_id_number" not in restored
        assert fc.reveal_record(restored["sa_id_number_enc"], "users", restored, "sa_id_number") == VALID_SA_ID
        await db.users.update_one({"id": "one"}, {"$set": {"dealership_id": "other"}})
        last = await trash.move_to_trash(db, "users", {"id": "one"}, label="user", reason="test")
        with pytest.raises(trash.RestoreConflict):
            await trash.restore(db, last["id"])
        assert not await db.users.find_one({"id": "one"})
        assert await db.trash.find_one({"id": last["id"]})

    run_audited(monkeypatch, scenario)


def test_joining_a_dealership_rebinds_record_sealed_id_numbers(monkeypatch):
    """#363: a legacy dealer who gets their first dealership is a legitimate move. Their version two ID numbers are
    re-sealed under the new dealership in the same write, and a copy bound to the old context no longer opens."""
    monkeypatch.setenv("RECORD_ENCRYPTION_V2", "on")
    import pytest
    from test_governance import run as run_audited
    from core import dealerships, field_crypto as fc
    from core.keyrings import Unreadable

    async def scenario(db, governance):
        monkeypatch.setattr(dealerships, "db", db)
        legacy = {"id": "one", "dealership_id": None}
        before = fc.seal_record(VALID_SA_ID, "users", legacy, "sa_id_number")
        info = fc.seal_record("770101", "users", legacy, "dealer_info.id_number")
        await db.users.insert_one({**legacy, "role": "dealer", "sa_id_number_enc": before,
                                   "dealer_info": {"first_name": "Nia", "id_number_enc": info}})
        shop = await dealerships._ensure_dealership_for_user({"id": "one", "role": "dealer"})
        user = await db.users.find_one({"id": "one"}, {"_id": 0})
        assert shop and user["dealership_id"] == shop and user["dealer_info"]["first_name"] == "Nia"
        assert fc.reveal_record(user["sa_id_number_enc"], "users", user, "sa_id_number") == VALID_SA_ID
        assert fc.reveal_record(user["dealer_info"]["id_number_enc"], "users", user, "dealer_info.id_number") == "770101"
        with pytest.raises(Unreadable):
            fc.reveal_record(before, "users", user, "sa_id_number")
        version_one = {"id": "two", "dealership_id": None, "role": "dealer", "sa_id_number_enc": fc.seal(VALID_SA_ID, "sa_id_number")}
        await db.users.insert_one(dict(version_one))
        await dealerships._ensure_dealership_for_user({"id": "two", "role": "dealer"})
        two = await db.users.find_one({"id": "two"}, {"_id": 0})
        assert two["sa_id_number_enc"] == version_one["sa_id_number_enc"]  # bound only to its field: unchanged

    run_audited(monkeypatch, scenario)


def test_an_unreadable_id_number_stops_the_link_and_strands_nothing(monkeypatch):
    """#363 review: one valid and one unreadable value. Nothing is linked or created, and both stay as they were."""
    monkeypatch.setenv("RECORD_ENCRYPTION_V2", "on")
    import pytest
    from test_governance import run as run_audited
    from core import dealerships, field_crypto as fc

    async def scenario(db, governance):
        monkeypatch.setattr(dealerships, "db", db)
        legacy = {"id": "mixed", "dealership_id": None}
        good = fc.seal_record(VALID_SA_ID, "users", legacy, "sa_id_number")
        bad = fc.seal_record("770101", "users", {"id": "someone-else", "dealership_id": None}, "dealer_info.id_number")
        await db.users.insert_one({**legacy, "role": "dealer", "sa_id_number_enc": good,
                                   "dealer_info": {"id_number_enc": bad}})
        before = await db.dealerships.count_documents({})
        with pytest.raises(dealerships.IdentityUnreadable):
            await dealerships._ensure_dealership_for_user({"id": "mixed", "role": "dealer"})
        user = await db.users.find_one({"id": "mixed"}, {"_id": 0})
        assert not user.get("dealership_id") and await db.dealerships.count_documents({}) == before
        assert user["sa_id_number_enc"] == good and user["dealer_info"]["id_number_enc"] == bad
        assert fc.reveal_record(user["sa_id_number_enc"], "users", user, "sa_id_number") == VALID_SA_ID

    run_audited(monkeypatch, scenario)


def test_an_id_number_written_during_the_link_is_never_stranded(monkeypatch):
    """#363 review: a first ID number written between the read and the link (the field was absent) makes the link
    miss; the user stays unlinked with a readable value, and the next link re-seals it."""
    monkeypatch.setenv("RECORD_ENCRYPTION_V2", "on")
    from test_governance import run as run_audited
    from core import dealerships, field_crypto as fc

    async def scenario(db, governance):
        monkeypatch.setattr(dealerships, "db", db)
        legacy = {"id": "racer", "dealership_id": None}
        await db.users.insert_one({**legacy, "role": "dealer", "dealer_info": {"first_name": "Ola"}})
        late = fc.seal_record("770101", "users", legacy, "dealer_info.id_number")
        real_insert = db.dealerships.insert_one

        async def insert_after_a_concurrent_write(doc, *a, **kw):
            await db.users.update_one({"id": "racer"}, {"$set": {"dealer_info.id_number_enc": late}})
            return await real_insert(doc, *a, **kw)

        monkeypatch.setattr(db.dealerships, "insert_one", insert_after_a_concurrent_write)
        assert not await dealerships._ensure_dealership_for_user({"id": "racer", "role": "dealer"})
        user = await db.users.find_one({"id": "racer"}, {"_id": 0})
        assert not user.get("dealership_id") and user["dealer_info"]["id_number_enc"] == late
        assert fc.reveal_record(late, "users", user, "dealer_info.id_number") == "770101"
        monkeypatch.setattr(db.dealerships, "insert_one", real_insert)
        shop = await dealerships._ensure_dealership_for_user({"id": "racer", "role": "dealer"})
        user = await db.users.find_one({"id": "racer"}, {"_id": 0})
        assert user["dealership_id"] == shop
        assert fc.reveal_record(user["dealer_info"]["id_number_enc"], "users", user, "dealer_info.id_number") == "770101"

    run_audited(monkeypatch, scenario)


def test_compatibility_writer_cannot_overwrite_a_concurrent_upgrade(monkeypatch):
    from core import field_crypto as fc
    monkeypatch.delenv("RECORD_ENCRYPTION_V2", raising=False)

    async def scenario(api, tokens, db):
        pending = {"bank_account_no": ACCOUNT}
        match, unset = await fc.bank_change(db, "DA", pending)
        assert pending["bank_account_no_enc"].startswith("fe1:")
        monkeypatch.setenv("RECORD_ENCRYPTION_V2", "on")
        newer = fc.seal_record("latest", "dealerships", {"id": "DA"}, "bank_account_no")
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"bank_account_no_enc": newer}})
        monkeypatch.delenv("RECORD_ENCRYPTION_V2")
        stale = await db.dealerships.update_one(match, {"$set": pending, "$unset": unset})
        assert not stale.matched_count
        await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True}})
        import server
        manager = auth(server.sign_token("ua", "a@example.com", "dealer", amr=("pwd", "otp")))
        for path, actor in (("/api/my-dealership", manager), ("/api/admin/dealerships/DA", auth(tokens["admin"]))):
            assert (await api.patch(path, headers=actor, json={"bank_account_no": ACCOUNT})).status_code == 200
            doc = await db.dealerships.find_one({"id": "DA"})
            assert doc["bank_account_no_enc"].startswith("fe2:")
            assert fc.reveal_record(doc["bank_account_no_enc"], "dealerships", doc, "bank_account_no") == ACCOUNT

    run(monkeypatch, scenario)
