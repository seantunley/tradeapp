/**
 * SEC-11 (#71): how a request carries the session. Web in cookie mode: the browser sends the HttpOnly cookie
 * (credentials) with the header that proves the request came from the app, and no token is attached because none is
 * stored. Phones (and the web with the switch off): the stored bearer token, no cookie.
 */
import { afterEach, describe, expect, jest, test } from "@jest/globals";

function load(os: "web" | "ios", cookie: boolean, stored: string) {
  process.env.EXPO_PUBLIC_WEB_SESSION_COOKIE = cookie ? "true" : "";
  jest.resetModules();
  jest.doMock("react-native", () => ({ Platform: { OS: os, select: (o: any) => o[os] ?? o.default } }));
  jest.doMock("@/src/utils/storage", () => ({
    storage: { secureGet: async () => stored, secureSet: jest.fn(async () => true), secureRemove: jest.fn(async () => true) },
  }));
  jest.doMock("expo-file-system/legacy", () => ({}));
  jest.doMock("expo-sharing", () => ({}));
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require("@/src/api");
}

describe("the session on each request", () => {
  afterEach(() => { delete process.env.EXPO_PUBLIC_WEB_SESSION_COOKIE; });

  test("web, cookie mode: credentials and the app header, never a token", async () => {
    const api = load("web", true, "");
    const init = await api.withSession({ method: "POST" });
    expect(api.COOKIE_SESSION).toBe(true);
    expect(init.credentials).toBe("include");
    expect(init.headers["X-Session-Transport"]).toBe("cookie");
    expect(init.headers.Authorization).toBeUndefined();
  });

  test("phones keep the bearer token and never use the cookie, even with the switch on", async () => {
    const api = load("ios", true, "abc");
    const init = await api.withSession();
    expect(api.COOKIE_SESSION).toBe(false);
    expect(init.headers.Authorization).toBe("Bearer abc");
    expect(init.credentials).toBeUndefined();
  });

  test("nothing is stored when an answer carries no token (the server set the cookie)", async () => {
    const api = load("web", true, "");
    const { storage } = require("@/src/utils/storage");  // eslint-disable-line @typescript-eslint/no-require-imports
    await api.keepSession(null);
    expect(storage.secureSet).not.toHaveBeenCalled();
  });
});
