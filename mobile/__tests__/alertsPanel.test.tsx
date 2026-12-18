/** #449 alert centre: rows grouped by SAST day with the unread ones marked; opening one marks it read and goes to its
 *  car (app paths only); "Mark all read"; older pages; the badge count. Backend mocked. */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet, Text } from "react-native";

const mockCalls: { path: string; body?: string }[] = [];
let mockPages: Record<string, any> = {};
let mockReadFails = false;
let mockReadHold: Promise<void> | null = null;
const mockApi = jest.fn(async (path: string, opts?: { body?: string }): Promise<any> => {
  mockCalls.push({ path, body: opts?.body });
  if (path === "/api/alerts/read") {
    if (mockReadHold) await mockReadHold;
    if (mockReadFails) throw new Error("offline");
    return { unread: 0 };
  }
  if (path === "/api/alerts/unread") return { unread: 4 };
  return mockPages[path] ?? { items: [], unread: 0, next: null };
});
jest.mock("@/src/api", () => ({ apiFetch: (path: string, opts?: any) => mockApi(path, opts) }));
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/src/redesign/Layer", () => ({ Layer: ({ children }: any) => children }));

import { AlertsPanel, dayLabel } from "@/src/redesign/AlertsPanel";
import { refreshUnread, useUnreadAlerts } from "@/src/features/alerts/alerts";
import { bumpAuthGeneration } from "@/src/context/authGeneration";

const at = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const A = (id: string, over: object) => ({ id, kind: "cover", title: id, message: "m " + id, action_url: "/vehicle/s1",
  created_at: at(60_000), read: false, ...over });

beforeEach(() => {
  mockCalls.length = 0;
  mockPush.mockClear();
  mockPages = {};
  mockReadFails = false;
  mockReadHold = null;
});

