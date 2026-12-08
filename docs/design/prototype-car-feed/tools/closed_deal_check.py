"""Sold car (TA-24788): no 'Expired', buyer marked Bought, buy-in locked; Offer history amount on one line."""
import sys
from playwright.sync_api import sync_playwright
out = sys.argv[1]; bad = []
with sync_playwright() as p:
    b = p.chromium.launch()
    for w, h, m in [(1600, 760, False), (390, 844, True)]:
        pg = b.new_page(viewport={"width": w, "height": h}, is_mobile=m, has_touch=m)
        pg.on("pageerror", lambda e: bad.append(str(e)))
        pg.goto("http://127.0.0.1:8765/?demo#signin"); pg.evaluate("localStorage.clear()")
        pg.goto("http://127.0.0.1:8765/?demo#car/TA-24788"); pg.wait_for_timeout(900)
        v = pg.inner_text("#view")
        if "Expired" in v: bad.append(f"{w}: still says Expired")
        if "Bought for" not in v: bad.append(f"{w}: buyer not marked")
        if pg.locator("[data-form=buyin]").count(): bad.append(f"{w}: buy-in still editable")
        if "Locked" not in v: bad.append(f"{w}: no locked note")
        pg.click("[data-act=cartab][data-v=offers] >> nth=0"); pg.wait_for_timeout(300)
        hgt = pg.evaluate("Math.max(...[...document.querySelectorAll('[role=tabpanel] .rows b.num')].filter(e => e.offsetParent).map(e => e.getBoundingClientRect().height))")
        if hgt > 40: bad.append(f"{w}: offer amount wraps ({hgt}px)")
        pg.screenshot(path=f"{out}/closed_{w}.png", full_page=m)
        pg.close()
    b.close()
print("PROBLEMS:", bad) if bad else print("No problems.")
sys.exit(1 if bad else 0)
