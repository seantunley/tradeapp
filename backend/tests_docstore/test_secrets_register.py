"""The secrets register (#1163).

The first tests need no database and are the proactive part: a pull request that adds a setting, a sealed cockpit
credential, a workflow secret or a Worker secret binding fails here until it is classified in
core/secrets_register.py. The last ones check the cockpit API: admin only, audited, and it never takes or returns a
secret value.
"""
import json
import os
import re

from core import secrets_register as register
from test_api_core import auth
from test_threat import with_governance
from test_api_core import pytestmark as needs_database

BACKEND = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
REPO = os.path.dirname(BACKEND)
HOW = " Add it to an entry in backend/core/secrets_register.py (or to NOT_SECRET if it carries no secret)."


def _read(*parts: str) -> str:
    with open(os.path.join(*parts), encoding="utf-8", errors="ignore") as f:
        return f.read()


def _backend_sources() -> dict:
    """Backend source by its path from backend/ (forward slashes), without tests and this catalogue's own examples."""
    out = {}
    for folder, _, files in os.walk(BACKEND):
        if os.path.relpath(folder, BACKEND).split(os.sep)[0] in (".venv", "tests_docstore", "__pycache__", ".data"):
            continue
        for name in files:
            path = os.path.relpath(os.path.join(folder, name), BACKEND).replace(os.sep, "/")
            if name.endswith(".py") and path != "core/secrets_register.py":
                out[path] = _read(folder, name)
    return out


def test_every_setting_is_classified_once():
    documented = set(re.findall(r"^([A-Z0-9_]+)=", _read(BACKEND, ".env.example"), re.M))
    in_entries = [name for e in register.ENTRIES for name in register.settings_of(e)]
    assert sorted({n for n in in_entries if in_entries.count(n) > 1}) == [], "a setting is in two entries"
    assert sorted(set(in_entries) & register.NOT_SECRET) == [], "a setting is both in an entry and in NOT_SECRET"
    classified = set(in_entries) | register.NOT_SECRET
    assert sorted(documented - classified) == [], "in .env.example but not in the secrets register." + HOW
    assert sorted(classified - documented) == [], "in the secrets register but no longer in .env.example: remove it"


def test_a_setting_named_like_a_secret_is_registered_as_one():
    secret = {name for e in register.ENTRIES for name in e["variables"]}
    named = {n for e in register.ENTRIES for n in register.settings_of(e)} | register.NOT_SECRET
    loose = sorted(n for n in named if register.SECRET_NAME.search(n) and n not in secret
                   and n not in register.LOOKS_SECRET_BUT_IS_NOT
                   and not re.search(r"_KEY_ID$|_ACCESS_KEY_ID$", n))  # a key's public id sits beside its secret
    assert loose == [], ("named like a secret but not registered as one: move it to an entry's `variables`, or give "
                         "the reason in LOOKS_SECRET_BUT_IS_NOT")
    ids = sorted(n for n in named if re.search(r"_KEY_ID$", n) and n not in secret
                 and not any(n in e["also"] for e in register.ENTRIES))
    assert ids == [], "a key id must sit in the entry of the secret it belongs to"


def test_entries_are_complete_and_hold_no_value():
    groups = {g for g, _ in register.GROUPS}
    ids = [e["id"] for e in register.ENTRIES]
    assert len(ids) == len(set(ids))
    for e in register.ENTRIES:
        assert re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", e["id"]), e["id"]
        assert e["group"] in groups and e["name"] and e["purpose"] and e["rotate"], e["id"]
        assert e["lives"] and set(e["lives"]) <= set(register.PLACES), e["id"]
        assert e["confirmed"] or e["unconfirmed"], f"{e['id']}: say what could not be confirmed"
        assert ("railway" in e["lives"] or "tests" in e["lives"]) == bool(e["variables"]) or e["id"] == "first-admin", e["id"]
        assert ("cockpit" in e["lives"]) == bool(e["sealed"]), e["id"]
        for text in (e["name"], e["purpose"], e["rotate"], e["unconfirmed"]):
            assert not register.looks_secret(text), f"{e['id']}: the catalogue's own text looks like a value"


