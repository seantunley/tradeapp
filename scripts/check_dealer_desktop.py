"""Exercise the desktop dealer routes against local, intercepted fixtures."""
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright

from check_vehicle_detail_mockup import BASE, PHOTOS, install, launch, state


def with_dealer_lists(context, data, dense=False):
    high = max((cover["price_zar"] for cover in data["covers"]), default=None)
    last = max((cover["updated_at"] for cover in data["covers"] if cover.get("updated_at")), default=None)
    car = {
        **data["sub"],
        "cover_count": 3,
        "open_cover_count": 3,
        "top_cover_zar": high,
        "highest_cover_zar": high,
        "last_cover_at": last,
        "front_photo": f"{BASE}/__mock_photos/front.png",
    }
    draft = {
        "id": "mock-draft",
        "label": "Saved BMW",
        "updated_at": "2026-12-02T09:15:00Z",
        "data": {"wizard_step": 2},
    }
    queue_car = {
        **car,
        "id": "mock-queue",
        "dealer_id": "another-owner",
        "reference": "TA-02500",
        "open_until": "2026-12-12T09:00:00Z",
        "thumbnail": car["front_photo"],
        "can_place_cover": True,
    }
    past_cover = {
        **queue_car,
        "id": "mock-past-cover",
        "reference": "TA-02499",
        "can_place_cover": False,
        "my_cover": {
            "id": "mock-bid",
            "status": "closed",
            "price_zar": 410000,
            "created_at": car["created_at"],
        },
    }
    replies = {
        "/api/submissions/my": {"submissions": [car]},
        "/api/vehicle-page": {"submissions": [car], "total": 1, "limit": 40, "offset": 0, "next_offset": None,
                              "facets": {"all": 1, "progress": 1, "done": 0, "nodeal": 0, "check": 0}},
        "/api/drafts": {"drafts": [draft]},
        "/api/drafts/mock-draft": {"draft": draft},
        "/api/history": {"submissions": [car]},
        "/api/stats/deal-outcomes/page": {
            "period_days": 90,
            "counts": {"pending": 1, "deal_done": 0, "no_deal": 0},
            "percentages": {"deal_done": 0, "no_deal": 0},
            "submissions": [car],
            "total": 1,
            "next_offset": None,
            "auto_expired": False,
        },
        "/api/cover/submissions": {"submissions": [queue_car]},
        "/api/cover/submissions/mock-queue": {
            "submission": {**queue_car, "photos": {key: f"{BASE}/__mock_photos/{file}.png" for key, file in PHOTOS.items()}},
            "can_place_cover": True,
            "feed_until": queue_car["open_until"],
        },
        "/api/cover/submissions/mock-past-cover": {
            "submission": {**past_cover, "photos": {"front_quarter": car["front_photo"]}},
            "my_cover": past_cover["my_cover"],
            "can_place_cover": False,
        },
        "/api/cover/mine": {"submissions": [], "has_more": False},
        "/api/cover/declined-submissions": {"submissions": []},
        "/api/cover/saved-searches": {
            "saved_searches": [{
                "id": "search",
                "name": "Western Cape",
                "alerts": False,
                "channels": [],
                "filters": {"prov": "Western Cape"},
            }],
        },
        "/api/vin-reports/mine": {"orders": []},
        "/api/vin-reports/makes": {"makes": ["BMW"]},
        "/api/rewards/me": {
            "balance": 2400,
            "points_per_voucher": 1000,
            "voucher_value_zar": 100,
            "voucher_provider": "Example",
            "totals": {"earned": 2400, "spent": 0, "refunded": 0},
            "ledger": [],
            "redemptions": [],
        },
        "/api/my-dealership": {"dealership": data["user"]["dealership"]},
        "/api/suppliers": {"categories": ["Tyres"], "suppliers": [{"id": "shop", "name": "Dealer Tyres", "categories": ["Tyres"]}]},
    }
    if dense:
        now = datetime.now(timezone.utc)
        created = (now - timedelta(hours=1)).isoformat()
        end = (now + timedelta(days=2)).isoformat()
        def repeat(item, **extra):
            return [dict(item, **extra, id=f'{item["id"]}-{i}') for i in range(24)]
        own = [car, *repeat(car, created_at=created, feed_until=end)]
        for path in ("/api/submissions/my", "/api/history", "/api/vehicle-page", "/api/stats/deal-outcomes/page"):
            replies[path]["submissions"] = own
        replies["/api/cover/submissions"]["submissions"] += repeat(queue_car, created_at=created, open_until=end)
        replies["/api/drafts"]["drafts"] += repeat(draft)
        replies["/api/vin-reports/mine"]["orders"] = repeat({"id": "vin", "vin": "WBA00000000000001", "make": "BMW",
            "status": "completed", "ordered_at": created})
        replies["/api/suppliers"]["suppliers"] += repeat(replies["/api/suppliers"]["suppliers"][0])

    def route_fixture(route):
        url = urlparse(route.request.url)
        path = url.path
        if path == "/api/submissions/mock-queue/covers" and route.request.method == "POST":
            data["writes"].append(route.request.post_data_json)
            route.fulfill(json={})
            return
        if path == "/api/cover/mine" and parse_qs(url.query).get("all") == ["1"]:
            route.fulfill(json={"submissions": [past_cover], "has_more": False})
            return
        if path in replies:
            route.fulfill(json=replies[path])
        else:
            route.fallback()

    install(context, data)
    context.route("**/api/**", route_fixture)


