"""Dealer rating shadow trial (#584): scored from the last 365 days only (#575), one fact per cover and per car,
shown to admins only, and never in anything a dealer or a covering agent can read."""
import ast
import pathlib
import uuid
from datetime import datetime, timedelta, timezone

from test_api_core import URL, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

ROOT = pathlib.Path(__file__).resolve().parent.parent


def ago(days):
    return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()


async def move(db, event, days, dealership_id, cover, at=None, id=None, **prices):
    await db.audit_events.insert_one({"id": id or uuid.uuid4().hex, "at": at or ago(days), "op": "event", "event": event,
                                      "dealership_id": dealership_id, "entity_id": cover, "details": prices})


async def car(db, sub_id, days, dealership_id="DB", **fields):
    await db.submissions.insert_one({"id": sub_id, "reference": sub_id, "dealership_id": dealership_id, "dealer_id": "ub",
                                     "status": "pending", "created_at": ago(days), **fields})


async def seed(db):
    await db.dealerships.insert_many([{"id": "DC", "name": "C Cars"}, {"id": "DD", "name": "D Cars"}])
    # DA: five covers. c1 reduced; c2 raised then brought back to its first price (net not reduced); c3 renewed
    # five times (still one cover).
    for i in range(1, 6):
        await move(db, "cover.placed", 10, "DA", f"c{i}", price_now=100000)
    await move(db, "cover.reduced", 9, "DA", "c1", price_was=100000, price_now=90000)
    await move(db, "cover.raised", 9, "DA", "c2", price_was=100000, price_now=110000)
    await move(db, "cover.reduced", 8, "DA", "c2", price_was=110000, price_now=100000)
    for _ in range(5):
        await move(db, "cover.renewed", 8, "DA", "c3", price_was=100000, price_now=100000)
    # DC: a cover placed 364 days ago counts, one placed 366 days ago doesn't
    await move(db, "cover.placed", 364, "DC", "c9", price_now=100000)
    await move(db, "cover.placed", 366, "DC", "c8", price_now=100000)
    # DD: placed and reduced at the same instant: read in a fixed order (time, then id), so it ends reduced
    same = ago(3)
    await move(db, "cover.reduced", 0, "DD", "c7", at=same, id="2", price_was=100000, price_now=80000)
    await move(db, "cover.placed", 0, "DD", "c7", at=same, id="1", price_now=100000)
    # DB's cars, as they are now
    await car(db, "s1", 30, deal={"done": True})
    await car(db, "s2", 30, deal={"done": None})  # an outcome reopened: none now
    await car(db, "s3", 5, deal={"done": False})  # still in its 14 days: not due yet
    await car(db, "s7", 16, deal={"done": False}, feed_days=21)  # still in the 21 its dealer chose (#1063)
    await car(db, "s8", 8, deal={"done": None}, feed_days=7)  # its 7 are over: due, none recorded
    await car(db, "s4", 30, retracted=True)  # withdrawn for a re-submit: the new car is the one due
    await car(db, "s0", 400, deal={"done": True})  # before the window


def test_admin_sees_scores_from_the_365_day_window_only(monkeypatch):
    async def scenario(api, tokens, db):
        await seed(db)
        r = await api.get("/api/admin/dealer-rating", headers=auth(tokens["admin"]))
        return r.status_code, r.json()

    code, body = run(monkeypatch, scenario)
    assert code == 200
    assert body["window_days"] == 365 and body["truncated"] is False
    assert [c["key"] for c in body["components"]] == ["covers_held", "outcomes_recorded"]
    # the trail's first cover move in the window is the 364-day one: that is how far back covers are observed
    assert body["since"] < body["covers_observed_from"] < ago(363)
    by = {d["dealership_id"]: d for d in body["dealerships"]}
    assert set(by) == {"DA", "DB", "DC", "DD"}
    assert by["DC"]["counts"] == {"covers": 1, "covers_reduced": 0, "cars_due": 0, "outcomes_recorded": 0}
    assert (by["DC"]["shadow_score"], by["DC"]["tier"], by["DC"]["name"]) == (100, "new", "C Cars")
    assert by["DA"]["counts"] == {"covers": 5, "covers_reduced": 1, "cars_due": 0, "outcomes_recorded": 0}
    assert (by["DA"]["shadow_score"], by["DA"]["tier"], by["DA"]["weakest"]) == (80, "B", "covers_held")
    assert by["DD"]["counts"]["covers_reduced"] == 1
    # due: s1, s2 and s8 (s3 and s7 still in the feed, s4 withdrawn, s0 before the window, sub-b a day old); recorded: s1
    assert by["DB"]["counts"] == {"covers": 0, "covers_reduced": 0, "cars_due": 3, "outcomes_recorded": 1}
    assert (by["DB"]["shadow_score"], by["DB"]["tier"], by["DB"]["weakest"]) == (33, "new", "outcomes_recorded")


def test_a_car_deleted_restored_and_deleted_again_counts_only_while_listed(monkeypatch):
    import routes.admin_rating as rating
    monkeypatch.setattr(rating, "CACHE_S", 0)

    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        await car(db, "s5", 30, deal={"done": True})

        async def due():
            body = (await api.get("/api/admin/dealer-rating", headers=admin)).json()
            return next((d["counts"]["cars_due"] for d in body["dealerships"] if d["dealership_id"] == "DB"), 0)

        seen = [await due()]
        gone = await api.delete("/api/admin/submissions/s5", headers=admin)
        seen.append(await due())
        back = await api.post(f"/api/admin/trash/{gone.json()['trash_id']}/restore", headers=admin)
        seen.append(await due())
        assert (await api.delete("/api/admin/submissions/s5", headers=admin)).status_code == 200
        seen.append(await due())
        return gone.status_code, back.status_code, seen

    assert run(monkeypatch, scenario) == (200, 200, [1, 0, 1, 0])


def test_one_read_serves_views_for_a_minute(monkeypatch):
    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        first = (await api.get("/api/admin/dealer-rating", headers=admin)).json()
        await car(db, "s6", 30)
        again = (await api.get("/api/admin/dealer-rating", headers=admin)).json()
        return first, again

    first, again = run(monkeypatch, scenario)
    assert again == first and first["dealerships"] == []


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


def test_a_car_that_closed_by_itself_has_no_recorded_outcome(monkeypatch):
    """Review L33 (#1499). A car nobody recorded an outcome for closes by itself after its time, and the trial gave the
    dealership credit for it."""
    async def scenario(api, tokens, db):
        await car(db, "own", 40, status="priced", deal={"done": True})
        await car(db, "changed later", 40, status="priced", deal={"done": False, "auto_expired": False})
        await car(db, "left", 40, status="priced")
        await api.get("/api/admin/stats/deal-outcomes-by-dealer", headers=auth(tokens["admin"]))  # sets the close off
        assert (await db.submissions.find_one({"id": "left"}))["deal"]["auto_expired"] is True
        rows = (await api.get("/api/admin/dealer-rating", headers=auth(tokens["admin"]))).json()["dealerships"]
        return next(d["counts"] for d in rows if d["dealership_id"] == "DB")

    assert run(monkeypatch, scenario) == {"covers": 0, "covers_reduced": 0, "cars_due": 3, "outcomes_recorded": 2}
