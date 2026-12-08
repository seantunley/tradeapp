"""Dealer rating data layer (core/dealer_rating.py): the scoring rules on their own, then events and snapshots
against a throwaway PostgreSQL schema."""
import asyncio
import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from core import dealer_rating as dr

URL = os.environ.get("DATABASE_URL")
needs_db = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
NOW = datetime(2026, 12, 1, tzinfo=timezone.utc)


def _ago(days: float) -> str:
    return (NOW - timedelta(days=days)).isoformat()


# ----------------------------------------------------------------------------- the rules

def test_weights_sum_to_one_and_lead_components_exist():
    for side, weights in dr.WEIGHTS.items():
        assert abs(sum(weights.values()) - 1) < 1e-9
        assert dr.LEAD_COMPONENT[side] in weights


def test_recency_bands():
    assert dr.recency_weight(_ago(0), NOW) == 1.0
    assert dr.recency_weight(_ago(90), NOW) == 1.0
    assert dr.recency_weight(_ago(91), NOW) == 0.6
    assert dr.recency_weight(_ago(181), NOW) == 0.3
    assert dr.recency_weight(_ago(366), NOW) == 0.0
    assert dr.recency_weight(None, NOW) == 0.0
    assert dr.recency_weight("not a date", NOW) == 0.0
    assert dr.recency_weight(_ago(-30), NOW) == 0.0  # dated a month ahead: a clock error


def test_smoothing_pulls_a_short_record_towards_the_network_average():
    # The specification's worked example: 6 of 8 honoured, network 0.90.
    assert round(dr.smoothed_rate(6, 8, 0.90), 2) == 0.83
    assert dr.smoothed_rate(0, 0, 0.90) == 0.90  # no record: the average
    assert dr.smoothed_rate(150, 200, 0.90) < 0.76  # a long record: its own rate


def test_tiers_and_new_dealers():
    assert dr.tier_for(99, dr.MIN_DEALS_FOR_TIER - 1) == dr.NEW
    assert [dr.tier_for(s, 5) for s in (85, 84.9, 70, 69.9, 55, 54.9)] == ["A", "B", "B", "C", "C", dr.UNDER_REVIEW]


def test_a_downgrade_waits_for_a_second_run_and_an_upgrade_does_not():
    first = dr.settle_tier({"tier": "A"}, "B")
    assert first == {"tier": "A", "pending_tier": "B", "pending_runs": 1}
    assert dr.settle_tier(first, "B") == {"tier": "B", "pending_tier": None, "pending_runs": 0}
    assert dr.settle_tier(first, "A") == {"tier": "A", "pending_tier": None, "pending_runs": 0}  # recovered
    assert dr.settle_tier({"tier": "C"}, "A")["tier"] == "A"
    assert dr.settle_tier(None, "C")["tier"] == "C"
    assert dr.settle_tier({"tier": dr.NEW}, dr.UNDER_REVIEW)["tier"] == dr.UNDER_REVIEW


def test_realism_only_penalises_a_high_cover_that_is_not_honoured():
    assert dr.realism_value(100_000, 100_000, None) == 1.0
    assert dr.realism_value(115_000, 100_000, False) == 1.0  # inside the band
    assert dr.realism_value(130_000, 100_000, True) == 1.0  # high and paid: a good cover
    assert dr.realism_value(130_000, 100_000, False) == 0.0
    assert dr.realism_value(130_000, 100_000, None) is None  # not taken yet: not judged
    assert dr.realism_value(70_000, 100_000, None) == 0.5
    assert dr.realism_value(100_000, None, True) is None
    assert dr.realism_value(100_000, 0, True) is None


def test_outcome_credits():
    give, get, acc = (dr.GIVE, "honour"), (dr.GET, "follow_through"), (dr.GET, "accuracy")
    assert dr.outcome_credits("honoured") == {give: 1.0, get: 1.0, acc: 1.0}
    assert dr.outcome_credits("renegotiated")[give] == 0.5
    assert dr.outcome_credits("renegotiated", "getter") == {give: 1.0, get: 1.0, acc: 0.0}
    assert dr.outcome_credits("withdrawn_by_giver") == {give: 0.0}
    assert dr.outcome_credits("withdrawn_by_giver", "getter") == {give: 1.0, acc: 0.0}  # car misdescribed
    assert dr.outcome_credits("withdrawn_by_getter") == {get: 0.0}
    assert dr.outcome_credits("disputed") == {}  # nothing until operations rules
    assert dr.outcome_credits("disputed", "giver") == {give: 0.0}
    assert dr.outcome_credits("disputed", "none") == {}
    with pytest.raises(ValueError):
        dr.outcome_credits("vanished")
    with pytest.raises(ValueError):
        dr.outcome_credits("honoured", "nobody")