def contained(page):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"Page overflows at {page.url}"


def visit(page, path, test_id):
    page.goto(f"{BASE}{path}", wait_until="domcontentloaded", timeout=120_000)
    if test_id == "home-todo":
        expect(page.get_by_test_id("dashboard-deals")).to_be_visible(timeout=60_000)
        page.get_by_test_id("dashboard-worklist").click()
    expect(page.get_by_test_id(test_id)).to_be_visible(timeout=60_000)
    contained(page)


def check_scroll_regions(browser):
    context = browser.new_context(viewport={"width": 1440, "height": 720})
    data = state()
    data["covers"] += [dict(data["covers"][0], id=f"scroll-cover-{i}", price_zar=440000 + i) for i in range(25)]
    with_dealer_lists(context, data, dense=True)
    page = context.new_page()

    def locally_scroll(region, header=None):
        expect(region).to_be_visible()
        region.scroll_into_view_if_needed()
        bounds = region.bounding_box()
        assert bounds["height"] > 50, (page.url, bounds)
        assert region.evaluate("el => el.scrollHeight > el.clientHeight"), page.url
        before = header.bounding_box()["y"] if header else None
        page.mouse.move(bounds["x"] + bounds["width"] / 2, bounds["y"] + bounds["height"] / 2)
        page.mouse.wheel(0, 1000)
        page.wait_for_function("el => el.scrollTop > 0", arg=region.element_handle())
        assert page.evaluate("window.scrollY === 0 && document.documentElement.scrollHeight <= innerHeight + 1"), page.url
        if header:
            assert abs(header.bounding_box()["y"] - before) < 1, page.url

    visit(page, "/", "home-todo")
    locally_scroll(page.get_by_test_id("home-worklist-scroll"), page.get_by_role("heading", name="Vehicle worklist"))
    feed = page.get_by_test_id("home-activity-scroll")
    locally_scroll(feed, page.get_by_role("heading", name="Recent activity"))
    work = page.get_by_test_id("home-todo").bounding_box()
    priority = page.get_by_test_id("home-priorities").bounding_box()
    assert abs(work["y"] + work["height"] - priority["y"] - priority["height"]) < 2, (work, priority)
    page.get_by_test_id("vehicle-layout-list").click()
    locally_scroll(page.get_by_test_id("home-table-scroll"), page.get_by_test_id("home-table-head-car"))

    for path, name in [
        ("/get-cover", "current"), ("/cover", "give-table"), ("/submissions", "subs-table"),
        ("/history", "history-table"), ("/deal-outcomes", "outcomes-table"), ("/vin-reports", "vin-table"),
        ("/saved-drafts", "saved-drafts-table"), ("/since", "since-table"), ("/suppliers", "suppliers-list"),
        ("/covers/mock-car", "covers-received-table"),
    ]:
        visit(page, path, name)
        header = page.get_by_test_id(name).get_by_role("columnheader").first
        locally_scroll(page.get_by_test_id(f"{name}-scroll"), header)

    page.set_viewport_size({"width": 960, "height": 540})
    visit(page, "/get-cover", "current")
    locally_scroll(page.get_by_test_id("current-scroll"), page.get_by_test_id("current-head-car"))
    visit(page, "/vehicle/mock-car", "covers")
    locally_scroll(page.get_by_test_id("cover-comparison-scroll"), page.get_by_test_id("covers-head-dealer"))
    context.close()


