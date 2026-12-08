"""#160: a projection is applied in Postgres, so excluded fields (photos) never leave the database, and the result is
exactly what applying the projection in Python to the whole document gives. Also: the list thumbnail."""
import asyncio
import docstore
import base64
import io
import itertools
import os
import uuid

import pytest

URL = os.environ.get("DATABASE_URL")
db_only = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")

PHOTO = "BIGPHOTO" * 50
DOCS = [
    {"id": "a", "at": "2026-11-01", "n": 5, "photos": {"front": PHOTO}, "deal": {"done": True, "price": 100}},
    {"id": "b", "at": "2026-11-02", "n": 2.0, "photos": {"front": PHOTO, "rear": PHOTO}, "tags": ["x"]},
    {"id": "c", "at": "2026-11-03", "n": [1, 9], "photos": {}, "deal": [{"price": 50}]},
    {"id": "d", "n": None, "deal": None},
    {"id": "e", "at": "2026-11-05", "big": 1e20, "small": 5e-05},   # exponent form: read whole, still a float
    {"id": "f", "s": "a\x00b"},                                      # NUL: read whole
]
FILTERS = [{}, {"n": {"$gte": 2}}, {"photos.front": {"$exists": True}}, {"deal.price": {"$gte": 60}},
           {"$or": [{"tags": "x"}, {"n": None}]}, {"id": {"$in": ["e", "f"]}}]
PROJECTIONS = [
    {"_id": 0, "photos": 0}, {"photos": 0}, {"_id": 0, "photos": 0, "deal.price": 0}, {"_id": 0, "id": 1, "n": 1},
    {"id": 1, "deal.done": 1}, {"_id": 0, "id": 1, "big": 1, "small": 1, "s": 1}, {"_id": 0}, None,
]
SORTS = [None, [("at", -1)], [("n", 1)]]


@db_only
def test_projection_in_sql_matches_python(monkeypatch):
    from docstore import AsyncIOMotorClient, _match, _project, _sorted
    loaded: list[str] = []
    real_load = docstore._load
    monkeypatch.setattr(docstore, "_load", lambda raw: (loaded.append(raw), real_load(raw))[1])

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        coll = db.things
        problems = []
        try:
            await coll.insert_many([dict(d) for d in DOCS])
            everything = await coll.find({}).to_list(None)
            for flt, proj, spec in itertools.product(FILTERS, PROJECTIONS, SORTS):
                full = [d for d in everything if _match(d, flt)]
                if spec:
                    full = _sorted(full, spec)
                expected = [_project(dict(d), proj) for d in full]
                for limit in (0, 2):
                    cur = coll.find(flt, proj)
                    if spec:
                        cur = cur.sort(spec)
                    if limit:
                        cur = cur.limit(limit)
                    loaded.clear()
                    got = await cur.to_list(None)
                    if got != (expected[:limit] if limit else expected):
                        problems.append((flt, proj, spec, limit, got))
                    # (a filter on photos needs them in Python to re-check the match, so those reads keep them)
                    if (proj and proj.get("photos") == 0 and "photos" not in repr(flt)
                            and any(PHOTO in raw for raw in loaded)):
                        problems.append(("photos left the database", flt, proj, spec, limit))
            e = await coll.find_one({"id": "e"}, {"_id": 0, "photos": 0})
            assert isinstance(e["big"], float) and e["big"] == 1e20
            return problems
        finally:
            pool = await client._pool.get()
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()
            await docstore.close_loop_pools()  # the app's shared clients too

    assert asyncio.run(go()) == []


@db_only
def test_a_real_photo_never_leaves_the_database(monkeypatch):
    """#177 review: the exponent check once matched ordinary base64 ("<digit>e<digit>" hundreds of times in one
    photo), so photo rows were read whole. A real, noisy 1200x800 JPEG must stay in Postgres under {"photos": 0},
    and a row with a genuine exponent number is still read whole, keeping its float."""
    from docstore import AsyncIOMotorClient
    from PIL import Image
    out = io.BytesIO()
    Image.frombytes("RGB", (1200, 800), os.urandom(1200 * 800 * 3)).save(out, "JPEG", quality=90)
    photo = "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode()
    assert len(photo) > 500_000
    loaded: list[str] = []
    real_load = docstore._load
    monkeypatch.setattr(docstore, "_load", lambda raw: (loaded.append(raw), real_load(raw))[1])

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        try:
            await db.subs.insert_many([{"id": "p", "price": 1.5, "photos": {"front": photo}},
                                       {"id": "x", "big": 1e20, "photos": {"front": photo}}])
            loaded.clear()
            plain = await db.subs.find_one({"id": "p"}, {"_id": 0, "photos": 0})
            plain_raws = list(loaded)
            odd = await db.subs.find_one({"id": "x"}, {"_id": 0, "photos": 0})
            return plain, plain_raws, odd
        finally:
            pool = await client._pool.get()
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()
            await docstore.close_loop_pools()  # the app's shared clients too

    plain, plain_raws, odd = asyncio.run(go())
    assert plain == {"id": "p", "price": 1.5}
    assert plain_raws and not any(photo[100:200] in raw for raw in plain_raws)  # the photo stayed in Postgres
    assert odd == {"id": "x", "big": 1e20} and isinstance(odd["big"], float)    # exponent: read whole, still exact


def _jpeg(w, h) -> str:
    from PIL import Image
    out = io.BytesIO()
    Image.new("RGB", (w, h), (200, 30, 30)).save(out, "JPEG")
    return "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode()


def test_thumbnail():
    from PIL import Image
    from core.storage import THUMBNAIL_EDGE, thumbnail
    big = _jpeg(2000, 1500)
    thumb = thumbnail({"front": big})
    assert thumb.startswith("data:image/jpeg;base64,") and len(thumb) < len(big)
    with Image.open(io.BytesIO(base64.b64decode(thumb.split(",", 1)[1]))) as im:
        assert max(im.size) == THUMBNAIL_EDGE and im.size == (480, 360)
    link = "https://res.cloudinary.com/tradeapp/image/upload/front.jpg"
    assert thumbnail({"front": link}) == link                                       # links are kept as they are
    assert thumbnail({"front": "data:image/jpeg;base64,AAAA"}) is None               # 1x1 placeholder: no photo
    assert thumbnail({"front": "x" * 600, "rear": big}).startswith("data:image/jpeg")  # undecodable: next slot
    assert thumbnail(None) is None and thumbnail({}) is None