def test_outcome_events_carry_each_side_and_stable_keys():
    doc = {"id": "o1", "outcome": "honoured", "cover_offer_id": "c1", "submission_id": "s1", "closed_at": _ago(1),
           "giver_dealership_id": "G", "giver_user_id": "gu", "getter_dealership_id": "O", "getter_user_id": "ou"}
    events = dr.outcome_events(doc)
    assert {e["event_key"] for e in events} == {
        "outcome:o1:r0:give:honour", "outcome:o1:r0:get:follow_through", "outcome:o1:r0:get:accuracy"}
    assert {(e["side"], e["dealership_id"], e["user_id"]) for e in events} == {("give", "G", "gu"), ("get", "O", "ou")}
    assert dr.outcome_events({**doc, "getter_dealership_id": None})[0]["dealership_id"] == "G"  # legacy row: skipped side
    # A changed ruling is a new revision with keys of its own, so its corrected credits can be stored.
    revised = dr.outcome_events({**doc, "revision": 2})
    assert all(e["event_key"].startswith("outcome:o1:r2:") and e["source"]["revision"] == 2 for e in revised)
    for bad in (-1, 1.5, True, "1"):
        with pytest.raises(ValueError):
            dr.outcome_events({**doc, "revision": bad})


def test_scoring_skips_stored_values_that_are_not_a_number_from_0_to_1():
    good = {"dealership_id": "G", "side": dr.GIVE, "component": "honour", "at": _ago(1)}
    rows = [{**good, "value": v} for v in (1, 0.0, float("nan"), float("inf"), -0.1, 2, True, "1", None)]
    per_dealer, network = dr._tally(rows, NOW)
    assert per_dealer["G"][dr.GIVE]["honour"] == [1.0, 2.0, 2]
    assert network[(dr.GIVE, "honour")] == [1.0, 2.0]


def test_score_side_names_the_weakest_component():
    priors = {name: 0.9 for name in dr.WEIGHTS[dr.GIVE]}
    side = dr.score_side(dr.GIVE, {"honour": [2.0, 10.0, 10], "ease": [9.0, 10.0, 10]}, priors, None)
    assert side["weakest"] == "honour" and side["deals"] == 10
    assert side["components"]["honour"] == {"rate": 0.55, "events": 10, "raw_rate": 0.2}
    assert side["components"]["realism"] == {"rate": 0.9, "events": 0, "raw_rate": None}
    assert side["score"] == 74.2 and side["tier"] == "B"
    clean = dr.score_side(dr.GIVE, {}, priors, None)
    assert clean["weakest"] is None and clean["tier"] == dr.NEW and clean["score"] == 90.0


# ----------------------------------------------------------------------------- storage

def _with_db(scenario):
    from docstore import AsyncIOMotorClient
    from unique_indexes import ensure_unique_indexes

    async def run():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        try:
            assert await ensure_unique_indexes(db) == []
            return await scenario(db)
        finally:
            pool = await client._pool.get()
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()

    return asyncio.run(run())


async def _events(db, dealership, component, values, *, side=dr.GIVE, days_ago=1):
    for i, value in enumerate(values):
        assert await dr.record_event(db, event_key=f"{dealership}:{side}:{component}:{days_ago}:{i}",
                                     dealership_id=dealership, side=side, component=component, value=value,
                                     at=_ago(days_ago))


@needs_db
def test_an_event_is_stored_once_and_bad_events_are_refused():
    async def scenario(db):
        kwargs = dict(event_key="outcome:o1:give:honour", dealership_id="G", side=dr.GIVE, component="honour", value=1)
        first = await dr.record_event(db, **kwargs)
        again = await dr.record_event(db, **kwargs)
        for bad in ({"value": 2}, {"value": True}, {"component": "charm"}, {"side": "sideways"}, {"dealership_id": ""}):
            with pytest.raises(ValueError):
                await dr.record_event(db, **{**kwargs, "event_key": "other", **bad})
        return first, again, await db.dealer_rating_events.count_documents({})

    assert _with_db(scenario) == (True, False, 1)


