"""Operations console detail (#96): admin only, and the figures match what actually happened."""
from test_api_core import URL, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def test_insights_are_admin_only_and_accurate(monkeypatch):
    async def scenario(api, tokens, db):
        from core import ops_telemetry
        ops_telemetry.endpoints.minutes.clear()
        ops_telemetry.endpoints.since = 0  # as if the server had been up for a while
        adm = auth(tokens["admin"])
        for _ in range(3):
            await api.get("/api/auth/me", headers=auth(tokens["a"]))
        await api.get("/api/submissions/sub-b", headers=auth(tokens["a"]))  # 403: another dealership's car
        out = {"dealer": [(await api.get(f"/api/operations/{p}", headers=auth(tokens["a"]))).status_code
                          for p in ("endpoints", "flows", "database", "encryption")]}
        out["endpoints"] = (await api.get("/api/operations/endpoints?key=GET%20/api/auth/me", headers=adm)).json()
        out["database"] = (await api.get("/api/operations/database", headers=adm)).json()
        out["encryption"] = (await api.get("/api/operations/encryption", headers=adm)).json()
        out["flows"] = (await api.get("/api/operations/flows", headers=adm)).json()
        out["topology"] = (await api.get("/api/operations/topology", headers=adm)).json()
        return out

    out = run(monkeypatch, scenario)
    assert out["dealer"] == [403, 403, 403, 403]
    rows = {r["key"]: r for r in out["endpoints"]["rows"]}
    me = rows["GET /api/auth/me"]
    assert me["requests"] == 3 and me["server_errors"] == 0 and me["p95_ms"] is not None
    assert rows["GET /api/submissions/{sub_id}"]["client_errors"] == 1
    assert sum(p["requests"] or 0 for p in out["endpoints"]["series"]) == 3  # drill-down series (None: before start)
    db = out["database"]
    assert db["connections"]["max"] > 0 and db["size"]["bytes"] > 0 and isinstance(db["tables"], list)
    assert {c["id"] for c in out["encryption"]["checks"]} >= {"database_in_transit", "mfa_key", "jwt_secret"}
    assert out["flows"]["inbound"]["requests"] >= 4
    nodes = {n["id"]: n for n in out["topology"]["nodes"]}
    assert nodes["replication"]["status"] == "planned" and "replica" in nodes["replication"]["needs"]  # HA: shown, not hidden
    assert nodes["database"]["status"] in ("healthy", "degraded") and {"from": "api", "to": "database"} in out["topology"]["edges"]


def test_requests_are_counted_under_their_module(monkeypatch):
    async def scenario(api, tokens, db):
        from core import ops_telemetry
        await api.get("/api/auth/me", headers=auth(tokens["a"]))
        return {r["key"]: r["requests"] for r in ops_telemetry.modules.summary(1)}

    assert run(monkeypatch, scenario).get("auth", 0) >= 1   # was always filed under "other"


def test_running_statements_are_fingerprints_without_values():
    from routes.operations_insights import fingerprint
    sql = ("SELECT * FROM users WHERE email = 'dealer@example.com' AND password_hash = E'se\\'cret' "
           "AND id IN (1, 2, 3) AND body = $tag$card 4111 1111$tag$ -- token abc123\n/* key=xyz */ LIMIT 10")
    got = fingerprint(sql)
    for secret in ("dealer@example.com", "cret", "4111", "abc123", "xyz", "10", "1, 2"):
        assert secret not in got["statement"], (secret, got)
    assert got["statement"].startswith("SELECT * FROM users WHERE email = ? AND password_hash = E? AND id IN (?)")
    cut = fingerprint("UPDATE users SET mfa_secret = 'JBSWY3DPEHPK3PXP")  # cut off mid-string by Postgres
    assert "JBSW" not in cut["statement"] and fingerprint(sql)["id"] == got["id"]


