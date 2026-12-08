"""#556: the car lists read only the fields their screens show, never photos, stored reports or supplier payloads; My
submissions doesn't read archived cars (and lists exactly the cars it listed before); History reads from `since` on."""
from datetime import datetime, timedelta, timezone

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

HEAVY = {"photos", "license_disk_photo", "reports", "outvin_spec", "market_values", "market_analysis",
         "vehicle_insights", "tyre_estimate", "tu_values_raw", "price_history", "license_disk_data", "thumbnail"}
# What the list screens read of a row (Submissions, Home, Get cover, History, the admin cockpit and history).
SHOWN = {"id", "reference", "year", "make_name", "model_name", "derivative_name", "mileage", "vin", "colour", "status",
         "deal", "created_at", "price", "priced_at", "tu_values_trade", "mm_code", "front_photo", "bucket",
         "cover_count", "highest_cover_zar", "top_cover_zar", "open_cover_count", "feed_until", "submitted_by_name",
         "company_name", "unseen", "dealer_offer_zar", "license_number"}


def _ago(days: float) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()


def test_list_rows_carry_what_the_screens_show_and_nothing_heavy(monkeypatch):
    async def scenario(api, tokens, db):
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "photos": {"front": "data:image/jpeg;base64," + "A" * 5000}, "license_disk_photo": "x",
            "reports": {"kredo_cartrust": {"status": "completed", "pdf_b64": "C" * 99}}, "outvin_spec": {"a": 1},
            "market_values": {"status": "ok"}, "market_analysis": {"a": 1}, "vehicle_insights": {"a": 1},
            "tyre_estimate": {"a": 1}, "tu_values_raw": {"a": 1}, "price_history": [{"a": 1}], "license_disk_data": "%x%",
            "thumbnail": "data:image/jpeg;base64,QQ==", "mileage": 61000, "colour": "White", "price": 150000,
            "status": "priced", "priced_at": _ago(1), "tu_values_trade": 150000, "mm_code": "04012345",
            "derivative_name": "1.0 TSI", "submitted_by_name": "Ann", "company_name": "B Motors", "unseen": False,
            "dealer_offer_zar": 140000, "mechanical_condition": 8, "license_number": "CA123456", "deal": {"done": None},
            "reconditioning_items": [{"amount_zar": 4000}]}})
        b, admin = auth(tokens["b"]), auth(tokens["admin"])
        return {
            "my": (await api.get("/api/submissions/my", headers=b)).json()["submissions"],
            "history": (await api.get("/api/history", headers=b)).json()["submissions"],
            "admin history": (await api.get("/api/history", headers=admin)).json()["submissions"],
            "admin": (await api.get("/api/admin/submissions", headers=admin)).json()["submissions"],
        }

    out = run(monkeypatch, scenario)
    for name, rows in out.items():
        row = next(r for r in rows if r["id"] == "sub-b")
        assert SHOWN <= set(row), (name, SHOWN - set(row))
        assert not HEAVY & set(row), (name, HEAVY & set(row))
        assert row["front_photo"] == "data:image/jpeg;base64,QQ==" and row["bucket"] == "priced"
    assert out["my"][0]["recon_total_zar"] == 4000  # worked out from the items when no total is stored
    assert out["my"][0]["condition_mechanical"] == 8
    assert {"dealer_email", "dealer_name"} <= set(out["admin history"][0])



def _spy_list_reads(monkeypatch) -> list:
    """The filters of the full (list-field) reads of submissions: those carrying `thumbnail`."""
    import docstore
    seen, orig = [], docstore.Collection.find

    def spy(self, filter=None, projection=None, *a, **k):
        if self.name == "submissions" and isinstance(projection, dict) and projection.get("thumbnail"):
            seen.append(filter)
        return orig(self, filter, projection, *a, **k)

    monkeypatch.setattr(docstore.Collection, "find", spy)
    return seen


THIS_YEAR = datetime.now(timezone.utc).year


