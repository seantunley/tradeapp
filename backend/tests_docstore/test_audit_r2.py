"""Independent checkpoints. Only simulated R2 and a disposable database are used."""
import hashlib
from contextlib import closing
from datetime import datetime, timedelta, timezone
from io import BytesIO

import pytest
from botocore.exceptions import ClientError

from core import audit_anchor, audit_r2 as r2


class Objects:
    conflict = (409, "ObjectLockedByBucketPolicy")
    lost = False
    bad_page = False

    def __init__(self):
        self.data = {r2.CANARY: b"ignored"}
        self.created = []

    def close(self):
        pass

    def list_objects_v2(self, *, Bucket, Prefix, MaxKeys, ContinuationToken="0"):
        assert Bucket == "audit-test" and Prefix == r2.PREFIX and MaxKeys == 1000
        start = int(ContinuationToken)
        keys = sorted(self.data)[start:start + 2]
        result = {"Contents": [{"Key": k, "Size": len(self.data[k]),
                                "LastModified": datetime(2026, 12, 15, 8, tzinfo=timezone.utc)} for k in keys],
                  "KeyCount": len(keys), "IsTruncated": start + len(keys) < len(self.data)}
        if result["IsTruncated"] and not self.bad_page:
            result["NextContinuationToken"] = str(start + len(keys))
        return result

    def get_object(self, *, Bucket, Key):
        payload = self.data[Key]
        return {"Body": BytesIO(payload), "ContentLength": len(payload), "ETag": '"test"'}

    def put_object(self, *, Bucket, Key, Body, IfMatch=None, IfNoneMatch=None):
        if IfMatch:
            assert IfMatch != '"test"' and self.data[Key] == Body
            if self.conflict is None:
                return {}
            status, code = self.conflict
            raise ClientError({"Error": {"Code": code}, "ResponseMetadata": {"HTTPStatusCode": status}}, "PutObject")
        assert IfNoneMatch == "*" and Key not in self.data
        self.created.append(Key)
        self.data[Key] = Body
        if self.lost:
            raise TimeoutError("provider-private-error")
        return {}


def seed(monkeypatch, store, lines):
    for k in list(store.data):
        if k != r2.CANARY:
            del store.data[k]
    for line in lines:
        store.data[r2.PREFIX + line.split(":")[0] + ".txt"] = (line + "\n").encode()
    pin = hashlib.sha256("".join(v + "\n" for v in lines).encode()).hexdigest()
    monkeypatch.setenv("AUDIT_R2_SEED_SHA256", pin)


@pytest.fixture
def store(monkeypatch):
    fake = Objects()
    monkeypatch.setenv("APP_STAGE", "development")
    monkeypatch.setenv("RAILWAY_ENVIRONMENT_NAME", "development")
    monkeypatch.setenv("AUDIT_R2_ACCOUNT_ID", "a" * 32)
    monkeypatch.setenv("AUDIT_R2_BUCKET", "audit-test")
    monkeypatch.setenv("AUDIT_R2_ACCESS_KEY_ID", "fixture-id")
    monkeypatch.setenv("AUDIT_R2_SECRET_ACCESS_KEY", "fixture-only")
    seed(monkeypatch, fake, ["2:" + "a" * 64, "10:" + "b" * 64])
    monkeypatch.setattr(r2, "_client", lambda *args: fake)
    return fake


def test_pagination_roll_forward_and_restart(store):
    expected = {2: "a" * 64, 10: "b" * 64}
    for n in range(11, 15):
        history = r2.R2History()
        previous = audit_anchor.snapshot(history)
        assert previous == expected
        audit_anchor.publish(history, previous, {"n": n, "chain": "c" * 64, "private": "never exported"})
        expected[n] = "c" * 64
    assert len(store.created) == 4
    assert store.data[store.created[-1]] == "".join(f"{k}:{v}\n" for k, v in expected.items()).encode()
    assert audit_anchor.snapshot(r2.R2History()) == expected
    del store.data[store.created[0]]
    with pytest.raises(audit_anchor.Unconfirmed):
        audit_anchor.snapshot(r2.R2History())


def test_no_configuration_is_local_but_partial_configuration_is_not(monkeypatch):
    for setting in ("AUDIT_R2_ACCOUNT_ID", "AUDIT_R2_BUCKET", "AUDIT_R2_ACCESS_KEY_ID",
                    "AUDIT_R2_SECRET_ACCESS_KEY", "AUDIT_R2_SEED_SHA256"):
        monkeypatch.setenv(setting, "")
    assert not r2.configured()
    monkeypatch.setenv("AUDIT_R2_BUCKET", "audit-test")
    assert r2.configured()
    with pytest.raises(audit_anchor.Unconfirmed):
        audit_anchor.snapshot(r2.R2History())


