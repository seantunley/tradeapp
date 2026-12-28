"""Shared test helpers."""
import os
import sys

import pytest

os.environ.setdefault("APP_ENV", "test")  # tests are not production (see core.config)
# No try of the next TransUnion guide, so a test counts the same paid calls on any date (#1593; its own tests
# switch it on).
os.environ.setdefault("TU_NEXT_GUIDE_FROM_DAY", "32")
# What core.config requires, for test modules that import the app at load time (test_operations.py).
for _key, _value in (("DB_NAME", "unused"), ("JWT_SECRET", "test-only"), ("ADMIN_PASSWORD", "test-only")):
    os.environ.setdefault(_key, _value)

# Most tests write straight to a test database without the server's audit hook. The data layer refuses that unless
# the process says so by name (#324); test_unaudited_writes.py takes this away to prove the refusal.
import docstore  # noqa: E402
docstore.allow_unaudited("test suite: writes to an isolated test database")


@pytest.fixture(autouse=True)
def no_listing_site_is_ever_read(monkeypatch):
    """No test reaches a real listing site (PR #371 review): the market estimate reads them on its own, so every
    request through services.live_listings_net is refused here unless a test installs its own client. The app's own
    client is kept (its settings are tested); only where it sends is replaced."""
    import httpx
    from services import live_listings_net as net

    def refuse(request):
        raise httpx.ConnectError("tests never reach a real site", request=request)
    monkeypatch.setattr(net, "_http", None)  # restored after the test
    net.client()._transport = httpx.MockTransport(refuse)


@pytest.fixture(autouse=True)
def fresh_anonymous_refusal_minute():
    """Each test starts a fresh minute of anonymous refusals (#311): one test's refused request must not stop the
    next test's identical one from being recorded."""
    governance = sys.modules.get("governance")
    if governance is not None:
        if governance._anon.get("timer") is not None:
            governance._anon["timer"].cancel()
        governance._anon.update(minute=-1, seen=set(), repeats=0, overflow=0, timer=None)


def use_test_db(monkeypatch, db):
    """Point the whole app at the test database: every module that holds the app's `db` (server, core, routes,
    pdf modules). Patching module by module misses code that has moved. A module first loaded inside an earlier test
    holds that test's database, so any of the kind is replaced, not only the app's own."""
    import server
    app_db = server.db
    for mod in list(sys.modules.values()):
        if isinstance(getattr(mod, "db", None), type(app_db)):
            monkeypatch.setattr(mod, "db", db)


def pytest_runtest_logstart(nodeid, location):
    """On CI, name each test as it starts (quiet mode prints a dot only once it finishes), so a hang names itself
    in the log next to the faulthandler stack dump (PR #100)."""
    if os.environ.get("CI"):
        sys.__stderr__.write(f"START {nodeid}\n")
        sys.__stderr__.flush()


@pytest.fixture
def sent(monkeypatch):
    """Every statement sent to PostgreSQL, BEGIN, SAVEPOINT and COMMIT included: each is one round trip (#1444)."""
    import asyncpg
    out, wire = [], asyncpg.connection.Connection
    query, simple = wire._do_execute, wire.execute

    async def on_query(self, sql, *args, **kwargs):
        out.append(sql)
        return await query(self, sql, *args, **kwargs)

    async def on_simple(self, sql, *args, **kwargs):
        if not args:  # with arguments it goes through _do_execute
            out.append(sql)
        return await simple(self, sql, *args, **kwargs)
    monkeypatch.setattr(wire, "_do_execute", on_query)
    monkeypatch.setattr(wire, "execute", on_simple)
    return out
