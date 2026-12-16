"""#833: dealers record no buy-in, so there is no profit anywhere: no profit PDF, no profit in the stats, in a deal
response or on a car. A buy-in already on a record is kept (never migrated or deleted); a stored profit PDF row stays
where it is and nothing serves it."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

SOLD = {"done": True, "sold": True, "buyer": {"kind": "stock"}, "purchase_price_zar": 100000, "recon_cost_zar": 5000,
        "sale_price_zar": 150000, "updated_at": "2026-12-01T00:00:00+00:00"}


def test_no_profit_in_pdfs_stats_or_deal_responses(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"status": "priced", "deal": SOLD}})
        await db.stored_documents.insert_one({"id": "old-profit", "submission_id": "sub-b", "kind": "profit",
                                              "audience": "owner", "version": 1, "size_bytes": 9})
        owner, admin = auth(tokens["b"]), auth(tokens["admin"])
        out = {
            "pdf owner": (await api.get("/api/submissions/sub-b/profit-analysis.pdf", headers=owner)).status_code,
            "pdf admin": (await api.get("/api/submissions/sub-b/profit-analysis.pdf", headers=admin)).status_code,
            "stats": (await api.get("/api/stats/deal-outcomes", headers=owner)).json(),
            "list": (await api.get("/api/stats/deal-outcomes/list", headers=owner)).json(),
            "by dealer": (await api.get("/api/admin/stats/deal-outcomes-by-dealer", headers=admin)).json(),
            "car": (await api.get("/api/submissions/sub-b", headers=owner)).text,
            "patched": (await api.patch("/api/submissions/sub-b/deal", headers=owner, json={"recon_cost_zar": 6000})),
        }
        out["kept"] = (await db.submissions.find_one({"id": "sub-b"}))["deal"]["purchase_price_zar"]
        out["stored row"] = await db.stored_documents.count_documents({"id": "old-profit"})
        return out

    out = run(monkeypatch, scenario)
    assert out["pdf owner"] == 404 and out["pdf admin"] == 404
    assert out["stats"]["sold"] == 1 and "gross_profit_zar" not in out["stats"]
    rows = out["list"]["deal_done"]
    assert rows and all("profit_zar" not in row for row in rows)
    assert out["by dealer"]["dealers"] and all("gross_profit_zar" not in d for d in out["by dealer"]["dealers"])
    assert "deal_profit" not in out["car"] and "profit" not in out["car"].lower()
    assert out["patched"].status_code == 200 and "profit" not in out["patched"].json()
    assert out["kept"] == 100000 and out["stored row"] == 1
