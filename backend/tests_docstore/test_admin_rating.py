"""Dealer rating shadow trial (#584): scored from the named events of the last 365 days only (#575), shown to admins
only, and never in anything a dealer or a covering agent can read."""
import ast
import pathlib
import uuid
from datetime import datetime, timedelta, timezone

from test_api_core import URL, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

ROOT = pathlib.Path(__file__).resolve().parent.parent


def ago(days):
    return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()


async def plant(db, event, days, dealership_id, entity_id, **details):
    await db.audit_events.insert_one({"id": uuid.uuid4().hex, "at": ago(days), "op": "event", "event": event,
                                      "dealership_id": dealership_id, "entity_id": entity_id, "details": details})


async def seed(db):
    await db.dealerships.insert_one({"id": "DC", "name": "C Cars"})
    # DA covers: six moves in the window, one a reduction
    for i in range(1, 6):
        await plant(db, "cover.placed", 10, "DA", f"c{i}")
    await plant(db, "cover.reduced", 9, "DA", "c1")
    # DC: one cover 364 days ago counts; a reduction 366 days ago is outside the window
    await plant(db, "cover.placed", 364, "DC", "c9")
    await plant(db, "cover.reduced", 366, "DC", "c9")
    # DB owns cars
    for car in ("s1", "s2", "s4", "s5"):
        await plant(db, "submission.created", 30, "DB", car)
    await plant(db, "submission.created", 5, "DB", "s3")  # still in its 14 days: not due yet
    await plant(db, "submission.deleted", 28, None, "s4")  # moved to the trash: not due
    await plant(db, "submission.resubmitted", 20, "DB", "s6", replaces="s5")  # s6 carries s5's outcome
    await plant(db, "submission.deal_recorded", 25, "DB", "s1", done=True)
    await plant(db, "submission.deal_recorded", 25, "DB", "s2", done=False)
    await plant(db, "submission.deal_recorded", 24, "DB", "s2", done=None)  # reopened: no outcome now
    await plant(db, "submission.deal_recorded", 15, "DB", "s6", done=True)
    await plant(db, "submission.created", 400, "DB", "s0")  # before the window: neither due
    await plant(db, "submission.deal_recorded", 10, "DB", "s0", done=True)  # nor credited


def test_admin_sees_scores_from_the_365_day_window_only(monkeypatch):
    async def scenario(api, tokens, db):
        await seed(db)
        r = await api.get("/api/admin/dealer-rating", headers=auth(tokens["admin"]))
        return r.status_code, r.json()

    code, body = run(monkeypatch, scenario)
    assert code == 200
    assert body["window_days"] == 365 and [c["key"] for c in body["components"]] == ["covers_held", "outcomes_recorded"]
    by = {d["dealership_id"]: d for d in body["dealerships"]}
    assert set(by) == {"DA", "DB", "DC"}
    # the 364-day cover counts, the 366-day reduction doesn't: held 1.0 (it would be 0.5 with it)
    assert by["DC"]["counts"] == {"cover_moves": 1, "reductions": 0, "cars_due": 0, "outcomes_recorded": 0}
    assert by["DC"]["components"] == {"covers_held": 1.0, "outcomes_recorded": None}
    assert (by["DC"]["shadow_score"], by["DC"]["tier"], by["DC"]["name"]) == (100, "new", "C Cars")
    assert by["DA"]["components"]["covers_held"] == 0.833
    assert (by["DA"]["shadow_score"], by["DA"]["tier"], by["DA"]["weakest"]) == (83, "B", "covers_held")
    # due: s1, s2, s6 (s3 too new, s4 trashed, s5 re-submitted, s0 before the window); recorded: s1, s6
    assert by["DB"]["counts"] == {"cover_moves": 0, "reductions": 0, "cars_due": 3, "outcomes_recorded": 2}
    assert (by["DB"]["shadow_score"], by["DB"]["tier"], by["DB"]["weakest"]) == (67, "new", "outcomes_recorded")


def test_dealers_and_covering_agents_are_refused(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        return [(await api.get("/api/admin/dealer-rating", headers=auth(tokens[k]))).status_code for k in ("a", "b")]

    assert run(monkeypatch, scenario) == [403, 403]


def test_the_score_never_reaches_a_dealer(monkeypatch):
    # Only the server mounts the admin route: no dealer-facing module can read the scores.
    importers = []
    for path in ROOT.rglob("*.py"):
        if ".venv" in path.parts or path.name == "test_admin_rating.py":
            continue
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            names = [node.module or ""] if isinstance(node, ast.ImportFrom) else \
                [a.name for a in node.names] if isinstance(node, ast.Import) else []
            if any(n.endswith("admin_rating") for n in names):
                importers.append(path.name)
    assert importers == ["server.py"]

    async def scenario(api, tokens, db):
        import server
        from fastapi.routing import APIRoute
        await seed(db)
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        seen = []
        for r in server.app.routes:
            if isinstance(r, APIRoute) and "GET" in r.methods and r.path.startswith("/api/") \
                    and not r.path.startswith("/api/admin") and "{" not in r.path:
                for who in ("a", "b"):
                    text = (await api.get(r.path, headers=auth(tokens[who]))).text
                    if "shadow_score" in text or "covers_held" in text or "outcomes_recorded" in text:
                        seen.append((who, r.path))
        return seen

    assert run(monkeypatch, scenario) == []
