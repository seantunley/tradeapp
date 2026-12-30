"""#1613: a dealer without a permission is sent to someone who can switch it on. Only TradeApp can (cover.admin_set_permissions),
so no refusal names an admin at the dealership."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def test_a_refusal_for_managers_names_who_can_help(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": False}})
        h = auth(tokens["b"])
        return [await api.post("/api/submissions/sub-b/covers/c1/decline", headers=h, json={"expected_version": "v"}),
                await api.patch("/api/submissions/sub-b/deal", headers=h, json={"done": True}),
                await api.post("/api/suppliers", headers=h, json={"name": "Panel Pro"})]

    for answer in run(monkeypatch, scenario):
        assert answer.status_code == 403
        assert "Ask a manager at your dealership, or contact TradeApp support" in answer.json()["detail"]
        assert "admin" not in answer.json()["detail"].lower()
