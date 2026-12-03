"""My submissions says when it was cut at its row limit, so Home never shows a cut count as exact (review #237)."""
from test_api_core import URL, auth, run  # noqa: F401  (URL: the skip marker below)
import pytest

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def test_my_submissions_says_when_cut(monkeypatch):
    import routes.submissions as submissions
    monkeypatch.setattr(submissions, "MY_CAP", 1)

    async def scenario(api, tokens, db):
        car = {"dealership_id": "DA", "dealer_id": "ua", "status": "pending", "make_name": "VW", "model_name": "Polo"}
        await db.submissions.insert_one({**car, "id": "a1", "created_at": "2026-12-01T00:00:00+00:00"})
        one = (await api.get("/api/submissions/my", headers=auth(tokens["a"]))).json()
        await db.submissions.insert_one({**car, "id": "a2", "created_at": "2026-12-02T00:00:00+00:00"})
        two = (await api.get("/api/submissions/my", headers=auth(tokens["a"]))).json()
        return one, two

    one, two = run(monkeypatch, scenario)
    assert one["truncated"] is False and [s["id"] for s in one["submissions"]] == ["a1"]
    assert two["truncated"] is True and two["limit"] == 1 and [s["id"] for s in two["submissions"]] == ["a2"]