def test_kit_settings_are_on_the_private_writer_only():
    entries = {e["id"]: e for e in register.ENTRIES if "kit_job" in e["lives"]}
    assert set(entries) == {"kit-deposit", "kit-key"}
    for entry in entries.values():
        assert "railway" not in entry["lives"] and not register.settings_of(entry)
    for name in ("KIT_ACCESS_ID", "KIT_ACCESS_SECRET", "KIT_BUCKET"):
        assert name in entries["kit-deposit"]["purpose"]
    assert "KIT_PUBLIC_DER" in entries["kit-key"]["purpose"]


def test_every_sealed_cockpit_credential_is_registered():
    from notifications import settings
    sealed = {s for e in register.ENTRIES for s in e["sealed"]}
    assert {f"notifications:{p}" for p in settings.SECRET} <= sealed, "a notification provider's key is not registered." + HOW
    # Any other credential the cockpit seals: a field named like one and ending _enc (as `api_key_enc`, `token_enc`),
    # compared by its full path, so a second provider with the same field name is not covered by the first.
    assert register.unregistered_sealed(_backend_sources()) == [], "a sealed credential is not registered." + HOW
    for field, (owner, files) in register.SEALED_BARE_FIELDS.items():
        assert owner in sealed and owner.endswith("." + field) and files, field


def test_a_new_provider_with_a_shared_field_name_is_caught():
    known = {"services/anthropic_client.py": 'doc["anthropic"].get("api_key_enc")',
             "core/key_rotation.py": 'CREDENTIALS = ("anthropic.api_key_enc", "chatgpt.token_enc")'}
    assert register.unregistered_sealed(known) == []
    # The same field name under another provider: by its full path, and by its bare name in a file of its own.
    assert register.unregistered_sealed({**known, "core/key_rotation.py": '("anthropic.api_key_enc", "example_provider.api_key_enc")'}) \
        == ["core/key_rotation.py: example_provider.api_key_enc"]
    assert register.unregistered_sealed({**known, "services/example_provider.py": 'save({"example_provider": {"api_key_enc": enc}})'}) \
        == ["services/example_provider.py: api_key_enc", "services/example_provider.py: example_provider.api_key_enc"]
    assert register.unregistered_sealed({"routes/admin_ai.py": '{"webhook_secret_enc": enc}'}) == ["routes/admin_ai.py: webhook_secret_enc"]
    # A new provider saved through the route that already saves another one: the field name and the file are both
    # known, so only the provider and the field together tell them apart (second review of PR 1165).
    save = 'await ai_settings.save({"%s": {"api_key_enc": enc, "last4": key[-4:]}})'
    assert register.unregistered_sealed({"routes/admin_ai.py": save % "anthropic"}) == []
    assert register.unregistered_sealed({"routes/admin_ai.py": save % "example_provider"}) \
        == ["routes/admin_ai.py: example_provider.api_key_enc"]
    spread = 'save({"example_provider": {**kept, "token_enc": seal(pair)}})'
    assert register.unregistered_sealed({"services/chatgpt_tokens.py": spread}) \
        == ["services/chatgpt_tokens.py: example_provider.token_enc"]


def test_every_workflow_secret_and_worker_binding_is_registered():
    workflows = os.path.join(REPO, ".github", "workflows")
    used = set()
    for name in os.listdir(workflows):
        used |= set(re.findall(r"secrets\.([A-Z0-9_]+)", _read(workflows, name)))
    used.discard("GITHUB_TOKEN")  # GitHub's own, issued per run
    assert sorted(used - {n for e in register.ENTRIES for n in e["github"]}) == [], "a workflow secret is not registered." + HOW
    worker = set(re.findall(r"\benv\.([A-Z][A-Z0-9_]+)", _read(REPO, "infrastructure", "cloudflare", "worker.mjs")))
    known = {n for e in register.ENTRIES for n in e["worker"]} | register.WORKER_NOT_SECRET
    assert sorted(worker - known) == [], "a Worker binding is not registered (or add it to WORKER_NOT_SECRET)." + HOW


