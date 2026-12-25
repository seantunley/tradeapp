"""Exercise the real Trading desk UI against local, synthetic dealer responses."""
import os
import re
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from check_vehicle_detail_mockup import BASE, install, launch, state


BMW = {"id": "mock-car", "year_registered": 2022, "make_name": "BMW", "model_name": "320d", "mileage": 48200,
       "tu_values_trade": 420000, "tu_values_retail": 470000, "open_until": "2026-12-14T12:00:00Z", "open_amounts": [[410000, 1], [425000, 1], [435000, 1]],
       "reference": "TA-02418", "thumbnail": f"{BASE}/__mock_photos/front.png", "open_cover_count": 3,
       "top": {"amount": 435000, "dealer": "Ocean View Motors"}, "activity_complete": True,
       "latest_placement": {"kind": "placed", "at": "2026-12-10T11:00:00Z", "amount": 425000}}
REVISION = {"cover_id": "metro", "kind": "raised", "dealer": "Ocean View Motors", "previous": 425000,
            "amount": 435000, "at": "2026-12-10T14:42:00Z"}
BMW.update(latest=REVISION, latest_revision=REVISION)
HILUX = {"id": "hilux-desk", "year_registered": 2023, "make_name": "Toyota", "model_name": "Hilux 2.8 GD-6",
         "reference": "TA-02421", "mileage": 36800, "dealership_province": "Western Cape", "can_place_cover": True,
         "open_until": "2026-12-10T15:30:00Z", "thumbnail": f"{BASE}/__mock_photos/hilux.jpg", "has_trust_report": True,
         "value_estimate": {"trade": 510000, "answered": True}, "my_cover": {"id": "own-hilux", "price_zar": 495000, "status": "active"}}


def fixture(context, *, can_give=True, enabled=True):
    data = state()
    install(context, data)
    photo = Path(__file__).resolve().parents[1] / "mobile/assets/images/stock/hilux-white.jpg"
    context.route("**/__mock_photos/hilux.jpg", lambda route: route.fulfill(path=str(photo), content_type="image/jpeg"))
    extra = [{"id": f"extra-{i}", "reference": f"TA-{i:05}", "year_registered": 2021, "make_name": "Volkswagen",
              "model_name": "Polo GTI", "activity_complete": True, "listed_at": "2026-12-10T10:00:00Z"} for i in range(16)]
    responses = {"receiving": [BMW, *extra], "mode": None, "version": 1, "writes": [], "requests": []}

    def desk(route):
        key = route.request.url.split("?", 1)[0].rsplit("/", 1)[-1]
        responses["requests"].append(key)
        if key == "access":
            return route.fulfill(json={"receiving": enabled, "giving": enabled and can_give})
        if key == responses["mode"]:
            return route.fulfill(status=503, json={"detail": "Synthetic transport failure"})
        if key == "deadlines":
            none = {"count": 0, "value": 0}
            return route.fulfill(json={"submissions": [{**HILUX, "group": "soon"}], "total": 1, "next_offset": None, "changes_at": None,
                                       "facets": {"all": 1, "standing": 1, "history": 0}, "groups": {"soon": 1},
                                       "figures": {"standing": {"count": 1, "value": 495000}, "soon": none, "off": none, "accepted": none}})
        cars = responses["receiving"] if key == "receiving" else [HILUX]
        return route.fulfill(json={"submissions": cars, "next": None, "truncated": False})

    context.route("**/api/trading-desk/**", desk)
    context.route("**/api/app-config", lambda route: route.fulfill(json={"features": {"trading_desk": True}}))
    context.route("**/api/changes", lambda route: route.fulfill(json={"version": f"a.{responses['version']:x}"}))
    context.route("**/api/cover/submissions/hilux-desk", lambda route: route.fulfill(json={"submission": HILUX,
        "can_place_cover": True, "my_cover": HILUX["my_cover"], "feed_until": HILUX["open_until"]}))
    context.on("request", lambda request: responses["writes"].append(request.url)
               if request.method in ("POST", "PUT", "PATCH", "DELETE") and re.search(r"/(covers|deal|decline)(?:/|$)", request.url) else None)
    return data, responses


def open_desk(context):
    page = context.new_page()
    page.on("pageerror", lambda error: print(f"Browser error: {error}", flush=True))
    page.clock.set_fixed_time("2026-12-10T14:48:00Z")
    page.goto(f"{BASE}/trading-desk", wait_until="domcontentloaded", timeout=120000)
    page.add_style_tag(content="#error-toast { pointer-events: none !important; }")
    expect(page.get_by_test_id("information-trading-desk")).to_be_visible(timeout=35000)
    expect(page.get_by_test_id("desk-receiving-row-mock-car")).to_be_visible()
    return page


