"""Security phase 1 (endpoint hardening): sign-in limits, password rules, hash upgrade, headers, CORS, and the
production start-up checks (API docs off, database TLS required)."""
import os
import subprocess
import sys

import bcrypt
from test_api_core import URL, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

GOOD = "Correct-Horse-1"


def login(api, email, password, ip="203.0.113.1"):
    return api.post("/api/auth/login", json={"email": email, "password": password}, headers={"X-Forwarded-For": ip})


def test_sign_in_locks_after_repeated_failures(monkeypatch):
    import governance

    async def scenario(api, tokens, db):
        monkeypatch.setattr(governance, "_db", db)  # audit events go to the test database
        wrong = [(await login(api, "a@example.com", f"guess-{i}")).status_code for i in range(5)]
        locked_with_right_password = (await login(api, "a@example.com", GOOD)).status_code
        other_account = (await login(api, "b@example.com", GOOD)).status_code
        unknown = [(await login(api, "nobody@example.com", "x", ip="203.0.113.2")).status_code for _ in range(6)]
        audited = await db.audit_events.count_documents({"event": "auth.locked"})
        await db.login_failures.delete_many({"email": "a@example.com"})  # the window passing
        after_window = (await login(api, "a@example.com", GOOD)).status_code
        return wrong, locked_with_right_password, other_account, unknown, audited, after_window

    wrong, locked, other, unknown, audited, after_window = run(monkeypatch, scenario)
    assert wrong == [401] * 5
    assert locked == 429            # even the right password is refused while locked, so guessing gets nowhere
    assert other == 200             # one account's lock doesn't affect another
    assert unknown == [401] * 5 + [429]  # unknown e-mails lock the same way: a lock reveals no account
    assert audited == 1 and after_window == 200


def test_sign_in_capped_per_address(monkeypatch):
    async def scenario(api, tokens, db):
        spread = [(await login(api, f"x{i}@example.com", "x", ip="198.51.100.7")).status_code for i in range(20)]
        same_ip = (await login(api, "a@example.com", GOOD, ip="198.51.100.7")).status_code
        elsewhere = (await login(api, "a@example.com", GOOD, ip="198.51.100.8")).status_code
        return spread, same_ip, elsewhere

    spread, same_ip, elsewhere = run(monkeypatch, scenario)
    assert spread == [401] * 20 and same_ip == 429 and elsewhere == 200


def test_old_hash_upgraded_at_sign_in(monkeypatch):
    async def scenario(api, tokens, db):
        old = bcrypt.hashpw(GOOD.encode(), bcrypt.gensalt(10)).decode()
        await db.users.update_one({"id": "ua"}, {"$set": {"password_hash": old}})
        status = (await login(api, "a@example.com", GOOD)).status_code
        return status, (await db.users.find_one({"id": "ua"}))["password_hash"]

    status, new_hash = run(monkeypatch, scenario)
    assert status == 200 and new_hash.split("$")[2] == "12"


def test_password_rules_where_passwords_are_set(monkeypatch):
    import core.auth
    import core.config

    async def scenario(api, tokens, db):
        url = "/api/admin/dealers/ua/password"
        short = await api.post(url, json={"new_password": "Short-pw-1"}, headers=auth(tokens["admin"]))
        too_long = await api.post(url, json={"new_password": "x" * 73}, headers=auth(tokens["admin"]))

        async def breached(pw):
            return pw == "Password12345"
        monkeypatch.setattr(core.auth, "_breached", breached)
        monkeypatch.setattr(core.config, "APP_ENV", "production")
        leaked = await api.post(url, json={"new_password": "Password12345"}, headers=auth(tokens["admin"]))
        ok = await api.post(url, json={"new_password": "Long-enough-pass-9"}, headers=auth(tokens["admin"]))
        signs_in = (await login(api, "a@example.com", "Long-enough-pass-9")).status_code
        generated = (await api.post(url, json={"new_password": None}, headers=auth(tokens["admin"]))).json()
        generated_signs_in = (await login(api, "a@example.com", generated.get("password", ""))).status_code
        not_admin = (await api.post(url, json={}, headers=auth(tokens["b"]))).status_code
        return short, too_long, leaked, ok, signs_in, generated, generated_signs_in, not_admin

    short, too_long, leaked, ok, signs_in, generated, generated_signs_in, not_admin = run(monkeypatch, scenario)
    assert short.status_code == 400 and "12 characters" in short.json()["detail"]
    assert too_long.status_code == 400
    assert leaked.status_code == 400 and "breach" in leaked.json()["detail"]
    assert ok.status_code == 200 and signs_in == 200
    assert len(generated["password"]) >= 16 and generated_signs_in == 200  # server-generated, shown once
    assert not_admin == 403


def test_security_headers_and_cors(monkeypatch):
    async def scenario(api, tokens, db):
        me = await api.get("/api/auth/me", headers=auth(tokens["a"]))
        origin = os.environ.get("CORS_ALLOWED_ORIGINS", "https://www.tradeapp.co.za").split(",")[0].strip()
        allowed = await api.options("/api/auth/me", headers={
            "Origin": origin, "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization,idempotency-key"})
        odd = await api.options("/api/auth/me", headers={
            "Origin": origin, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "x-anything"})
        return me, allowed, odd

    me, allowed, odd = run(monkeypatch, scenario)
    h = me.headers
    assert h["x-content-type-options"] == "nosniff" and h["x-frame-options"] == "DENY"
    assert h["content-security-policy"] == "default-src 'none'; frame-ancestors 'none'"
    assert h["referrer-policy"] == "no-referrer"
    assert allowed.status_code == 200 and odd.status_code == 400


def _production_import(database_url, **extra):
    env = {**os.environ, "APP_ENV": "production", "DATABASE_URL": database_url, "DB_NAME": "unused",
           "JWT_SECRET": "x" * 64, "ADMIN_PASSWORD": "a-long-admin-password", "PUBLIC_PDF_SECRET": "y" * 64,
           "WEBAUTHN_RP_ID": "tradeapp.co.za", "WEBAUTHN_ORIGINS": "https://www.tradeapp.co.za", **extra}
    for k in ("TURNSTILE_TEST_BYPASS_TOKEN", "KREDO_CARTRUST_SKIP_HMAC"):
        env.pop(k, None)
    code = "import server; print(server.app.docs_url, server.app.openapi_url)"
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    return subprocess.run([sys.executable, "-c", code], cwd=root, env=env, capture_output=True, text=True, timeout=120)


def test_production_requires_database_tls_and_hides_docs():
    plain = _production_import("postgresql://u:p@db.example:5432/x")
    assert plain.returncode != 0 and "sslmode=verify-full" in plain.stderr
    tls = _production_import("postgresql://u:p@db.example:5432/x?sslmode=verify-full")
    assert tls.returncode == 0, tls.stderr[-2000:]
    assert tls.stdout.strip().splitlines()[-1] == "None None"
    no_passkey_domain = _production_import("postgresql://u:p@db.example:5432/x?sslmode=verify-full", WEBAUTHN_RP_ID="")
    assert no_passkey_domain.returncode != 0 and "WEBAUTHN_RP_ID" in no_passkey_domain.stderr
    http_origin = _production_import("postgresql://u:p@db.example:5432/x?sslmode=verify-full",
                                     WEBAUTHN_ORIGINS="http://www.tradeapp.co.za")
    assert http_origin.returncode != 0 and "WEBAUTHN_ORIGINS" in http_origin.stderr
