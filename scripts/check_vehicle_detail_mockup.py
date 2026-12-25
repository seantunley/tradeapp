"""Render the real Expo route with intercepted local fixtures (never a live dealer account).
Start Expo with --web --no-dev --localhost --port 8081 and
EXPO_PUBLIC_WEB_SESSION_COOKIE=true EXPO_PUBLIC_BACKEND_URL=http://localhost:8081.
Then: CHROMIUM_PATH=/path/to/chromium python scripts/check_vehicle_detail_mockup.py
Requires Python Playwright and Pillow. No outgoing calls or dealer contact actions are sent.
"""
from io import BytesIO
from PIL import Image
import copy
import json
import os
import sys
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect
BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8081"
assert urlparse(BASE).hostname in ("localhost", "127.0.0.1")
OUT = Path(__file__).resolve().parents[1] / "docs/design/vehicle-detail-mockup"
FIXTURES = OUT / "fixtures"
USER = {"id": "mock-owner", "role": "dealer", "email": "mock@example.test", "name": "Cape Town Motors", "is_manager": True, "is_cover_agent": True, "is_pricing_agent": True, "dealership_id": "mock-dealer", "dealership": {"id": "mock-dealer", "name": "Cape Town Motors", "province": "Western Cape"}, "dealer_info": {"first_name": "Cape", "last_name": "Town", "phone": ""}}
SUB = {"id": "mock-car", "dealer_id": "mock-owner", "dealership_id": "mock-dealer", "reference": "TA-02418", "status": "priced", "price": 420000, "year": 2022, "year_registered": 2022, "make_name": "BMW", "model_name": "320d", "derivative_name": "", "mileage": 48200, "transmission": "Automatic", "fuel_type": "Diesel", "colour": "Silver", "service_history": "Full Service History with Agents", "dealership_province": "Western Cape", "created_at": "2026-12-02T07:14:00Z", "priced_at": "2026-12-02T07:16:00Z", "feed_until": "2026-12-02T13:38:00Z", "tu_values_fetched_at": "2026-12-02T07:16:00Z", "tu_values_trade": 420000, "tu_values_retail": 465000, "report_orders": [], "price_history": [], "reconditioning_items": [], "deal": {}}
COVERS = [
    {"id": "ocean", "price_zar": 435000, "agent_name": "Ocean View Motors", "agent_dealership_name": "Ocean View Motors", "updated_at": "2026-12-02T07:27:00Z"},
    {"id": "metro", "price_zar": 425000, "agent_name": "Thabo Nkosi", "agent_dealership_name": "Metro Auto Traders", "updated_at": "2026-12-02T07:11:00Z"},
    {"id": "city", "price_zar": 410000, "agent_name": "City Wheels", "agent_dealership_name": "City Wheels", "updated_at": "2026-12-02T06:56:00Z"},
]
for c in COVERS:
    c.update(status="active", agent_phone="+27000000000")
PHOTOS = {"front_quarter": "front", "front": "rear", "driver_side": "side", "rear": "interior", "interior": "seat"}
def state():
    return {"user": copy.deepcopy(USER), "sub": copy.deepcopy(SUB), "covers": copy.deepcopy(COVERS), "writes": []}
