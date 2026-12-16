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
                          for p in ("endpoints", "flows", "database", "encryption", "edge", "snapshot?workflows=true&topology_minutes=5")]}
        out["endpoints"] = (await api.get("/api/operations/endpoints?key=GET%20/api/auth/me", headers=adm)).json()
        out["database"] = (await api.get("/api/operations/database", headers=adm)).json()
        summary = await api.get("/api/operations/database?summary=true", headers=adm)
        assert set(summary.json()) == {"connections", "waiting_locks", "cache_hit_ratio", "deadlocks",
                                       "size", "complete", "age_seconds"}
        assert "no-store" in summary.headers["cache-control"]
        assert (await api.get("/api/operations/database?summary=true", headers=auth(tokens["a"]))).status_code == 403
        out["encryption"] = (await api.get("/api/operations/encryption", headers=adm)).json()
        out["flows"] = (await api.get("/api/operations/flows", headers=adm)).json()
        out["topology"] = (await api.get("/api/operations/topology", headers=adm)).json()
        monkeypatch.delenv("OPS_CF_ANALYTICS_TOKEN", raising=False)
        edge = await api.get("/api/operations/edge", headers=adm)
        assert edge.json() == {"status": "not_configured"} and "no-store" in edge.headers["cache-control"]
        path = "/api/operations/snapshot"
        assert (await api.get(path + "?topology_minutes=16", headers=adm)).status_code == 422
        out["extra"] = (await api.get(path + "?workflows=true&topology_minutes=5", headers=adm)).json()
        assert (await api.get(path + "?wall=true", headers=auth(tokens["a"]))).status_code == 403
        wall = await api.get(path + "?wall=true&workflows=true", headers=adm)
        assert "no-store" in wall.headers["cache-control"]
        out["wall"] = wall.json()
        assert "workflows" not in (await api.get(path + "?wall=true", headers=adm)).json()
        out["series"] = (await api.get("/api/operations/endpoints?series_only=true&key=GET%20/api/auth/me", headers=adm)).json()
        return out

    out = run(monkeypatch, scenario)
    assert out["dealer"] == [403] * 6
    snap = out["extra"]
    assert snap["topology"]["instance"] == snap["instance"]["id"] == out["series"]["instance"]
    assert len(snap["topology"]["traffic"]["series"]["api"]) == 5
    graph = out["wall"]["topology"]
    assert graph["instance"] == out["wall"]["instance"]["id"]
    assert graph["minutes"] == graph["traffic"]["minutes"] == 5
    assert len(graph["traffic"]["series"]["api"]) == 15
    assert all(len(points) == 5 for points in graph["traffic"]["series"]["providers"].values())
    assert out["wall"]["workflows"]["minutes"] == 15
    assert "endpoints" not in out["wall"] and "flows" not in out["wall"]
    assert "endpoints" in snap and "flows" in snap
    assert not out["wall"]["controls"]["can_acknowledge"]
    assert not snap["controls"]["can_acknowledge"]
    assert {r["key"] for r in snap["workflows"]["rows"]} == {"sign_in", "photos", "get_cover", "give_cover", "trust_report"}
    assert out["series"]["rows"] == [] and sum(p["requests"] or 0 for p in out["series"]["series"]) == 3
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


