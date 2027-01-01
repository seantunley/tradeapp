"""Regression tests for interrupted marketplace pagination. No live calls."""
import asyncio
import os
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from services import live_listings as ll, market_queue as queue


class InterruptedPages(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, AUTOTRADER_FIRST_PAGE_ONLY="0"))

    async def test_two_later_refusals_keep_valid_results(self):
        criteria = ll.Criteria(2019, 2024, "Petrol", "Automatic")
        row = {"url": "https://www.autotrader.co.za/car-for-sale/volkswagen/t-cross/1",
               "year": 2022, "variant": "1.0 TSI", "fuel": "Petrol", "transmission": "Automatic"}
        rows = [row, row, {**row, "url": row["url"] + "2", "year": 2017}]
        with patch.object(ll.net, "fetch", side_effect=[b"page one", ll.SiteUnavailable("503"),
                                                       ll.SiteUnavailable("503")]) as fetch, \
                patch.object(ll, "parse_autotrader", return_value=(rows, 68, 3)):
            data = await ll._fetch("autotrader", "Volkswagen", "T-Cross", criteria, archive=False)
        self.assertEqual(fetch.await_count, 3)
        self.assertFalse(data["_complete"])
        self.assertEqual(data["total_on_site"], 68)
        self.assertEqual(data["left_out"]["duplicate"], 1)
        self.assertEqual(data["left_out"]["year"], 1)
        public = queue._public(data, "autotrader")
        state, answer = queue._answer("D" + queue.encode_result(public), "autotrader")
        self.assertEqual(state, "ok")
        self.assertTrue(answer["partial_pages"])
        self.assertEqual([r["url"] for r in answer["listings"]], [row["url"]])

    async def test_first_page_refusal_stops(self):
        with patch.object(ll.net, "fetch", side_effect=ll.SiteUnavailable("403")) as fetch:
            with self.assertRaises(ll.SiteUnavailable):
                await ll._fetch("autotrader", "Volkswagen", "T-Cross", ll.Criteria(2019, 2024))
            fetch.assert_awaited_once()

    async def test_no_false_zero_after_partial_read(self):
        with patch.object(ll.net, "fetch", side_effect=[b"page", httpx.ReadTimeout("timeout")]), \
                patch.object(ll, "parse_autotrader", return_value=([], 31, 2)):
            with self.assertRaises(ll.SiteUnavailable):
                await ll._fetch("autotrader", "Volkswagen", "T-Cross", ll.Criteria(2019, 2024))

    async def test_autotrader_preserves_later_success(self):
        with patch.object(ll.net, "fetch", side_effect=[b"one", ll.Busy("pause"), b"three"]), \
                patch.object(ll, "parse_autotrader", side_effect=[([1], 100, 3), ([3], 100, 3)]):
            got = await ll._autotrader("Volkswagen", "T-Cross", ll.Criteria(2019, 2024))
        self.assertEqual(got, ([1, 3], 100, None))

    async def test_cancellation_and_unexpected_errors_propagate(self):
        for error in (asyncio.CancelledError(), RuntimeError("unexpected")):
            with self.assertRaises(type(error)):
                await ll._autotrader_pages(([1], 3), AsyncMock(side_effect=error), 2)

    async def test_coverage_requires_agreement(self):
        for count, expected in [(2, True), (3, False), (None, False)]:
            got = await ll._autotrader_pages(([1], 2), AsyncMock(return_value=([2], count)), 2)
            self.assertIs(got[2], expected)

    async def test_partial_card_survives_unavailable_wider_search(self):
        first = {"status": "ok", "partial_pages": True, "total_on_site": 71,
                 "figures": {"count": 0, "close": 2}}
        with patch.object(ll, "search", side_effect=[first, {"status": "unavailable"}]):
            result = await ll.search_own_year_first("autotrader", "Volkswagen", "T-Cross",
                                                    ll.Criteria(2019, 2024), 2022, card=True)
        self.assertEqual(result, first)

    async def test_one_page_mode_preserves_totals_and_single_page_accuracy(self):
        with patch.dict(os.environ, AUTOTRADER_FIRST_PAGE_ONLY="1"):
            for pages, total, exact in [(3, 68, None), (1, 1, True)]:
                with patch.object(ll.net, "fetch", return_value=b"one") as fetch, \
                        patch.object(ll, "parse_autotrader", return_value=([1], total, pages)):
                    got = await ll._autotrader("Volkswagen", "T-Cross", ll.Criteria(2019, 2024))
                self.assertEqual(got, ([1], total, exact))
                fetch.assert_awaited_once()