def test_my_submissions_reads_in_full_only_the_cars_it_shows(monkeypatch):
    """Exactly the cars compute_bucket shows, whatever form a date is in, and only those are read in full: an archived
    car's dates are read, nothing else (#556, review of #574)."""
    full = _spy_list_reads(monkeypatch)

    async def scenario(api, tokens, db):
        car = {"dealership_id": "DA", "dealer_id": "ua", "make_name": "VW", "model_name": "Polo"}
        rows = [
            ("recent priced", {"status": "priced", "created_at": _ago(2)}),
            ("old pending", {"status": "pending", "created_at": _ago(90)}),  # incoming never archives
            ("old no status", {"created_at": _ago(90)}),
            ("old empty status", {"status": "", "created_at": _ago(90)}),
            ("old odd status", {"status": "on hold", "created_at": _ago(90)}),
            ("old priced", {"status": "priced", "created_at": _ago(90)}),
            ("old declined", {"status": "declined", "created_at": _ago(90)}),
            ("priced 30.5 days", {"status": "priced", "created_at": _ago(30.5)}),
            ("priced 29 days", {"status": "priced", "created_at": _ago(29)}),
            ("priced, no dates", {"status": "priced"}),
            ("priced, submitted long ago", {"status": "priced", "submitted_at": _ago(90)}),
            ("priced, recent submitted only", {"status": "priced", "submitted_at": _ago(2)}),
            ("retracted", {"status": "priced", "created_at": _ago(2), "retracted": True}),
            # Legacy dates: empty falls back to submitted_at; a number, a date in another form or an ISO-looking string
            # that isn't a date can't be read, so compute_bucket never archives it; Z or no time archives as usual.
            ("empty date, old submitted", {"status": "priced", "created_at": "", "submitted_at": _ago(90)}),
            ("empty date, recent submitted", {"status": "declined", "created_at": "", "submitted_at": _ago(2)}),
            ("number date", {"status": "priced", "created_at": 1733650000}),
            ("day first", {"status": "priced", "created_at": "20/08/2025"}),
            ("slashes", {"status": "declined", "created_at": "2025/08/20"}),
            ("words", {"status": "priced", "created_at": "Aug 2025"}),
            ("ISO-looking, bad", {"status": "priced", "created_at": "2025-01-bad"}),
            ("this year, bad month", {"status": "declined", "created_at": f"{THIS_YEAR}-13-45T00:00:00+00:00"}),
            ("old Z", {"status": "priced", "created_at": _ago(90).replace("+00:00", "Z")}),
            ("old date only", {"status": "declined", "created_at": _ago(90)[:10]}),
        ]
        await db.submissions.insert_many([{**car, "id": name, **extra} for name, extra in rows])
        got = (await api.get("/api/submissions/my", headers=auth(tokens["a"]))).json()["submissions"]
        return {s["id"] for s in got}

    shown = {"recent priced", "old pending", "old no status", "old empty status", "old odd status", "priced 29 days",
             "priced, no dates", "priced, recent submitted only", "empty date, recent submitted", "number date",
             "day first", "slashes", "words", "ISO-looking, bad", "this year, bad month"}
    assert run(monkeypatch, scenario) == shown
    assert len(full) == 1 and set(full[0]["id"]["$in"]) == shown  # archived and retracted cars: never read in full


def test_history_since_reads_from_then_on_keeps_unreadable_dates_and_says_when_the_first_car_was(monkeypatch):
    """A car is read in full when its date is from `since` (a day early) on, or when its date is missing or can't be
    read, so the app decides on it as before; `oldest` is the earliest readable date, as a valid date."""
    full = _spy_list_reads(monkeypatch)

    async def scenario(api, tokens, db):
        car = {"dealership_id": "DA", "dealer_id": "ua", "status": "priced", "make_name": "VW", "model_name": "Polo"}
        await db.submissions.insert_many([{**car, "id": "h-2y", "created_at": "2024-12-08T10:00:00+00:00"},
                                          {**car, "id": "h-60", "created_at": _ago(60)},
                                          {**car, "id": "h-5", "created_at": _ago(5)},
                                          {**car, "id": "h-none"},
                                          {**car, "id": "h-bad", "created_at": "2023-01-bad"},
                                          {**car, "id": "h-slashes", "created_at": "2023/01/05"}])
        a = auth(tokens["a"])
        since = (datetime.now(timezone.utc) - timedelta(days=10)).isoformat()
        some = (await api.get("/api/history", headers=a, params={"since": since})).json()
        edge = (await api.get("/api/history", headers=a, params={"since": _ago(60.5)})).json()  # a day early
        future = (await api.get("/api/history", headers=a, params={"since": "2099-01-01T00:00:00Z"})).json()
        n = len(full)
        every = (await api.get("/api/history", headers=a)).json()
        bad = (await api.get("/api/history", headers=a, params={"since": "last tuesday"})).status_code
        return some, edge, future, every, bad, full[n:]

    some, edge, future, every, bad, every_reads = run(monkeypatch, scenario)
    unreadable = {"h-none", "h-bad", "h-slashes"}
    assert {s["id"] for s in some["submissions"]} == {"h-5"} | unreadable
    assert some["oldest"] == "2024-12-08T10:00:00+00:00"
    assert {s["id"] for s in edge["submissions"]} == {"h-5", "h-60"} | unreadable
    assert {s["id"] for s in future["submissions"]} == unreadable
    assert {s["id"] for s in every["submissions"]} == {"h-2y", "h-60", "h-5"} | unreadable and "oldest" not in every
    assert "id" not in every_reads[0]  # without `since`, one read as before
    assert bad == 422