def test_record_limit_excludes_only_the_retention_canary(store, monkeypatch):
    monkeypatch.setattr(r2, "MAX_ROWS", 2)
    assert len(audit_anchor.snapshot(r2.R2History())) == 2
    store.data[r2.PREFIX + "11.txt"] = b"11:" + b"c" * 64 + b"\n"
    with pytest.raises(audit_anchor.Unconfirmed):
        r2.R2History._list(store, "audit-test", float("inf"))


def test_concurrent_publishers_target_one_key_and_keep_the_winner(store, monkeypatch):
    first, second = r2.R2History(), r2.R2History()
    previous = audit_anchor.snapshot(first)
    assert audit_anchor.snapshot(second) == previous
    audit_anchor.publish(first, previous, {"n": 12, "chain": "c" * 64})
    put = store.put_object

    def compete(**kwargs):
        if "IfMatch" in kwargs:
            return put(**kwargs)
        assert kwargs["IfNoneMatch"] == "*" and kwargs["Key"] == store.created[0]
        raise ClientError({"Error": {"Code": "PreconditionFailed"}}, "PutObject")

    monkeypatch.setattr(store, "put_object", compete)
    with pytest.raises(ClientError):
        audit_anchor.publish(second, previous, {"n": 13, "chain": "d" * 64})
    assert audit_anchor.snapshot(r2.R2History()) == {**previous, 12: "c" * 64}


@pytest.mark.parametrize("conflict", [None, (409, "Conflict"), (412, "PreconditionFailed"), (403, "AccessDenied")])
def test_only_explicit_active_r2_lock_is_accepted(store, conflict):
    store.conflict = conflict
    with pytest.raises(audit_anchor.Unconfirmed):
        audit_anchor.snapshot(r2.R2History())
    assert not store.created


@pytest.mark.parametrize(("key", "value"), [
    ("APP_STAGE", "production"), ("RAILWAY_ENVIRONMENT_NAME", "production"),
    ("AUDIT_R2_ACCOUNT_ID", "invalid"), ("AUDIT_R2_ACCESS_KEY_ID", ""),
    ("AUDIT_R2_BUCKET", "../other"), ("R2_BUCKET", "audit-test"),
    ("R2_ACCESS_KEY_ID", "fixture-id"), ("R2_SECRET_ACCESS_KEY", "fixture-only"),
])
def test_bad_settings_never_open_a_connection(store, monkeypatch, key, value):
    monkeypatch.setenv(key, value)
    monkeypatch.setattr(r2, "_client", lambda *a: pytest.fail("client opened"))
    with pytest.raises(audit_anchor.Unconfirmed):
        audit_anchor.snapshot(r2.R2History())


@pytest.mark.parametrize("problem", ["empty", "changed", "unknown", "truncated", "fork", "invalid", "oversize"])
def test_untrusted_or_incomplete_history_stops_publication(store, problem):
    history = r2.R2History()
    previous = audit_anchor.snapshot(history)
    audit_anchor.publish(history, previous, {"n": 11, "chain": "c" * 64})
    if problem == "empty":
        store.data.clear()
    elif problem == "changed":
        store.data[r2.PREFIX + "2.txt"] = b"2:" + b"d" * 64 + b"\n"
    elif problem == "unknown":
        store.data[r2.PREFIX + "unknown.txt"] = b"x"
    elif problem == "truncated":
        store.bad_page = True
    elif problem == "fork":
        store.data[r2._key(1, "0" * 64)] = store.data[store.created[-1]]
    elif problem == "invalid":
        store.data[store.created[-1]] += b"junk"
    else:
        store.data[store.created[-1]] = b"x" * (r2.MAX_BYTES + 1)
    with pytest.raises(audit_anchor.Unconfirmed):
        audit_anchor.snapshot(history)
    with pytest.raises(audit_anchor.Unconfirmed):
        history.append_once(12, "d" * 64)


def test_real_sdk_accepts_both_conditions_without_network():
    from botocore.stub import Stubber
    client = r2._client("a"*32, "test-id", "test-only")
    assert client.meta.endpoint_url == "https://" + "a"*32 + ".eu.r2.cloudflarestorage.com"
    with closing(client), Stubber(client) as stub:
        payload = b"1:" + b"a" * 64 + b"\n"
        stub.add_response("get_object", {"ETag": '"different"', "Body": BytesIO(payload), "ContentLength": len(payload)})
        stub.add_client_error("put_object", "ObjectLockedByBucketPolicy", http_status_code=409)
        stub.add_response("put_object", {})
        assert r2.R2History._read(client, "test-bucket", "test", 85, True, float("inf")) == payload
        client.put_object(Bucket="test-bucket", Key="second", Body=payload, IfNoneMatch="*")
        stub.assert_no_pending_responses()


