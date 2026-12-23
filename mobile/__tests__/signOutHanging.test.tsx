/** #1499: Sign out on a connection that never answers. The account leaves the screen at once, on a shared device too; the
 *  device's notifications are released beside it, and at the next launch when that didn't work. */
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { AuthProvider, useAuth } from "@/src/context/AuthContext";

const mockStore = new Map<string, string>();
const mockApi = jest.fn<(path: string, init?: any) => Promise<any>>();
const mockEnd = jest.fn();
let mockToken = "saved";
jest.mock("@/src/api", () => ({
  apiFetch: (path: string, init?: any) => mockApi(path, init), storedToken: async () => mockToken, setUnauthorizedHandler: () => {},
  setActingDealership: () => {}, keepSession: async (t: string) => { mockToken = t; },
  endSession: async () => { mockEnd(); mockToken = ""; require("@/src/context/authGeneration").bumpAuthGeneration(); },
}));
jest.mock("@/src/utils/storage", () => ({ storage: {
  secureGet: async (k: string) => mockStore.get(k) ?? "",
  secureSet: async (k: string, v: string) => { mockStore.set(k, v); return true; },
  secureRemove: async (k: string) => { mockStore.delete(k); return true; },
} }));
jest.mock("expo-notifications", () => ({ requestPermissionsAsync: async () => ({ status: "granted" }), getDevicePushTokenAsync: async () => ({ data: "phone" }) }));
jest.mock("@/src/features/notifications/pushOpen", () => ({ clearPendingPush: async () => {} }));
jest.mock("@/src/features/scan/discScan", () => ({ endScanSession: async () => {} }));

const PENDING = "app.push.pending_release";
const hangs = () => new Promise<never>(() => {});
let released: { device_secret: string; answer: (ok: boolean) => void }[] = [];
let app: { result: { current: ReturnType<typeof useAuth> }; unmount: () => unknown };
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
/** Whose account the screens show. */
const who = () => app.result.current.user?.id ?? "nobody";
const signOut = () => act(async () => { void app.result.current.logout(); });

async function open() {
  app = await renderHook(() => useAuth(), { wrapper: AuthProvider });
  await pass(10);
}

beforeEach(() => {
  jest.useFakeTimers();
  mockStore.clear();
  mockToken = "saved";
  released = [];
  mockEnd.mockClear();
  mockApi.mockReset().mockImplementation(async (path) => path === "/api/register-push" ? { device_secret: "secret-one" } : { user: { id: "u1", role: "dealer" } });
  (globalThis as any).fetch = jest.fn((_url: string, init: any) => new Promise((resolve, reject) => {
    released.push({ ...JSON.parse(init.body), answer: (ok) => resolve({ ok }) });
    init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
  }));
});
afterEach(() => { jest.useRealTimers(); });

test("the account leaves the screen at once, and the release that hangs is kept for the next launch", async () => {
  await open();
  expect(who()).toBe("u1");
  await signOut();
  await pass(10);
  expect(who()).toBe("nobody");
  expect(mockEnd).toHaveBeenCalledTimes(1);
  expect(released.map((r) => r.device_secret)).toEqual(["secret-one"]);
  await pass(60_000);                                                   // given up, not waited for
  expect(JSON.parse(mockStore.get(PENDING)!)).toEqual({ deviceToken: "phone", deviceSecret: "secret-one" });
  await app.unmount();
  mockApi.mockRejectedValue(Object.assign(new Error("Please sign in."), { status: 401 }));
  await open();                                                          // the next launch
  expect(released).toHaveLength(2);
  await act(async () => { released[1].answer(true); });
  await pass(10);
  expect(mockStore.has(PENDING)).toBe(false);
});

test("the next person's device registers after the release was tried, and their own sign-out is not lost with it", async () => {
  await open();
  await signOut();
  await pass(10);
  mockApi.mockImplementation(async () => ({ device_secret: "secret-two" }));
  await act(async () => { await app.result.current.finishSignIn({ token: "next", user: { id: "u2", email: "two@example.com", role: "dealer" } }); });
  const registrations = () => mockApi.mock.calls.filter(([path]) => path === "/api/register-push").length;
  await pass(10);
  expect(who()).toBe("u2");                                              // signing in never waits for it
  expect(registrations()).toBe(1);
  await pass(9_000);
  expect(registrations()).toBe(2);
  await signOut();
  await pass(10);
  expect(released.at(-1)?.device_secret).toBe("secret-two");
  await act(async () => { released.at(-1)!.answer(true); });
  await pass(10);
  expect(mockStore.has(PENDING)).toBe(false);
});

test("a device registered by an older app, which needs the session, holds the sign-out for three seconds at most", async () => {
  mockApi.mockImplementation((path) => path === "/api/unregister-push" ? hangs()
    : Promise.resolve(path === "/api/register-push" ? {} : { user: { id: "u1", role: "dealer" } }));
  await open();
  await signOut();
  await pass(3_100);
  expect(mockApi).toHaveBeenCalledWith("/api/unregister-push", expect.objectContaining({ method: "POST" }));
  expect(who()).toBe("nobody");
  expect(mockEnd).toHaveBeenCalledTimes(1);
});
