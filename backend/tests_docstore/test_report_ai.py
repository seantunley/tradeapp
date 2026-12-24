"""#633, review of #634: a car's ownership report has its tyre estimate and recall check made by a durable job
(routes/report_ai): once, as the user who ordered the report, only while that user may act on the car, never paid for
twice when the dealer's button and the job overlap, and retried with a back-off before it is marked failed."""
import asyncio
from datetime import datetime, timedelta, timezone

import docstore
import pytest

from test_ai_hardening import fake_api
from test_ai_prompt_inputs import SUB
from test_ai_provider import fake  # noqa: F401
from test_api_core import RECENT, URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
REPORT = {"kredo_cartrust": {"status": "completed", "ordered_by_id": "ua", "ack": {"client_guid": "g1"}}}


async def _queued(db, car=None):
    """The car with its completed report, and its job written as the callback writes it (twice: one job)."""
    from routes import report_ai
    await docstore.prepare(db, [report_ai.JOB])
    await db.submissions.insert_one({**SUB, "reports": REPORT, **(car or {})})
    async with docstore.transaction(db):
        await report_ai.enqueue("sub-p", "g1")
        await report_ai.enqueue("sub-p", "g1")
    return report_ai


async def _job(db):
    return await db.report_ai_jobs.find_one({}, {"_id": 0})


def test_the_job_makes_both_once_and_a_current_result_is_not_paid_for_again(monkeypatch, fake):
    async def scenario(api, tokens, db):
        report_ai = await _queued(db)
        used: list = []
        fake_api(monkeypatch, used)
        finished = await report_ai.drain()
        first, job = len(used), await _job(db)
        # The report ordered again (a new order, a new job): both still current, nothing paid.
        await db.submissions.update_one({"id": "sub-p"}, {"$set": {"reports.kredo_cartrust.ack.client_guid": "g2"}})
        async with docstore.transaction(db):
            await report_ai.enqueue("sub-p", "g2")
        await report_ai.drain()
        return finished, first, len(used), job, await db.submissions.find_one({"id": "sub-p"}, {"_id": 0}), \
            await db.report_ai_jobs.count_documents({"status": "done"})

    finished, first, total, job, car, done = run(monkeypatch, scenario)
    assert finished == 1 and first == total == 2 and done == 2
    assert job["status"] == "done" and job["attempts"] == 1
    assert car["tyre_estimate"]["estimate"] and car["vehicle_insights"]["insights"]["verified"] is False


@pytest.mark.parametrize("user, home, car", [
    ({"active": False}, {}, {}),                       # the orderer suspended
    ({"archived_at": RECENT}, {}, {}),                 # archived
    ({"deleted_at": RECENT}, {}, {}),                  # deleted
    ({"security_locked_at": RECENT}, {}, {}),          # locked for security
    ({}, {"active": False}, {}),                       # their home dealership suspended
    ({}, {}, {"reports": {"kredo_cartrust": {**REPORT["kredo_cartrust"], "ordered_by_id": "nobody"}}}),  # gone
    ({}, {}, {"dealership_id": "DB", "dealer_id": "ub"}),  # the car is not their dealership's
])
def test_an_orderer_who_may_not_act_now_costs_nothing(monkeypatch, fake, user, home, car):
    async def scenario(api, tokens, db):
        report_ai = await _queued(db, car)
        if user:
            await db.users.update_one({"id": "ua"}, {"$set": user})
        if home:
            await db.dealerships.update_one({"id": "DA"}, {"$set": home})
        used: list = []
        fake_api(monkeypatch, used)
        await report_ai.drain()
        return used, await _job(db)

    used, job = run(monkeypatch, scenario)
    assert used == []  # refused before any paid call
    assert job["status"] == "failed" and job["attempts"] == 1 and job["last_error"].split(":")[0] in ("401", "403")