def check_keyboard_focus(browser):
    """Tab and Shift+Tab at phone widths: every chip in a sideways strip ends up wholly inside it, and the ring of a
    link inside a sentence goes round all of its words (#1003)."""
    context = browser.new_context(viewport={"width": 390, "height": 844}, service_workers="block")
    with_dealer_lists(context, state())
    page = context.new_page()
    for path, first, last in (
        ("/history", "history-chip-All", "history-chip-No Deal Done"),
        ("/submissions", "subs-f-all", "subs-f-done"),
        ("/deal-outcomes", "bucket-pill-pending", "bucket-pill-no_deal"),
    ):
        page.goto(f"{BASE}{path}", wait_until="domcontentloaded", timeout=120_000)
        expect(page.get_by_test_id(first)).to_be_visible(timeout=60_000)
        page.get_by_test_id(first).focus()
        for key, end in (("Tab", last), ("Shift+Tab", first)):
            for _ in range(12):
                page.keyboard.press(key)
                page.wait_for_timeout(50)
                found = page.evaluate("""() => {
                    const el = document.activeElement, r = el.getBoundingClientRect();
                    let p = el.parentElement;
                    while (p && !(p.scrollWidth > p.clientWidth && /auto|scroll/.test(getComputedStyle(p).overflowX))) p = p.parentElement;
                    const s = p ? p.getBoundingClientRect() : { left: 0, right: innerWidth };
                    return [el.dataset.testid, r.left - s.left, s.right - r.right];
                }""")
                assert min(found[1:]) >= -1, (path, key, found)
                if found[0] == end:
                    break
            else:
                raise AssertionError(f"{key} never reached {end} on {path}")
    context.close()
    for width in (360, 1440):
        context = browser.new_context(viewport={"width": width, "height": 844}, service_workers="block")
        context.route("**/api/**", lambda route: route.fulfill(status=401, json={"detail": "Signed out"}))
        page = context.new_page()
        page.goto(f"{BASE}/register", wait_until="domcontentloaded", timeout=120_000)
        link = page.get_by_role("link", name="privacy policy", exact=True)
        expect(link).to_be_visible(timeout=60_000)
        page.evaluate("document.fonts.ready")
        page.keyboard.press("Tab")
        link.focus()
        pieces, words, ring = link.evaluate("""el => {
            const s = getComputedStyle(el, "::after"), range = document.createRange();
            range.selectNodeContents(el);
            const words = range.getBoundingClientRect();
            return [el.getClientRects().length, [words.width, words.height], [parseFloat(s.width), parseFloat(s.height)]];
        }""")
        assert pieces == 1 and all(r > w for r, w in zip(ring, words)), (width, pieces, words, ring)
        context.close()


