import sys
"""Day mode (#521): Profile → Appearance switches Night/Day and remembers it; every screen's text stays readable in Day mode.
Contrast: each visible text element against the colour behind it (WCAG AA: 4.5:1, or 3:1 for large text). Text over a photo is skipped:
the photo areas keep the Night palette on purpose. Run from docs/design/prototype-car-feed with the server on 8765 (or pass another port)."""
from playwright.sync_api import sync_playwright
BASE = f"http://127.0.0.1:{sys.argv[1] if len(sys.argv) > 1 else 8765}/?demo"  # optional port argument
ROUTES = "home since scan submit/1 submit/2 submit/3 submit/4 submit/5 give cover/TA-24860 submissions car/TA-24817 car/TA-24788 history vin profile support why signin request forgot privacy more".split()
LOW = """() => {
  const rgb = s => { const m = s.match(/[\\d.]+/g) || [0, 0, 0, 0]; return [+m[0], +m[1], +m[2], m[3] === undefined ? 1 : +m[3]]; };
  const lum = c => { const v = c.slice(0, 3).map(x => { x /= 255; return x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }); return .2126 * v[0] + .7152 * v[1] + .0722 * v[2]; };
  const over = (top, under) => { const a = top[3]; return [0, 1, 2].map(i => top[i] * a + under[i] * (1 - a)).concat(1); };
  const behind = el => { const layers = []; for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e);
      if (cs.backgroundImage !== "none") return null; const c = rgb(cs.backgroundColor); if (c[3] > 0) { layers.push(c); if (c[3] >= 1) break; } }
    let bg = [255, 255, 255, 1]; for (const l of layers.reverse()) bg = over(l, bg); return bg; };
  /* a photo area keeps the Night palette in Day mode (styles.css), so its --white is still #FFFFFF */
  const photoAt = el => getComputedStyle(el).getPropertyValue("--white").trim().toUpperCase() === "#FFFFFF";
  const bad = [];
  for (const el of document.querySelectorAll("#view *, .topbar *, .tabs *")) {
    if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    if (!r.width || !r.height || cs.visibility === "hidden" || +cs.opacity < .5 || el.closest("[disabled],[hidden],.sr,.cv-off")) continue;
    if (photoAt(el)) continue;
    const bg = behind(el); if (!bg) continue;
    const fg = over(rgb(cs.color), bg), a = lum(fg), b = lum(bg), ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
    const size = parseFloat(cs.fontSize), large = size >= 24 || (size >= 18.66 && +cs.fontWeight >= 700);
    if (ratio < (large ? 3 : 4.5)) bad.push(`${el.tagName.toLowerCase()}.${el.className} "${el.textContent.trim().slice(0, 40)}" ${ratio.toFixed(2)}`);
  }
  return bad.slice(0, 5);
}"""
bad = []
with sync_playwright() as p:
    b = p.chromium.launch()
    for w, h, m in [(1440, 900, False), (390, 844, True)]:
        pg = b.new_page(viewport={"width": w, "height": h}, is_mobile=m, has_touch=m)
        pg.on("pageerror", lambda e: bad.append(f"script error: {e}"))
        pg.goto(BASE + "#signin"); pg.evaluate("localStorage.clear()")
        # the switch: Day from Profile, kept after a reload, logo follows; then back to Night
        pg.goto(BASE + "#profile"); pg.wait_for_timeout(500)
        pg.click("[data-act=theme][data-v=light]"); pg.reload(); pg.wait_for_timeout(600)
        if pg.evaluate("document.documentElement.dataset.theme") != "light": bad.append(f"{w}: Day not kept after reload")
        logos = pg.eval_on_selector_all("img[data-logo]", "l => l.filter(i => i.offsetParent).map(i => i.getAttribute('src'))")
        if not logos or any("Charcoal" not in s for s in logos): bad.append(f"{w}: Day logo not charcoal: {logos}")
        if pg.get_attribute("[data-act=theme][data-v=light]", "aria-pressed") != "true": bad.append(f"{w}: Day not shown as chosen")
        for r in ROUTES:
            pg.goto(f"{BASE}#{r}"); pg.wait_for_timeout(450)
            low = pg.evaluate(LOW)
            if low: bad.append(f"{w} #{r}: low contrast: {low}")
        pg.goto(BASE + "#profile"); pg.wait_for_timeout(400); pg.click("[data-act=theme][data-v=dark]"); pg.reload(); pg.wait_for_timeout(500)
        if pg.evaluate("document.documentElement.dataset.theme"): bad.append(f"{w}: Night not restored")
        pg.close()
    b.close()
for x in bad: print(x)
print("PROBLEMS:", len(bad)) if bad else print("No problems.")
sys.exit(1 if bad else 0)
