import sys
"""Sold car with no buy-in: it can be added once, then it locks (owner, 7 Dec; PR #465)."""
from playwright.sync_api import sync_playwright
bad = []
with sync_playwright() as p:
    b = p.chromium.launch()
    for w, m in [(1440, False), (390, True)]:
        pg = b.new_page(viewport={"width": w, "height": 900}, is_mobile=m, has_touch=m)
        pg.on("pageerror", lambda e: bad.append(str(e)))
        pg.goto("http://127.0.0.1:8765/?demo#signin"); pg.evaluate("localStorage.clear()")
        pg.goto("http://127.0.0.1:8765/?demo#car/TA-24788"); pg.wait_for_timeout(600)
        pg.evaluate("() => { S.mine.find(c => c.id === 'TA-24788').buyin = null; save(); }")
        pg.reload(); pg.wait_for_timeout(700)
        f = pg.locator("[data-form=buyin]:visible")
        if f.count() != 1: bad.append(f"{w}: empty buy-in not addable"); pg.close(); continue
        f.locator("input").fill("350000"); f.locator("button[type=submit]").click(); pg.wait_for_timeout(500)
        if pg.locator("[data-form=buyin]:visible").count(): bad.append(f"{w}: buy-in not locked after saving")
        if "Locked" not in pg.inner_text("#view"): bad.append(f"{w}: no locked note")
        pg.close()
    b.close()
print("PROBLEMS:", bad) if bad else print("No problems.")
sys.exit(1 if bad else 0)