@needs_db
def test_one_outcome_per_cover():
    from pymongo.errors import DuplicateKeyError

    async def scenario(db):
        await db.cover_outcomes.insert_one({"id": "o1", "cover_offer_id": "c1"})
        with pytest.raises(DuplicateKeyError):
            await db.cover_outcomes.insert_one({"id": "o2", "cover_offer_id": "c1"})

    _with_db(scenario)


@needs_db
def test_scores_from_events_then_a_voided_ruling():
    async def scenario(db):
        await _events(db, "good", "honour", [1] * 10)
        await _events(db, "bad", "honour", [1, 0, 0, 0, 0, 0])
        await _events(db, "bad", "honour", [1] * 20, days_ago=400)  # outside the window: not counted
        await _events(db, "newbie", "honour", [0])
        await _events(db, "owner", "follow_through", [1] * 6, side=dr.GET)
        outcome = {"id": "o9", "outcome": "disputed", "fault": "giver", "cover_offer_id": "c9",
                   "giver_dealership_id": "good", "getter_dealership_id": "owner", "closed_at": _ago(2)}
        assert await dr.record_outcome_events(db, outcome) == 1
        assert await dr.record_outcome_events(db, outcome) == 0  # a re-run adds nothing

        assert await dr.recompute_scores(db, NOW) == 4
        before = {d["dealership_id"]: d for d in await db.dealer_scores.find({}, {"_id": 0}).to_list(None)}

        # The appeal is upheld: the ruling's event leaves the score, the row stays.
        assert await dr.void_events(db, "cover_outcome", "o9", reason="appeal upheld", by="ops1") == 1
        await dr.recompute_scores(db, NOW, run_id="next")
        await dr.recompute_scores(db, NOW, run_id="next")  # a retry of the same run changes nothing
        after = {d["dealership_id"]: d for d in await db.dealer_scores.find({}, {"_id": 0}).to_list(None)}
        voided = await db.dealer_rating_events.find_one({"event_key": "outcome:o9:r0:give:honour"}, {"_id": 0})
        return before, after, voided, await db.dealer_scores.count_documents({})

    before, after, voided, snapshots = _with_db(scenario)
    assert snapshots == 4  # one per dealership, however many runs
    good, bad, newbie, owner = (before[k] for k in ("good", "bad", "newbie", "owner"))
    assert good["give"]["deals"] == 11 and bad["give"]["deals"] == 6  # the 400-day-old events are not counted
    assert good["give"]["score"] > bad["give"]["score"]
    assert bad["give"]["weakest"] == "honour" and bad["give"]["components"]["honour"]["raw_rate"] == round(1 / 6, 4)
    assert newbie["give"]["tier"] == dr.NEW
    assert owner["get"]["deals"] == 6 and owner["get"]["tier"] == "A" and owner["give"]["tier"] == dr.NEW
    assert voided["voided"] is True and voided["voided_by"] == "ops1" and voided["voided_reason"] == "appeal upheld"
    assert after["good"]["give"]["deals"] == 10
    assert after["good"]["give"]["components"]["honour"]["raw_rate"] == 1.0
    assert after["good"]["give"]["score"] > good["give"]["score"]
    assert all(d["stale"] is False for d in after.values())


@needs_db
def test_a_dealership_with_no_recent_events_keeps_a_stale_snapshot():
    async def scenario(db):
        await _events(db, "quiet", "honour", [1] * 6, days_ago=300)
        await dr.recompute_scores(db, NOW)
        fresh = await db.dealer_scores.find_one({"dealership_id": "quiet"}, {"_id": 0})
        written = await dr.recompute_scores(db, NOW + timedelta(days=120))  # now 420 days old
        return fresh, written, await db.dealer_scores.find_one({"dealership_id": "quiet"}, {"_id": 0})

    fresh, written, later = _with_db(scenario)
    assert fresh["stale"] is False and fresh["give"]["deals"] == 6
    assert written == 0 and later["stale"] is True and later["give"] == fresh["give"]