def check_group_menu(browser):
    """The fullest menu, a dealer group's with every link on, shows the whole daily joke in a short window (#1560)."""
    data = state()
    data["user"].update(dealer_group={
        "id": "group", "name": "Northcliff Premium Pre-Owned Vehicle Group", "dealerships": [{"id": "one", "name": "One"}, {"id": "two", "name": "Two"}]})
    for size in ((1280, 720), (1366, 768), (1440, 900)):
        context = browser.new_context(viewport={"width": size[0], "height": size[1]})
        with_dealer_lists(context, data)
        context.route("**/api/app-config*", lambda route: route.fulfill(json={"features": {"rewards": True, "trading_desk": True}, "latest_version": "1.0.7"}))
        context.route("**/api/trading-desk/access*", lambda route: route.fulfill(json={"receiving": True, "giving": True}))
        page = context.new_page()
        page.goto(f"{BASE}/", wait_until="domcontentloaded", timeout=120_000)
        sidebar = page.get_by_test_id("dealer-sidebar")
        expect(sidebar.get_by_test_id("dealership-switcher")).to_be_visible(timeout=60_000)
        for key in ("home", "tradingDesk", "getCover", "giveCover", "submissions", "myCovers", "history", "alerts", "rewards"):
            expect(sidebar.get_by_test_id(f"web-nav-{key}")).to_be_attached()
        joke = sidebar.get_by_test_id("dad-joke")
        # Two lines each, whatever today's joke is.
        joke.evaluate("""el => { el.children[1].textContent = "Why did the scarecrow win an award this year?";
            el.children[2].textContent = "He was outstanding in his own field."; }""")
        assert joke.evaluate("el => [1, 2].every(i => el.children[i].getBoundingClientRect().height > 30)"), "the joke must wrap"
        box, bar = joke.bounding_box(), sidebar.bounding_box()
        assert box["y"] + box["height"] <= bar["y"] + bar["height"], (size, box, bar)
        for key in ("settings", "sign-out"):
            button = sidebar.get_by_test_id(f"web-nav-{key}")
            button.scroll_into_view_if_needed()
            expect(button).to_be_in_viewport(ratio=1)
        for key in ("help", "settings"):  # each shares its line with a small button, and keeps its whole name (#1551)
            name = sidebar.get_by_test_id(f"web-nav-{key}").locator("div").last
            assert name.evaluate("el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().height < 25"), (size, key)
        sidebar.get_by_test_id("web-nav-collapse").click()
        expect(joke).to_have_count(0)
        assert sidebar.bounding_box()["width"] == 56
        sidebar.get_by_test_id("web-nav-collapse").click()
        expect(joke).to_be_visible()
        sidebar.get_by_test_id("web-nav-settings").click()
        expect(page.get_by_test_id("dealer-setting-vin-reports")).to_be_visible()
        context.close()


