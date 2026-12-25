/** The review of #1557: the server stops sending to a device that hasn't registered for 30 days, so help desk staff register
 *  theirs at every sign-in and start, as dealers do. Allowing notifications from Settings registers the phone there and then. */
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react-native";
import { AppState, Linking, Platform } from "react-native";
import { AuthProvider, useAuth } from "@/src/context/AuthContext";
import NotificationPreferencesSection from "@/src/components/profile/NotificationPreferencesSection";

let mockRole = "helpdesk_agent";
let mockToken = "saved";
const mockSync = jest.fn(async () => {});
const mockActing = jest.fn();
const mockRegistered: { platform: string; device_token: string }[] = [];
const mockAsk = jest.fn<() => Promise<{ status: string; canAskAgain?: boolean }>>();
const mockStatus = jest.fn<() => Promise<{ status: string }>>();
jest.mock("@/src/api", () => ({
  apiFetch: async (path: string, init?: { body?: string }) => {
    if (path === "/api/register-push") { mockRegistered.push(JSON.parse(init!.body!)); return { device_secret: "s" }; }
    if (path === "/api/auth/login") return { token: "new", user: { id: "u1", role: mockRole } };
    if (path === "/api/notifications/preferences") return { catalog: {}, preferences: {} };
    return { user: { id: "u1", role: mockRole } };
  },
  storedToken: async () => mockToken, keepSession: async (t: string) => { mockToken = t; }, setUnauthorizedHandler: () => {},
  setActingDealership: (id: string | null) => mockActing(id), endSession: async () => { mockToken = ""; },
}));
jest.mock("@/src/utils/storage", () => ({ storage: { secureGet: async () => "", secureSet: async () => true, secureRemove: async () => true } }));
jest.mock("expo-notifications", () => ({ requestPermissionsAsync: () => mockAsk(), getPermissionsAsync: () => mockStatus(),
  getDevicePushTokenAsync: async () => ({ data: "phone" }) }));
jest.mock("@/src/pwa/webPush", () => ({ syncWebPush: () => mockSync(), unsubscribeWebPush: async () => {}, webPushState: async () => "on" }));
jest.mock("@/src/features/notifications/pushOpen", () => ({ clearPendingPush: async () => {} }));
jest.mock("@/src/features/scan/discScan", () => ({ endScanSession: async () => {} }));

const realOS = Platform.OS;
const settled = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
beforeEach(() => {
  mockToken = "saved";
  mockRegistered.length = 0;
  mockSync.mockClear();
  mockActing.mockClear();
  mockAsk.mockReset().mockResolvedValue({ status: "granted" });
  mockStatus.mockReset().mockResolvedValue({ status: "undetermined" });
});
afterEach(() => { Platform.OS = realOS; jest.restoreAllMocks(); });

test.each([
  ["helpdesk_agent", 1, true], ["helpdesk_manager", 1, true], ["dealer", 1, false], ["admin", 1, false], ["regional_manager", 0, true],
] as [string, number, boolean][])("%s: this device is registered again at a start and at a sign-in, on a phone and in a browser", async (role, times, noDealership) => {
  mockRole = role;
  for (const os of ["ios", "web"] as const) {
    Platform.OS = os;
    const done = () => (os === "web" ? mockSync.mock.calls.length : mockRegistered.length);
    const app = await renderHook(() => useAuth(), { wrapper: AuthProvider });
    await settled();
    expect(app.result.current.user?.role).toBe(role);
    expect(done()).toBe(times);
    await act(async () => { await app.result.current.login("a@example.test", "password"); });
    await settled();
    expect(done()).toBe(times * 2);
    expect(mockActing.mock.calls.some(([id]) => id === null)).toBe(noDealership);
    await app.unmount();
    mockActing.mockClear();
  }
});

const colors = new Proxy({}, { get: () => "#000" }) as any;
const tap = async () => { await fireEvent.press(await screen.findByTestId("push-perm-banner")); await settled(); };

test("allowing notifications from Settings registers the phone at once; refusing doesn't", async () => {
  Platform.OS = "ios";
  await render(<NotificationPreferencesSection colors={colors} />);
  mockAsk.mockResolvedValue({ status: "denied", canAskAgain: true });
  await tap();
  expect(mockRegistered).toEqual([]);
  mockAsk.mockResolvedValue({ status: "granted" });
  await tap();
  expect(mockRegistered).toEqual([{ platform: "ios", device_token: "phone" }]);
  expect(screen.queryByTestId("push-perm-banner")).toBeNull();
});

test("a phone sent to its own settings is registered when it comes back allowed", async () => {
  Platform.OS = "ios";
  let turn: ((s: string) => void) | undefined;
  jest.spyOn(AppState, "addEventListener").mockImplementation(((_: string, fn: any) => { turn = fn; return { remove: () => { turn = undefined; } }; }) as any);
  const opened = jest.spyOn(Linking, "openSettings").mockResolvedValue(undefined as any);
  const go = async (state: string) => { (AppState as any).currentState = state; await act(async () => turn?.(state)); await settled(); };
  mockStatus.mockResolvedValue({ status: "denied" });
  mockAsk.mockResolvedValue({ status: "denied", canAskAgain: false });
  await render(<NotificationPreferencesSection colors={colors} />);
  await tap();
  expect(opened).toHaveBeenCalledTimes(1);
  await go("background");
  mockStatus.mockResolvedValue({ status: "granted" });
  mockAsk.mockResolvedValue({ status: "granted" });
  await go("active");
  expect(mockRegistered).toEqual([{ platform: "ios", device_token: "phone" }]);
  expect(screen.queryByTestId("push-perm-banner")).toBeNull();
  expect(turn).toBeUndefined(); // it listened for that one return only
});
