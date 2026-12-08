"""Checks for the PR #486 review fixes: every route renders, off-feed car read-only, contact actions inert.
Usage: python review_check.py [base-url]   (default http://127.0.0.1:8765/)"""
import sys
from playwright.sync_api import sync_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765/"
ROUTES = ["signin", "request", "why", "privacy", "home", "give", "cover/TA-24849", "submissions", "car/TA-24817", "history", "vin", "scan", "profile", "support", "more"]
bad = []
with sync_playwright() as p:
    b = p.chromium.launch()
    for w, h, m in [(1440, 900, False), (390, 844, True)]:
        pg = b.new_page(viewport={"width": w, "height": h}, is_mobile=m, has_touch=m)
        pg.on("pageerror", lambda e: bad.append(f"{w} error: {e}"))
        pg.goto(BASE + "?demo#signin"); pg.evaluate("localStorage.clear()")
        for r in ROUTES:
            pg.goto(BASE + "?demo#" + r); pg.wait_for_timeout(350)
            if not pg.locator("#view").inner_text().strip(): bad.append(f"{w} #{r}: empty screen")
        # off-feed car: not in Waiting, read-only in Given and on its detail page
        pg.goto(BASE + "?demo#give"); pg.wait_for_timeout(500)
        if "SUZUKI SWIFT 1.2 GL" in pg.inner_text("#view").upper().replace("GLX", ""): bad.append(f"{w}: off-feed car still in Waiting")
        pg.click((".gd-tabs" if not m else ".gtabs") + " [data-v=given]"); pg.wait_for_timeout(400)
        v = pg.inner_text("#view").lower()
        if "no longer in the live feed" not in v and "out of the feed" not in v: bad.append(f"{w}: off-feed car not marked in Given")
        pg.goto(BASE + "?demo#cover/TA-24849"); pg.wait_for_timeout(500)
        d = pg.inner_text("#view").lower()
        if "no longer in the live feed" not in d: bad.append(f"{w}: detail page not read-only")
        if pg.locator("#view form[data-form=cover]:visible, #view [data-act=place]:visible, #view [data-act=withdraw]:visible").count(): bad.append(f"{w}: off-feed detail still offers give/withdraw")
        # contact actions don't leave the page
        pg.goto(BASE + "?demo#car/TA-24817"); pg.wait_for_timeout(500)
        url = pg.url
        pg.locator('a[href^="tel:"]:visible').first.click(); pg.wait_for_timeout(300)
        if pg.url != url or "prototype: this would call" not in pg.inner_text("[data-toastbox]").lower(): bad.append(f"{w}: call link not inert")
        pg.close()
    b.close()
print("PROBLEMS:", bad) if bad else print("No problems.")
sys.exit(1 if bad else 0)
