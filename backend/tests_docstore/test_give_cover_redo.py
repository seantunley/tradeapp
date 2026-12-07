"""#460: a car whose owner declined this dealer's cover is back in Waiting, first, with the declined cover attached,
while it takes covers; a new price moves it to Given and adds no cover. #461: Given lists only covers that still
stand (open); declined, accepted, closed and expired ones are left out."""
from datetime import datetime, timezone

from test_api_core import RECENT, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def test_a_declined_cover_comes_back_to_waiting_and_given_lists_standing_covers(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        car = {"dealership_id": "DB", "dealer_id": "ub", "status": "pending", "make_name": "VW", "model_name": "Polo"}
        await db.submissions.insert_many([
            {**car, "id": "s-new", "reference": "TA-20", "created_at": datetime.now(timezone.utc).isoformat()},
            *[{**car, "id": f"s-{k}", "reference": f"TA-{k}", "created_at": RECENT}
              for k in ("accepted", "closed", "expired", "open")]])
        await db.cover_offers.insert_many([
            {"id": f"c-{k}", "submission_id": f"s-{k}", "agent_user_id": "ua", "price_zar": 1000, "status": k,
             "created_at": RECENT, "updated_at": RECENT} for k in ("accepted", "closed", "expired")]
            + [{"id": "c-open", "submission_id": "s-open", "agent_user_id": "ua", "price_zar": 1000,
                "created_at": RECENT, "updated_at": RECENT}])  # a cover from before statuses: open
        waiting = lambda: api.get("/api/cover/submissions", headers=a)  # noqa: E731
        given = lambda: api.get("/api/cover/mine", headers=a)  # noqa: E731
        ids = lambda resp: [s["id"] for s in resp.json()["submissions"]]  # noqa: E731

        placed = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 100000})).json()["cover"]
        r = {"placed": (ids(await waiting()), ids(await given()))}
        await api.post(f"/api/submissions/sub-b/covers/{placed['id']}/decline", headers=b,
                       json={"expected_version": placed["updated_at"]})
        w = (await waiting()).json()["submissions"]
        r["declined"] = ([s["id"] for s in w], w[0]["my_cover"]["status"], w[0]["my_cover"]["price_zar"], ids(await given()))
        again = await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 110000})
        r["priced again"] = (again.status_code, ids(await waiting()), ids(await given()),
                             await db.cover_offers.count_documents({"submission_id": "sub-b"}))
        return r

    r = run(monkeypatch, scenario)
    assert r["placed"] == (["s-new"], ["sub-b", "s-open"])                       # Waiting holds only uncovered cars
    assert r["declined"] == (["sub-b", "s-new"], "declined", 100000, ["s-open"])  # back in Waiting, first
    assert r["priced again"] == (200, ["s-new"], ["sub-b", "s-open"], 1)          # to Given, still one cover