def test_sdk_signs_conditions_before_sending(monkeypatch):
    from botocore.awsrequest import AWSResponse
    from urllib3.response import HTTPResponse

    sent = []

    def capture(request):
        sent.append(request)
        return AWSResponse(request.url, 200, {}, HTTPResponse(body=BytesIO(), preload_content=False))

    with closing(r2._client("a" * 32, "test-id", "test-only")) as client:
        monkeypatch.setattr(client._endpoint.http_session, "send", capture)
        for header, value in [("IfMatch", '"different"'), ("IfNoneMatch", "*")]:
            client.put_object(Bucket="audit-test", Key="test.txt", Body=b"test", **{header: value})
        for request, name in zip(sent, ["if-match", "if-none-match"]):
            assert name.encode() in request.headers["Authorization"]
            assert request.url == client.meta.endpoint_url + "/audit-test/test.txt"
        assert len(sent) == 2


def test_scheduled_job_recovery_mismatch_and_manual_check(monkeypatch, store, caplog):
    from tests_docstore.test_governance import URL, run
    from core import audit_integrity as integrity, job_loop, log_scans
    if not URL:
        pytest.skip("needs disposable PostgreSQL")
    monkeypatch.setenv("AUDIT_SEAL_KEY", "test-key-" * 6)
    monkeypatch.setattr(integrity, "STATE", dict(integrity.STATE, external_anchor="not configured",
                                                comparisons=[], confirmed_uploads=[], external_anchor_at=None))
    monkeypatch.setattr(integrity, "_SEEN", {})

    async def scenario(db, governance):
        jobs = {}
        monkeypatch.setattr(job_loop, "start", lambda name, interval, callback, *a, **kw:
                            jobs.update({name: (interval, callback)}))
        integrity.start(db, set())
        interval, daily = jobs["audit_verify"]
        assert interval == 24 * 3600
        assert integrity.state()["external_anchor"] == "waiting for first comparison"
        assert integrity.wall_evidence()["comparisons"] == []

        async def findings():
            scan = log_scans.Pass(db, datetime.now(timezone.utc), None)
            return {f["rule"]: f["severity"] for f in await log_scans.trail_integrity(scan)}

        async def advance(label):
            await db.users.insert_one({"id": label})
            await integrity.seal(db, datetime.now(timezone.utc) + timedelta(minutes=5), reconcile=True)
        await advance("one")
        head = (await integrity.verify(db))["head"]
        seed(monkeypatch, store, [head["anchor"]])
        await advance("two")
        store.lost = True
        result = await daily()
        assert result["status"] == "incomplete" and len(store.created) == 1
        assert (await integrity.verify(db))["ok"]
        wall = integrity.wall_evidence()
        assert wall["uploads"] == [] and wall["confirmed_at"] is None
        assert [item["outcome"] for item in wall["comparisons"]] == ["write_uncertain"]
        assert integrity.STATE["last_verify"]["status"] == "incomplete"
        assert (await findings())["trail_unverified"] == "high"
        assert "provider-private-error" not in caplog.text
        store.lost = False
        integrity._SEEN.clear()
        assert (await daily())["ok"] and len(store.created) == 1
        health = integrity.state()
        assert health["external_anchor"] == "confirmed"
        assert "comparisons" not in health and "confirmed_uploads" not in health
        retained = integrity.wall_evidence()["uploads"]
        assert retained == [{"at": "2026-12-15T08:00:00+00:00", "seal": result["head"]["n"]}]
        assert integrity.wall_evidence()["comparisons"][0]["outcome"] == "matched"
        await advance("three")
        assert (await integrity.verify_and_say(db))["ok"] and len(store.created) == 2
        assert (await integrity.verify_and_say(db))["ok"] and len(store.created) == 2
        wall = integrity.wall_evidence()
        assert [row["outcome"] for row in wall["comparisons"][:2]] == ["matched", "published"]
        assert wall["uploads"][1:] == retained
        assert wall["uploads"][0]["seal"] > retained[0]["seal"]
        key = store.created[-1]
        tail = store.data[key].splitlines()[-1]
        store.data[key] = store.data[key].replace(tail, tail.split(b":")[0] + b":" + b"f"*64)
        await advance("four")
        result = await integrity.verify_and_say(db)
        assert result["status"] == "failed" and result["stored_anchor_mismatches"] == 1
        assert (await findings())["trail_tampered"] == "critical"
        assert len(store.created) == 2
        assert integrity.wall_evidence()["comparisons"][0]["outcome"] == "mismatch"
        store.bad_page = True
        for _ in range(2):
            assert (await daily())["status"] == "incomplete"
        failed = integrity.wall_evidence()
        assert failed["confirmed_at"] == wall["confirmed_at"] and failed["uploads"] == wall["uploads"]
        assert len(failed["comparisons"]) == 6 and failed["comparisons"][0]["outcome"] == "read_failed"
    run(monkeypatch, scenario)