def test_one_slow_minute_is_a_note_two_in_a_row_are_degraded_on_every_view(monkeypatch):
    """The API card, the overview and the NOC agree: one slow minute (a single slow request among a few) leaves the
    API healthy with a note and no live problem; two slow minutes in a row read degraded everywhere."""
    async def scenario(api, tokens, db):
        from routes import operations

        async def healthy():
            return {"status": "healthy", "latency_ms": 5, "size_bytes": None}

        monkeypatch.setattr(operations, "database_probe", healthy)
        adm = auth(tokens["admin"])
        slow, fast = {"requests": 12, "errors": 0, "p95_ms": 1055.4}, {"requests": 12, "errors": 0, "p95_ms": 90}
        out = {}
        for name, previous in (("alone", fast), ("repeated", slow)):
            # the minute being reported is slow; the one before it is `previous`
            monkeypatch.setattr(operations, "request_metrics", lambda now=None, p=previous, **kw: p if now else slow)
            snap = (await api.get("/api/operations/snapshot", headers=adm)).json()
            topo = (await api.get("/api/operations/topology", headers=adm)).json()
            card = next(n for n in topo["nodes"] if n["id"] == "api")
            out[name] = (next(s for s in snap["services"] if s["id"] == "api"),
                         [i["service"] for i in snap["incidents"]], card)
            out[name + " collector"] = [i["service"] for i in (await operations.collect())["incidents"]]
        return out

    out = run(monkeypatch, scenario)
    service, live, card = out["alone"]
    assert service["status"] == "healthy" and "one slow minute" in service["note"]
    assert "api" not in live and card["status"] == "healthy" and "one slow minute" in card["source"]
    assert "api" in out["alone collector"]  # the collector still counts it towards opening an incident
    service, live, card = out["repeated"]
    assert service["status"] == "degraded" and "note" not in service
    assert "api" in live and card["status"] == "degraded"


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
    assert set(got) == {"operation", "id"} and got["operation"] == "SELECT"  # no text of the statement at all
    assert fingerprint(sql)["id"] == got["id"]                            # the same statement matches across readings
    assert fingerprint(sql.replace("dealer@example.com", "other@example.com"))["id"] == got["id"]  # values don't split it
    quoted = fingerprint('SELECT "secret value" FROM t /* a /* nested */ secret */')
    assert set(quoted) == {"operation", "id"} and "secret" not in str(quoted)
    assert fingerprint("VACUUM FULL")["operation"] == "VACUUM" and fingerprint("frobnicate 1")["operation"] == "OTHER"


def _strong_token(user_id="adm", email="admin@example.com", minutes_ago=1, amr=("pwd", "otp"), pwv=None, sv=0):
    """A session signed in with an authenticator code `minutes_ago` (the claims #80 adds at sign-in), bound to the
    session generation `sv` (#83) and the password version `pwv` (#74); None leaves the claim out."""
    import time
    import jwt
    from core.config import JWT_SECRET
    now = time.time()
    claims = {"sub": user_id, "email": email, "role": "admin", "exp": now + 3600, "iat": now,
              "amr": list(amr), "auth_time": now - minutes_ago * 60, "sv": sv, "pwv": pwv}
    return jwt.encode({k: v for k, v in claims.items() if v is not None}, JWT_SECRET, algorithm="HS256")