@pytest.mark.parametrize("group, made", [(["DA", "DB"], True), (["DA"], False)])
def test_a_group_manager_orderer_acts_for_the_cars_dealership(monkeypatch, fake, group, made):
    """The group's reach is read now, for the car's dealership, before the call and again at the save (_store)."""
    async def scenario(api, tokens, db):
        await db.dealer_groups.insert_one({"id": "G1", "name": "Group", "dealership_ids": group})
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_group_id": "G1"}})
        report_ai = await _queued(db, {"dealership_id": "DB", "dealer_id": "ub"})
        used: list = []
        fake_api(monkeypatch, used)
        await report_ai.drain()
        return used, await _job(db)

    used, job = run(monkeypatch, scenario)
    assert (len(used), job["status"]) == ((2, "done") if made else (0, "failed"))


def test_the_button_and_the_job_at_once_pay_once(monkeypatch, fake):
    """While the job's tyre call runs, the dealer taps Tyre Estimate (told it is being made) and a second worker
    drains (the job is leased): one paid call for each result, no more."""
    async def scenario(api, tokens, db):
        report_ai = await _queued(db)
        used: list = []
        during: list = []

        async def meanwhile():
            if not during:
                during.append("in the call")
                tap = await api.post("/api/submissions/sub-p/tyre-estimate", headers=auth(tokens["a"]))
                during.append(tap.status_code)
                other = await api.post("/api/submissions/sub-p/tyre-estimate", headers=auth(tokens["b"]))
                during.append(other.status_code)  # another dealership: refused, never told the car is busy
                during.append(await report_ai.drain())
        fake_api(monkeypatch, used, meanwhile)
        await report_ai.drain()
        after = await api.post("/api/submissions/sub-p/tyre-estimate", headers=auth(tokens["a"]))
        return used, during, after, await db.ai_result_claims.count_documents({})

    used, during, after, claims = run(monkeypatch, scenario)
    assert during == ["in the call", 409, 403, 0]
    assert len(used) == 2  # the tap paid nothing; nor did the second worker
    assert after.status_code == 200 and after.json().get("cached") is True and len(used) == 2
    assert claims == 0  # every claim released


def _between_check_and_claim(monkeypatch, report_ai, step):
    """Runs `step` once, after the job has read the car and its orderer and before it takes the result's claim."""
    real, seen = report_ai._actor, []

    async def actor(user_id, sub):
        if not seen:
            seen.append(await step())
        return await real(user_id, sub)
    monkeypatch.setattr(report_ai, "_actor", actor)
    return seen


def test_an_admin_making_it_between_the_jobs_check_and_its_claim_is_not_paid_for_again(monkeypatch, fake):
    """Re-review of #634: an admin's own run (which never reuses a result) finishes just before the job's claim; the
    job's check inside the claim sees it current and pays nothing for it."""
    async def scenario(api, tokens, db):
        report_ai = await _queued(db)
        used: list = []
        fake_api(monkeypatch, used)

        async def admin_makes_it():
            res = await api.post("/api/submissions/sub-p/tyre-estimate", headers=auth(tokens["admin"]))
            return res.status_code, len(used)
        seen = _between_check_and_claim(monkeypatch, report_ai, admin_makes_it)
        await report_ai.drain()
        return seen, len(used), await _job(db)

    seen, paid, job = run(monkeypatch, scenario)
    assert seen == [(200, 1)]          # the admin's tyre estimate: one paid call
    assert paid == 2 and job["status"] == "done"  # then only the recall check; the tyre estimate was not made again


def test_an_order_replaced_after_the_jobs_check_is_not_paid_for(monkeypatch, fake):
    """Re-review of #634: the report ordered again after the job's first read, before the call: refused inside the
    claim, on the handler's own read, before anything is paid."""
    async def scenario(api, tokens, db):
        report_ai = await _queued(db)
        used: list = []
        fake_api(monkeypatch, used)

        async def reorder():
            await db.submissions.update_one({"id": "sub-p"}, {"$set": {"reports.kredo_cartrust.ack.client_guid": "g2"}})
        _between_check_and_claim(monkeypatch, report_ai, reorder)
        await report_ai.drain()
        return used, await _job(db)

    used, job = run(monkeypatch, scenario)
    assert used == [] and job["status"] == "failed" and job["last_error"].startswith("404")


