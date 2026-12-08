"""Keyboard and focus check of the redesign's shared parts in a real browser (Chrome), on the app's /design page (#476).

Covers what a test page can't: the browser's own default actions (Enter on a real <button> clicks it) and real Tab.
  - the table: one Tab stop; Enter and Space open the focused row; J moves down; Enter on a row's button only runs
    the button;
  - the dialog: the title takes the first focus; Shift+Tab and Tab wrap; a dialog opened from it takes the focus;
    Esc closes the newest dialog only, and the focus goes back to what opened each one.

Usage (a development build of the app, signed in as a dealer):
  set TRADEAPP_EMAIL and TRADEAPP_PASSWORD (a local test dealer), then
  python check_keys.py http://localhost:3000
ORIGIN_AS=http://localhost:3000 sends API calls with that Origin (when the app runs on a port the local API doesn't
allow). Prints "No problems." and exits 0, or lists the problems and exits 1.
"""
import os
import sys

from playwright.sync_api import sync_playwright

BASE = sys.argv[1].rstrip("/") if len(sys.argv) > 1 else "http://localhost:3000"
EMAIL, PASSWORD = os.environ.get("TRADEAPP_EMAIL", ""), os.environ.get("TRADEAPP_PASSWORD", "")
ORIGIN = os.environ.get("ORIGIN_AS")
problems = []


def check(ok, what):
    print(("ok   " if ok else "FAIL ") + what)
    if not ok:
        problems.append(what)


def active(page):
    return page.evaluate("() => { const a = document.activeElement; return { id: a && a.getAttribute('data-testid'), text: a && a.textContent.trim(), tag: a && a.tagName } }")


def toasts(page, text):
    return page.get_by_text(text, exact=True).count()


with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", args=["--disable-web-security"] if ORIGIN else [])
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    if ORIGIN:
        def fix(route):
            h = dict(route.request.headers)
            if "origin" in h:
                h["origin"] = ORIGIN
            route.continue_(headers=h)
        page.route(lambda url: not url.startswith(BASE), fix)
    page.set_default_timeout(120000)
    page.goto(BASE + "/login", wait_until="networkidle")
    page.wait_for_timeout(2000)  # the sign-in form (or the signed-in redirect) settles
    if page.locator('[data-testid="login-email-input"]').count():
        page.fill('[data-testid="login-email-input"]', EMAIL)
        page.fill('[data-testid="login-password-input"]', PASSWORD)
        page.click('[data-testid="login-submit-button"]')
        page.wait_for_timeout(4000)
    page.goto(BASE + "/design", wait_until="networkidle")
    page.wait_for_selector("[data-testid^=\"gallery-table-row-\"]")
    page.wait_for_timeout(1000)

    row = lambda name: page.locator(f'[data-testid="gallery-table-row-{name}"]')
    c180, ranger = "2018 Mercedes-Benz C180", "2021 Ford Ranger 2.2 XLT"

    # ---- table
    stops = page.evaluate("() => [...document.querySelectorAll('[data-testid^=\"gallery-table-row-\"]')].filter(r => r.tabIndex === 0).length")
    check(stops == 1, f"the table is one Tab stop (rows with tabindex 0: {stops})")
    row(c180).focus()
    page.keyboard.press("Enter")
    page.wait_for_timeout(500)
    check(toasts(page, f"Opened {c180}") == 1, "Enter opens the focused row")
    page.keyboard.press("j")
    check(active(page)["id"] == f"gallery-table-row-{ranger}", "J moves the focus to the next row")
    check(row(ranger).get_attribute("aria-selected") == "true", "the row J moved to is selected")
    page.keyboard.press(" ")
    page.wait_for_timeout(500)
    check(toasts(page, f"Opened {ranger}") == 1, "Space opens the focused row")
    btn = page.locator(f'[data-testid="act-{c180}"]')
    btn.focus()
    page.keyboard.press("Enter")
    page.wait_for_timeout(500)
    check(toasts(page, f"Give cover: {c180}") == 1, "Enter on a focused button in a row runs the button")
    check(toasts(page, f"Opened {c180}") == 1, "... and never opens the row")

    # ---- dialogs
    page.get_by_text("Open a dialog", exact=True).click()
    page.wait_for_timeout(600)
    a = active(page)
    check(a["text"] == "Decline this car?", f"the dialog's title takes the first focus (got {a['text']!r})")
    page.keyboard.press("Shift+Tab")
    check(active(page)["text"] == "Cancel", f"Shift+Tab from the title wraps to the last button (got {active(page)['text']!r})")
    page.keyboard.press("Tab")
    check(active(page)["text"] == "More options", f"Tab from the last wraps to the first (got {active(page)['text']!r})")
    page.keyboard.press("Tab")
    check(active(page)["text"] == "Decline", f"Tab moves on inside the dialog (got {active(page)['text']!r})")
    page.keyboard.press("Shift+Tab")
    page.keyboard.press("Enter")  # "More options" opens a dialog from the dialog
    page.wait_for_timeout(600)
    check(active(page)["text"] == "Are you sure?", f"the dialog opened from the dialog takes the focus (got {active(page)['text']!r})")
    page.keyboard.press("Shift+Tab")
    page.keyboard.press("Shift+Tab")
    check(active(page)["text"] == "Cancel", f"Tab stays inside the newest dialog (got {active(page)['text']!r})")
    page.keyboard.press("Escape")
    page.wait_for_timeout(600)
    check(page.locator('[data-testid="gallery-inner"]').count() == 0, "Esc closes the newest dialog")
    check(page.locator('[data-testid="gallery-dialog"]').count() == 1, "... and only that one")
    check(active(page)["text"] == "More options", f"the focus goes back to what opened it (got {active(page)['text']!r})")
    page.keyboard.press("Escape")
    page.wait_for_timeout(600)
    check(page.locator('[data-testid="gallery-dialog"]').count() == 0, "Esc then closes the first dialog")
    check(active(page)["text"] == "Open a dialog", f"the focus goes back to the page's button (got {active(page)['text']!r})")
    browser.close()

print("No problems." if not problems else f"{len(problems)} problem(s).")
sys.exit(1 if problems else 0)
