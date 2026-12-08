"""VIN reports search: filters the table (desktop) and cards (phone); hints removed."""
import sys
from playwright.sync_api import sync_playwright
out = sys.argv[1]; bad = []
with sync_playwright() as p:
    b = p.chromium.launch()
    for w, h, sel in [(1280, 800, ".vscroll tbody tr"), (390, 844, "[data-reports] .rcard")]:
        pg = b.new_page(viewport={"width": w, "height": h})
        pg.on("pageerror", lambda e: bad.append(str(e)))
        pg.goto("http://127.0.0.1:8765/?demo#vin"); pg.wait_for_timeout(900)
        n0 = pg.locator(sel).count()
        pg.click("[data-act-in=vinq]"); pg.keyboard.type("hilux"); pg.wait_for_timeout(300)
        n1 = pg.locator(sel).count()
        focus = pg.evaluate("document.activeElement.dataset.actIn")
        pg.screenshot(path=f"{out}/vin_{w}.png")
        pg.fill("[data-act-in=vinq]", "zzz"); pg.dispatch_event("[data-act-in=vinq]", "input"); pg.wait_for_timeout(300)
        empty = "No reports match" in pg.inner_text("#view")
        print(w, "rows", n0, "->", n1, "focus kept:", focus == "vinq", "empty msg:", empty)
        if not (n1 == 1 and n0 > 1 and focus == "vinq" and empty): bad.append(f"{w} search")
        pg.goto("http://127.0.0.1:8765/?demo#scan"); pg.wait_for_timeout(600)
        if "never use I, O or Q" in pg.inner_text("body"): bad.append(f"{w} VIN hint still shown")
        pg.close()
    pg = b.new_page(viewport={"width": 1440, "height": 900}); pg.goto("http://127.0.0.1:8765/?demo#give"); pg.wait_for_timeout(700)
    if "J and K to move" in pg.inner_text("#view"): bad.append("give J/K line still shown")
    b.close()
print("PROBLEMS:", bad) if bad else print("No problems.")
sys.exit(1 if bad else 0)
