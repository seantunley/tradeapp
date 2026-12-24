/** #1499: a web screen's file is fetched when the screen is first opened. Without a connection that must cost nothing but
 *  that screen: the Submit form stays open, and the page is never reloaded over it. The app's own root layout, the real
 *  router and its on-demand screens run here. */
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import React, { useEffect, useState } from "react";
import { Platform, Text, TextInput } from "react-native";
import { router } from "expo-router";
import { ErrorBoundary } from "@/src/components/feedback/ErrorBoundary";
import { guardWork, unsavedWork } from "@/src/utils/unsavedWork";

const mockUser = { id: "u1", role: "dealer", dealership_id: "A" };
const mockPass = ({ children }: { children: React.ReactNode }) => children;
jest.mock("expo-router/build/import-mode", () => ({ __esModule: true, default: "lazy" }));
// Its web half measures page elements, which this test has none of.
jest.mock("expo-router/build/react-navigation/elements/useFrameSize", () => ({
  useFrameSize: (pick: any) => pick({ width: 390, height: 844 }), FrameSizeProvider: (p: any) => p.render({}) }));
jest.mock("expo-notifications", () => ({ addNotificationResponseReceivedListener: () => ({ remove() {} }), setNotificationHandler: () => {} }));
jest.mock("decode-uri-component", () => ({ __esModule: true, default: decodeURIComponent }));
jest.mock("@/src/context/AuthContext", () => ({
  AuthProvider: (p: any) => mockPass(p), useAuth: () => ({ user: mockUser, loading: false }), warmSession: () => {},
}));
jest.mock("@/src/features/session/SessionKeeper", () => ({ SessionKeeper: (p: any) => mockPass(p) }));
jest.mock("@/src/features/notifications/pushOpen", () => ({ usePushOpen: () => {}, notePushTap: () => {}, noteResponse: () => {}, noteLaunchTap: () => {} }));
jest.mock("@/src/hooks/use-icon-fonts", () => ({ useIconFonts: () => [true, null] }));
jest.mock("@/src/utils/updateGate", () => ({ checkForRequiredUpdate: () => {} }));
jest.mock("@/src/pwa/PwaBanners", () => ({ PwaBanners: () => null }));
jest.mock("@/src/redesign/auth/PasskeyOffer", () => ({ PasskeyOffer: () => null }));
jest.mock("@/src/components/feedback/WebTooltips", () => ({ WebTooltips: () => null }));
jest.mock("@/src/components/brand/TradeAppLoading", () => ({ TradeAppLoading: () => null }));
const mockReport = jest.fn();
jest.mock("@/src/utils/reportError", () => ({ ...jest.requireActual<object>("@/src/utils/reportError"),
  reportError: (...a: unknown[]) => { mockReport(...a); return true; }, installGlobalErrorReports: () => {} }));

const testing = require("expo-router/testing-library");
const { act, fireEvent, render, renderRouter } = testing;

const g = globalThis as any;
const realOS = Platform.OS, realNavigator = g.navigator, realFetch = g.fetch, realLocation = g.location;
let online = true, serves = true, stored: Record<string, string> = {}, fetched = 0;
let listeners: (() => void)[] = [];
const reload = jest.fn();
const missing = () => Object.assign(new Error("Loading module https://x/_expo/static/js/web/a.js failed."), { name: "AsyncRequireError" });
const connection = (up: boolean) => act(async () => { online = up; if (up) [...listeners].forEach((l) => l()); });

beforeEach(() => {
  Platform.OS = "web" as any;
  Object.defineProperty(g, "navigator", { configurable: true, value: { get onLine() { return online; } } });
  g.fetch = jest.fn(async () => { if (!online) throw new Error("no network"); return { ok: true }; });
  g.window.addEventListener = (kind: string, l: () => void) => { if (kind === "online") listeners.push(l); };
  g.window.removeEventListener = (_: string, l: () => void) => { listeners = listeners.filter((x) => x !== l); };
  g.window.sessionStorage = { getItem: (k: string) => stored[k] ?? null, setItem: (k: string, v: string) => { stored[k] = v; } };
  g.window.location = { reload, pathname: "/submit", search: "", href: "https://x/submit" };
  jest.spyOn(console, "error").mockImplementation(() => {});
  online = true; serves = true; stored = {}; fetched = 0; listeners = [];
  reload.mockClear(); mockReport.mockClear();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  Platform.OS = realOS;
  Object.defineProperty(g, "navigator", { configurable: true, value: realNavigator });
  g.fetch = realFetch; g.window.location = realLocation;
  delete g.window.addEventListener; delete g.window.removeEventListener; delete g.window.sessionStorage;
});