def test_thresholds_need_a_strong_operator_and_are_revisioned_ranged_audited_and_alerting(monkeypatch):
    async def scenario(api, tokens, db):
        import asyncio
        import contextvars

        import docstore
        import governance
        from routes import operations, operations_thresholds
        monkeypatch.setattr(governance, "_db", db)
        url = "/api/operations/thresholds"
        plain = auth(_strong_token(minutes_ago=60))  # every admin has a second factor (#80): not a recent one
        password_hash = (await db.users.find_one({"id": "adm"}))["password_hash"]
        from core import ops_operator
        pwv = ops_operator.password_version(password_hash)
        strong = auth(_strong_token(pwv=pwv))
        out = {"dealer": (await api.get(url, headers=auth(tokens["a"]))).status_code,
               "needs, not operator": (await api.get(url, headers=strong)).json()["change_needs"]}
        await db.users.update_one({"id": "adm"}, {"$set": {"security_operator": True}})
        out["needs, password only"] = (await api.get(url, headers=plain)).json()["change_needs"]
        got = (await api.get(url, headers=strong)).json()
        out["can_change"], out["defaults"], rev = got["can_change"], got["thresholds"]["api_p95_ms"], got["revision"]
        out["alerts"] = sorted(k for k, t in got["thresholds"].items() if t["alerts"])
        ok = {"revision": rev, "values": {"api_p95_ms": {"warn": 400, "crit": 700}}, "reason": "Tighter launch target"}
        patch = lambda body, h=strong: api.patch(url, json=body, headers=h)  # noqa: E731
        out["password only"] = (await patch(ok, plain)).status_code
        out["mfa too old"] = (await patch(ok, auth(_strong_token(minutes_ago=11, pwv=pwv)))).status_code
        out["no session generation"] = (await patch(ok, auth(_strong_token(pwv=pwv, sv=None)))).status_code
        out["no password version"] = (await patch(ok, auth(_strong_token()))).status_code
        out["blank reason"] = (await patch({**ok, "reason": "     "})).status_code
        out["unknown"] = (await patch({**ok, "values": {"nope": {"warn": 1, "crit": 2}}})).status_code
        out["backwards"] = (await patch({**ok, "values": {"api_p95_ms": {"warn": 900, "crit": 700}}})).status_code
        out["out of range"] = (await patch({**ok, "values": {"api_error_rate": {"warn": 0.5, "crit": 7}}})).status_code
        out["infinite"] = (await api.patch(url, content='{"revision":0,"values":{"api_p95_ms":{"warn":1,"crit":Infinity}},'
                                           '"reason":"bad number"}', headers={**strong, "Content-Type": "application/json"})).status_code
        out["saved"] = (await patch(ok)).status_code
        out["stale"] = (await patch({**ok, "values": {"db_latency_ms": {"warn": 100, "crit": 300}}})).status_code
        after = (await api.get(url, headers=strong)).json()
        out["after"] = after
        later = {**ok, "revision": after["revision"], "values": {"db_latency_ms": {"warn": 100, "crit": 300}}}

        # The audit entry can't be written: the change is not applied either.
        async def broken(*a, **k):
            raise RuntimeError("audit down")
        record = governance.record
        monkeypatch.setattr(governance, "record", broken)
        try:
            await patch(later)
        except Exception:  # raised through the test transport (possibly inside an exception group)
            pass
        monkeypatch.setattr(governance, "record", record)

        # Revoked, or lapsed, after the request was authorised but before it writes: under the lock the actor is
        # re-read and the session's strong sign-in and expiry are checked again.
        import time as real_time
        import types
        real_lock = docstore.lock
        for name, change, shift in [("operator removed", {"$set": {"security_operator": False}}, 0),
                                    ("demoted", {"$set": {"role": "dealer"}}, 0),
                                    ("locked", {"$set": {"security_locked_at": "2026-12-01T00:00:00+00:00"}}, 0),
                                    ("signed out", {"$set": {"sessions_valid_from": 9_999_999_999}}, 0),
                                    ("password changed", {"$set": {"password_hash": "another"}}, 0),
                                    ("strong sign-in lapsed while waiting", None, 10 * 60),
                                    ("token expired while waiting", None, 2 * 3600)]:
            fired = []

            async def lock(key, change=change, shift=shift, fired=fired):
                await real_lock(key)
                if not fired:
                    fired.append(1)
                    if change:
                        await asyncio.create_task(db.users.update_one({"id": "adm"}, change), context=contextvars.Context())
                    if shift:  # the clock moves on while the change waited for the lock
                        monkeypatch.setattr(ops_operator, "time",
                                            types.SimpleNamespace(time=lambda: real_time.time() + shift,
                                                                  monotonic=real_time.monotonic))
            monkeypatch.setattr(docstore, "lock", lock)
            out[name] = (await patch(later)).status_code
            monkeypatch.setattr(docstore, "lock", real_lock)
            monkeypatch.setattr(ops_operator, "time", real_time)
            await db.users.update_one({"id": "adm"}, {"$set": {"role": "admin", "security_operator": True,
                                                                 "sessions_valid_from": 0, "password_hash": password_hash},
                                                        "$unset": {"security_locked_at": ""}})
        out["unchanged"] = (await db.operations_settings.find_one({"id": "thresholds"}))["values"].get("db_latency_ms")
        out["audit"] = [e["details"] for e in await db.audit_events.find({"event": "operations.thresholds"}).to_list(10)]

        # The collector raises incidents at the levels in force, and says where they came from.
        operations_thresholds._effective = None
        th, source = await operations_thresholds.effective()
        monkeypatch.setattr(operations, "request_metrics", lambda now=None, **kw: {"requests": 10, "errors": 0, "p95_ms": 750})
        monkeypatch.setattr(operations, "database_probe", lambda: _healthy())
        snap = await operations.collect()
        out["alert"] = [i["service"] for i in snap["incidents"]]
        out["th"], out["source"] = th["api_p95_ms"]["crit"], snap["limits_source"]
        return out

    async def _healthy():
        return {"status": "healthy", "latency_ms": 5, "size_bytes": None}

    out = run(monkeypatch, scenario)
    assert out["dealer"] == 403
    assert out["needs, not operator"] == "operator" and out["needs, password only"] == "mfa" and out["can_change"] is True
    assert out["alerts"] == ["api_error_rate", "api_p95_ms", "cert_days", "db_connections_pct", "db_latency_ms", "disk_pct",
                             "provider_error_rate"]   # the rest colour the console only
    assert out["password only"] == 403 and out["mfa too old"] == 403           # strong, recent sign-in only
    assert out["defaults"]["warn"] == 500 and out["defaults"]["crit"] == 800
    assert out["blank reason"] == 422 and out["unknown"] == 400 and out["backwards"] == 400
    assert out["out of range"] == 400 and out["infinite"] == 422
    assert out["saved"] == 200 and out["stale"] == 409          # second change was made against revision 0
    assert out["after"]["revision"] == 1 and out["after"]["thresholds"]["api_p95_ms"]["warn"] == 400
    assert out["after"]["thresholds"]["db_latency_ms"]["warn"] == 200      # untouched measures keep their defaults
    assert (out["operator removed"], out["demoted"], out["locked"], out["signed out"]) == (403, 403, 403, 401)
    assert out["password changed"] == 401 and out["token expired while waiting"] == 401
    assert out["strong sign-in lapsed while waiting"] == 403
    assert out["no session generation"] == 401 and out["no password version"] == 401  # legacy claims refused
    assert out["unchanged"] is None                             # neither the failed audit nor a revoked actor wrote
    assert out["audit"] == [{"revision": 1, "before": {"api_p95_ms": None},
                             "after": {"api_p95_ms": {"warn": 400.0, "crit": 700.0}}}]
    assert out["th"] == 700 and "api" in out["alert"]
    assert out["source"]["source"] == "stored" and out["source"]["revision"] == 1


