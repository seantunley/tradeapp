"""Real session and document-store checks, using only disposable test data."""
import asyncio

from test_api_core import auth, pytestmark, run  # noqa: F401


def test_ava_account_isolation_and_concurrent_daily_start(monkeypatch):
    from routes import inspection

    monkeypatch.setattr(inspection, "_key", lambda: "test")

    async def scenario(api, tokens, db):
        monkeypatch.setattr(inspection.prefs, "db", db)
        path = "/api/inspection/preferences"
        first = auth(tokens["a"])
        second = auth(tokens["b"])
        settings = {"address": "nickname", "nickname": "Dave", "language": "isiZulu",
                    "detail": "detailed", "pace": "slower"}
        response = await api.patch(path, headers=first, json=settings)
        assert response.status_code == 200
        assert response.json() == {**settings, "mode": None}
        await api.patch(path, headers=first, json={"mode": "notes"})
        assert (await api.get(path, headers=first)).json() == {**settings, "mode": "notes"}
        assert (await api.get(path, headers=second)).json() == inspection.prefs.DEFAULTS
        cleared = await api.patch(path, headers=first, json={"address": "none"})
        assert cleared.json()["nickname"] == ""
        results = await asyncio.gather(*(inspection.prefs.greeting({"id": "ua"}) for _ in range(2)))
        assert results.count("Hi") == 1
        assert (await inspection.prefs.greeting({"id": "ub"})).startswith("Good ")

    run(monkeypatch, scenario)


def test_group_manager_can_change_own_preferences_from_all_but_cannot_start_voice(monkeypatch):
    from routes import inspection
    from test_dealer_groups import with_group

    monkeypatch.setattr(inspection, "_key", lambda: "test")

    async def scenario(api, tokens, db, group):
        monkeypatch.setattr(inspection.prefs, "db", db)
        path = "/api/inspection/preferences"
        headers = {**auth(tokens["a"]), "X-Dealership-Id": "all"}
        assert (await api.get(path, headers=headers)).status_code == 200
        saved = await api.patch(path, headers=headers, json={"mode": "notes"})
        assert saved.status_code == 200
        assert (await api.get(path, headers=headers)).json()["mode"] == "notes"
        assert (await api.get(path, headers=auth(tokens["b"]))).json()["mode"] is None
        for route in ("voice", "voice/ready", "conditions"):
            assert (await api.post("/api/inspection/" + route, headers=headers, json={})).status_code == 403

    with_group(monkeypatch, scenario)
