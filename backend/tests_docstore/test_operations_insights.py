"""Operations console detail (#96): admin only, and the figures match what actually happened."""
from test_api_core import URL, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def test_insights_are_admin_only_and_accurate(monkeypatch):
    async def scenario(api, tokens, db):
        from core import ops_telemetry
        ops_telemetry.endpoints.minutes.clear()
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
    assert sum(p["requests"] for p in out["endpoints"]["series"]) == 3          # drill-down series for that route
    db = out["database"]
    assert db["connections"]["max"] > 0 and db["size"]["bytes"] > 0 and isinstance(db["tables"], list)
    assert {c["id"] for c in out["encryption"]["checks"]} >= {"database_in_transit", "mfa_key", "jwt_secret"}
    assert out["flows"]["inbound"]["requests"] >= 4
    nodes = {n["id"]: n for n in out["topology"]["nodes"]}
    assert nodes["replication"]["status"] == "planned" and "replica" in nodes["replication"]["needs"]  # HA: shown, not hidden
    assert nodes["database"]["status"] in ("healthy", "degraded") and {"from": "api", "to": "database"} in out["topology"]["edges"]


def test_snapshot_counts_requests_under_their_module(monkeypatch):
    async def scenario(api, tokens, db):
        await api.get("/api/auth/me", headers=auth(tokens["a"]))
        return (await api.get("/api/operations/snapshot", headers=auth(tokens["admin"]))).json()["modules"]

    assert run(monkeypatch, scenario).get("auth", {}).get("requests", 0) >= 1   # was always filed under "other"


def test_thresholds_are_shared_validated_and_audited(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        monkeypatch.setattr(governance, "_db", db)
        adm, url = auth(tokens["admin"]), "/api/operations/thresholds"
        ok = {"values": {"api_p95_ms": {"warn": 400, "crit": 700}}, "reason": "Tighter launch target"}
        return {
            "dealer": (await api.get(url, headers=auth(tokens["a"]))).status_code,
            "dealer put": (await api.put(url, json=ok, headers=auth(tokens["a"]))).status_code,
            "defaults": (await api.get(url, headers=adm)).json()["thresholds"]["api_p95_ms"],
            "no reason": (await api.put(url, json={**ok, "reason": ""}, headers=adm)).status_code,
            "unknown": (await api.put(url, json={**ok, "values": {"nope": {"warn": 1, "crit": 2}}}, headers=adm)).status_code,
            "backwards": (await api.put(url, json={**ok, "values": {"api_p95_ms": {"warn": 900, "crit": 700}}}, headers=adm)).status_code,
            "lower is worse": (await api.put(url, json={**ok, "values": {"cert_days": {"warn": 30, "crit": 10}}}, headers=adm)).status_code,
            "saved": (await api.put(url, json=ok, headers=adm)).status_code,
            "after": (await api.get(url, headers=adm)).json(),
            "audit": await db.audit_events.count_documents({"event": "operations.thresholds"}),
        }

    out = run(monkeypatch, scenario)
    assert out["dealer"] == 403 and out["dealer put"] == 403
    assert out["defaults"]["warn"] == 500 and out["defaults"]["crit"] == 800
    assert out["no reason"] == 422 and out["unknown"] == 400 and out["backwards"] == 400
    assert out["lower is worse"] == 200 and out["saved"] == 200
    assert out["after"]["thresholds"]["api_p95_ms"]["warn"] == 400 and out["after"]["updated_by"] == "admin@example.com"
    assert out["after"]["thresholds"]["db_latency_ms"]["warn"] == 200      # untouched measures keep their defaults
    assert out["audit"] >= 1