def main():
    with sync_playwright() as p:
        browser = launch(p)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        data = state()
        with_dealer_lists(context, data)
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        visit(page, "/", "home-todo")
        expect(page.get_by_test_id("dealer-sidebar")).to_be_visible()
        expect(page.get_by_test_id("web-nav-home")).to_have_attribute("aria-current", "page")
        expect(page.get_by_test_id("web-nav-home")).to_have_css("display", "flex")
        sidebar = page.get_by_test_id("dealer-sidebar")
        expect(sidebar.get_by_text("Signed in as")).to_be_visible()
        expect(sidebar.get_by_role("link", name="My Valuations")).to_be_visible()
        joke = sidebar.get_by_test_id("dad-joke").bounding_box()
        help_row = sidebar.get_by_role("button", name="Help & support").bounding_box()
        assert 0 <= help_row["y"] - joke["y"] - joke["height"] <= 14
        settings_row = sidebar.get_by_test_id("web-nav-settings").bounding_box()
        assert settings_row["y"] > help_row["y"]
        sign_out = sidebar.get_by_role("button", name="Sign out").bounding_box()
        assert sign_out["y"] == settings_row["y"] and sign_out["x"] >= settings_row["x"] + settings_row["width"]
        expect(page.get_by_test_id("web-nav-profile")).to_have_css("display", "flex")
        choose = page.get_by_test_id("home-choose-mock-car")
        give = page.get_by_test_id("home-give-mock-queue")
        expect(choose).to_be_visible()
        expect(give).to_be_visible()
        assert abs(choose.bounding_box()["y"] - give.bounding_box()["y"]) < 1
        photo = page.get_by_test_id("home-photo-mock-car").locator('[style*="background-image"]')
        expect(photo).to_have_css("background-size", "cover")
        expect(page.get_by_test_id("home-recent-activity")).to_be_visible()
        expect(page.get_by_test_id("home-pipeline")).to_be_visible()
        expect(page.get_by_test_id("home-performance")).to_have_count(0)
        expect(page.get_by_text("Awaiting valuation", exact=False)).to_have_count(0)
        start_url = page.url
        page.get_by_test_id("web-nav-profile").click()
        profile = page.get_by_test_id("dealer-profile-dialog")
        expect(profile.get_by_test_id("profile-sections")).to_be_visible()
        profile.get_by_role("tab", name="Security").click()
        profile.get_by_test_id("profile-password").click()
        password = page.get_by_test_id("password-current")
        expect(password).to_be_visible()
        password.focus()
        expect(password).to_be_focused()
        page.get_by_test_id("password-cancel").click()
        expect(password).to_be_hidden()
        expect(profile).to_be_visible()
        page.keyboard.press("Escape")
        expect(profile).to_have_count(0)
        expect(page.get_by_test_id("web-nav-profile")).to_be_focused()
        page.get_by_test_id("web-nav-help").click()
        help_dialog = page.get_by_test_id("dealer-help-dialog")
        expect(help_dialog.get_by_test_id("faq-search")).to_be_visible()
        page.keyboard.press("Escape")
        expect(help_dialog).to_have_count(0)
        page.get_by_test_id("web-nav-settings").click()
        settings = page.get_by_test_id("dealer-settings-dialog")
        expect(settings.get_by_test_id("dealer-settings-sign-out")).to_be_visible()
        page.keyboard.press("Escape")
        expect(settings).to_have_count(0)
        assert page.url == start_url
        layout = page.get_by_role("group", name="Vehicle layout")
        layout.get_by_role("button", name="List view", exact=True).click()
        expect(page.get_by_test_id("home-table")).to_be_visible()
        page.get_by_test_id("home-table-sort-feed").click()
        expect(page.get_by_test_id("home-table-head-feed")).to_have_attribute("aria-sort", "ascending")
        page.get_by_test_id("home-table-sort-feed").press("Enter")
        expect(page.get_by_test_id("home-table-head-feed")).to_have_attribute("aria-sort", "descending")
        layout.get_by_role("button", name="Grid view", exact=True).click()
        page.get_by_test_id("home-search").fill("no matching vehicle")
        expect(page.get_by_text("No vehicles match these filters.")).to_be_visible()
        page.get_by_test_id("web-nav-getCover").click()
        expect(page.get_by_test_id("get-cover")).to_be_visible()
        current = page.get_by_test_id("current-row-mock-car")
        current_photo = current.get_by_test_id("vehicle-row-photo")
        expect(current_photo).to_have_css("width", "100px")
        expect(current_photo).to_have_css("height", "64px")
        assert 84 <= current.bounding_box()["height"] < 120
        expect(page.get_by_test_id("current-head-activity")).to_have_text("Last activity")
        expect(page.get_by_test_id("all-valuations")).to_be_visible()
        page.get_by_test_id("current-sort-hi").click()
        expect(page.get_by_test_id("current-head-hi")).to_have_attribute("aria-sort", "ascending")
        layout.get_by_role("button", name="Grid view", exact=True).click()
        expect(page.get_by_test_id("current-block-mock-car")).to_be_visible()
        expect(page.get_by_test_id("current-block-sort")).to_have_value("hi")
        page.reload(wait_until="domcontentloaded")
        expect(page.get_by_test_id("current-block-mock-car")).to_be_visible(timeout=45000)
        layout.get_by_role("button", name="List view", exact=True).click()
        expect(current).to_be_visible()
        expect(page.get_by_test_id("stage-phone")).to_be_visible()
        page.get_by_test_id("mode-cam").click()
        expect(page.get_by_test_id("start-camera")).to_be_visible()
        page.get_by_test_id("mode-phone").click()
        expect(page.get_by_test_id("send-scan-link")).to_be_visible()
        registration = page.get_by_test_id("enter-reg").bounding_box()
        vin = page.get_by_test_id("enter-vin").bounding_box()
        assert registration and vin and vin["x"] > registration["x"] and abs(vin["y"] - registration["y"]) < 1
        drafts = page.get_by_role("group", name="Draft actions")
        expect(drafts.get_by_role("button", name="Saved drafts (1)")).to_be_visible()
        resume = drafts.get_by_test_id("resume-draft")
        expect(resume).to_have_text("Resume draft")
        assert resume.bounding_box()["y"] < page.get_by_test_id("enter-it").bounding_box()["y"]
        assert page.get_by_test_id("enter-it").bounding_box()["x"] > page.get_by_test_id("read-disc").bounding_box()["x"]
        resume.click()
        expect(page.get_by_test_id("step-2")).to_have_attribute("aria-current", "step")
        page.get_by_test_id("web-nav-submissions").click()
        expect(page.get_by_test_id("subs-open-mock-car")).to_be_visible()
        # My Valuations switches to the compact photo below 1536px.
        page.set_viewport_size({"width": 1600, "height": 900})
        submission_photo = page.get_by_test_id("subs-table-row-mock-car").get_by_test_id("vehicle-row-photo")
        expect(submission_photo).to_have_css("width", "152px")
        expect(submission_photo).to_have_css("height", "88px")
        assert page.get_by_test_id("subs-table-row-mock-car").bounding_box()["height"] >= 120
        expect(page.get_by_role("columnheader", name="Submitted").get_by_text("Submitted")).to_have_css("font-size", "14px")
        expect(page.get_by_test_id("subs-table-head-submitted")).to_have_attribute("aria-sort", "descending")
        page.get_by_test_id("subs-table-sort-submitted").click()
        expect(page.get_by_test_id("subs-table-head-submitted")).to_have_attribute("aria-sort", "ascending")
        page.set_viewport_size({"width": 1440, "height": 900})
        layout = page.get_by_role("group", name="Vehicle layout")
        layout.get_by_role("button", name="Grid view", exact=True).click()
        submission_block = page.get_by_test_id("subs-block-mock-car")
        expect(submission_block.get_by_text("Highest cover")).to_be_visible()
        page.reload(wait_until="domcontentloaded")
        expect(submission_block).to_be_visible(timeout=45000)
        expect(layout.get_by_role("button", name="Grid view", exact=True)).to_have_attribute("aria-pressed", "true")
        submission_block.click()
        expect(page.get_by_test_id("covers-row-ocean")).to_be_visible()
        page.get_by_test_id("web-nav-submissions").click()
        expect(submission_block).to_be_visible()
        layout.get_by_role("button", name="List view", exact=True).click()
        page.get_by_test_id("subs-open-mock-car").click()
        expect(page.get_by_test_id("covers-row-ocean")).to_be_visible()
        cover_rows = page.get_by_test_id("covers").locator('[data-testid^="covers-row-"]')
        descending = cover_rows.evaluate_all("(rows) => rows.map(row => row.dataset.testid)")
        assert len(descending) > 1
        page.get_by_test_id("covers-sort-amount").click()
        expect(page.get_by_test_id("covers-head-amount")).to_have_attribute("aria-sort", "ascending")
        assert cover_rows.evaluate_all("(rows) => rows.map(row => row.dataset.testid)") == descending[::-1]
        page.get_by_test_id("web-nav-giveCover").click()
        row = page.get_by_test_id("give-table-row-mock-queue")
        expect(row).to_be_visible()
        feed_photo = row.get_by_test_id("vehicle-row-photo")
        expect(feed_photo).to_have_css("width", "100px")
        expect(feed_photo).to_have_css("height", "64px")
        assert 84 <= row.bounding_box()["height"] < 120
        expect(row.get_by_text("Cover needed")).to_be_visible()
        expect(row.get_by_text("TransUnion")).to_be_visible()
        expect(row.get_by_text("R 420 000", exact=True)).to_have_css("font-size", "15px")
        expect(row.get_by_text("Western Cape", exact=True)).to_have_css("font-size", "12px")
        page.get_by_test_id("give-filters").click()
        for filter_id in ("give-prov", "give-body", "give-band-any", "give-reports"):
            expect(page.get_by_test_id(filter_id)).to_be_visible()
        page.keyboard.press("Escape")
        layout.get_by_role("button", name="Grid view", exact=True).click()
        give_block = page.get_by_test_id("give-block-mock-queue")
        expect(give_block.get_by_text("R 420 000", exact=True)).to_be_visible()
        expect(give_block.get_by_text("R 465 000", exact=True)).to_be_visible()
        page.get_by_test_id("give-sort").click()
        expect(page.get_by_test_id("give-sort-left")).to_be_visible()
        page.keyboard.press("Escape")
        give_block.click()
        expect(give_block).to_have_attribute("aria-expanded", "true")
        expect(page.get_by_test_id("cover-value")).to_be_visible()
        give_block.click()
        expect(give_block).to_have_attribute("aria-expanded", "false")
        expect(page.get_by_test_id("cover-value")).to_have_count(0)
        layout.get_by_role("button", name="List view", exact=True).click()
        row.click()
        expect(row).to_have_attribute("aria-expanded", "true")
        photo = page.get_by_test_id("give-open-photos")
        cover = page.get_by_test_id("cover-value")
        thumbnail = page.get_by_role("button", name="Photo 1: Front Quarter").locator('[style*="background-image"]')
        expect(thumbnail).to_have_css("background-size", "contain")
        dial = page.get_by_test_id("give-table-open-mock-queue").get_by_test_id("cover-comparison-gauge")
        expect(dial.locator('circle[stroke="#FFFFFF"]')).to_be_visible()
        expect(dial.get_by_text("—", exact=True)).to_be_visible()
        expect(photo).to_have_text("Photos (5)")
        assert cover.bounding_box()["x"] > photo.bounding_box()["x"]
        photo.click()
        photos = page.get_by_test_id("give-photos-sheet")
        expect(photos).to_be_visible()
        photos.get_by_role("button", name="Next photo").click()
        expect(photos.get_by_text("2 of 5", exact=False)).to_be_visible()
        page.keyboard.press("Escape")
        expect(photos).to_be_hidden()
        cover.fill("415000")
        page.get_by_role("button", name="Add R 1 000").click()
        expect(cover).to_have_value("416 000")
        expect(page.get_by_text("-1.0%")).to_be_visible()
        page.get_by_test_id("cover-give").click()
        expect(page.get_by_test_id("confirm-cover")).to_be_visible()
        assert data["writes"] == []
        page.get_by_test_id("confirm-cover").click()
        expect(page.get_by_test_id("give-flash")).to_be_visible()
        assert data["writes"] == [{"price_zar": 416000}]
        row.click()
        # Check the full desktop detail layout at its reference width.
        page.set_viewport_size({"width": 1920, "height": 940})
        page.get_by_test_id("give-open-reports").click()
        expect(page.get_by_test_id("reports-sheet")).to_be_visible()
        expect(page.get_by_test_id("cover-vehicle-details")).to_be_visible()
        details = page.get_by_test_id("cover-vehicle-details")
        expect(details.get_by_text("48 200 km")).to_be_visible()
        for label in ("VIN", "Plate", "Engine no."):  # in view, with nothing to open (#1530)
            expect(details.get_by_text(label, exact=True)).to_be_visible()
        expect(page.get_by_test_id("cover-condition-panels")).to_be_visible()
        page.keyboard.press("Escape")
        bid = page.get_by_test_id("cover-panel").bounding_box()
        listings = page.get_by_test_id("cover-live-listings").bounding_box()
        bottom = page.get_by_test_id("cover-condition-panels").bounding_box()
        gallery = page.get_by_test_id("cover-vehicle-gallery").bounding_box()
        details_box = details.bounding_box()
        # The photo beside the cover form, both in full on the first screen; the details and listings under them (#1530).
        assert abs(gallery["y"] - bid["y"]) < 1 and abs(gallery["height"] - bid["height"]) < 1
        assert gallery["x"] + gallery["width"] < bid["x"] and bid["y"] + bid["height"] <= page.viewport_size["height"]
        assert abs(details_box["y"] - listings["y"]) < 1 and details_box["y"] > gallery["y"] + gallery["height"]
        assert bottom["y"] > details_box["y"] + details_box["height"]
        page.set_viewport_size({"width": 1440, "height": 900})
        page.get_by_test_id("web-nav-giveCover").click()
        expect(row).to_be_visible()
        page.get_by_test_id("give-searches").click()
        page.get_by_role("button", name="Run search").click()
        expect(page.get_by_test_id("give-table-row-mock-queue")).to_be_visible()
        sidebar = page.get_by_test_id("dealer-sidebar")
        expect(sidebar.get_by_role("link", name="VIN reports")).to_have_count(0)
        expect(sidebar.get_by_role("link", name="Recent activity")).to_have_count(0)
        sidebar.get_by_test_id("web-nav-settings").click()
        page.get_by_test_id("dealer-setting-vin-reports").click()
        expect(sidebar.get_by_test_id("web-nav-settings")).to_have_attribute("aria-current", "location")
        page.get_by_role("button", name="Order report", exact=True).click()
        expect(page.get_by_test_id("vin-form")).to_be_visible()
        expect(page.get_by_text("Order summary")).to_be_visible()
        visit(page, "/rewards", "rewards-balance")
        page.get_by_role("button", name="Redeem voucher", exact=True).click()
        expect(page.get_by_test_id("voucher-email")).to_be_visible()
        visit(page, "/profile", "profile-sections")
        page.get_by_role("tab", name="Security").click()
        expect(page.get_by_test_id("profile-security")).to_be_visible()
        visit(page, "/history", "history-table")
        page.get_by_test_id("history-tf-all").click()
        history_photo = page.get_by_test_id("history-table-row-mock-car").get_by_test_id("vehicle-row-photo")
        expect(history_photo).to_have_css("width", "152px")
        expect(history_photo).to_have_css("height", "88px")
        page.get_by_test_id("history-table-sort-top").click()
        layout.get_by_role("button", name="Grid view", exact=True).click()
        expect(page.get_by_test_id("history-block-mock-car")).to_be_visible()
        expect(page.get_by_test_id("history-block-sort")).to_have_value("top")
        page.get_by_test_id("history-tab-given").click()
        given_block = page.get_by_test_id("history-given-block-mock-bid")
        expect(given_block.get_by_text("Closed", exact=True)).to_be_visible()
        layout.get_by_role("button", name="List view", exact=True).click()
        given_row = page.get_by_test_id("history-given-row-mock-bid")
        expect(given_row.get_by_test_id("vehicle-row-photo")).to_have_css("width", "152px")
        given_row.click()
        expect(page.get_by_test_id("cover-panel")).to_be_visible()
        single_thumb = page.get_by_role("button", name="Photo 1: Front Quarter")
        expect(single_thumb.locator('[style*="background-image"]')).to_have_css("background-size", "contain")
        expect(page.get_by_role("button", name="Next photo")).to_have_count(0)
        single_thumb.click()
        expect(page.get_by_test_id("give-photos-sheet").get_by_text("1 of 1", exact=False)).to_be_visible()
        page.keyboard.press("Escape")
        visit(page, "/deal-outcomes", "outcomes-table")
        expect(page.get_by_test_id("outcomes-table-row-mock-car").get_by_test_id("vehicle-row-photo")).to_have_css("width", "152px")
        layout.get_by_role("button", name="Grid view", exact=True).click()
        expect(page.get_by_test_id("outcomes-block-mock-car")).to_be_visible()
        layout.get_by_role("button", name="List view", exact=True).click()
        page.set_viewport_size({"width": 1024, "height": 800})
        visit(page, "/", "home-todo")
        page.get_by_test_id("home-give-mock-queue").click()
        expect(page.get_by_test_id("cover-panel")).to_be_visible()
        contained(page)
        for path, marker in (
            ("/", "home-todo"), ("/since", "since-page"), ("/get-cover", "current"),
            ("/submissions", "subs-table"), ("/cover", "give-table"),
            ("/covers/mock-car", "covers-received-table"), ("/history", "history-table"), ("/deal-outcomes", "outcomes-table"),
            ("/submit", "submit-desktop"), ("/suppliers", "suppliers-list"), ("/more", "more"),
            ("/privacy", "privacy-nav-0"), ("/support", "faq-search"),
        ):
            page.set_viewport_size({"width": 1024, "height": 800})
            visit(page, path, marker)
            expect(page.get_by_test_id("dealer-sidebar")).to_be_visible()
            page.set_viewport_size({"width": 960, "height": 800})
            expect(page.get_by_test_id(marker)).to_be_visible()
            expect(page.get_by_test_id("dealer-sidebar")).to_be_visible()
            if path in ("/submissions", "/cover", "/get-cover", "/history", "/deal-outcomes"):
                preview = page.get_by_test_id("vehicle-row-photo")
                compact = path in ("/cover", "/get-cover")
                expect(preview).to_have_css("width", "68px" if compact else "100px")
                expect(preview).to_have_css("height", "48px" if compact else "60px")
            if path == "/cover":
                row.click()
                place = page.get_by_test_id("cover-give")
                expect(place).to_be_visible()
                place.scroll_into_view_if_needed()
                assert place.evaluate("(el) => el.getBoundingClientRect().right") <= row.evaluate("(el) => el.getBoundingClientRect().right")
                contained(page)
            contained(page)
        page.set_viewport_size({"width": 390, "height": 844})
        visit(page, "/", "home-page")
        expect(page.get_by_test_id("dealer-sidebar")).to_have_count(0)
        assert not errors, errors
        context.close()
        check_scroll_regions(browser)
        check_keyboard_focus(browser)
        check_group_menu(browser)
        browser.close()
        print("PASS: desktop dealer workflows, local table and feed scrolling, fixed window, short desktop and phone layouts, keyboard focus")


if __name__ == "__main__":
    main()
