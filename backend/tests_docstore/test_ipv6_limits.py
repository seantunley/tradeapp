"""#1459: limits and blocks count an IPv6 visitor by its /64 network. One home, phone or server holds the whole /64, so
a limit on the full address never bites. The audit trail and allowlists keep the full address."""
import time

import pytest

from test_api_core import pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_threat import CONFIRM, detection_on, strong, with_governance  # noqa: F401  (detection_on: an autouse fixture)


def visitor(n, net="2001:4860:1:2"):
    return {"X-Forwarded-For": f"{net}:{n:x}::1"}


@pytest.mark.parametrize("given, counted", [
    ("203.0.113.7", "203.0.113.7"), ("2001:4860:1:2:aaaa::1", "2001:4860:1:2::"), ("2001:4860:1:2::", "2001:4860:1:2::"),
    ("2001:4860:1:3::1", "2001:4860:1:3::"), ("::ffff:203.0.113.7", "203.0.113.7"), ("", ""), ("unknown", "unknown"),
    ("not:an:address", "not:an:address")])
def test_the_address_a_limit_counts(given, counted):
    import governance
    assert governance.limit_ip(given) == counted


def test_changing_address_inside_one_network_does_not_escape_the_sign_in_limit(monkeypatch):
    async def scenario(api, tokens, db):
        from core import login_guard

        async def attempt(n, net):  # a different account each time: only the address limit applies
            return (await api.post("/api/auth/login", headers=visitor(n, net),
                                   json={"email": f"nobody{n}@example.com", "password": "Wrong-Horse-1"})).status_code
        monkeypatch.setattr(login_guard, "MAX_PER_IP", 3)
        same = [await attempt(n, "2001:4860:1:2") for n in range(5)]
        other = await attempt(9, "2001:4860:1:3")
        return same, other

    same, other = run(monkeypatch, scenario)
    assert same == [401, 401, 401, 429, 429] and other == 401


def test_the_reset_link_limit_counts_the_network_too(monkeypatch):
    async def scenario(api, tokens, db):
        return [(await api.post("/api/auth/reset-password", headers=visitor(n),
                                json={"token": "nope", "new_password": "Another-Horse-22"})).status_code for n in range(6)]

    assert run(monkeypatch, scenario) == [400, 400, 400, 400, 400, 429]


def test_a_blocked_address_blocks_its_network_and_can_be_released(monkeypatch):
    async def scenario(api, tokens, db):
        from core import threat
        url = "/api/operations/security/addresses/2001:4860:1:2:5::1/"
        done = (await api.post(url + "block", headers=strong(), json=CONFIRM)).json()
        same = (await api.get("/api/app-config", headers=visitor(7))).status_code
        other = (await api.get("/api/app-config", headers=visitor(7, "2001:4860:1:3"))).status_code
        audit = await db.audit_events.find_one({"event": "security.address_blocked"}, {"_id": 0})
        await api.post(url + "release", headers=strong(), json=CONFIRM)
        after = threat.blocked("ip:2001:4860:1:2::", time.time())
        return done, same, other, str(audit), after

    done, same, other, audit, after = with_governance(monkeypatch, scenario)
    assert done["ip"] == "2001:4860:1:2::" and (same, other) == (429, 200) and after is False
    assert "2001:4860:1:2::/64" in audit