def test_thresholds_operator_revision_ranges_audit_and_alerts(monkeypatch):
    monkeypatch.setenv("OPS_OPERATORS", "admin@example.com")

    async def scenario(api, tokens, db):
        import governance
        from routes import operations, operations_thresholds
        monkeypatch.setattr(governance, "_db", db)
        adm, url = auth(tokens["admin"]), "/api/operations/thresholds"
        out = {"dealer": (await api.get(url, headers=auth(tokens["a"]))).status_code}
        got = (await api.get(url, headers=adm)).json()
        out["defaults"], out["can_change"], rev = got["thresholds"]["api_p95_ms"], got["can_change"], got["revision"]
        ok = {"revision": rev, "values": {"api_p95_ms": {"warn": 400, "crit": 700}}, "reason": "Tighter launch target"}
        patch = lambda body: api.patch(url, json=body, headers=adm)  # noqa: E731
        out["blank reason"] = (await patch({**ok, "reason": "     "})).status_code
        out["unknown"] = (await patch({**ok, "values": {"nope": {"warn": 1, "crit": 2}}})).status_code
        out["backwards"] = (await patch({**ok, "values": {"api_p95_ms": {"warn": 900, "crit": 700}}})).status_code
        out["out of range"] = (await patch({**ok, "values": {"api_error_rate": {"warn": 0.5, "crit": 7}}})).status_code
        out["infinite"] = (await api.patch(url, content='{"revision":0,"values":{"api_p95_ms":{"warn":1,"crit":Infinity}},'
                                           '"reason":"bad number"}', headers={**adm, "Content-Type": "application/json"})).status_code
        out["saved"] = (await patch(ok)).status_code
        out["stale"] = (await patch({**ok, "values": {"db_latency_ms": {"warn": 100, "crit": 300}}})).status_code
        after = (await api.get(url, headers=adm)).json()
        out["after"] = after

        # The audit entry can't be written: the change is not applied either.
        async def broken(*a, **k):
            raise RuntimeError("audit down")
        record = governance.record
        monkeypatch.setattr(governance, "record", broken)
        try:
            await patch({**ok, "revision": after["revision"], "values": {"db_latency_ms": {"warn": 100, "crit": 300}}})
        except Exception:  # raised through the test transport (possibly inside an exception group)
            pass
        monkeypatch.setattr(governance, "record", record)
        monkeypatch.setenv("OPS_OPERATORS", "")
        out["not operator"] = (await patch({**ok, "revision": after["revision"]})).status_code
        out["unchanged"] = (await db.operations_settings.find_one({"id": "thresholds"}))["values"].get("db_latency_ms")
        out["audit"] = [e["details"] for e in await db.audit_events.find({"event": "operations.thresholds"}).to_list(10)]

        # The collector raises incidents at the levels in force: 700 ms is now critical for the API.
        operations_thresholds._effective = None
        th = await operations_thresholds.effective()
        monkeypatch.setattr(operations, "request_metrics", lambda: {"requests": 10, "errors": 0, "p95_ms": 750})
        monkeypatch.setattr(operations, "database_probe", lambda: _healthy())
        out["alert"] = [i["service"] for i in (await operations.collect())["incidents"]]
        out["th"] = th["api_p95_ms"]["crit"]
        return out

    async def _healthy():
        return {"status": "healthy", "latency_ms": 5, "size_bytes": None}

    out = run(monkeypatch, scenario)
    assert out["dealer"] == 403 and out["can_change"] is True
    assert out["defaults"]["warn"] == 500 and out["defaults"]["crit"] == 800
    assert out["blank reason"] == 422 and out["unknown"] == 400 and out["backwards"] == 400
    assert out["out of range"] == 400 and out["infinite"] == 422
    assert out["saved"] == 200 and out["stale"] == 409          # second change was made against revision 0
    assert out["after"]["revision"] == 1 and out["after"]["thresholds"]["api_p95_ms"]["warn"] == 400
    assert out["after"]["thresholds"]["db_latency_ms"]["warn"] == 200      # untouched measures keep their defaults
    assert out["not operator"] == 403 and out["unchanged"] is None
    assert out["audit"] == [{"revision": 1, "before": {"api_p95_ms": None},
                             "after": {"api_p95_ms": {"warn": 400.0, "crit": 700.0}}}]
    assert out["th"] == 700 and "api" in out["alert"]
