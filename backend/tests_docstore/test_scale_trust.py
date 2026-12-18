"""#1320. No network, real credentials or running Redis needed."""
import asyncio
import base64
import os
import ssl
import subprocess

import httpx
import pytest

from core import scale_store


def test_cache_certificate_is_local_to_both_redis_pools(monkeypatch, tmp_path):
    monkeypatch.delenv("SSL_CERT_FILE", raising=False)
    monkeypatch.delenv("SSL_CERT_DIR", raising=False)
    monkeypatch.setenv("TRADEAPP_SCALE_REDIS_URL", "rediss://:example@store.invalid")
    monkeypatch.setenv("TRADEAPP_SCALE_NAMESPACE", "test-trust")
    monkeypatch.delenv("CACHE_CERT_B64", raising=False)
    assert "ssl_ca_data" not in scale_store._options()
    public = set(httpx.create_ssl_context().get_ca_certs(binary_form=True))
    assert public
    pem = subprocess.check_output([
        "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", os.devnull,
        "-subj", "/CN=Disposable cache CA", "-addext", "basicConstraints=critical,CA:TRUE",
        "-days", "1",
    ], cwd=tmp_path, stderr=subprocess.DEVNULL)
    private_ca = ssl.PEM_cert_to_DER_cert(pem.decode("ascii"))
    monkeypatch.setenv("CACHE_CERT_B64", base64.encodebytes(pem).decode("ascii"))

    async def check():
        try:
            for client in (scale_store.redis_client(), scale_store.wake_client()):
                connection = client.connection_pool.make_connection()
                context = connection.ssl_context.get()
                assert context.check_hostname and context.verify_mode == ssl.CERT_REQUIRED
                assert private_ca in context.get_ca_certs(binary_form=True)
            assert "SSL_CERT_FILE" not in os.environ and "SSL_CERT_DIR" not in os.environ
            web = httpx.create_ssl_context()
            assert web.check_hostname and web.verify_mode == ssl.CERT_REQUIRED
            assert set(web.get_ca_certs(binary_form=True)) == public
            assert private_ca not in public
        finally:
            await scale_store.close()

    asyncio.run(check())


@pytest.mark.parametrize("url,encoded", [
    ("rediss://:example@store.invalid", "not-valid-base64"),
    ("rediss://:example@store.invalid", "bm90LWEtY2VydA=="),
    ("redis://localhost", "bm90LWEtY2VydA=="),
])
def test_bad_cache_settings_do_not_leak(monkeypatch, url, encoded):
    monkeypatch.setenv("TRADEAPP_SCALE_REDIS_URL", url)
    monkeypatch.setenv("TRADEAPP_SCALE_NAMESPACE", "test-trust")
    monkeypatch.setenv("CACHE_CERT_B64", encoded)
    with pytest.raises(RuntimeError, match="Invalid scale store configuration") as exc:
        scale_store._options()
    assert "example" not in str(exc.value) and encoded not in str(exc.value)