def test_nothing_in_the_rating_module_deletes_data():
    """Owner, 8 December 2026 (#575): all rating data is kept; only scoring is limited to the 365-day window."""
    import ast
    import pathlib
    tree = ast.parse(pathlib.Path(dr.__file__).read_text(encoding="utf-8"))
    calls = {n.func.attr for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)}
    assert not calls & {"delete_one", "delete_many", "drop", "find_one_and_delete", "replace_one"}


@needs_db
def test_scoring_reads_only_the_window_and_keeps_every_event():
    async def scenario(db):
        await _events(db, "d", "honour", [1] * 5)
        await _events(db, "d", "honour", [0] * 5, days_ago=400)   # older than the window: kept, not scored
        await _events(db, "d", "honour", [0] * 5, days_ago=-30)   # dated a month ahead: kept, not scored
        await dr.recompute_scores(db, NOW)
        await dr.recompute_scores(db, NOW + timedelta(days=1), run_id="later")
        snap = await db.dealer_scores.find_one({"dealership_id": "d"}, {"_id": 0, "give": 1})
        return snap["give"]["components"]["honour"], await db.dealer_rating_events.count_documents({})

    honour, kept = _with_db(scenario)
    assert honour["events"] == 5 and honour["raw_rate"] == 1.0 and kept == 15


@needs_db
def test_a_retried_or_doubled_run_counts_once_towards_a_downgrade():
    async def scenario(db):
        tiers = []

        async def snap():
            d = await db.dealer_scores.find_one({"dealership_id": "d"}, {"_id": 0, "give": 1, "run": 1})
            tiers.append((d["give"]["tier"], d["give"]["pending_runs"], d["run"]["id"]))

        await _events(db, "d", "honour", [1] * 10)
        await dr.recompute_scores(db, NOW, run_id="d1")
        await snap()
        await _events(db, "d", "honour", [0] * 10, days_ago=2)
        # Two schedulers fire the same run at once, then it is retried: the downgrade waits all the same.
        await asyncio.gather(dr.recompute_scores(db, NOW, run_id="d2"), dr.recompute_scores(db, NOW, run_id="d2"))
        await snap()
        await dr.recompute_scores(db, NOW, run_id="d2")
        await snap()
        await dr.recompute_scores(db, NOW, run_id="d3")  # the next run: the downgrade applies
        await snap()
        late = await dr.recompute_scores(db, NOW, run_id="d1")  # an older run arriving late writes nothing
        await snap()
        return tiers, late, await db.dealer_scores.count_documents({})

    tiers, late, snapshots = _with_db(scenario)
    assert tiers[0] == ("A", 0, "d1")
    assert tiers[1] == tiers[2] == ("A", 1, "d2")
    assert tiers[3][0] != "A" and tiers[3][1:] == (0, "d3")
    assert late == 0 and tiers[4] == tiers[3] and snapshots == 1


@needs_db
def test_a_changed_ruling_replaces_the_old_credits_in_one_step():
    async def scenario(db):
        base = {"id": "o5", "cover_offer_id": "c5", "giver_dealership_id": "G", "getter_dealership_id": "O",
                "closed_at": _ago(1)}
        assert await dr.record_outcome_events(db, {**base, "outcome": "disputed", "fault": "giver"}) == 1
        first = await dr.replace_outcome_events(db, {**base, "outcome": "honoured", "revision": 1},
                                                reason="ruling corrected", by="ops1")
        retry = await dr.replace_outcome_events(db, {**base, "outcome": "honoured", "revision": 1},
                                                reason="ruling corrected", by="ops1")
        second = await dr.replace_outcome_events(db, {**base, "outcome": "disputed", "fault": "getter",
                                                      "revision": 2}, reason="appeal", by="ops2")
        for stale in (1, 0):  # a late retry of an older ruling, or no revision at all, is refused
            with pytest.raises(ValueError):
                await dr.replace_outcome_events(db, {**base, "outcome": "honoured", "revision": stale}, reason="x")
        live = await db.dealer_rating_events.find({"voided": {"$ne": True}}, {"_id": 0, "event_key": 1}).to_list(None)
        return first, retry, second, sorted(e["event_key"] for e in live), await db.dealer_rating_events.count_documents({})

    first, retry, second, live, total = _with_db(scenario)
    assert first == (1, 3) and retry == (0, 0) and second == (3, 1)
    assert live == ["outcome:o5:r2:get:accuracy"] and total == 5  # nothing deleted