function Submit() {
  const [text, setText] = useState("");
  useEffect(() => guardWork(() => !!text), [text]);
  return <TextInput testID="form" value={text} onChangeText={setText} />;
}
/** The app's root layout over plain tabs. My Valuations comes from the network each time it is asked for. */
async function openForm() {
  const { Tabs } = require("expo-router");
  await renderRouter({
    _layout: require("@/app/_layout").default,
    "(app)/_layout": () => <Tabs />,
    "(app)/submit": Submit,
    get "(app)/submissions"() {
      fetched += 1;
      const loaded = online && serves ? Promise.resolve({ default: () => <Text testID="cars">My cars</Text> }) : Promise.reject(missing());
      loaded.catch(() => undefined);
      return loaded;
    },
    "(app)/history": () => { throw new Error("this screen is broken"); },
  }, { initialUrl: "/submit" });
  await act(async () => { await jest.advanceTimersByTimeAsync(50); });
  await act(async () => { await fireEvent.changeText(testing.screen.getByTestId("form"), "CA 123-456"); });
}
const settle = () => act(async () => { await jest.advanceTimersByTimeAsync(50); });
const go = async (to: string) => {
  await act(async () => { router.navigate(to as never); await jest.advanceTimersByTimeAsync(50); });
  await settle(); // the screen tries its file again once it is on screen
};
const form = () => testing.screen.getByTestId("form", { includeHiddenElements: true }).props.value;

test("a screen opened with no signal says so, keeps the form, and opens when the signal is back", async () => {
  await openForm();
  await connection(false);
  await go("/submissions");
  expect(testing.screen.getByTestId("screen-unavailable")).toHaveTextContent(/No connection.*unfinished vehicle is still open/);
  expect(testing.screen.queryByTestId("app-crashed")).toBeNull();
  expect(form()).toBe("CA 123-456");
  await act(async () => { await fireEvent.press(testing.screen.getByTestId("screen-retry")); });
  expect(testing.screen.getByTestId("screen-unavailable")).toBeTruthy(); // still no signal
  await connection(true);
  expect(await testing.screen.findByTestId("cars")).toBeTruthy();
  await go("/submit");
  expect(form()).toBe("CA 123-456");
  expect(reload).not.toHaveBeenCalled();
});

test("a signal that carries nothing is no connection either, and opening the screen again tries again", async () => {
  await openForm();
  g.fetch.mockImplementation(async () => { throw new Error("timed out"); });
  serves = false;
  await go("/submissions");
  expect(testing.screen.getByTestId("screen-unavailable")).toHaveTextContent(/No connection/);
  await go("/submit");
  serves = true;
  const before = fetched;
  await go("/submissions");
  expect(await testing.screen.findByTestId("cars")).toBeTruthy();
  expect(fetched).toBeGreaterThan(before);
  expect(reload).not.toHaveBeenCalled();
});

test("a file replaced by a newer web version reloads the page only when nothing is unsaved", async () => {
  await openForm();
  serves = false; // the site answers, this file is gone
  await go("/submissions");
  expect(reload).not.toHaveBeenCalled();
  expect(testing.screen.getByTestId("screen-unavailable")).toHaveTextContent(/TradeApp has been updated.*save it as a draft first/);
  await go("/submit");
  await act(async () => { await fireEvent.changeText(testing.screen.getByTestId("form"), ""); });
  await go("/submissions");
  expect(reload).toHaveBeenCalledTimes(1);
});

test("a screen that really crashes still reaches the crash screen", async () => {
  await openForm();
  await go("/history");
  expect(testing.screen.getByTestId("app-crashed")).toBeTruthy();
  expect(mockReport).toHaveBeenCalledWith("crash", expect.objectContaining({ message: "this screen is broken" }));
});

test("the whole app's boundary waits for the connection, and never reloads over a car still being saved", async () => {

  const Broken = () => { throw missing(); };
  online = false;
  await render(<ErrorBoundary><Broken /></ErrorBoundary>);
  expect(testing.screen.getByTestId("app-crashed")).toHaveTextContent(/No connection/);
  expect(reload).not.toHaveBeenCalled();
  await connection(true);
  expect(reload).toHaveBeenCalledTimes(1);

  reload.mockClear();
  const saved = guardWork(() => true);
  await render(<ErrorBoundary><Broken /></ErrorBoundary>);
  expect(unsavedWork()).toBe(true);
  expect(reload).not.toHaveBeenCalled();
  saved();
  await render(<ErrorBoundary><Broken /></ErrorBoundary>);
  expect(reload).toHaveBeenCalledTimes(1);
});