def test_text_that_looks_like_a_value_is_recognised():
    for value in ("sk-ant-api03-abcd1234efgh", "postgres://app:pw@db.example.com/tradeapp", "password: Summer2026",
                  "the key is hunter2!", "gAAAAABlY3J5cHRvZ3JhcGh5X2Zlcm5ldF9rZXlfMTIzNDU2Nzg5MA==",
                  "a8f3k2m9x7q1w5e4r6t8", "ghp_abcdEFGH1234", "-----BEGIN PRIVATE KEY-----"):
        assert register.looks_secret(value), value
    for text in ("", "Sean", "Password manager > TradeAPP > Railway", "Password: in the password manager",
                 "See AUDIT_R2_SECRET_ACCESS_KEY and docs/architecture/hosting-configuration-2026-12-09.md",
                 "https://dashboard.example.com/servers/1234567/credentials", "The token is kept by Dave."):
        assert not register.looks_secret(text), text


@needs_database
def test_the_register_is_admin_only_audited_and_never_holds_a_value(monkeypatch):
    marker = "S3cretValue-do-not-show-9f2c7a1b"
    monkeypatch.setenv("POSTMARK_SERVER_TOKEN", marker)
    monkeypatch.delenv("RESEND_API_KEY", raising=False)

    async def scenario(api, tokens, db):
        path = "/api/admin/secrets-register"
        adm, dealer = auth(tokens["admin"]), auth(tokens["a"])
        out = {"dealer": [(await api.get(path, headers=dealer)).status_code,
                          (await api.put(f"{path}/entries/jwt-signing", headers=dealer, json={"revision": 0})).status_code,
                          (await api.post(f"{path}/custom", headers=dealer, json={"revision": 0, "name": "Bank"})).status_code],
               "anonymous": (await api.get(path)).status_code}
        await db.notification_settings.insert_one({"id": "notifications", "revision": 1, "providers": {"bulksms": {
            "source": "cockpit", "token_secret_enc": "sealed:" + marker, "installed_at": "2026-12-14T09:00:00+00:00"}}})
        first = await api.get(path, headers=adm)
        out["first"], out["cache"] = first.json(), first.headers["cache-control"]
        out["raw"] = first.text
        # A value is refused wherever it is typed, and an unknown field (a "value") is refused outright.
        out["refused"] = [(await api.put(f"{path}/entries/jwt-signing", headers=adm, json={"revision": 0, **body})).status_code
                          for body in ({"notes": "sk-ant-api03-abcd1234efgh"}, {"kept_in": "password: Summer2026"},
                                       {"owner": "postgres://app:pw@db.example.com/x"}, {"value": "anything"},
                                       {"last_changed": "2026-13-40"}, {"last_changed": "2999-01-01"})]
        out["refused"].append((await api.post(f"{path}/custom", headers=adm, json={
            "revision": 0, "name": "Bank", "where": "a8f3k2m9x7q1w5e4r6t8"})).status_code)
        out["unknown"] = (await api.put(f"{path}/entries/nope", headers=adm, json={"revision": 0, "owner": "Sean"})).status_code
        saved = await api.put(f"{path}/entries/jwt-signing", headers=adm, json={
            "revision": 0, "owner": "Sean", "last_changed": "2026-12-01", "kept_in": "Password manager > TradeAPP",
            "notes": "Rotate yearly."})
        out["saved"] = saved.json()
        out["stale"] = (await api.put(f"{path}/entries/jwt-signing", headers=adm, json={"revision": 0, "owner": "Dave"})).status_code
        out["same"] = (await api.put(f"{path}/entries/jwt-signing", headers=adm, json={
            "revision": 1, "owner": "Sean", "last_changed": "2026-12-01", "kept_in": "Password manager > TradeAPP",
            "notes": "Rotate yearly."})).status_code
        # A new account and its details are one save: a bad detail (31 February) leaves no account and no new revision.
        bank = {"name": "Business bank account", "purpose": "Receives client payments.", "where": "The bank's own site", "owner": "Sean"}
        out["half"] = (await api.post(f"{path}/custom", headers=adm, json={"revision": 1, **bank, "last_changed": "2026-02-31"})).status_code
        after_half = (await api.get(path, headers=adm)).json()
        out["after_half"] = (after_half["revision"], [e["id"] for e in after_half["entries"] if e["custom"]])
        added = (await api.post(f"{path}/custom", headers=adm, json={"revision": 1, **bank, "last_changed": "2026-02-28"})).json()
        cid = next(e["id"] for e in added["entries"] if e["custom"])
        out["added"] = next(e for e in added["entries"] if e["id"] == cid)
        out["duplicate"] = (await api.post(f"{path}/custom", headers=adm, json={"revision": 2, "name": "business bank account"})).status_code
        other = (await api.post(f"{path}/custom", headers=adm, json={"revision": 2, "name": "Accountant portal"})).json()
        oid = next(e["id"] for e in other["entries"] if e["custom"] and e["id"] != cid)
        # A rename can't take another added entry's name or a catalogue name (ignoring case), and changes nothing.
        out["rename"] = [(await api.put(f"{path}/custom/{oid}", headers=adm, json={"revision": 3, "name": name})).status_code
                         for name in (" business BANK account ", "session signing key")]
        out["after_rename"] = (await api.get(path, headers=adm)).json()["revision"]
        changed = (await api.put(f"{path}/custom/{cid}", headers=adm, json={
            "revision": 3, **bank, "where": "Online banking", "owner": "Dave", "last_changed": "2026-02-28"})).json()
        out["custom"] = next(e for e in changed["entries"] if e["id"] == cid)
        await api.delete(f"{path}/custom/{oid}?revision=4", headers=adm)
        removed = (await api.delete(f"{path}/custom/{cid}?revision=5", headers=adm)).json()
        out["after_remove"] = [e["id"] for e in removed["entries"] if e["custom"]]
        out["row"] = await db.operations_settings.find_one({"id": "secrets_register"}, {"_id": 0})
        out["audit"] = [a for a in await db.audit_events.find({}, {"_id": 0}).to_list(None)
                        if str(a.get("event")).startswith("secrets_register.")]
        return out

    out = with_governance(monkeypatch, scenario)  # the audit trail on the test database
    assert out["dealer"] == [403, 403, 403] and out["anonymous"] in (401, 403)
    assert "no-store" in out["cache"]
    assert marker not in out["raw"] and "sealed:" not in out["raw"]
    first = {e["id"]: e for e in out["first"]["entries"]}
    assert set(first) == {e["id"] for e in register.ENTRIES} and out["first"]["revision"] == 0
    assert all(e["owner"] == "" and e["last_changed"] is None for e in first.values()), "nothing is invented"
    assert first["postmark"]["set_here"] == {"POSTMARK_SERVER_TOKEN": True}
    assert first["resend"]["set_here"] == {"RESEND_API_KEY": False}
    assert first["bulksms"]["installed_in_cockpit"] is True and first["bulksms"]["installed_at"] == "2026-12-14T09:00:00+00:00"
    assert first["postmark"]["installed_in_cockpit"] is False and first["jwt-signing"]["installed_in_cockpit"] is None
    assert not {"value", "secret", "token"} & {k for e in first.values() for k in e}
    assert out["refused"] == [422] * 7 and out["unknown"] == 404
    saved = {e["id"]: e for e in out["saved"]["entries"]}["jwt-signing"]
    assert out["saved"]["revision"] == 1 and (saved["owner"], saved["last_changed"], saved["kept_in"], saved["notes"]) == (
        "Sean", "2026-12-01", "Password manager > TradeAPP", "Rotate yearly.")
    assert saved["updated_by"] == "admin@example.com"
    assert out["stale"] == 409 and out["same"] == 422 and out["duplicate"] == 422
    assert out["half"] == 422 and out["after_half"] == (1, []), "a refused save leaves no account behind"
    assert (out["added"]["owner"], out["added"]["last_changed"], out["added"]["where"]) == ("Sean", "2026-02-28", "The bank's own site")
    assert out["rename"] == [422, 422] and out["after_rename"] == 3
    assert (out["custom"]["where"], out["custom"]["owner"], out["custom"]["group"]) == ("Online banking", "Dave", "added")
    assert out["after_remove"] == []
    assert out["row"]["revision"] == 6 and not out["row"].get("custom") and list(out["row"]["details"]) == ["jwt-signing"]
    assert marker not in json.dumps(out["row"]) and marker not in json.dumps(out["audit"], default=str)
    events = sorted(a.get("event") for a in out["audit"])
    assert events == sorted(["secrets_register.details_changed"] + ["secrets_register.entry_added"] * 2
                            + ["secrets_register.entry_changed"] + ["secrets_register.entry_removed"] * 2)
