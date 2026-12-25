/** #337: a texted scan link opened while signed out (cold or warm) is where signing in lands, once, for as long as
 * the link lives; nothing else is ever remembered, and a sign-out never is. The root layout is the one owner. */
import { beforeEach, describe, expect, it } from "@jest/globals";
import { afterLogin, clearReturn, HOME, LOGIN, rememberReturn, RETURN_TTL_MS, returningToCover, rootRedirect, type RootState } from "@/src/navigation/returnTo";
import { fullUrl } from "@/src/redesign/getcover/scanLinkUrl";

const LINK = "0123456789abcdef0123456789abcdef";
const base: RootState = { signedIn: false, wasSignedIn: false, inAuth: false, inApp: true, inPublic: false, canCover: true, pathname: "/scan", params: { link: LINK } };
const onLogin = { ...base, inAuth: true, inApp: false, pathname: "/login", params: {} };
const signedIn = { ...onLogin, signedIn: true }; // a password, code or passkey sign-in just finished

describe("return to a scan link after signing in", () => {
  beforeEach(() => clearReturn());

  it("cold start on the link: to log in, then back to the link, then forgotten once the app shows", () => {
    expect(rootRedirect(base)).toBe(LOGIN);
    expect(rootRedirect(onLogin)).toBeNull();
    expect(rootRedirect(signedIn)).toBe(`/scan?link=${LINK}`);
    expect(rootRedirect({ ...base, signedIn: true, wasSignedIn: true })).toBeNull(); // on the scan screen
    expect(afterLogin()).toBe(HOME);
  });

  it("warm: the app already open on the login screen when the link arrives", () => {
    expect(rootRedirect(onLogin)).toBeNull();
    expect(rootRedirect(base)).toBe(LOGIN); // the link opened: back to log in, remembered
    expect(rootRedirect(signedIn)).toBe(`/scan?link=${LINK}`);
  });

  it("a sign-out on the scan screen remembers nothing, and clears an earlier link", () => {
    rememberReturn("/scan", { link: LINK });
    expect(rootRedirect({ ...base, wasSignedIn: true })).toBe(LOGIN);
    expect(rootRedirect(signedIn)).toBe(HOME);
  });

  it("only a well-formed scan link is ever remembered", () => {
    const bad: [string, Record<string, string>][] = [
      ["/scan", {}], ["/scan", { link: "short" }], ["/scan", { link: "../admin" }], ["/scan", { link: LINK.toUpperCase() }],
      ["/vehicle/1", { link: LINK }], ["/admin/users", {}], ["//evil.example", { link: LINK }], ["/scan/", { link: LINK }],
      ["\\scan", { link: LINK }], ["/%2Fscan", { link: LINK }],
    ];
    for (const [pathname, params] of bad) {
      expect(rememberReturn(pathname, params)).toBe(false);
      expect(rootRedirect({ ...base, pathname, params })).toBe(LOGIN);
      expect(afterLogin()).toBe(HOME);
    }
  });

  it("a shared car's Give cover page is remembered, and only by a well-formed car id (#1092)", () => {
    const car = "/cover/0b6c8f9e-1d2a-4c3b-9e8f-7a6b5c4d3e2f";
    expect(rootRedirect({ ...base, pathname: car, params: {} })).toBe(LOGIN);
    expect(returningToCover()).toBe(true);
    expect(rootRedirect(signedIn)).toBe(car);
    clearReturn();
    for (const pathname of ["/cover/x", "/cover/../admin", `${car}/x`, "/cover", `/covers/${car.slice(7)}`, car.toUpperCase()]) {
      expect(rememberReturn(pathname, {})).toBe(false);
      expect(afterLogin()).toBe(HOME);
    }
    expect(returningToCover()).toBe(false);
  });

  it("an abandoned login: the link is dropped once it would have expired", () => {
    const at = 1_000_000;
    rememberReturn("/scan", { link: LINK }, at);
    expect(afterLogin(at + RETURN_TTL_MS)).toBe(`/scan?link=${LINK}`);
    expect(afterLogin(at + RETURN_TTL_MS + 1)).toBe(HOME);
  });

  it("the splash keeps Home's own view, and nothing else from the address (#978)", () => {
    const splash = { ...base, signedIn: true, wasSignedIn: true, inApp: false, pathname: "/" };
    expect(rootRedirect({ ...splash, params: { view: "covers" } })).toBe(`${HOME}?view=covers`);
    expect(rootRedirect({ ...splash, params: { view: "worklist" } })).toBe(`${HOME}?view=worklist`);
    // My Covers leaves the address of a dealer who gives no covers; the Worklist is for everyone.
    expect(rootRedirect({ ...splash, canCover: false, params: { view: "covers" } })).toBe(HOME);
    expect(rootRedirect({ ...splash, canCover: false, params: { view: "worklist" } })).toBe(`${HOME}?view=worklist`);
    for (const params of [{}, { view: "admin" }, { view: "covers&x=1" }, { view: ["covers", "covers"] }, { next: "/admin" }])
      expect(rootRedirect({ ...splash, params })).toBe(HOME);
    expect(rootRedirect({ ...signedIn, params: { view: "covers" } })).toBe(HOME);
  });

  it("the splash keeps an admin's section on a refresh, and only a plain name (#1505)", () => {
    const splash = { ...base, signedIn: true, wasSignedIn: true, inApp: false, pathname: "/", canCover: false, isAdmin: true };
    expect(rootRedirect({ ...splash, params: { view: "recon-review" } })).toBe(`${HOME}?view=recon-review`);
    expect(rootRedirect({ ...splash, isAdmin: false, params: { view: "billing" } })).toBe(HOME);
    for (const view of ["", "../x", "billing&next=1", "//evil.example", ["billing", "ai"]])
      expect(rootRedirect({ ...splash, params: { view } })).toBe(HOME);
  });

  it("the splash keeps the car or person an admin has open, in its own section and only as a plain id (#1536)", () => {
    const splash = { ...base, signedIn: true, wasSignedIn: true, inApp: false, pathname: "/", canCover: false, isAdmin: true };
    expect(rootRedirect({ ...splash, params: { view: "submissions", car: "c-9" } })).toBe(`${HOME}?view=submissions&car=c-9`);
    expect(rootRedirect({ ...splash, params: { view: "dealers", person: "u_1", car: "c-9" } })).toBe(`${HOME}?view=dealers&person=u_1`);
    expect(rootRedirect({ ...splash, params: { view: "billing", car: "c-9" } })).toBe(`${HOME}?view=billing`);
    for (const car of ["", "c&next=1", "../x", ["a", "b"]])
      expect(rootRedirect({ ...splash, params: { view: "submissions", car } })).toBe(`${HOME}?view=submissions`);
    expect(rootRedirect({ ...splash, isAdmin: false, params: { view: "submissions", car: "c-9" } })).toBe(HOME);
  });

  it("public pages are never redirected", () => {
    expect(rootRedirect({ ...base, inPublic: true, inApp: false, pathname: "/privacy", params: {} })).toBeNull();
  });

  it("shows the desktop a full address when the server gave a bare path", () => {
    const w = globalThis as any;
    const had = Object.getOwnPropertyDescriptor(w, "location");
    Object.defineProperty(w, "location", { value: { origin: "https://dev.example" }, configurable: true });
    try {
      expect(fullUrl("https://app.example/scan?link=1")).toBe("https://app.example/scan?link=1");
      expect(fullUrl("/scan?link=1")).toBe("https://dev.example/scan?link=1");
    } finally {
      if (had) Object.defineProperty(w, "location", had);
      else delete w.location;
    }
  });
});