def test_an_order_replaced_during_the_call_keeps_its_result_out(monkeypatch, fake):
    """The save is fenced to the order: a re-order while the model answers is paid for (it was already asked) but
    nothing is kept for it, and the job ends."""
    async def scenario(api, tokens, db):
        report_ai = await _queued(db)
        used: list = []

        async def reorder():
            await db.submissions.update_one({"id": "sub-p"}, {"$set": {"reports.kredo_cartrust.ack.client_guid": "g2"}})
        fake_api(monkeypatch, used, reorder)
        await report_ai.drain()
        return used, await _job(db), await db.submissions.find_one({"id": "sub-p"}, {"_id": 0})

    used, job, car = run(monkeypatch, scenario)
    assert len(used) == 1 and not car.get("tyre_estimate") and not car.get("vehicle_insights")
    assert job["status"] == "failed" and job["last_error"].startswith("404")


def test_a_button_call_is_stopped_at_its_deadline_and_frees_the_claim(monkeypatch, fake):
    """Re-review of #634: the dealer's call is bounded like the job's, so its claim never runs out under a live call."""
    from routes import submission_ai

    async def scenario(api, tokens, db):
        await db.submissions.insert_one(dict(SUB))
        monkeypatch.setattr(submission_ai, "CALL_DEADLINE_S", 0.5)

        async def slow():
            await asyncio.sleep(3)
        fake_api(monkeypatch, [], slow)
        res = await api.post("/api/submissions/sub-p/tyre-estimate", headers=auth(tokens["a"]))
        return res, await db.ai_result_claims.count_documents({})

    res, claims = run(monkeypatch, scenario)
    assert res.status_code == 504 and claims == 0


def test_a_picked_analysis_is_made_once_kept_on_the_trust_report_and_charged_at_delivery(monkeypatch, fake):
    """#1479: picked for the Trust Report, the analysis is one job per car (a second pick adds none), made as the
    dealer who picked it; on delivery the section is kept on the car and charged once (tyres_recall), with the job's
    "done". Picked again once done or failed, it starts again, and pays for nothing that is still current."""
    from billing import capture, config
    charged = []

    async def record(key, item, dealership_id, actor):
        charged.append((key, item, dealership_id, (actor or {}).get("id")))
        return True
    monkeypatch.setattr(config, "enabled", lambda: True)
    monkeypatch.setattr(capture, "record", record)

    async def scenario(api, tokens, db):
        from routes import report_ai
        await docstore.prepare(db, [report_ai.JOB])
        await db.submissions.insert_one({**SUB, "bimmer_spec": {"status": "ok"}})  # from before #1479: keeps its spec
        me = await db.users.find_one({"id": "ua"}, {"_id": 0, "id": 1, "role": 1})
        picks = [await report_ai.request("sub-p", me), await report_ai.request("sub-p", me)]
        used: list = []
        fake_api(monkeypatch, used)
        finished = await report_ai.drain()
        picks.append(await report_ai.request("sub-p", me, charge=False))  # bought: the pick list says so
        await report_ai.drain()
        jobs = await db.report_ai_jobs.find({}, {"_id": 0}).to_list(None)
        car = await db.submissions.find_one({"id": "sub-p"}, {"_id": 0})
        await db.report_ai_jobs.update_one({"id": "sub-p:picked"}, {"$set": {"status": "failed"}})
        picks.append(await report_ai.request("sub-p", me))
        return picks, finished, len(used), jobs, car

    picks, finished, paid, jobs, car = run(monkeypatch, scenario)
    assert picks == ["pending"] * 4
    assert finished == 1 and paid == 2
    assert [(j["id"], j["status"], j["ordered_by_id"]) for j in jobs] == [("sub-p:picked", "done", "ua")]
    assert car["trust_report_sections"] == ["spec", "tyres"] and car["tyre_estimate"] and car["vehicle_insights"]
    assert charged == [("tyres:sub-p", "tyres_recall", "DA", "ua")]


