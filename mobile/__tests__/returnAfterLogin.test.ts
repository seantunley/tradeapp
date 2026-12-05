/** #337: a link opened while signed out (the texted scan link) is where the login lands, once; only in-app paths. */
import { beforeEach, describe, expect, it } from "@jest/globals";
import { afterLogin, clearReturn, rememberReturn } from "@/src/navigation/returnTo";
import { fullUrl } from "@/src/redesign/getcover/GetCoverDesktop";

describe("return after login", () => {
  beforeEach(() => clearReturn());

  it("lands on the scan link, query kept, for every step that finishes the login, until the app shows", () => {
    rememberReturn("/scan", { link: "abc123" });
    expect(afterLogin()).toBe("/scan?link=abc123"); // the sign-in screen
    expect(afterLogin()).toBe("/scan?link=abc123"); // and the root layout, whichever runs first
    clearReturn(); // the signed-in app is showing
    expect(afterLogin()).toBe("/(app)");
  });

  it("goes home when nothing was opened, or for anything that isn't an in-app path", () => {
    expect(afterLogin()).toBe("/(app)");
    for (const p of ["/", "//evil.example/x", "https://evil.example", "scan"]) {
      rememberReturn(p, { link: "x" });
      expect(afterLogin()).toBe("/(app)");
    }
  });

  it("keeps plain values only", () => {
    rememberReturn("/vehicle/42", { tab: "covers", many: ["a", "b"], none: undefined });
    expect(afterLogin()).toBe("/vehicle/42?tab=covers");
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
