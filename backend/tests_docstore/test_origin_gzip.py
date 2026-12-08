"""#558: the API compresses at the origin, so Railway's egress to the Cloudflare Worker is gzip, not raw JSON.
Through the real app and its whole middleware stack: JSON over 1 KB is gzipped (level 5, Content-Length kept);
small answers, PDFs and images are sent as they are; the no-store and security headers are unchanged either way."""
import asyncio
import os
import zlib

import httpx
import pytest
from fastapi.responses import JSONResponse, Response

pytestmark = pytest.mark.skipif(not os.environ.get("DATABASE_URL"), reason="DATABASE_URL not set (server imports need it)")

BIG = {"cars": [{"id": f"sub-{i}", "make_name": "Volkswagen", "model_name": "Polo Vivo", "status": "pending"}
                for i in range(200)]}
PDF = b"%PDF-1.7\n" + b"0" * 8000
PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 8000
PREFIX = "/api/test-gzip-558"


@pytest.fixture
def app():
    os.environ.setdefault("JWT_SECRET", "test-only")
    os.environ.setdefault("ADMIN_PASSWORD", "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    import server
    routes = {
        "big": lambda: JSONResponse(BIG),
        "small": lambda: JSONResponse({"version": 7}),
        "pdf": lambda: Response(PDF, media_type="application/pdf"),
        "png": lambda: Response(PNG, media_type="image/png"),
    }
    before = list(server.app.router.routes)
    for name, endpoint in routes.items():
        server.app.add_api_route(f"{PREFIX}/{name}", endpoint, methods=["GET"])
    yield server.app
    server.app.router.routes[:] = before


def _get(app, name, encoding="gzip"):
    async def go():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as api:
            return await api.get(f"{PREFIX}/{name}", headers={"Accept-Encoding": encoding})
    return asyncio.run(go())


def _headers_intact(res, json=True):
    h = res.headers
    assert h["cache-control"] == "private, no-store, max-age=0"
    assert h["x-content-type-options"] == "nosniff" and h["x-frame-options"] == "DENY"
    assert h["referrer-policy"] == "no-referrer"
    assert ("content-security-policy" in h) is json


def test_large_json_is_gzipped_with_its_length_and_headers(app):
    res = _get(app, "big")  # httpx decodes .content; Content-Length is the size on the wire
    assert res.status_code == 200 and res.json() == BIG
    assert res.headers["content-encoding"] == "gzip" and "accept-encoding" in res.headers["vary"].lower()
    sent, plain = int(res.headers["content-length"]), len(res.content)
    assert sent < plain / 5, (sent, plain)  # one body with its length, not a chunked stream
    _headers_intact(res)


def test_client_without_gzip_gets_plain_json(app):
    res = _get(app, "big", encoding="identity")
    assert "content-encoding" not in res.headers and res.json() == BIG
    _headers_intact(res)


def test_small_json_pdfs_and_images_are_sent_as_they_are(app):
    small, pdf, png = (_get(app, n) for n in ("small", "pdf", "png"))
    for res, body in ((small, b'{"version":7}'), (pdf, PDF), (png, PNG)):
        assert res.status_code == 200 and "content-encoding" not in res.headers
        assert res.content == body and int(res.headers["content-length"]) == len(body)
    _headers_intact(small)
    _headers_intact(pdf, json=False)
    _headers_intact(png, json=False)


def test_level_five_is_what_is_sent(app):
    """Moderate CPU on the single worker: the stack sends exactly what zlib level 5 makes of the body."""
    async def go():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as api:
            async with api.stream("GET", f"{PREFIX}/big", headers={"Accept-Encoding": "gzip"}) as res:
                return b"".join([chunk async for chunk in res.aiter_raw()]), res
    wire, res = asyncio.run(go())
    plain = JSONResponse(BIG).body
    c = zlib.compressobj(5, zlib.DEFLATED, 16 + zlib.MAX_WBITS)
    assert zlib.decompress(wire, 16 + zlib.MAX_WBITS) == plain
    assert len(wire) == len(c.compress(plain) + c.flush()) == int(res.headers["content-length"])
