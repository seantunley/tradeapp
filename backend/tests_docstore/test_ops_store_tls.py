"""DS-02 (5 December 2026 audit): the operations database follows the business database's TLS rule. In production
its URL needs exactly one sslmode=verify-full and no overrides (string containment let
`sslmode=verify-full&sslmode=disable` through, which asyncpg reads as no TLS), and the pool is given a verifying
SSL context explicitly, so nothing in the URL can weaken it."""
import asyncio
import ssl

import pytest

GOOD = "postgresql://u:p@ops.example/ops?sslmode=verify-full"


@pytest.fixture
def production(monkeypatch):
    import core.config  # noqa: F401  (loaded as a test run, before APP_ENV says production)
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.delenv("APP_ECONOMY_MODE", raising=False)
    monkeypatch.setenv("DATABASE_URL", "postgresql://u:p@business.example/app?sslmode=verify-full")


def test_ambiguous_or_weakened_urls_are_refused(production):
    from core.operations_store import _url_problem
    assert _url_problem(GOOD) is None
    for bad in ("postgresql://u:p@ops.example/ops",
                "postgresql://u:p@ops.example/ops?sslmode=require",
                "postgresql://u:p@ops.example/ops?sslmode=verify-full&sslmode=disable",
                "postgresql://u:sslmode=verify-full@ops.example/ops",                 # the text in the password
                "postgresql://u:p@ops.example/ops?application_name=sslmode=verify-full",
                "postgresql://u:p@ops.example/ops?sslmode=verify-full&sslrootcert=/tmp/any.pem",
                "postgresql://u:p@ops.example/ops?sslmode=verify-full&ssl=false"):
        assert "sslmode=verify-full" in (_url_problem(bad) or ""), bad


def test_the_pool_gets_a_verifying_ssl_context(production, monkeypatch):
    from core import operations_store as ops
    seen = {}

    async def create_pool(url, **kwargs):
        seen.update(kwargs)
        raise ConnectionRefusedError("stop here")
    monkeypatch.setattr(ops.asyncpg, "create_pool", create_pool)
    monkeypatch.setenv("OPS_DATABASE_URL", GOOD)
    with pytest.raises(ConnectionRefusedError):
        asyncio.run(ops.OperationsStore().connect())
    ctx = seen["ssl"]
    assert ctx.verify_mode == ssl.CERT_REQUIRED and ctx.check_hostname