def install(context, data):
    def api(route):
        req = route.request
        path = urlparse(req.url).path
        value = {}
        if path == "/api/auth/me": value = {"user": data["user"]}
        elif path == "/api/app-config": value = {"features": {"rewards": True}, "latest_version": "1.0.7"}
        elif path == "/api/submissions/mock-car/media": value = {"media": {"photos": {} if data.get("no_photos") else {k: f"{BASE}/__mock_photos/{v}.png" for k, v in PHOTOS.items()}}}
        elif path == "/api/submissions/mock-car/covers": value = {"covers": data["covers"]}
        elif path == "/api/submissions/mock-car/deal" and req.method == "PATCH":
            body = req.post_data_json
            data["writes"].append(body)
            data["sub"]["deal"] = {**body, "updated_at": "2026-12-02T07:30:00Z"}
            value = {"deal": data["sub"]["deal"]}
        elif path == "/api/submissions/mock-car": value = {"submission": data["sub"]}
        elif path == "/api/live-listings": value = {"status": "ok", "car": {}, "listings": []}
        elif path.endswith("/valuation.pdf"):
            data["pdf"] = True
            route.fulfill(status=200, content_type="application/pdf", body=b"%PDF-1.4\n%%EOF")
            return
        elif path.endswith("/market-values"): value = {"status": "ok", "trade": 420000, "retail": 465000}
        elif path.endswith("/trust-report/sections"): value = {"sections": [], "arriving": False}
        elif "cartrust" in path: value = {"report": None}
        route.fulfill(status=200, content_type="application/json", body=json.dumps(value))
    context.route("**/api/**", api)
    context.route("**/__mock_photos/*.png", lambda r: r.fulfill(path=str(FIXTURES / urlparse(r.request.url).path.split("/")[-1]), content_type="image/png"))
    # A cookie-session build keeps only a session reference (web:<32 hex>:<32 hex>); any other value is discarded as stale.
    context.add_init_script("if (location.protocol.startsWith('http')) { localStorage.setItem('app.auth.token', JSON.stringify('web:' + 'a'.repeat(32) + ':' + 'b'.repeat(32))); localStorage.setItem('app.theme', JSON.stringify('dark')); }")
def launch(p):
    args = ["--no-sandbox"] if sys.platform == "win32" else ["--no-sandbox", "--disable-dev-shm-usage"]
    return p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"), headless=True, args=args)
def opened(browser, data, width=1536, height=900):
    context = browser.new_context(viewport={"width": width, "height": height}, reduced_motion="reduce", service_workers="block")
    install(context, data)
    page = context.new_page()
    page.clock.set_fixed_time("2026-12-02T07:14:00Z")
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(BASE + "/vehicle/mock-car", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_text("BMW", exact=False).first).to_be_visible(timeout=120000)
    page.evaluate("document.fonts.ready")
    page.wait_for_timeout(1000)
    return context, page, errors

def capture(page, name):
    Image.open(BytesIO(page.screenshot(type="png"))).save(OUT / f"{name}.webp", lossless=True, method=6)

def equal_panels(page):
    panels = page.locator('[data-testid="vehicle-market"], [data-testid="vehicle-recon"], [data-testid="vehicle-reports"]')
    boxes = panels.evaluate_all("(elements) => elements.map(el => el.getBoundingClientRect().toJSON())")
    assert len(boxes) == 3
    for axis in ("y", "width", "height"):
        assert max(box[axis] for box in boxes) - min(box[axis] for box in boxes) < 1, boxes

def picture(page):
    """Every block's place, and the text sizes, in the page's own units: the page is drawn for a 1280 window and scaled whole (#1530)."""
    return page.evaluate("""() => {
        const root = document.querySelector('[data-testid="vehicle-detail-desktop"]'), r = root.getBoundingClientRect();
        const scale = r.width / (1280 - 200), out = [];
        for (const id of ['vehicle-header', 'vehicle-valuation', 'vehicle-gallery', 'vehicle-hero', 'covers', 'vehicle-facts', 'submission-timeline',
            'vehicle-market', 'vehicle-recon', 'vehicle-reports', 'highest-cover', 'covers-row-ocean']) {
            const el = document.querySelector(`[data-testid="${id}"]`), b = el.getBoundingClientRect();
            out.push([id, (b.x - r.x) / scale, b.y / scale, b.width / scale, b.height / scale]);
        }
        return out; }""")

def same_picture(page):
    """A laptop and a wide screen show one arrangement in two sizes (owner, 25 Dec 2026)."""
    first = None
    for width, height in ((1280, 720), (1440, 900), (1536, 900), (1920, 1080)):
        page.set_viewport_size({"width": width, "height": height})
        page.wait_for_timeout(400)
        now = picture(page)
        first = first or now
        for a, b in zip(first, now):
            assert all(abs(x - y) <= 4 for x, y in zip(a[1:], b[1:])), (width, a, b)  # a browser rounds each line of text