def _live(db, oid):
    return db.dealer_rating_events.find({"source.id": oid, "voided": {"$ne": True}}, {"_id": 0, "event_key": 1}).to_list(None)


@needs_db
def test_a_newer_ruling_with_no_credit_still_blocks_an_older_one():
    """#195 review: a revised no-fault dispute gives no credit, so no event marks its revision. The ruling state
    does, so a late older ruling (a retry of the first, or a replacement) can't bring obsolete credits back."""
    async def scenario(db):
        base = {"id": "o7", "cover_offer_id": "c7", "giver_dealership_id": "G", "getter_dealership_id": "O",
                "closed_at": _ago(1)}
        first = await dr.record_outcome_events(db, {**base, "outcome": "honoured"})
        cleared = await dr.replace_outcome_events(db, {**base, "outcome": "disputed", "fault": "none", "revision": 2},
                                                  reason="ruled no fault", by="ops1")
        refused = []
        for late in (lambda: dr.record_outcome_events(db, {**base, "outcome": "honoured"}),
                     lambda: dr.replace_outcome_events(db, {**base, "outcome": "withdrawn_by_giver", "revision": 1},
                                                       reason="late")):
            try:
                await late()
                refused.append(False)
            except ValueError:
                refused.append(True)
        ruling = await db.dealer_rating_rulings.find_one({"outcome_id": "o7"}, {"_id": 0})
        return first, cleared, refused, await _live(db, "o7"), ruling

    first, cleared, refused, live, ruling = _with_db(scenario)
    assert first == 3 and cleared == (3, 0) and refused == [True, True]
    assert live == [] and ruling["revision"] == 2 and ruling["credits"] == 0


@needs_db
def test_the_same_revision_with_other_facts_is_refused_and_a_retry_keeps_an_appeals_void():
    async def scenario(db):
        base = {"id": "o8", "cover_offer_id": "c8", "giver_dealership_id": "G", "getter_dealership_id": "O",
                "closed_at": _ago(1)}
        await dr.record_outcome_events(db, {**base, "outcome": "honoured"})
        with pytest.raises(ValueError):
            await dr.record_outcome_events(db, {**base, "outcome": "withdrawn_by_getter"})  # same revision, other facts
        await dr.void_events(db, "cover_outcome", "o8", reason="appeal upheld", by="ops1")
        again = await dr.record_outcome_events(db, {**base, "outcome": "honoured"})  # a retry of the same ruling
        with pytest.raises(ValueError):  # outcome events never go round the ruling's path
            await dr.record_event(db, event_key="outcome:o8:r9:give:honour", dealership_id="G", side=dr.GIVE,
                                  component="honour", value=1, source={"type": "cover_outcome", "id": "o8"})
        with pytest.raises(ValueError):  # a newer ruling needs a reason
            await dr.record_outcome_events(db, {**base, "outcome": "honoured", "revision": 1})
        return again, await _live(db, "o8"), await db.dealer_rating_events.count_documents({"source.id": "o8"})

    again, live, total = _with_db(scenario)
    assert again == 0 and live == [] and total == 3  # the appeal's void stands; nothing deleted


@needs_db
def test_a_first_ruling_and_its_replacement_written_at_once_end_on_the_newer_one():
    async def scenario(db):
        base = {"id": "o9", "cover_offer_id": "c9", "giver_dealership_id": "G", "getter_dealership_id": "O",
                "closed_at": _ago(1)}
        results = await asyncio.gather(
            dr.record_outcome_events(db, {**base, "outcome": "honoured"}),
            dr.replace_outcome_events(db, {**base, "outcome": "disputed", "fault": "giver", "revision": 1}, reason="ruled"),
            return_exceptions=True)
        ruling = await db.dealer_rating_rulings.find_one({"outcome_id": "o9"}, {"_id": 0, "revision": 1})
        return results, sorted(e["event_key"] for e in await _live(db, "o9")), ruling

    results, live, ruling = _with_db(scenario)
    # whichever ran first, the newer ruling stands: the first is either recorded then replaced, or refused as late
    assert not any(isinstance(r, Exception) and not isinstance(r, ValueError) for r in results), results
    assert live == ["outcome:o9:r1:give:honour"] and ruling["revision"] == 1