def test_claims_and_leases_outlive_the_calls_they_cover():
    from routes import report_ai, submission_ai
    assert submission_ai.CLAIM_S > submission_ai.CALL_DEADLINE_S
    assert report_ai.LEASE_S > 2 * submission_ai.CALL_DEADLINE_S


def test_a_job_whose_workers_kept_dying_stops_and_a_live_lease_is_left_alone(monkeypatch, fake):
    """Re-review of #634: every claim counts, so a job claimed MAX_ATTEMPTS times by workers that never recorded an
    outcome is marked failed without another call; a job under a live lease is not claimed at all."""
    async def scenario(api, tokens, db):
        report_ai = await _queued(db)
        used: list = []
        fake_api(monkeypatch, used)
        now = datetime.now(timezone.utc)
        await db.report_ai_jobs.update_one({}, {"$set": {"attempts": 2, "lease_token": "lost",
                                                         "lease_until": (now + timedelta(minutes=5)).isoformat()}})
        leased = await report_ai.drain()
        await db.report_ai_jobs.update_one({}, {"$set": {"attempts": report_ai.MAX_ATTEMPTS,
                                                         "lease_until": (now - timedelta(minutes=1)).isoformat()}})
        await report_ai.drain()
        return leased, used, await _job(db)

    leased, used, job = run(monkeypatch, scenario)
    assert leased == 0 and used == []
    assert job["status"] == "failed" and "without an outcome" in job["last_error"]


def test_a_replaced_order_makes_nothing(monkeypatch, fake):
    async def scenario(api, tokens, db):
        report_ai = await _queued(db)
        await db.submissions.update_one({"id": "sub-p"}, {"$set": {"reports.kredo_cartrust.ack.client_guid": "g2"}})
        used: list = []
        fake_api(monkeypatch, used)
        await report_ai.drain()
        return used, await _job(db)

    used, job = run(monkeypatch, scenario)
    assert used == [] and job["status"] == "failed" and job["last_error"].startswith("404")


def test_a_failing_call_backs_off_then_the_job_is_marked_failed(monkeypatch, fake):
    async def scenario(api, tokens, db):
        report_ai = await _queued(db)

        async def down():
            raise ConnectionError("provider down")
        fake_api(monkeypatch, [], down)
        await report_ai.drain()
        waiting = await _job(db)
        again_now = await report_ai.drain()  # backing off: not due yet
        await db.report_ai_jobs.update_one({}, {"$set": {"attempts": report_ai.MAX_ATTEMPTS - 1,
                                                         "next_at": datetime.now(timezone.utc).isoformat()}})
        await report_ai.drain()
        return waiting, again_now, await _job(db)

    waiting, again_now, last = run(monkeypatch, scenario)
    assert waiting["status"] == "pending" and waiting["attempts"] == 1 and waiting["last_error"].startswith("502")
    assert waiting["next_at"] > datetime.now(timezone.utc).isoformat() and again_now == 0
    assert last["status"] == "failed" and last["attempts"] == 4


@pytest.mark.parametrize("path", ["market-analysis", "ad-blurb?refresh=1"])
def test_two_people_asking_for_the_analysis_or_the_advert_at_once_pay_once(monkeypatch, fake, path):
    """#1499: both paid, and the second person got an error at the end."""
    async def scenario(api, tokens, db):
        await db.submissions.insert_one({**SUB, "id": "sub-two"})
        used: list = []
        during: list = []

        async def meanwhile():
            if not during:
                during.append("in the call")
                during[:] = [(await api.post(f"/api/submissions/sub-two/{path}", headers=auth(tokens[who]))).status_code
                             for who in ("admin", "b")]
        fake_api(monkeypatch, used, meanwhile)
        first = await api.post(f"/api/submissions/sub-two/{path}", headers=auth(tokens["a"]))
        again = await api.post(f"/api/submissions/sub-two/{path}", headers=auth(tokens["a"]))
        return first.status_code, during, again.status_code, len(used), await db.ai_result_claims.count_documents({})

    assert run(monkeypatch, scenario) == (200, [409, 403], 200, 1, 0)
