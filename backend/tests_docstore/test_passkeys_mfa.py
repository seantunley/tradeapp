"""Passkeys and authenticator-app codes: registration and passwordless sign-in with a software authenticator (an
EC P-256 key signing real WebAuthn messages), single-use challenges, origin / RP checks, TOTP set-up and sign-in,
recovery codes, the admin/manager policy, the last-factor rule and an admin's audited reset."""
import base64
import hashlib
import json
import os
import struct
import time
import types

import cbor2
import jwt as pyjwt
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.twofactor.totp import TOTP
from test_api_core import URL, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

GOOD = "Correct-Horse-1"
ORIGIN = "http://localhost:8081"  # the development default for WEBAUTHN_ORIGINS
NOW = (int(time.time()) // 30) * 30 + 15  # the middle of a 30-second step, so codes are deterministic


def b64u(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def unb64u(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


class Authenticator:
    """A passkey on a pretend device: makes the attestation at registration and signs assertions at sign-in."""

    def __init__(self, rp_id="localhost", origin=ORIGIN):
        self.key, self.cred_id, self.count = ec.generate_private_key(ec.SECP256R1()), os.urandom(32), 0
        self.rp_id, self.origin = rp_id, origin

    def _client_data(self, kind, challenge):
        return json.dumps({"type": kind, "challenge": challenge, "origin": self.origin, "crossOrigin": False}).encode()

    def register(self, options):
        n = self.key.public_key().public_numbers()
        cose = cbor2.dumps({1: 2, 3: -7, -1: 1, -2: n.x.to_bytes(32, "big"), -3: n.y.to_bytes(32, "big")})
        auth_data = (hashlib.sha256(self.rp_id.encode()).digest() + bytes([0x45]) + struct.pack(">I", 0)
                     + bytes(16) + struct.pack(">H", len(self.cred_id)) + self.cred_id + cose)
        att = cbor2.dumps({"fmt": "none", "attStmt": {}, "authData": auth_data})
        return {"id": b64u(self.cred_id), "rawId": b64u(self.cred_id), "type": "public-key",
                "response": {"clientDataJSON": b64u(self._client_data("webauthn.create", options["challenge"])),
                             "attestationObject": b64u(att), "transports": ["internal"]}}

    def sign_in(self, options, user_id, count=None):
        self.count = self.count + 1 if count is None else count
        auth_data = hashlib.sha256(self.rp_id.encode()).digest() + bytes([0x05]) + struct.pack(">I", self.count)
        client = self._client_data("webauthn.get", options["challenge"])
        sig = self.key.sign(auth_data + hashlib.sha256(client).digest(), ec.ECDSA(hashes.SHA256()))
        return {"id": b64u(self.cred_id), "rawId": b64u(self.cred_id), "type": "public-key",
                "response": {"clientDataJSON": b64u(client), "authenticatorData": b64u(auth_data),
                             "signature": b64u(sig), "userHandle": b64u(user_id.encode())}}


def code(secret: str, step_offset=0) -> str:
    key = base64.b32decode(secret + "=" * (-len(secret) % 8))
    return TOTP(key, 6, hashes.SHA1(), 30).generate(NOW + 30 * step_offset).decode()


def login(api, email, password=GOOD, ip="203.0.113.9"):
    return api.post("/api/auth/login", json={"email": email, "password": password}, headers={"X-Forwarded-For": ip})


def _setup(monkeypatch, db):
    import governance
    from core import mfa
    monkeypatch.setattr(governance, "_db", db)
    monkeypatch.setattr(mfa, "time", types.SimpleNamespace(time=lambda: NOW))


def test_passkey_registration_and_sign_in(monkeypatch):
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        h, device = auth(tokens["a"]), Authenticator()
        opts = (await api.post("/api/auth/passkeys/register/options", headers=h)).json()
        reg = await api.post("/api/auth/passkeys/register/verify", headers=h, json={
            "challenge_id": opts["challenge_id"], "credential": device.register(opts["options"]), "name": "Laptop"})
        reused_reg = await api.post("/api/auth/passkeys/register/verify", headers=h, json={
            "challenge_id": opts["challenge_id"], "credential": device.register(opts["options"])})
        listed = (await api.get("/api/auth/passkeys", headers=h)).json()["passkeys"]

        async def sign_in(dev, count=None, challenge=None):
            o = challenge or (await api.post("/api/auth/passkey/options")).json()
            return await api.post("/api/auth/passkey/verify", json={
                "challenge_id": o["challenge_id"], "credential": dev.sign_in(o["options"], "ua", count)}), o

        ok, used = await sign_in(device)
        me = await api.get("/api/auth/me", headers=auth(ok.json()["token"]))
        replay, _ = await sign_in(device, challenge=used)  # the same challenge a second time
        wrong_origin = Authenticator(origin="https://evil.example")
        wrong_origin.key, wrong_origin.cred_id = device.key, device.cred_id
        bad_origin, _ = await sign_in(wrong_origin, count=50)
        wrong_rp = Authenticator(rp_id="evil.example")
        wrong_rp.key, wrong_rp.cred_id = device.key, device.cred_id
        bad_rp, _ = await sign_in(wrong_rp, count=51)
        cloned, _ = await sign_in(device, count=1)  # the counter went backwards: a copied key
        unknown, _ = await sign_in(Authenticator())
        events = {e["event"] for e in await db.audit_events.find({"entity_id": "ua"}).to_list(200)}
        return opts, reg, reused_reg, listed, ok, me, replay, bad_origin, bad_rp, cloned, unknown, events

    opts, reg, reused_reg, listed, ok, me, replay, bad_origin, bad_rp, cloned, unknown, events = run(monkeypatch, scenario)
    sel = opts["options"]["authenticatorSelection"]
    assert sel["residentKey"] == "required" and sel["userVerification"] == "required"
    assert reg.status_code == 200 and reg.json()["passkey"]["name"] == "Laptop"
    assert reused_reg.status_code == 400
    assert [p["name"] for p in listed] == ["Laptop"] and "public_key" not in listed[0]
    assert ok.status_code == 200 and ok.json()["user"]["id"] == "ua" and me.json()["user"]["id"] == "ua"
    assert ok.json()["passkey_offer"] is False  # signed in with a passkey: never offered another (#1308)
    assert replay.status_code == 400
    assert bad_origin.status_code == 401 and bad_rp.status_code == 401
    assert cloned.status_code == 401 and unknown.status_code == 401
    assert {"auth.passkey_added", "auth.passkey_failed", "auth.login"} <= events


def test_admin_enrols_then_signs_in_with_code_and_recovery_code(monkeypatch):
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        first = (await login(api, "admin@example.com")).json()
        start = (await api.post("/api/auth/mfa/enrol/start", json={"ticket": first["ticket"]})).json()
        as_session = await api.get("/api/auth/me", headers=auth(first["ticket"]))
        wrong = await api.post("/api/auth/mfa/enrol/confirm", json={"ticket": first["ticket"], "code": "000000"})
        done = await api.post("/api/auth/mfa/enrol/confirm", json={"ticket": first["ticket"], "code": code(start["secret"])})
        reuse_ticket = await api.post("/api/auth/mfa/enrol/start", json={"ticket": first["ticket"]})
        stored = await db.user_mfa.find_one({"user_id": "adm"}, {"_id": 0})

        second = (await login(api, "admin@example.com")).json()
        t = second["ticket"]
        replayed = await api.post("/api/auth/mfa/verify", json={"ticket": t, "code": code(start["secret"])})
        signed_in = await api.post("/api/auth/mfa/verify", json={"ticket": t, "code": code(start["secret"], 1)})
        ticket_again = await api.post("/api/auth/mfa/verify", json={"ticket": t, "code": code(start["secret"], 1)})

        rc = done.json()["recovery_codes"][0]
        with_recovery = await api.post("/api/auth/mfa/verify", json={
            "ticket": (await login(api, "admin@example.com")).json()["ticket"], "code": rc.upper()})
        recovery_again = await api.post("/api/auth/mfa/verify", json={
            "ticket": (await login(api, "admin@example.com")).json()["ticket"], "code": rc})
        status = (await api.get("/api/auth/mfa", headers=auth(signed_in.json()["token"]))).json()
        events = [e["event"] for e in await db.audit_events.find({"entity_id": "adm"}).to_list(500)]
        return (first, start, as_session, wrong, done, reuse_ticket, stored, second, replayed, signed_in, ticket_again,
                with_recovery, recovery_again, status, events)

    (first, start, as_session, wrong, done, reuse_ticket, stored, second, replayed, signed_in, ticket_again,
     with_recovery, recovery_again, status, events) = run(monkeypatch, scenario)
    assert first["mfa_required"] and first["method"] == "enrol" and "token" not in first  # password alone: no session
    assert start["otpauth_uri"].startswith("otpauth://totp/TradeApp:admin%40example.com?")
    assert f"secret={start['secret']}" in start["otpauth_uri"] and "issuer=TradeApp" in start["otpauth_uri"]
    assert as_session.status_code == 401  # a ticket is not a session
    assert wrong.status_code == 400
    assert done.status_code == 200 and done.json()["token"] and len(done.json()["recovery_codes"]) == 10
    assert reuse_ticket.status_code == 401
    assert start["secret"] not in json.dumps(stored) and len(stored["recovery_code_hashes"]) == 10  # encrypted, hashed
    assert second["method"] == "totp" and "token" not in second
    assert replayed.status_code == 401  # the code used at set-up can't be used again
    assert signed_in.status_code == 200 and signed_in.json()["user"]["role"] == "admin"
    assert signed_in.json()["passkey_offer"] is True  # password and code: may be offered a passkey (#1308)
    assert ticket_again.status_code == 401
    assert with_recovery.status_code == 200 and recovery_again.status_code == 401  # single use
    assert status == {"required": True, "totp": True, "recovery_codes_left": 9, "passkeys": 0, "recent": True}
    for e in ("auth.totp_enrolled", "auth.mfa_code_failed", "auth.recovery_code_used", "auth.login"):
        assert e in events


def test_wrong_codes_lock_the_code_step(monkeypatch):
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        from core import mfa
        await mfa.start_totp({"id": "adm", "email": "admin@example.com"}, "test")
        rec = await db.user_mfa.find_one({"user_id": "adm"})
        secret = base64.b32encode(mfa._open(rec["pending_totp_secret"])).decode().rstrip("=")
        await mfa.confirm_totp({"id": "adm", "email": "admin@example.com"}, code(secret, -1), "test", {"sv": 0})
        t = (await login(api, "admin@example.com")).json()["ticket"]
        wrong = [(await api.post("/api/auth/mfa/verify", json={"ticket": t, "code": "123456"})).status_code for _ in range(5)]
        right = await api.post("/api/auth/mfa/verify", json={"ticket": t, "code": code(secret)})
        return wrong, right

    wrong, right = run(monkeypatch, scenario)
    assert wrong == [401] * 5 and right.status_code == 429


def test_policy_dealers_managers_and_reset_tokens(monkeypatch):
    from core.config import JWT_SECRET

    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        dealer = await login(api, "a@example.com")
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        manager = (await login(api, "b@example.com")).json()
        reset_jwt = pyjwt.encode({"sub": "adm", "type": "pwreset", "jti": "x", "exp": int(time.time()) + 600},
                                 JWT_SECRET, algorithm="HS256")
        reset_as_session = await api.get("/api/auth/me", headers=auth(reset_jwt))
        return dealer, manager, reset_as_session

    dealer, manager, reset_as_session = run(monkeypatch, scenario)
    assert dealer.status_code == 200 and dealer.json()["token"]  # dealers: plain password sign-in, unchanged
    assert manager["mfa_required"] and "token" not in manager
    assert reset_as_session.status_code == 401  # a reset link can't be used as a session (it would skip MFA)


def test_last_factor_refused_and_admin_reset_audited(monkeypatch):
    async def scenario(api, tokens, db):
        _setup(monkeypatch, db)
        await db.users.insert_one({"id": "adm2", "email": "admin2@example.com", "role": "admin"})
        import server
        other_admin = auth(server.sign_token("adm2", "admin2@example.com", "admin", amr=("pwd", "otp")))
        out, tok = {}, dict(tokens)
        for who in ("admin", "a"):
            s = (await api.post("/api/auth/mfa/totp/setup", headers=auth(tok[who]))).json()
            done = await api.post("/api/auth/mfa/totp/confirm", headers=auth(tok[who]), json={"code": code(s["secret"])})
            out[f"{who}_old_session"] = await api.get("/api/auth/me", headers=auth(tok[who]))  # ended by the change
            tok[who] = done.json()["token"]  # this device carries on with a new one
            out[who] = await api.delete("/api/auth/mfa/totp", headers=auth(tok[who]))
        tok["a"] = out["a"].json()["token"]
        device = Authenticator()
        h = auth(tok["admin"])
        o = (await api.post("/api/auth/passkeys/register/options", headers=h)).json()
        pk = (await api.post("/api/auth/passkeys/register/verify", headers=h, json={
            "challenge_id": o["challenge_id"], "credential": device.register(o["options"])})).json()["passkey"]
        out["totp_with_passkey"] = await api.delete("/api/auth/mfa/totp", headers=h)
        h = auth(out["totp_with_passkey"].json()["token"])
        out["last_passkey"] = await api.delete(f"/api/auth/passkeys/{pk['id']}", headers=h)
        out["password_with_passkey_only"] = await login(api, "admin@example.com")
        out["self_reset"] = await api.delete("/api/admin/users/adm/mfa", headers=h)
        out["dealer_reset"] = await api.delete("/api/admin/users/adm/mfa", headers=auth(tok["a"]))
        out["reset"] = await api.delete("/api/admin/users/adm/mfa", headers=other_admin)
        out["after_reset"] = await login(api, "admin@example.com")
        out["dealer_by_admin"] = await api.delete("/api/admin/users/ua/mfa", headers=other_admin)
        out["audit"] = await db.audit_events.find_one({"event": "auth.mfa_reset"})
        return out

    out = run(monkeypatch, scenario)
    assert out["admin"].status_code == 409  # an admin's only factor
    assert out["admin_old_session"].status_code == 401 and out["a_old_session"].status_code == 401
    assert out["a"].status_code == 200  # a dealer may remove theirs
    assert out["totp_with_passkey"].status_code == 200  # the passkey remains
    assert out["last_passkey"].status_code == 409
    assert out["password_with_passkey_only"].status_code == 403
    assert out["self_reset"].status_code == 403 and out["dealer_reset"].status_code == 403
    assert out["reset"].status_code == 409  # another admin's takes two security operators (test_security_console.py)
    assert out["after_reset"].status_code == 403  # so the passkey is still there
    assert out["dealer_by_admin"].status_code == 200
    assert out["audit"]["actor_id"] == "adm2" and out["audit"]["entity_id"] == "ua"
