/** #1554: in a browser the help desk is its own app. Signing in, a wrong account and signing out all stay at /helpdesk.
 *  The app's own root layout, session provider and help desk page run here; only the queue and the form are stand-ins. */
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import React from "react";
import { Text } from "react-native";

const mockPass = ({ children }: { children: React.ReactNode }) => children;
let mockToken = "saved";
let mockBrowser = true;
const mockApi = jest.fn<(path: string) => Promise<any>>();
jest.mock("@/src/api", () => ({
  apiFetch: async (path: string) => mockApi(path), storedToken: async () => mockToken, setUnauthorizedHandler: () => {}, setActingDealership: () => {},
  endSession: async () => { mockToken = ""; require("@/src/context/authGeneration").bumpAuthGeneration(); }, keepSession: async () => {},
}));
// The test router only runs as the phone app, so the one rule that differs in a browser is switched here.
jest.mock("@/src/navigation/helpdesk", () => ({ ...jest.requireActual<object>("@/src/navigation/helpdesk"), deskIsOwnApp: () => mockBrowser }));
jest.mock("expo-notifications", () => ({ addNotificationResponseReceivedListener: () => ({ remove() {} }), setNotificationHandler: () => {},
  getPermissionsAsync: async () => ({ status: "granted" }), requestPermissionsAsync: async () => ({ status: "denied" }) }));
jest.mock("decode-uri-component", () => ({ __esModule: true, default: decodeURIComponent }));
jest.mock("@/src/features/session/SessionKeeper", () => ({ SessionKeeper: (p: any) => mockPass(p) }));
const mockPush = jest.fn<(ready: boolean, user: string | undefined, go: (url: string) => void) => void>();
const mockMounted = jest.fn();
jest.mock("@/src/features/notifications/pushOpen", () => ({ usePushOpen: (r: boolean, u: any, go: any) => mockPush(r, u, go), notePushTap: () => {}, noteResponse: () => {},
  noteLaunchTap: () => {}, clearPendingPush: async () => {} }));
jest.mock("@/src/hooks/use-icon-fonts", () => ({ useIconFonts: () => [true, null] }));
jest.mock("@/src/utils/updateGate", () => ({ checkForRequiredUpdate: () => {} }));
jest.mock("@/src/pwa/PwaBanners", () => ({ PwaBanners: () => null }));
jest.mock("@/src/redesign/auth/PasskeyOffer", () => ({ PasskeyOffer: () => null }));
jest.mock("@/src/components/feedback/WebTooltips", () => ({ WebTooltips: () => null }));
jest.mock("@/src/components/brand/TradeAppLoading", () => ({ TradeAppLoading: () => null }));
jest.mock("@/src/utils/reportError", () => ({ ...jest.requireActual<object>("@/src/utils/reportError"), installGlobalErrorReports: () => {} }));
jest.mock("@/src/features/helpdesk/DeskWorkspace", () => ({ DeskWorkspace: () => {
  const { Text: T } = require("react-native");
  const { logout } = require("@/src/context/AuthContext").useAuth();
  require("react").useEffect(() => { mockMounted(); }, []);
  const { ticket } = require("expo-router").useLocalSearchParams();
  return <T testID="desk" onPress={() => void logout()}>Tickets {ticket}</T>;
} }));
jest.mock("@/src/redesign/auth/SignInRedesign", () => ({ SignInRedesign: ({ helpdesk }: { helpdesk?: boolean }) => {
  const { Text: T } = require("react-native");
  return <T testID={helpdesk ? "desk-sign-in" : "dealer-sign-in"}>Sign in</T>;
} }));

// Jest can't run Metro's import(): the page's sign-in part loads with require instead.
const realLazy = React.lazy;
const lazily = jest.spyOn(React, "lazy").mockImplementation((() => realLazy(async () => require("@/app/(auth)/login"))) as any);
const HelpdeskPage = require("@/app/helpdesk").default;
lazily.mockRestore();

const testing = require("expo-router/testing-library");
const { act, fireEvent, renderRouter } = testing;
const see = (id: string) => testing.screen.queryByTestId(id);
const wait = () => act(async () => { await jest.advanceTimersByTimeAsync(300); });
let page: any;

async function open(role: string | null, url = "/helpdesk", browser = true) {
  const { Stack } = require("expo-router");
  mockToken = role ? "saved" : "";
  if (role) mockApi.mockResolvedValue({ user: { id: "u1", email: "pat@example.test", role } });
  else mockApi.mockRejectedValue(Object.assign(new Error("Please sign in."), { status: 401 }));
  mockBrowser = browser;
  const layout = require("@/app/_layout").default;
  page = renderRouter({
    _layout: layout,
    "(app)/_layout": () => <Stack />,
    "(app)/index": () => <Text testID="home">Home</Text>,
    "(auth)/login": require("@/app/(auth)/login").default,
    helpdesk: HelpdeskPage,
  }, { initialUrl: url });
  await page;
  await wait();
  await wait();
}

beforeEach(() => { mockApi.mockReset(); mockPush.mockClear(); mockMounted.mockClear(); });
afterEach(() => { jest.useRealTimers(); });

test("a tapped notification puts its ticket in the address without starting the page again (#1562)", async () => {
  await open("helpdesk_agent");
  const [ready, who, go] = mockPush.mock.calls.at(-1)!;
  expect([ready, who]).toEqual([true, "u1"]);
  await act(async () => { go("/helpdesk?ticket=HD-0123456789ABCDEF"); });
  await wait();
  expect(testing.screen.getByText("Tickets HD-0123456789ABCDEF")).toBeTruthy();
  expect(mockMounted).toHaveBeenCalledTimes(1);
});

test("signed out, the help desk asks for its own sign-in and stays at its address", async () => {
  await open(null);
  expect(page.getPathname()).toBe("/helpdesk");
  expect(see("desk-sign-in")).toBeTruthy();
  expect(see("dealer-sign-in")).toBeNull();
});

test.each(["helpdesk_agent", "helpdesk_manager"])("a %s sees the queue; signing out shows the help desk's sign-in", async (role) => {
  await open(role);
  expect(see("desk")).toBeTruthy();
  await act(async () => { await fireEvent.press(see("desk")); });
  await wait();
  expect(page.getPathname()).toBe("/helpdesk");
  expect(see("desk")).toBeNull();
  expect(see("desk-sign-in")).toBeTruthy();
});

test.each(["dealer", "regional_manager", "admin"])("a %s is told, and can switch account or open TradeApp", async (role) => {
  await open(role);
  expect(page.getPathname()).toBe("/helpdesk");
  expect(see("helpdesk-other-account")).toBeTruthy();
  expect(testing.screen.queryByText(/pat@example.test/)).toBeTruthy();
  expect(see("desk")).toBeNull();
  await act(async () => { await fireEvent.press(see("helpdesk-leave")); });
  await wait();
  expect(see("home")).toBeTruthy();
});

test("switching account signs out and offers the help desk's sign-in", async () => {
  await open("dealer");
  await act(async () => { await fireEvent.press(see("helpdesk-switch")); });
  await wait();
  expect(page.getPathname()).toBe("/helpdesk");
  expect(see("desk-sign-in")).toBeTruthy();
});

test("support staff who sign in on TradeApp's own page still land on the help desk", async () => {
  await open("helpdesk_agent", "/login");
  expect(page.getPathname()).toBe("/helpdesk");
  expect(see("desk")).toBeTruthy();
});

test("the phone app keeps its one sign-in page", async () => {
  await open(null, "/helpdesk", false);
  expect(page.getPathname()).toBe("/login");
  expect(see("dealer-sign-in")).toBeTruthy();
});
