import sys, pathlib
from playwright.sync_api import sync_playwright

BASE = sys.argv[1]
OUT = pathlib.Path(sys.argv[2]); OUT.mkdir(parents=True, exist_ok=True)
ROUTES = ["signin", "request", "forgot", "why", "home", "scan", "submit/1", "submit/2", "submit/3", "submit/4", "give", "cover/TA-24860",
          "submissions", "car/TA-24817", "car/TA-24788", "history", "vin", "rewards", "profile", "support", "privacy", "more"]
problems = []

WAIT_IMAGES = """() => {
  const urls = new Set();
  document.querySelectorAll('*').forEach(e => { const m = getComputedStyle(e).backgroundImage.match(/url\\(["']?([^"')]+)["']?\\)/); if (m) urls.add(m[1]); });
  const bg = [...urls].map(u => new Promise(r => { const i = new Image(); i.onload = i.onerror = r; i.src = u; }));
  const imgs = [...document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; }));
  return Promise.all([...bg, ...imgs, document.fonts.ready]).then(() => urls.size);
}"""

def shot(pg, path):
    """Screenshot only after every background photo, <img> and font has loaded."""
    pg.evaluate(WAIT_IMAGES); pg.wait_for_timeout(250)
    pg.screenshot(path=path)

def run(p, tag, w, h, mobile):
    b = p.chromium.launch(args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"])
    ctx = b.new_context(viewport={"width": w, "height": h}, is_mobile=mobile, has_touch=mobile)
    pg = ctx.new_page()
    pg.on("pageerror", lambda e: problems.append(f"{tag} pageerror: {e}"))
    pg.on("console", lambda m: problems.append(f"{tag} console: {m.text[:200]}") if m.type == "error" else None)
    pg.goto(BASE + "#signin", wait_until="domcontentloaded"); pg.wait_for_timeout(800)
    pg.evaluate("localStorage.clear()"); pg.reload(wait_until="domcontentloaded"); pg.wait_for_timeout(800)
    shot(pg, str(OUT / f"{tag}-signin.png"))
    # sign in
    pg.click("form[data-form=signin] button[type=submit]"); pg.wait_for_timeout(500)
    assert "since" in pg.url, f"{tag}: sign-in did not land on what's new ({pg.url})"
    assert "4 new covers on 2 of your cars" in pg.inner_text("#view"), f"{tag}: since screen wrong: " + pg.inner_text(".sub")
    shot(pg, str(OUT / f"{tag}-since.png"))
    for r in ROUTES:
        if r in ("signin", "request", "forgot"):
            continue
        pg.goto(BASE + "#" + r, wait_until="domcontentloaded"); pg.wait_for_timeout(700)
        shot(pg, str(OUT / f"{tag}-{r.replace('/', '_')}.png"))
    # ---- flows ----
    # submit a car via manual entry (desktop) or capture (phone)
    pg.goto(BASE + "#scan"); pg.wait_for_timeout(400)
    if mobile:
        pg.click("[data-act=capture]"); pg.wait_for_timeout(1700)
    else:
        # phone link: send, then the waiting state
        pg.click("[data-act=gm][data-v=phone]"); pg.wait_for_timeout(200); pg.click("[data-act=sendlink]"); pg.wait_for_timeout(300)
        assert "waiting for the scan" in pg.inner_text(".gc-stage").lower(), f"{tag}: phone link not waiting"
        shot(pg, str(OUT / f"{tag}-flow-phonelink.png"))
        pg.click("[data-act=gm][data-v=upload]"); pg.wait_for_timeout(200); shot(pg, str(OUT / f"{tag}-flow-upload.png"))
        pg.click("[data-act=gm][data-v=cam]"); pg.wait_for_timeout(200)
        if tag == "desktop":  # the computer's own camera (Chromium's fake webcam)
            pg.click("[data-act=camstart]"); pg.wait_for_selector(".gc-stage.live", timeout=5000); pg.wait_for_timeout(600)
            pg.screenshot(path=str(OUT / f"{tag}-flow-camera.png")); pg.click("[data-act=camcap]"); pg.wait_for_timeout(1700)
        else:  # handheld scanner: a wrong code is refused, the disc code is read
            pg.click("[data-act=gm][data-v=wedge]"); pg.wait_for_timeout(300)
            pg.fill("#wedge-in", "hello"); pg.press("#wedge-in", "Enter"); pg.wait_for_timeout(200)
            assert "licence disc" in pg.inner_text("[data-form=wedge] [data-err]"), f"{tag}: bad scan not refused"
            pg.screenshot(path=str(OUT / f"{tag}-flow-wedge.png")); pg.click("[data-act=simwedge]"); pg.wait_for_timeout(1700)
    assert "submit/1" in pg.url, f"{tag}: scan did not open step 1 ({pg.url})"
    if not mobile:
        pg.click("[data-act=extra][data-v=Canopy]"); pg.wait_for_timeout(200); pg.click("[data-act=extra][data-v='Tow bar']"); pg.wait_for_timeout(200)
        pg.click("[data-act=scanvin]"); pg.wait_for_timeout(200); pg.click("[data-act=simvin]"); pg.wait_for_timeout(200)
        assert len(pg.input_value("#s-vin")) == 17, f"{tag}: scanned VIN not cleaned: {pg.input_value('#s-vin')}"
        shot(pg, str(OUT / f"{tag}-flow-step1.png"))
    pg.fill("#s-km", "86000"); pg.select_option("#s-bt", "Bakkie"); pg.click("form[data-form=step] button[type=submit]"); pg.wait_for_timeout(400)
    assert "submit/2" in pg.url, f"{tag}: step 1 did not continue: " + pg.inner_text("[data-err]")
    pg.click("[data-k='service.history'][data-v='Full, with agents']"); pg.click("form[data-form=step] button[type=submit]"); pg.wait_for_timeout(400)
    if not mobile:
        pg.click("rect[data-v=bonnet]"); pg.wait_for_timeout(200); pg.click("[data-act=pstate][data-v=Dents]"); pg.wait_for_timeout(200)
        pg.click("rect[data-v=lrd]"); pg.wait_for_timeout(200); pg.click("[data-act=pstate][data-v=Resprayed]"); pg.wait_for_timeout(200); pg.fill("#pum", "240")
        assert "Bonnet" in pg.inner_text(".dmg-ed"), f"{tag}: panel not marked"
    pg.click("[data-k='cond.overall'][data-v='Very good']"); pg.click("[data-act=shot][data-v='0']"); pg.wait_for_timeout(200); pg.click("[data-act=shot][data-v='1']"); pg.wait_for_timeout(200)
    shot(pg, str(OUT / f"{tag}-flow-step3.png"))
    pg.click("form[data-form=step] button[type=submit]"); pg.wait_for_timeout(400)
    assert "submit/4" in pg.url, f"{tag}: step 3 did not continue: " + pg.inner_text("[data-err]")
    pg.fill("[data-bind='recon.0.1']", "Rear bumper"); pg.fill("[data-bind='recon.0.2']", "3800")
    pg.click("form[data-form=step] button[type=submit]"); pg.wait_for_timeout(500)
    if not mobile:  # review step: everything listed, Edit goes back and returns
        assert "submit/5" in pg.url, f"{tag}: no review step ({pg.url})"
        rv = pg.inner_text("#view")
        assert "Canopy, Tow bar" in rv and "Bonnet (dents)" in rv and "Left rear door (resprayed)" in rv, f"{tag}: review missing details"
        shot(pg, str(OUT / f"{tag}-flow-review.png"))
        pg.click("[data-act=redit][data-v='2']"); pg.wait_for_timeout(300)
        assert "back to review" in pg.inner_text(".wz-top").lower(), f"{tag}: edit did not offer the way back"
        pg.click("form[data-form=step] button[type=submit]"); pg.wait_for_timeout(300)
        assert "submit/5" in pg.url, f"{tag}: did not return to review"
        pg.click("form[data-form=step] button[type=submit]"); pg.wait_for_timeout(500)
    assert "submitted/" in pg.url, f"{tag}: submit failed ({pg.url})"
    shot(pg, str(OUT / f"{tag}-flow-submitted.png"))
    new_id = pg.url.split("submitted/")[1]
    pg.goto(BASE + f"#car/{new_id}"); pg.wait_for_timeout(400)
    pg.click("[data-act=simcovers]"); pg.wait_for_timeout(400)
    assert pg.locator("[data-act=sellto]:visible:not(.sell)").count() == 2, f"{tag}: simulated covers missing"
    pg.click("[data-act=sellto]:visible >> nth=1"); pg.wait_for_timeout(400); assert "Save: sold to" in pg.inner_text("[data-sheet]"), f"{tag}: close the trade not prefilled"; pg.click("[data-sheet] form[data-form=outcome] button[type=submit]"); pg.wait_for_timeout(400)
    assert "sold to" in pg.inner_text("#view").lower(), f"{tag}: sell-to did not record"
    if not mobile:  # gallery + listings on a seeded car
        pg.goto(BASE + "#car/TA-24817"); pg.wait_for_timeout(600)
        assert pg.locator(".mc-head [data-act=dealdone]").count() == 1, f"{tag}: decision not in the header"
        pg.click(".mc-thumb"); pg.wait_for_timeout(400)
        assert pg.locator("[data-sheet] .pgrid figure").count() == 3, f"{tag}: photos dialog missing"
        pg.click("[data-sheet] [data-act=close]"); pg.wait_for_timeout(300)
        pg.goto(BASE + "#cover/TA-24861"); pg.wait_for_timeout(800)
        pg.click(".tu-foot [data-act=vinsheet]"); pg.wait_for_timeout(400)
        assert "Ordered by the seller" in pg.inner_text("[data-sheet]"), f"{tag}: seller's reports missing"
        pg.click("[data-sheet] [data-act=close]"); pg.wait_for_timeout(300)
        pg.goto(BASE + "#car/TA-24817"); pg.wait_for_timeout(800)
        pg.click(".side-tabs [data-act=site][data-v=wbc]"); pg.wait_for_timeout(400)
        assert pg.locator("[data-sheet] .lcard").count() == 5, f"{tag}: WeBuyCars listings did not open"
        assert pg.locator(".side-tabs a.sitebtn[href^='https://www.cars.co.za']").count() == 1, f"{tag}: Cars.co.za link missing"
        pg.click("[data-sheet] [data-act=close]"); pg.wait_for_timeout(300)
        shot(pg, str(OUT / f"{tag}-flow-car.png"))
    shot(pg, str(OUT / f"{tag}-flow-sold.png"))
    # give cover from feed
    pg.goto(BASE + "#give"); pg.wait_for_timeout(600)
    if mobile:
        y0 = pg.evaluate("document.querySelector('.feed').scrollTop")
        pg.click("[data-act=skip] >> nth=0"); pg.wait_for_timeout(900)
        assert pg.evaluate("document.querySelector('.feed').scrollTop") > y0, f"{tag}: Skip did not move to the next car"
        pg.focus("[data-act=tomain]"); pg.keyboard.press("Enter"); pg.wait_for_timeout(200)
        assert pg.evaluate("document.querySelector('#view').contains(document.activeElement)"), f"{tag}: Skip to content did not move focus"
        pg.click("[data-act=place] >> nth=0"); pg.wait_for_timeout(500)
        pg.fill("#amt", "355000"); shot(pg, str(OUT / f"{tag}-flow-place.png"))
        pg.click("form[data-form=cover] button[type=submit]"); pg.wait_for_timeout(600)
    else:
        # desktop trading table: sort, filter, keyboard, open a row, cover inline
        pg.click(".give-desk [data-act=gsort][data-v=trade]"); pg.wait_for_timeout(300)
        pg.click(".give-desk [data-act=gfilter][data-v=all]"); pg.wait_for_timeout(300)
        pg.keyboard.press("j"); pg.wait_for_timeout(200); pg.keyboard.press("Enter"); pg.wait_for_timeout(400)
        assert pg.locator(".give-desk tr.xrow").count() == 1, f"{tag}: keyboard did not open a row"
        cap0 = pg.inner_text("[data-gcap]")
        pg.fill(".give-desk #amt", "999000"); pg.wait_for_timeout(200)
        assert "Above the trade value" in pg.inner_text("[data-gcap]"), f"{tag}: gauge did not follow the amount ({cap0})"
        pg.fill(".give-desk #amt", "355000"); shot(pg, str(OUT / f"{tag}-flow-place.png"))
        pg.click(".give-desk form[data-form=cover] button[type=submit]"); pg.wait_for_timeout(400); assert "give cover of r 355 000" in pg.inner_text("[data-sheet]").lower(), f"{tag}: no confirmation"; pg.click("[data-act=sheetok]"); pg.wait_for_timeout(600)
    pg.goto(BASE + "#history/given"); pg.wait_for_timeout(400)
    assert "355 000" in pg.inner_text("#view").lower(), f"{tag}: placed cover not in history"
    shot(pg, str(OUT / f"{tag}-flow-given.png"))
    # VIN report order
    pg.goto(BASE + "#vin"); pg.wait_for_timeout(400)
    pg.fill("#nv-vin", "AHTKB3CD802719466"); pg.select_option("#nv-mk", "Toyota"); pg.click("form[data-form=vin] button[type=submit]"); pg.wait_for_timeout(400)
    assert "processing" in pg.inner_text("#view").lower(), f"{tag}: report not processing"
    # rewards is a module switched off (#440): no links, no page
    pg.goto(BASE + "#rewards"); pg.wait_for_timeout(400)
    assert "rewards" not in pg.inner_text("#view").lower()[:200] or "not found" in pg.inner_text("#view").lower(), f"{tag}: rewards page still shows"
    assert pg.locator("a[href='#rewards']:visible").count() == 0, f"{tag}: a rewards link is still visible"
    # profile edit
    pg.goto(BASE + "#profile"); pg.wait_for_timeout(400)
    pg.click("[data-act=edit][data-v=contact]"); pg.wait_for_timeout(300); pg.fill("#pf-title", "Pre-owned manager"); pg.click("form[data-form=profile] button[type=submit]"); pg.wait_for_timeout(300)
    assert "pre-owned manager" in pg.inner_text("#view").lower(), f"{tag}: profile edit not saved"
    pg.click("[data-act=notify][data-v=weekly]"); pg.wait_for_timeout(200)
    # history csv + support feedback
    pg.goto(BASE + "#history"); pg.wait_for_timeout(300)
    with pg.expect_download() as dl:
        pg.click("[data-act=csv]")
    csv = pathlib.Path(dl.value.path()).read_text(encoding="utf-8")
    assert csv.startswith('"Reference"'), f"{tag}: csv wrong"
    pg.goto(BASE + "#support"); pg.wait_for_timeout(300); pg.fill("textarea[name=fb]", "Make the feed filterable by province."); pg.click("form[data-form=feedback] button[type=submit]"); pg.wait_for_timeout(300)
    assert "thanks" in pg.inner_text("#view").lower(), f"{tag}: feedback not sent"
    # persistence across reload
    pg.reload(wait_until="domcontentloaded"); pg.wait_for_timeout(600)
    assert "thanks" in pg.inner_text("#view").lower(), f"{tag}: state did not persist"
    # request access validation + success (public)
    pg.goto(BASE + "#more"); pg.wait_for_timeout(300); pg.click("[data-act=signout] >> nth=0"); pg.wait_for_timeout(300)
    pg.goto(BASE + "#request"); pg.wait_for_timeout(300); pg.click("form[data-form=request] button[type=submit]"); pg.wait_for_timeout(200)
    e1 = pg.inner_text("[data-err]")
    pg.fill("#rq-f", "Thandi"); pg.fill("#rq-s", "Mokoena"); pg.fill("#rq-d", "Mokoena Motors"); pg.fill("#rq-e", "thandi@mokoena.co.za"); pg.fill("#rq-m", "0825550190")
    pg.click("form[data-form=request] button[type=submit]"); pg.wait_for_timeout(300)
    assert "request received" in pg.inner_text("#view").lower(), f"{tag}: request access failed ({e1})"
    shot(pg, str(OUT / f"{tag}-flow-requested.png"))
    print(tag, "flows OK; empty-form error said:", e1)
    b.close()

with sync_playwright() as p:
    for args in [("phone", 390, 844, True), ("desktop", 1440, 900, False), ("wide", 1920, 1080, False)]:
        try:
            run(p, *args)
        except Exception as ex:
            import traceback; problems.append(f"{args[0]} FAILED: {str(ex).splitlines()[0]} @ " + " | ".join(l.strip() for l in traceback.format_exc().splitlines() if "proto_full.py" in l or "pg." in l)[-400:])
print("PROBLEMS:" if problems else "No problems.")
for x in problems: print(" -", x)
sys.exit(1 if problems else 0)
