"""DS-02 (5 December 2026 audit): the operations database follows the business database's TLS rule. In production
its URL needs exactly one sslmode=verify-full and no overrides (string containment let
`sslmode=verify-full&sslmode=disable` through, which asyncpg reads as no TLS), and the pool is given a verifying
SSL context explicitly, so nothing in the URL can weaken it."""
import asyncio
import ssl
from datetime import datetime, timedelta, timezone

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


@pytest.mark.parametrize("trusted", [False, True], ids=["unknown-issuer", "wrong-hostname"])
def test_operations_pool_rejects_bad_peer_before_authentication(production, monkeypatch, tmp_path, trusted):
    """Real asyncpg and TLS. A loopback peer answers only the PostgreSQL SSLRequest."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from core.operations_store import OperationsStore

    host = "other.invalid" if trusted else "ops.invalid"
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, host)])
    now = datetime.now(timezone.utc)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(minutes=5)).not_valid_after(now + timedelta(hours=1))
            .add_extension(x509.SubjectAlternativeName([x509.DNSName(host)]), critical=False)
            .sign(key, hashes.SHA256()))
    pem, private = tmp_path / "server.pem", tmp_path / "server.key"
    pem.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    private.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                          serialization.NoEncryption()))
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(pem, private)
    if trusted:
        monkeypatch.setenv("SSL_CERT_FILE", str(pem))

    async def peer(reader, writer):
        try:
            assert await reader.readexactly(8) == bytes.fromhex("0000000804d2162f")
            writer.write(b"S")
            await writer.start_tls(tls, ssl_handshake_timeout=3)
        except (ConnectionError, ssl.SSLError):
            pass  # expected: the client refused the test peer
        finally:
            writer.close()

    async def scenario():
        loop = asyncio.get_running_loop()
        resolve = loop.getaddrinfo

        async def loopback(host, port, **kwargs):
            assert host == "ops.invalid"
            return await resolve("127.0.0.1", port, **kwargs)

        async with await asyncio.start_server(peer, "127.0.0.1", 0) as server:
            port = server.sockets[0].getsockname()[1]
            monkeypatch.setattr(loop, "getaddrinfo", loopback)
            monkeypatch.setenv("OPS_DATABASE_URL", f"postgresql://u:p@ops.invalid:{port}/ops?sslmode=verify-full")
            store = OperationsStore()
            with pytest.raises(ssl.SSLCertVerificationError) as rejected:
                await store.connect()
            assert rejected.value.verify_code == (62 if trusted else 18)
            assert store.pool is None

    asyncio.run(scenario())