def main():
    out = Path(os.environ["TRADEAPP_DESK_SCREENSHOTS"]) if "TRADEAPP_DESK_SCREENSHOTS" in os.environ else None
    with sync_playwright() as p:
        browser = launch(p)
        context = browser.new_context(viewport={"width": 1366, "height": 768}, reduced_motion="reduce")
        _, responses = fixture(context)
        page = open_desk(context)
        print("Opened the enabled desk from its direct route.")
        owner = page.get_by_test_id("desk-receiving-row-mock-car")
        other = page.get_by_test_id("desk-giving-row-hilux-desk")
        menu_links = page.get_by_role("navigation", name="Dealer navigation").get_by_role("link")
        expect(menu_links.get_by_text("Trading desk", exact=True)).to_be_visible()
        assert menu_links.all_text_contents()[1:4] == ["Home", "Trading desk", "Get cover"]
        # The board (#1544): every cover against trade, the highest, the last change and the closing time on one row.
        expect(owner.get_by_test_id("value-line-cover")).to_have_count(3)
        for text in ("R 435 000", "+3.6%", "Raised R 10 000", "6 min ago", "3d 21h"):
            expect(owner).to_contain_text(text)
        for text in ("42m", "R 495 000", "−2.9%", "Estimated"):
            expect(other).to_contain_text(text)
        expect(other.get_by_test_id("value-line")).to_have_count(0)
        panels = [page.get_by_test_id(f"desk-pane-{pane}").bounding_box() for pane in ("receiving", "giving")]
        assert 1.2 < panels[0]["width"] / panels[1]["width"] < 1.45  # the receiving side has more to show
        assert panels[0]["x"] < panels[1]["x"] and panels[0]["y"] == panels[1]["y"]
        assert owner.evaluate("element => getComputedStyle(element).flexDirection") == "row"
        expect(page.get_by_text("Live", exact=True)).to_be_visible(timeout=15000)
        if out:
            page.screenshot(path=out / "information-trading-desk-desktop.png")

        owner.focus()
        page.keyboard.press("Enter")
        expect(page).to_have_url(re.compile(r"/vehicle/mock-car\?.*from=trading-desk"))
        expect(page.get_by_test_id("vehicle-detail-desktop")).to_be_visible()
        expect(page.get_by_test_id("covers-row-metro")).to_be_visible()
        expect(page.get_by_test_id("cover-trading-desk")).to_have_count(0)
        page.go_back()
        expect(owner).to_be_focused()
        owner.click()
        page.get_by_role("link", name="Back to Trading desk").click()
        expect(owner).to_be_focused()

        receiving_scroll = page.get_by_test_id("desk-scroll-receiving")
        receiving_scroll.evaluate("el => el.scrollTop = 340")
        page.wait_for_function("document.querySelector('[data-testid=desk-scroll-receiving]').scrollTop > 300")
        responses["receiving"] = [responses["receiving"][-1], *responses["receiving"][:-1]]
        responses["version"] += 1
        expect(page.get_by_test_id("desk-show-updates-receiving")).to_be_visible(timeout=15000)
        assert receiving_scroll.evaluate("el => el.scrollTop") >= 300
        page.get_by_test_id("desk-show-updates-receiving").click()
        assert receiving_scroll.locator('[data-testid^="desk-receiving-row-"]').first.get_attribute("data-testid") == "desk-receiving-row-extra-15"

        responses["mode"] = "giving"
        page.get_by_test_id("desk-refresh-giving").click()
        expect(page.get_by_test_id("desk-pane-giving")).to_contain_text("Refresh failed")
        expect(other).to_be_visible()
        expect(page.get_by_text("Live", exact=True)).to_have_count(0)
        responses["mode"] = None
        page.get_by_test_id("desk-refresh-giving").click()
        expect(page.get_by_text("Live", exact=True)).to_be_visible()
        page.get_by_test_id("desk-feed-deadlines").click()
        expect(page.get_by_test_id("feed-deadlines")).to_be_visible()
        page.keyboard.press("Escape")

        page.set_viewport_size({"width": 1024, "height": 768})
        expect(page.get_by_test_id("desk-tabs-giving")).to_be_visible()
        expect(other).to_be_hidden()
        page.get_by_test_id("desk-tabs-giving").click()
        expect(other).to_be_visible()
        if out:
            page.screenshot(path=out / "information-trading-desk-tablet.png")
        page.set_viewport_size({"width": 390, "height": 844})
        expect(other).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
        search = page.get_by_test_id("desk-search-giving").bounding_box()
        sort = page.get_by_test_id("desk-sort-giving").bounding_box()
        assert search["y"] + search["height"] <= sort["y"] or search["x"] + search["width"] <= sort["x"]
        if out:
            page.screenshot(path=out / "information-trading-desk-phone.png")
        other.click()
        expect(page).to_have_url(re.compile(r"/cover/hilux-desk\?.*from=trading-desk"))
        expect(page.get_by_test_id("cover-panel").get_by_text("You covered R 495 000", exact=True)).to_be_visible()
        page.get_by_test_id("cover-back").click()
        expect(other).to_be_focused()
        page.get_by_test_id("desk-tabs-receiving").click()
        owner.click()
        expect(page.get_by_test_id("vehicle-status")).to_be_visible()
        expect(page.get_by_test_id("cover-trading-desk")).to_have_count(0)
        page.get_by_role("button", name="Back to Trading desk").click()
        expect(owner).to_be_focused()
        assert responses["writes"] == []
        context.close()

        restricted = browser.new_context(viewport={"width": 1366, "height": 768})
        _, restricted_responses = fixture(restricted, can_give=False)
        limited = open_desk(restricted)
        expect(limited.get_by_test_id("desk-pane-giving")).to_have_count(0)
        expect(limited.get_by_test_id("desk-feed-deadlines")).to_have_count(0)
        assert "giving" not in restricted_responses["requests"]
        restricted.close()
        disabled = browser.new_context(viewport={"width": 1366, "height": 768})
        _, disabled_responses = fixture(disabled, enabled=False)
        off = disabled.new_page()
        off.goto(f"{BASE}/trading-desk")
        expect(off.get_by_text("Trading desk is unavailable for this dealership.")).to_be_visible()
        expect(off.get_by_role("link", name="Trading desk", exact=True)).to_have_count(0)
        assert disabled_responses["requests"] == ["access"]
        browser.close()
        print("Verified desktop, tablet, and phone layouts, links, focus restoration, partial refresh, and feature access.")


if __name__ == "__main__":
    main()
