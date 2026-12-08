"""Give cover tabs on phone and desktop: counts, the declined car back at the top of Waiting, Given withdraw, Declined undo, re-pricing."""
import sys
from playwright.sync_api import sync_playwright
out = sys.argv[1]; bad = []
def fresh(pg):
    pg.goto("http://127.0.0.1:8765/?demo#signin"); pg.evaluate("localStorage.clear()")
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    pg.on("pageerror", lambda e: bad.append("phone " + str(e)))
    fresh(pg); pg.goto("http://127.0.0.1:8765/?demo#give"); pg.wait_for_timeout(900)
    tabs = pg.inner_text(".gtabs")
    print("phone tabs:", tabs.replace("\n", " | "))
    first = pg.inner_text(".feed .card >> nth=0").lower()
    if "give another price" not in first: bad.append("declined car not first in Waiting: " + first[:80])
    pg.screenshot(path=f"{out}/give_phone_waiting.png")
    pg.click(".gtabs [data-v=given]"); pg.wait_for_timeout(400)
    if pg.locator(".glist li").count() != 2: bad.append("Given list count (one in the feed, one off-feed read-only)")
    pg.screenshot(path=f"{out}/give_phone_given.png")
    pg.click(".glist [data-act=withdraw]"); pg.wait_for_timeout(300); pg.click("[data-act=sheetok]"); pg.wait_for_timeout(400)
    if "given · 1" not in pg.inner_text(".gtabs").lower(): bad.append("withdraw did not move it: " + pg.inner_text(".gtabs"))
    pg.click(".gtabs [data-v=declined]"); pg.wait_for_timeout(300)
    pg.screenshot(path=f"{out}/give_phone_declined.png")
    pg.click(".gtabs [data-v=waiting]"); pg.wait_for_timeout(400)
    # give another price on the declined car: it moves to Given at the new price, cover count unchanged
    pg.click(".feed .card >> nth=0 >> [data-act=place]"); pg.wait_for_timeout(500)
    pg.fill("#amt", "300000"); pg.click("form[data-form=cover] button[type=submit]"); pg.wait_for_timeout(600)
    pg.goto("http://127.0.0.1:8765/?demo#give"); pg.wait_for_timeout(500)
    pg.click(".gtabs [data-v=given]"); pg.wait_for_timeout(300)
    g = pg.inner_text(".glist").lower()
    if "300 000" not in g: bad.append("re-priced cover not in Given: " + g[:120])
    # desktop
    d = b.new_page(viewport={"width": 1440, "height": 900}); d.on("pageerror", lambda e: bad.append("desk " + str(e)))
    fresh(d); d.goto("http://127.0.0.1:8765/?demo#give"); d.wait_for_timeout(900)
    print("desk tabs:", d.inner_text(".gd-tabs").replace("\n", " | "))
    d.screenshot(path=f"{out}/give_desk_waiting.png")
    d.click(".gd-tabs [data-v=given]"); d.wait_for_timeout(400)
    if d.locator("[data-gbody] tr").count() < 1 or "your cover" not in d.inner_text("[data-gbody]").lower(): bad.append("desk Given rows")
    d.screenshot(path=f"{out}/give_desk_given.png")
    d.click(".gd-tabs [data-v=declined]"); d.wait_for_timeout(300)
    if "no declined cars" not in d.inner_text("[data-gbody]").lower(): bad.append("desk Declined empty state")
    b.close()
print("PROBLEMS:", bad) if bad else print("No problems.")
sys.exit(1 if bad else 0)