describe("alert centre (#449)", () => {
  test("days are SAST calendar days", () => {
    const now = new Date("2026-12-17T08:00:00Z");  // 10:00 SAST
    expect(dayLabel("2026-12-16T22:30:00Z", now)).toBe("Today");      // 00:30 SAST on the 17th
    expect(dayLabel("2026-12-16T21:30:00Z", now)).toBe("Yesterday");  // 23:30 SAST on the 16th
    expect(dayLabel("2026-12-03T10:00:00Z", now)).toBe("3 Dec");
  });

  test("lists, opens one, marks all read and loads older ones", async () => {
    const first = [A("New cover", {}), A("Declined", { kind: "lost", read: true, action_url: "https://evil.example/x" })];
    mockPages["/api/alerts"] = { items: first, unread: 1, next: "cursor 1|x" };
    mockPages[`/api/alerts?before=${encodeURIComponent("cursor 1|x")}`] =
      { items: [A("Old", { created_at: at(5 * 86_400_000), read: true })], unread: 1, next: null };
    const onClose = jest.fn();
    await render(<AlertsPanel desk left={200} onClose={onClose} onProfile={() => undefined} />);
    await act(async () => {});
    expect(screen.getByText("Today")).toBeTruthy();
    expect(screen.getAllByTestId("alert-unread-dot")).toHaveLength(1);
    // Older alerts come after the last one shown.
    await act(async () => { fireEvent.press(screen.getByTestId("alerts-older")); });
    expect(screen.getByText("Old")).toBeTruthy();
    expect(screen.queryByTestId("alerts-older")).toBeNull();
    // A link that isn't an app path is never followed; it is only marked read if unread (this one was read).
    await act(async () => { fireEvent.press(screen.getByTestId("alert-Declined")); });
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockCalls.some(c => c.path === "/api/alerts/read")).toBe(false);
    // Opening an unread one marks it read and goes to its car.
    await act(async () => { fireEvent.press(screen.getByTestId("alert-New cover")); });
    expect(mockCalls.find(c => c.path === "/api/alerts/read")?.body).toBe(JSON.stringify({ ids: ["New cover"] }));
    expect(mockPush).toHaveBeenCalledWith("/vehicle/s1");
    expect(onClose).toHaveBeenCalled();
  });

  test("the phone panel clears the status bar and home bar; desktop is unchanged (#1336)", async () => {
    const safeArea = require("react-native-safe-area-context");
    const impl = safeArea.useSafeAreaInsets.getMockImplementation();  // the jest mock is itself a mock: put it back after
    const spy = jest.spyOn(safeArea, "useSafeAreaInsets").mockReturnValue({ top: 47, bottom: 34, left: 0, right: 0 });
    mockPages["/api/alerts"] = { items: [], unread: 0, next: null };
    const view = await render(<AlertsPanel desk={false} left={0} onClose={() => undefined} onProfile={() => undefined} />);
    await act(async () => {});
    const phone = StyleSheet.flatten(screen.getByTestId("alerts-panel").props.style);
    expect([phone.paddingTop, phone.paddingBottom]).toEqual([47, 34]);
    await view.unmount();
    await render(<AlertsPanel desk left={200} onClose={() => undefined} onProfile={() => undefined} />);
    await act(async () => {});
    const desk = StyleSheet.flatten(screen.getByTestId("alerts-panel").props.style);
    expect([desk.paddingTop, desk.paddingBottom]).toEqual([undefined, undefined]);
    spy.mockImplementation(impl);
  });

  test("mark all read, and the empty state", async () => {
    mockPages["/api/alerts"] = { items: [A("One", {}), A("Two", {})], unread: 2, next: null };
    const view = await render(<AlertsPanel desk={false} left={0} onClose={() => undefined} onProfile={() => undefined} />);
    await act(async () => {});
    await act(async () => { fireEvent.press(screen.getByTestId("alerts-read-all")); });
    expect(mockCalls.find(c => c.path === "/api/alerts/read")?.body).toBe("{}");
    expect(screen.queryAllByTestId("alert-unread-dot")).toHaveLength(0);
    expect(screen.queryByTestId("alerts-read-all")).toBeNull();
    await view.unmount();
    mockPages["/api/alerts"] = { items: [], unread: 0, next: null };
    await render(<AlertsPanel desk={false} left={0} onClose={() => undefined} onProfile={() => undefined} />);
    await act(async () => {});
    expect(screen.getByTestId("alerts-empty")).toBeTruthy();
  });

  test("an unread alert past the first page still offers Mark all read; a failed write shows the server's state", async () => {
    // The newest 30 are read; the 31st (not loaded) is unread, so the server's total is 1.
    const page = Array.from({ length: 30 }, (_, i) => A("R" + i, { read: true }));
    mockPages["/api/alerts"] = { items: page, unread: 1, next: "c" };
    await render(<AlertsPanel desk left={200} onClose={() => undefined} onProfile={() => undefined} />);
    await act(async () => {});
    expect(screen.queryAllByTestId("alert-unread-dot")).toHaveLength(0);
    expect(screen.getByTestId("alerts-read-all")).toBeTruthy();
    // The write fails: the count comes back and the list is read again from the server.
    mockReadFails = true;
    const reads = () => mockCalls.filter(c => c.path === "/api/alerts").length;
    const before = reads();
    await act(async () => { fireEvent.press(screen.getByTestId("alerts-read-all")); });
    expect(reads()).toBe(before + 1);
    expect(screen.getByTestId("alerts-read-all")).toBeTruthy();
    // It works the second time: the server's count is 0 and the link goes.
    mockReadFails = false;
    await act(async () => { fireEvent.press(screen.getByTestId("alerts-read-all")); });
    expect(screen.queryByTestId("alerts-read-all")).toBeNull();
  });

  test("a mark-read that fails after another sign-in neither restores the old count nor reloads", async () => {
    mockPages["/api/alerts"] = { items: [A("Mine", {})], unread: 1, next: null };
    function Shown() { return <Text testID="n">{String(useUnreadAlerts())}</Text>; }
    await render(<><Shown /><AlertsPanel desk left={200} onClose={() => undefined} onProfile={() => undefined} /></>);
    await act(async () => {});
    let release!: () => void;
    mockReadHold = new Promise<void>(r => { release = r; });
    mockReadFails = true;
    await act(async () => { fireEvent.press(screen.getByTestId("alerts-read-all")); });
    const lists = mockCalls.filter(c => c.path === "/api/alerts").length;
    mockPages["/api/alerts"] = { items: [], unread: 0, next: null };
    await act(async () => { bumpAuthGeneration(); });  // someone else signs in; their badge is read afresh
    expect(mockCalls.at(-1)?.path).toBe("/api/alerts/unread");
    await act(async () => { release(); });              // the old request now fails
    // the new session's count, not the old 1 (outside the modal panel, so hidden from default queries)
    expect(screen.getByTestId("n", { includeHiddenElements: true }).props.children).toBe("4");
    expect(mockCalls.filter(c => c.path === "/api/alerts").length).toBe(lists);  // no reload for the old session
  });

  test("the badge reads one small count", async () => {
    function Shown() { return <Text testID="n">{String(useUnreadAlerts())}</Text>; }
    await render(<Shown />);
    await act(async () => { await refreshUnread(); });
    expect(screen.getByTestId("n").props.children).toBe("4");
    expect(mockCalls.every(c => c.path === "/api/alerts/unread")).toBe(true);
  });
});
