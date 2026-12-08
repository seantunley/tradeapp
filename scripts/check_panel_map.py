"""Coordinate regression on the real Expo web app, not the prototype.

Run against a local/dev build with dealer redesign on:
  python scripts/check_panel_map.py https://<dev-url> --out /tmp/panel-check

Use a disposable test draft. In each browser, sign in and open Condition & photos
of an inspected vehicle with no marked panels. The script never submits a car.
Requires Python Playwright and Chromium (playwright install chromium).
"""
import argparse
import re
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

IDS = (
    "front_bumper", "bonnet", "windscreen", "roof", "rear_window", "boot",
    "rear_bumper", "left_front_fender", "left_front_door", "left_rear_door",
    "left_rear_quarter", "right_front_fender", "right_front_door",
    "right_rear_door", "right_rear_quarter",
)

# SVG geometry supplies the actual visible fill; elementFromPoint independently
# resolves the real rendered hit controls. Sample every 1px inside every path
# and then physically click/tap central and extreme interior positions.
SAMPLES = """(vehicle, ids) => {
  const svg = vehicle.querySelector('svg');
  const matrix = svg.getScreenCTM();
  const results = {};
  for (const id of ids) {
    const path = vehicle.querySelector('[data-testid="panel-art-' + id + '"]');
    if (!path || typeof path.isPointInFill !== 'function')
      throw Error('Missing SVG path: ' + id);
    const b = path.getBBox();
    const pts = [];
    for (let x = Math.ceil(b.x); x <= b.x + b.width; x++) {
      for (let y = Math.ceil(b.y); y <= b.y + b.height; y++) {
        const p = new DOMPoint(x, y);
        if (!path.isPointInFill(p)) continue;
        const screen = p.matrixTransform(matrix);
        const hit = document.elementFromPoint(screen.x, screen.y);
        const target = hit?.closest('[data-testid]')?.getAttribute('data-testid');
        if (target !== 'panel-' + id)
          throw Error(id + ' visible point ' + x + ',' + y + ' hit ' + target);
        pts.push({x, y});
      }
    }
    if (!pts.length) throw Error('No visible fill samples: ' + id);
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    // Choose points just inside all four edges as well as the middle.
    const scores = [
      p => (p.x - cx)**2 + (p.y - cy)**2,
      p => p.x * 1000 + Math.abs(p.y - cy),
      p => -p.x * 1000 + Math.abs(p.y - cy),
      p => p.y * 1000 + Math.abs(p.x - cx),
      p => -p.y * 1000 + Math.abs(p.x - cx),
    ];
    results[id] = [...new Map(scores.map(score => {
      const best = pts.reduce((a,b) => score(a) <= score(b) ? a : b);
      return [best.x + ',' + best.y, best];
    })).values()];
  }
  return results;
}"""

def run(browser, url, out, width, height, touch):
    context = browser.new_context(
        viewport={"width": width, "height": height},
        has_touch=touch, is_mobile=touch, reduced_motion="reduce",
    )
    try:
        page = context.new_page()
        page.goto(url)
        input(f"{width}x{height}: open Condition & photos on a disposable unmarked draft, then press Enter: ")
        vehicle = page.get_by_test_id("panel-map-vehicle")
        expect(vehicle).to_be_visible()
        expect(page.get_by_text("No panels marked yet", exact=True)).to_be_visible()
        vehicle.evaluate("el => el.scrollIntoView({block: 'center', inline: 'nearest'})")
        points = vehicle.evaluate(SAMPLES, list(IDS))
        for panel, coords in points.items():
            button = page.get_by_test_id("panel-" + panel)
            for point in coords:
                vehicle.evaluate("el => el.scrollIntoView({block: 'center', inline: 'nearest'})")
                xy = vehicle.evaluate("""(el,p) => {
                  const m = el.querySelector('svg').getScreenCTM();
                  const q = new DOMPoint(p.x,p.y).matrixTransform(m);
                  return {x:q.x,y:q.y};
                }""", point)
                if touch:
                    page.touchscreen.tap(xy["x"], xy["y"])
                else:
                    page.mouse.click(xy["x"], xy["y"])
                expect(button).to_have_attribute("aria-pressed", "true")
        # Persist a finding locally and check the accessible selected state.
        bonnet = page.get_by_test_id("panel-bonnet")
        bonnet.click()
        page.get_by_test_id("pstate-Dents").click()
        expect(bonnet).to_have_attribute("aria-label", "Bonnet: dents")
        if not touch:
            roof = page.get_by_test_id("panel-roof")
            roof.focus()
            expect(roof).to_be_focused()
            expect(bonnet).to_have_attribute("aria-pressed", "true")
            expect(page.get_by_test_id("panel-focus-outline")).to_have_attribute("stroke-dasharray", re.compile(r"^4[ ,]+3$"))
            page.keyboard.press("Enter")
            expect(roof).to_have_attribute("aria-pressed", "true")
        vehicle.evaluate("el => el.scrollIntoView({block: 'center', inline: 'nearest'})")
        page.screenshot(path=str(out / f"panel-map-{width}x{height}.png"))
        # Restore the unmarked draft (do not submit).
        bonnet.click()
        page.get_by_test_id("pstate-No damage").click()
        expect(page.get_by_text("No panels marked yet", exact=True)).to_be_visible()
        print(f"PASS {width}x{height}: 15 visible paths, {sum(map(len, points.values()))} real coordinate presses")
    finally:
        context.close()

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=False)
        try:
            for width, height, touch in ((390, 844, True), (1280, 720, False), (1440, 900, False)):
                run(browser, args.url, args.out, width, height, touch)
        finally:
            browser.close()

if __name__ == "__main__":
    main()
