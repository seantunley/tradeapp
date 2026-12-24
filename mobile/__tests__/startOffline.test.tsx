/** #1499: the app opened with no signal, by someone who is still signed in. It says it can't reach TradeApp and opens by
 *  itself when the answer comes; only a refused session leads to the sign-in screen. The app's own root layout and
 *  session provider run here. */
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import React from "react";
import { AppState, Text } from "react-native";

const mockPass = ({ children }: { children: React.ReactNode }) => children;
let mockToken = "saved";
const mockApi = jest.fn<(path: string) => Promise<any>>();
const mockEnd = jest.fn();
jest.mock("@/src/api", () => ({
  apiFetch: (path: string) => mockApi(path), storedToken: async () => mockToken, setUnauthorizedHandler: () => {}, setActingDealership: () => {},
  endSession: async () => { mockEnd(); mockToken = ""; require("@/src/context/authGeneration").bumpAuthGeneration(); }, keepSession: async () => {},
}));
jest.mock("expo-notifications", () => ({ addNotificationResponseReceivedListener: () => ({ remove() {} }), setNotificationHandler: () => {},
  getPermissionsAsync: async () => ({ status: "granted" }), requestPermissionsAsync: async () => ({ status: "denied" }) }));
jest.mock("decode-uri-component", () => ({ __esModule: true, default: decodeURIComponent }));
jest.mock("@/src/features/session/SessionKeeper", () => ({ SessionKeeper: (p: any) => mockPass(p) }));
jest.mock("@/src/features/notifications/pushOpen", () => ({ usePushOpen: () => {}, notePushTap: () => {}, noteResponse: () => {},
  noteLaunchTap: () => {}, clearPendingPush: async () => {} }));
jest.mock("@/src/hooks/use-icon-fonts", () => ({ useIconFonts: () => [true, null] }));
jest.mock("@/src/utils/updateGate", () => ({ checkForRequiredUpdate: () => {} }));
jest.mock("@/src/pwa/PwaBanners", () => ({ PwaBanners: () => null }));
jest.mock("@/src/redesign/auth/PasskeyOffer", () => ({ PasskeyOffer: () => null }));
jest.mock("@/src/components/feedback/WebTooltips", () => ({ WebTooltips: () => null }));
jest.mock("@/src/components/brand/TradeAppLoading", () => ({ TradeAppLoading: () => null }));
jest.mock("@/src/utils/reportError", () => ({ ...jest.requireActual<object>("@/src/utils/reportError"), installGlobalErrorReports: () => {} }));

const testing = require("expo-router/testing-library");
const { act, fireEvent, renderRouter } = testing;
const see = (id: string) => testing.screen.queryByTestId(id);
const lost = new Error("Network request failed");
const refused = Object.assign(new Error("Please sign in again."), { status: 401 });
const dealer = { user: { id: "u1", role: "dealer" } };
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
let front: (state: string) => void = () => {};
let page: any;

async function open(url = "/submissions") {
  const { Stack } = require("expo-router");
  const { useAuth } = require("@/src/context/AuthContext");
  const AppLayout = () => (useAuth().user ? <Stack /> : null);
  const Login = () => <Text testID="login">{useAuth().notice || "Sign in"}</Text>;
  page = renderRouter({
    _layout: require("@/app/_layout").default,
    "(app)/_layout": AppLayout,
    "(app)/index": () => <Text testID="home">Home</Text>,
    "(app)/submissions": () => <Text testID="cars">My cars</Text>,
    "(auth)/login": Login,
    privacy: () => <Text testID="privacy">Privacy</Text>,
  }, { initialUrl: url });
  await page;
  await pass(6000); // its three tries
  await pass(50);
}

beforeEach(() => {
  mockToken = "saved";
  mockApi.mockReset().mockRejectedValue(lost);
  mockEnd.mockClear();
  jest.spyOn(AppState, "addEventListener").mockImplementation(((_: string, cb: any) => { front = cb; return { remove: () => { front = () => {}; } }; }) as any);
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

test("no signal: it says so, never asks for a password, and opens where it was once there is an answer", async () => {
  await open();
  expect(mockApi).toHaveBeenCalledTimes(3);
  expect(see("cant-reach")).toHaveTextContent(/Can’t reach TradeApp/);
  expect(see("login")).toBeNull();
  expect(page.getPathname()).toBe("/submissions");
  await act(async () => { await fireEvent.press(see("cant-reach-retry")); });
  expect(see("cant-reach")).toBeTruthy(); // still nothing
  mockApi.mockResolvedValue(dealer);
  await act(async () => { front("active"); await jest.advanceTimersByTimeAsync(10); }); // the app is in front again
  await pass(50);
  expect(see("cant-reach")).toBeNull();
  expect(see("cars")).toBeTruthy();
  expect(page.getPathname()).toBe("/submissions");
  expect(mockEnd).not.toHaveBeenCalled();
});

test("left open it asks again by itself, less and less often, and stops once it has an answer", async () => {
  Object.defineProperty(AppState, "currentState", { configurable: true, value: "active" });
  await open("/");
  mockApi.mockClear();
  await pass(10_050); await pass(0);
  expect(mockApi).toHaveBeenCalledTimes(1);
  await pass(10_050); await pass(0);
  expect(mockApi).toHaveBeenCalledTimes(1); // the next one takes twice as long
  mockApi.mockResolvedValue(dealer);
  await pass(10_050); await pass(50);
  expect(see("home")).toBeTruthy();
  mockApi.mockClear();
  await pass(200_000);
  expect(mockApi).not.toHaveBeenCalledWith("/api/auth/me?startup=1");
});

test("a refused session still signs out, also when the refusal comes later", async () => {
  await open();
  mockApi.mockRejectedValue(refused);
  await act(async () => { await fireEvent.press(see("cant-reach-retry")); });
  await pass(50);
  expect(mockEnd).toHaveBeenCalledTimes(1);
  expect(see("cant-reach")).toBeNull();
  expect(see("login")).toHaveTextContent("Please sign in again.");
});

test("nobody signed in on this device: the sign-in screen, as ever", async () => {
  mockToken = "";
  await open();
  expect(see("cant-reach")).toBeNull();
  expect(see("login")).toBeTruthy();
});

test("the person can choose to sign in instead, and a public page is never covered", async () => {
  await open("/privacy");
  expect(see("cant-reach")).toBeNull();
  expect(see("privacy")).toBeTruthy();
  await page.unmount?.();
  await open();
  await act(async () => { await fireEvent.press(see("cant-reach-sign-in")); });
  await pass(50);
  expect(see("login")).toBeTruthy();
  mockApi.mockClear();
  await pass(120_000);
  expect(mockApi).not.toHaveBeenCalled();
});