def test_workflow_overrides_are_diagnostic_inherited_and_audited(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        from core import ops_operator, ops_telemetry, ops_workflows
        from routes import operations_thresholds

        monkeypatch.setattr(governance, "_db", db)
        monkeypatch.setattr(operations_thresholds, "_effective", None)
        url = "/api/operations/thresholds"
        history = url + "/history"
        assert (await api.get(history, headers=auth(tokens["a"]))).status_code == 403
        assert (await api.get(history, headers=auth(tokens["admin"]))).status_code == 403
        await db.users.update_one({"id": "adm"}, {"$set": {"security_operator": True}})
        password = (await db.users.find_one({"id": "adm"}))["password_hash"]
        admin = auth(_strong_token(pwv=ops_operator.password_version(password)))
        key = "workflow_get_cover_p95_ms"
        rate = "workflow_photos_error_rate"
        custom = {"warn": 100, "crit": 200}
        reason = "Test submission timing"

        async def save(rev, values):
            res = await api.patch(url, headers=admin, json={"revision": rev, "values": values, "reason": reason})
            assert res.status_code == 200
            return res.json()["thresholds"]

        levels = await save(0, {key: custom, rate: {"warn": .1, "crit": .2}})
        assert key not in (await api.get(url, headers=admin)).json()["thresholds"]
        assert (await api.get(url + "?workflows=true", headers=admin)).json()["thresholds"] == levels
        assert levels[key]["overridden"] and not levels[key]["alerts"]
        assert "workflow_home_p95_ms" not in levels
        endpoints = ops_telemetry.Meter(track_workflows=True)
        monkeypatch.setattr(ops_telemetry, "endpoints", endpoints)
        endpoints.trends.since = 0
        for i in range(20):
            endpoints.add("POST /api/submissions", 200, 300, now=5999)
            endpoints.add("POST /api/photo-uploads", 500 if i == 0 else 200, 300, now=5999)
        def read(console):
            return {r["key"]: r for r in ops_workflows.workflows(levels, now=6000, console=console)["rows"]}
        assert read(True)["get_cover"]["status"] == "failed"
        assert read(True)["photos"]["status"] == "healthy"
        assert read(False)["get_cover"]["status"] == "healthy"
        assert "limits" not in read(False)["get_cover"]
        levels = await save(1, {key: None, "api_p95_ms": {"warn": 400, "crit": 600}})
        assert not levels[key]["overridden"] and levels[key]["warn"] == 400
        assert read(True)["get_cover"]["status"] == "healthy"
        log = await api.get(history, headers=admin)
        assert "no-store" in log.headers["Cache-Control"]
        change, original = log.json()["changes"]
        assert change["before"][key] == custom and change["after"][key] is None
        assert original["revision"] == 1 and original["reason"] == reason
        assert original["actor"] == "admin@example.com"

    run(monkeypatch, scenario)