def whole_photo(browser):
    """A photo close to 3 to 2 keeps its ends (#1535 review): each edge of it carries its own colour, 20 px deep."""
    edges = {"left": (255, 0, 0), "right": (0, 255, 0), "top": (0, 0, 255), "bottom": (255, 255, 0)}
    for width, height in ((1000, 600), (1000, 750), (750, 1000)):
        photo = Image.new("RGB", (width, height), (90, 90, 90))
        photo.paste(edges["left"], (0, 20, 20, height - 20))
        photo.paste(edges["right"], (width - 20, 20, width, height - 20))
        photo.paste(edges["top"], (0, 0, width, 20))
        photo.paste(edges["bottom"], (0, height - 20, width, height))
        body = BytesIO()
        photo.save(body, "PNG")
        context = browser.new_context(viewport={"width": 1440, "height": 900}, reduced_motion="reduce", service_workers="block")
        install(context, state())
        context.route("**/__mock_photos/*.png", lambda route: route.fulfill(body=body.getvalue(), content_type="image/png"))
        page = context.new_page()
        page.goto(BASE + "/vehicle/mock-car", wait_until="domcontentloaded")
        expect(page.get_by_test_id("vehicle-thumb-photo").first).to_be_attached(timeout=30000)  # they follow the large photo
        page.wait_for_timeout(300)
        shown = Image.open(BytesIO(page.screenshot(clip=page.get_by_test_id("vehicle-hero").bounding_box()))).convert("RGB")
        colours = {colour: count for count, colour in shown.getcolors(shown.width * shown.height)}
        for side, colour in edges.items():
            assert colours.get(colour, 0) > 500, f"The {side} edge of a {width} by {height} photo is cut off"
        context.close()

def valuation_positions(page):
    strip = page.get_by_test_id("desktop-valuation")
    origin = strip.bounding_box()
    trade, retail = [strip.get_by_test_id(f"valuation-{key}").bounding_box() for key in ("trade", "retail")]
    assert abs(trade["y"] - retail["y"]) < 1
    return (trade["x"] - origin["x"], retail["x"] - origin["x"], trade["y"] - origin["y"])

def tips_in_full(page, keys=("trade", "retail")):
    """Each open explanation lies inside the scroll area, and nothing is drawn over it (to_be_visible misses both)."""
    for key in keys:
        page.get_by_test_id(f"valuation-{key}").get_by_role("button").focus()
        tip = page.get_by_test_id("desktop-valuation").get_by_role("tooltip")
        expect(tip).to_be_visible()
        page.wait_for_timeout(100)  # placed after it is measured
        problem = tip.evaluate("""(el) => {
            const t = el.getBoundingClientRect(), a = document.querySelector('[data-testid="vehicle-detail-scroll"]').getBoundingClientRect();
            if (t.top < a.top || t.bottom > a.bottom || t.left < a.left || t.right > a.right) return `cut off: ${JSON.stringify(t)}`;
            // inside the rounded corners
            for (let x = t.left + 12; x < t.right - 12; x += 8) for (let y = t.top + 4; y < t.bottom; y += 8) {
                const top = document.elementFromPoint(x, y);
                if (top !== el && !el.contains(top)) return `covered at ${x},${y} by ${top?.textContent}`;
            }
            return null; }""")
        assert not problem, (page.viewport_size, key, problem)
        page.evaluate("document.activeElement.blur()")

