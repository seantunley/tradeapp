"""Check the local web login with Playwright. Run against a build without a Turnstile site key.
CHROMIUM_PATH=/path/to/chromium python scripts/check_signin_motion.py http://localhost:8081
"""
import os
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def check(browser, base):
    origin = urlsplit(base)
    assert origin.hostname in ("localhost", "127.0.0.1")

    def local_only(route):
        url = urlsplit(route.request.url)
        if url.netloc != origin.netloc:
            return route.abort()
        if url.path.startswith("/api/"):
            return route.fulfill(json={"ok": True})
        return route.continue_()

    page = browser.new_page(viewport={"width": 1440, "height": 900}, service_workers="block",
                            reduced_motion="no-preference")
    page.route("**/*", local_only)
    # Capture even the short entrance animations on slow runners.
    page.add_init_script("""window.starts = [];
        document.addEventListener('animationstart', e => {
          if (e.animationName.startsWith('signin-')) window.starts.push(e.animationName);
        });""")
    page.goto(base + "/login", wait_until="domcontentloaded", timeout=120000)
    email = page.get_by_test_id("login-email-input")
    expect(email).to_be_editable(timeout=30000)
    email.fill("dealer@example.test")
    expect(email).to_have_css("outline-color", "rgb(123, 241, 198)")
    expect(email).to_have_css("outline-width", "2px")
    expect(page.get_by_role("heading", name="Get cover. Give cover.", exact=False)).to_be_visible()
    page.wait_for_function("starts.length >= 5")
    assert sorted(page.evaluate("starts")) == ["signin-draw", "signin-line", "signin-line", "signin-rise", "signin-zoom"]
    assert page.locator(".signin-vehicle").evaluate(
        "e => e.getAnimations().some(a => a.playState === 'running' && a.effect.getTiming().iterations === 1)")
    button = page.get_by_test_id("login-submit-button")
    button.hover()
    expect(button).to_have_css("transform", "matrix(1, 0, 0, 1, 0, -2)")
    page.mouse.down()
    expect(button).to_have_css("transform", "matrix(0.985, 0, 0, 0.985, 0, 0)")
    page.mouse.move(0, 0)
    page.mouse.up()

    page.emulate_media(reduced_motion="reduce")
    expect(page.locator(".signin-vehicle")).to_have_css("transform", "none")
    button.hover()
    expect(button).to_have_css("transform", "none")
    page.set_viewport_size({"width": 390, "height": 844})
    expect(page.locator('img[src*="hilux-white-mobile"]')).to_be_visible()
    page.emulate_media(reduced_motion="no-preference")
    expect(page.get_by_test_id("login-panel")).to_have_css("animation-name", "none")
    expect(email).to_have_value("dealer@example.test")
    page.close()


if __name__ == "__main__":
    with sync_playwright() as playwright:
        chromium = playwright.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        check(chromium, sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8081")
        chromium.close()
