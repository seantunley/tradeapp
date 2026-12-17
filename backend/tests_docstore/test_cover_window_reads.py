"""Bound transferred media even when the eligible pool is much larger than the cover window."""
import asyncio
import json
import re

import docstore


def test_cover_thumbnails_stop_at_the_window_and_refill_in_order():
    class Rows:
        def __init__(self, reject):
            self.reject = reject
            self.requests = []

        async def fetch(self, sql, *args):
            assert "ORDER BY rank DESC, seq" in sql
            count = int(re.search(r"LIMIT (\d+)", sql)[1])
            offset = args[-1]
            self.requests.append((offset, count))
            return [{"raw": json.dumps({"id": i, "live": i not in self.reject, "thumbnail": "picture"})}
                    for i in range(offset, min(20_000, offset + count))]

    async def read(conn):
        return await docstore.Collection._read_sorted(conn, {"live": True}, "FROM cars", [], "rank DESC", 501,
                                                      {"_id": 0, "id": 1, "thumbnail": 1})

    ordinary = Rows(set())
    assert [r["id"] for r in asyncio.run(read(ordinary))] == list(range(501))
    assert ordinary.requests == [(0, 501)]
    filtered = Rows({0, 50, 500})
    assert [r["id"] for r in asyncio.run(read(filtered))] == [i for i in range(504) if i not in filtered.reject]
    assert filtered.requests == [(0, 501), (501, 64)]