def main():
    with sync_playwright() as p:
        browser = launch(p)
        data = state()
        data["sub"].update(
            vin="WBA00000000000001",
            reconditioning_items=[{"category": "Tyres", "area": "Front", "amount_zar": 3200}],
            price_history=[{"action": "offer", "new_price": 420000, "at": "2026-12-02T07:16:00Z"}],
        )
        context, page, errors = opened(browser, data, 1536, 459)
        expect(page.get_by_test_id("covers-row-ocean")).to_be_visible(timeout=30000)
        page.wait_for_function("Array.from(document.images).every(i => i.complete)")
        capture(page, "rendered-1536x459")
        assert page.get_by_test_id("dealer-sidebar").bounding_box()["x"] == 0
        expect(page.get_by_test_id("web-nav-submissions")).to_have_attribute("aria-current", "page")
        for width, height in [(1536, 900), (1920, 1080), (1440, 900), (1280, 720), (1180, 720), (1024, 768), (960, 600)]:
            page.set_viewport_size({"width": width, "height": height})
            page.wait_for_timeout(200)
            if width in (1536, 1280, 1024):
                capture(page, f"rendered-{width}x{height}")
            assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), f"Overflow at {width}"
            page.wait_for_timeout(300)
            tips_in_full(page)
        same_picture(page)
        page.set_viewport_size({"width": 1536, "height": 900})
        page.wait_for_timeout(500)
        header = page.get_by_test_id("vehicle-header")
        title = header.get_by_role("heading")
        pdf = header.get_by_role("button", name="Open Trust Report PDF")
        expect(pdf).to_be_visible()
        assert pdf.bounding_box()["x"] > title.bounding_box()["x"]
        assert title.bounding_box()["y"] + title.bounding_box()["height"] < header.get_by_text("Open for covers", exact=True).bounding_box()["y"]
        expect(page.get_by_role("tablist", name="Car details")).to_have_count(0)
        # Header actions (#1096, #1101): Share while live, then the Trust Report; the deal log is no longer here.
        share = header.get_by_test_id("share-open")
        expect(share).to_be_visible()
        assert share.bounding_box()["x"] < pdf.bounding_box()["x"]
        expect(header.get_by_test_id("deal-log-open")).to_have_count(0)
        facts = page.get_by_test_id("vehicle-facts")
        # The details and the timeline (#1101, #1530): open, under the photo and the covers, nothing behind a toggle.
        details = page.get_by_test_id("vehicle-details-block")
        expect(page.get_by_test_id("show-identifiers")).to_have_count(0)
        expect(details.get_by_test_id("service-history")).to_contain_text("Full, with agents")
        expect(details.get_by_test_id("vehicle-additional-details").get_by_text("VIN", exact=True)).to_be_visible()
        expect(details.get_by_text("WBA00000000000001", exact=True)).to_be_visible()
        expect(details.get_by_test_id("submission-timeline")).to_be_visible()
        expect(details.get_by_test_id("deal-log-row")).to_be_visible()
        gallery_box, details_box = page.get_by_test_id("vehicle-gallery").bounding_box(), details.bounding_box()
        hero_box = page.get_by_test_id("vehicle-hero").bounding_box()
        covers_box = page.get_by_test_id("covers").bounding_box()
        # The photo beside the covers, as tall as each other, the photo the larger and 3 to 2 (owner, 25 Dec 2026, #1530).
        assert gallery_box["x"] + gallery_box["width"] < covers_box["x"] and gallery_box["width"] > covers_box["width"] * 1.3
        assert abs(gallery_box["y"] - covers_box["y"]) <= 1 and abs(gallery_box["height"] - covers_box["height"]) <= 1
        assert abs(hero_box["width"] / hero_box["height"] - 1.5) < 0.01, hero_box
        # The values are one row above both, in the owner's order.
        value_box = page.get_by_test_id("vehicle-valuation").bounding_box()
        assert 0 < covers_box["y"] - value_box["y"] - value_box["height"] <= 20
        assert abs(value_box["x"] - gallery_box["x"]) <= 1 and abs(value_box["width"] - details_box["width"]) <= 1
        assert details_box["y"] > gallery_box["y"] + gallery_box["height"]
        expect(facts.get_by_test_id("desktop-valuation")).to_have_count(0)
        places = [page.get_by_test_id(key).bounding_box()["x"] for key in ("valuation-trade", "valuation-retail", "cover-percent", "highest-cover", "customer-offer")]
        assert places == sorted(places), places
        expect(page.get_by_test_id("cover-mileage")).to_be_visible()
        expect(page.get_by_test_id("cover-mileage-band")).to_be_visible()
        details.get_by_test_id("deal-log-open").click()
        expect(page.get_by_test_id("deal-log-sheet")).to_be_visible()
        page.keyboard.press("Escape")
        offer = page.get_by_test_id("vehicle-valuation")
        expect(offer.get_by_text("My offer to customer", exact=True)).to_be_visible()
        offer.get_by_test_id("edit-my-offer").click()
        expect(offer.get_by_test_id("my-offer")).to_have_attribute("aria-label", "My Offer")
        offer.get_by_role("button", name="Cancel").click()
        assert not data["writes"]
        offer.get_by_test_id("edit-my-offer").click()
        offer.get_by_test_id("my-offer").fill("180000")
        offer.get_by_test_id("save-my-offer").click()
        expect(offer.get_by_test_id("customer-offer")).to_have_text("R 180 000")
        assert data["writes"] == [{"dealer_offer_zar": 180000}]
        market, recon, reports = [page.get_by_test_id(f"vehicle-{name}") for name in ("market", "recon", "reports")]
        expect(market.get_by_test_id("market-autotrader")).to_be_visible()
        expect(recon.get_by_text("R 3 200", exact=True)).to_have_count(2)
        expect(reports.get_by_test_id("report-kredo_vin_history")).to_be_visible()
        expect(reports.get_by_test_id("report-pdf")).to_have_count(0)
        expect(page.get_by_role("heading", name="Offer history")).to_have_count(0)
        expect(page.get_by_text("Initial offer", exact=True)).to_have_count(0)
        cover_table = page.get_by_test_id("covers")
        actions = [cover_table.get_by_test_id(key) for key in ("contact-ocean", "contact-metro", "contact-city")]
        expect(cover_table.get_by_test_id("open-cover-trading-desk")).to_be_visible()
        expect(page.get_by_test_id("highest-cover")).to_have_text("R 435 000")
        expect(page.get_by_test_id("cover-percent")).to_have_text("3.6% above")
        sizes = [action.bounding_box() for action in actions]
        for axis in ("x", "width", "height"):
            assert max(size[axis] for size in sizes) - min(size[axis] for size in sizes) < 1, sizes
        covers_box = cover_table.bounding_box()
        assert sizes[0]["x"] + sizes[0]["width"] <= covers_box["x"] + covers_box["width"]
        assert covers_box["y"] < details.bounding_box()["y"] < market.bounding_box()["y"]
        equal_panels(page)
        assert market.bounding_box()["x"] < recon.bounding_box()["x"] < reports.bounding_box()["x"]
        page.set_viewport_size({"width": 1024, "height": 768})
        page.wait_for_timeout(500)
        expect(page.get_by_test_id("cover-comparison-scroll")).to_be_visible()
        equal_panels(page)
        expect(cover_table.get_by_test_id("covers-row-ocean")).to_be_visible()
        gallery_box = page.get_by_test_id("vehicle-gallery").bounding_box()
        covers_box = cover_table.bounding_box()
        # Too narrow for two columns: the covers follow the photo.
        assert 0 <= covers_box["y"] - gallery_box["y"] - gallery_box["height"] <= 20
        assert covers_box["y"] < facts.bounding_box()["y"]
        page.set_viewport_size({"width": 960, "height": 768})
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
        equal_panels(page)
        page.set_viewport_size({"width": 1536, "height": 900})
        page.get_by_role("button", name="Next photo").click()
        expect(page.get_by_role("button", name="Enlarge Front photo")).to_be_visible()
        page.get_by_test_id("vehicle-thumb-rear").click()
        expect(page.get_by_role("button", name="Enlarge Rear photo")).to_be_visible()
        page.get_by_test_id("vehicle-hero").click()
        expect(page.get_by_test_id("photos-sheet")).to_be_visible()
        page.keyboard.press("Escape")
        page.get_by_test_id("contact-ocean").click()
        expect(page.get_by_role("button", name="WhatsApp", exact=True)).to_be_visible()
        page.keyboard.press("Escape")
        page.get_by_test_id("history-metro").click()
        expect(page.get_by_test_id("desk-selected-dealer")).to_have_text("Metro Auto Traders")
        page.keyboard.press("Escape")
        expect(page.get_by_test_id("cover-trading-desk")).not_to_be_visible()
        market.get_by_test_id("market-autotrader").click()
        expect(page.get_by_test_id("listings-sheet")).to_be_visible()
        page.keyboard.press("Escape")
        expect(cover_table.get_by_test_id("covers-row-ocean")).to_be_visible()
        page.get_by_test_id("record-sale").click()
        expect(page.get_by_test_id("save-outcome")).to_be_disabled()
        page.get_by_test_id("buyer-ocean").click()
        expect(page.get_by_test_id("save-outcome")).to_be_enabled()
        page.get_by_test_id("save-outcome").click()
        expect(page.get_by_test_id("change-outcome")).to_be_visible()
        assert data["writes"][-1]["buyer"]["cover_id"] == "ocean"
        page.get_by_test_id("change-outcome").click()
        page.get_by_test_id("no-deal").click()
        page.get_by_test_id("reason-Covers too low").click()
        page.get_by_test_id("save-nodeal").click()
        expect(page.get_by_test_id("change-outcome")).to_be_visible()
        assert data["writes"][-1]["done"] is False
        page.get_by_test_id("download-pdf").click()
        expect(page.get_by_test_id("trust-report-generate")).to_be_visible()
        assert not data.get("pdf"), "Opening options should not request a PDF"
        page.get_by_test_id("trust-report-generate").click()
        expect(page.get_by_test_id("trust-report-preview")).to_be_visible()
        assert data.get("pdf"), "PDF action did not request the report"
        confirmed_positions = valuation_positions(page)
        data["sub"].update(tu_values_trade=None, tu_values_retail=None,
                           value_estimate={"trade": 395000, "retail": 440000, "answered": True})
        page.reload(wait_until="domcontentloaded")
        estimate = page.get_by_test_id("spec-estimate")
        expect(estimate.get_by_text("Estimated trade")).to_be_visible()
        expect(page.get_by_test_id("valuation-trade")).to_contain_text("R 395 000")
        expect(page.get_by_test_id("valuation-retail")).to_contain_text("R 440 000")
        assert all(abs(a - b) < 1 for a, b in zip(confirmed_positions, valuation_positions(page)))
        estimate.get_by_test_id("estimate-info").focus()
        expect(estimate.get_by_role("tooltip")).to_be_visible()
        page.set_viewport_size({"width": 960, "height": 600})
        page.wait_for_timeout(500)
        tips_in_full(page, ("trade",))
        assert not errors, errors
        context.close()
        browser.close()
        print("PASS: desktop screenshots, gallery, contact, cover comparison, detail panels, sale/no-deal and PDF", flush=True)
        browser = launch(p)
        whole_photo(browser)
        print("PASS: the large photo is shown whole at three shapes", flush=True)
        many = state()
        many["covers"].extend(
            {**COVERS[-1], "id": f"cover-{i}", "price_zar": 400000 - 1000 * i}
            for i in range(12)
        )
        context, page, errors = opened(browser, many)
        table = page.get_by_test_id("covers").bounding_box()
        gallery = page.get_by_test_id("vehicle-gallery").bounding_box()
        assert abs(table["y"] + table["height"] - gallery["y"] - gallery["height"]) <= 1
        last_cover = page.get_by_test_id("covers-row-cover-11")
        expect(last_cover).not_to_be_in_viewport()
        last_cover.scroll_into_view_if_needed()
        expect(last_cover).to_be_in_viewport()
        assert page.get_by_test_id("cover-comparison-scroll").evaluate("el => el.scrollTop > 0")
        assert not errors, errors
        context.close()
        browser.close()
        browser = launch(p)
        empty = state()
        empty["user"].update(is_manager=False, is_pricing_agent=False)
        empty.update(no_photos=True, covers=[])
        empty["sub"].update(status="pending", tu_values_trade=None, tu_values_retail=None, feed_until=None, priced_at=None)
        context, page, errors = opened(browser, empty)
        expect(page.get_by_text("No vehicle photos yet")).to_be_visible()
        expect(page.get_by_test_id("covers").get_by_text("No covers yet.", exact=False)).to_be_visible()
        expect(page.get_by_test_id("highest-cover")).to_have_text("—")
        expect(page.get_by_test_id("cover-percent")).to_have_text("—")
        expect(page.get_by_test_id("edit-my-offer")).to_have_count(0)
        expect(page.get_by_test_id("record-outcome")).to_have_count(0)
        expect(page.get_by_test_id("record-sale")).to_have_count(0)
        expect(page.get_by_test_id("no-deal")).to_have_count(0)
        expect(page.get_by_test_id("vehicle-details-block")).to_be_visible()
        expect(page.get_by_test_id("deal-log-row")).to_have_count(0)  # managers only (#1101)
        expect(page.get_by_test_id("share-open")).to_have_count(0)  # not live
        capture(page, "empty-readonly")
        assert not errors, errors
        context.close()
        browser.close()
        browser = launch(p)
        context, page, errors = opened(browser, state(), 390, 844)
        expect(page.get_by_test_id("dealer-sidebar")).to_have_count(0)
        # The phone layout keeps its own page (#1101 is desktop only): no details block. The phone has no Deal log
        # (#1107); Share takes the header's right end while the car is live.
        expect(page.get_by_test_id("vehicle-details-block")).to_have_count(0)
        expect(page.get_by_test_id("deal-log-open")).to_have_count(0)
        expect(page.get_by_test_id("share-open")).to_be_visible()
        expect(page.get_by_test_id("covers-reference-figures")).to_be_visible()
        capture(page, "mobile-390x844")
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
        assert not errors, errors
        context.close()
        browser.close()
        print("PASS: read-only, empty states and phone layout", flush=True)
        # Share this car on narrow phones (#1106): nothing in the sheet passes its edge, at normal and enlarged text.
        for width, scale in ((320, 1), (360, 1), (320, 1.3)):
            browser = launch(p)
            context, page, errors = opened(browser, state(), width, 740)
            if scale != 1:
                page.evaluate(f"document.documentElement.style.zoom = '{scale}'")
            page.get_by_test_id("share-open").click()
            sheet = page.get_by_test_id("share-car")
            expect(sheet).to_be_visible()
            over = sheet.evaluate("""(box) => { const r = box.getBoundingClientRect();
                return [...box.querySelectorAll('*')].filter(el => { const b = el.getBoundingClientRect();
                  return b.width && (b.right > r.right + 0.5 || b.left < r.left - 0.5); }).length; }""")
            assert over == 0, f"{over} share sheet parts pass its edge at {width} px, zoom {scale}"
            phone = sheet.get_by_test_id("share-whatsapp").bounding_box()
            email, copy_link = (sheet.get_by_test_id(t).bounding_box() for t in ("share-email", "share-copy"))
            assert email["y"] > phone["y"] and abs(email["y"] - copy_link["y"]) < 1 and abs(email["width"] - copy_link["width"]) < 1
            assert not errors, errors
            context.close()
            browser.close()
        print("PASS: share sheet at 320 and 360 px, and with enlarged text", flush=True)
        # Not live: no Share on the phone either.
        browser = launch(p)
        data = state()
        data["sub"]["feed_until"] = "2026-12-01T07:14:00Z"
        context, page, errors = opened(browser, data, 390, 844)
        expect(page.get_by_test_id("share-open")).to_have_count(0)
        expect(page.get_by_test_id("deal-log-open")).to_have_count(0)
        context.close()
        browser.close()
        print("PASS: phone header without Share once the car has left the feed", flush=True)
if __name__ == "__main__": main()
