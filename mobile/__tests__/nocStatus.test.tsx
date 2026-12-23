/** #1468: the NOC overview board and phone page, its alert switches, and the links from it into one panel. */
import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { rows, summary, worstFirst, type Panel, type Tone } from "@/src/features/noc-status/model";

const mockApi = jest.fn<(path: string, options?: any) => Promise<any>>();
let mockWide = false;
let mockWidth = 390;
let mockVisible: () => void = () => {};
let mockManual = false;
const mockInfo = jest.fn<(...a: unknown[]) => void>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options?: any) => mockApi(path, options) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "adm", role: "admin" } }) }));
jest.mock("@/src/features/admin-shell/nocLayout", () => ({ useNocLayout: () => mockWide }));
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({ __esModule: true, default: () => ({ width: mockWidth, height: 900, scale: 1, fontScale: 1 }) }));
jest.mock("@/src/utils/appVisible", () => ({ isAppVisible: () => true, onAppVisible: (f: () => void) => { mockVisible = f; return () => {}; } }));
jest.mock("@/src/features/operations/economy", () => ({
  ...jest.requireActual<typeof import("@/src/features/operations/economy")>("@/src/features/operations/economy"), manualMonitoring: () => mockManual,
}));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { info: (...a: unknown[]) => mockInfo(...a), error: jest.fn(), success: jest.fn() } }));
jest.mock("@/src/components/feedback/ToastHost", () => ({ ToastHost: () => null }));
jest.mock("@/src/utils/reportError", () => ({ reportCaught: () => () => undefined }));
const mockWall = (testID: string) => function Wall({ onExit }: { onExit: () => void }) {
  const { Pressable } = require("react-native");
  return <Pressable testID={testID} onPress={() => onExit()} />;
};
jest.mock("@/src/features/operations/NocWall", () => ({ NocWall: mockWall("wall-open") }));
jest.mock("@/src/features/operations/securityWall/SecurityHost", () => ({ SecurityHost: mockWall("security-open") }));
jest.mock("@/src/features/operations/costs/CostsHost", () => ({ __esModule: true, default: mockWall("costs-open") }));

// Jest can't run Metro's import(): the lazy panels come from the mock above.
const realLazy = React.lazy;
const lazily = jest.spyOn(React, "lazy").mockImplementation((() => realLazy(async () => require("@/src/features/operations/costs/CostsHost"))) as never);
const { OperationsScreen } = require("@/src/features/operations/OperationsScreen");
lazily.mockRestore();
const { StatusScreen } = require("@/src/features/noc-status/StatusScreen");

const panel = (id: Panel["id"], tone: Tone, over: Partial<Panel> = {}): Panel =>
  ({ id, name: id === "costs" ? "Running costs" : id[0].toUpperCase() + id.slice(1), tone, headline: "All clear", note: null, problems: [], figures: [], ...over });
const FIVE = [
  panel("operations", "green", { figures: [{ label: "Open incidents", value: "0" }] }),
  panel("security", "red", { headline: "2 critical findings open", problems: [{ key: "critical", tone: "red", title: "2 critical findings open", detail: null }] }),
  panel("billing", "amber", { problems: [1, 2, 3].map((n) => ({ key: "p" + n, tone: "amber" as const, title: "Problem " + n, detail: null })) }),
  panel("costs", "off", { headline: "No budget set" }),
  panel("backups", "unknown", { headline: "Couldn't be read" }),
];
const PREFS = { catalog: {}, preferences: { noc_alerts: true }, email: { noc_alerts: true }, email_follows: { noc_alerts: false } };
let reading: () => Promise<any>;
let sent: any;

beforeEach(() => {
  jest.clearAllMocks();
  [mockWide, mockWidth, mockManual] = [false, 390, false];
  reading = async () => ({ panels: FIVE });
  sent = { devices: 1, delivered: 1, email: true };
  mockApi.mockImplementation(async (path) => {
    if (path === "/api/operations/panels") return reading();
    if (path === "/api/operations/panels/test-alert") return sent;
    if (path === "/api/notifications/preferences") return PREFS;
    throw new Error("unexpected " + path);
  });
});
const reads = () => mockApi.mock.calls.filter(([path]) => path === "/api/operations/panels").length;
const show = () => render(<StatusScreen onOpen={open} onBack={jest.fn()} />);
const open = jest.fn();

describe("what the screen says", () => {
  test("worst first, and a panel that can't be read comes before one that only needs a look", () => {
    expect(worstFirst(FIVE).map((p) => p.id)).toEqual(["security", "backups", "billing", "operations", "costs"]);
  });

  test("the top line is the worst thing that is true, never green over an unread panel", () => {
    const says = (...tones: Tone[]) => summary(tones.map((t) => panel("billing", t))).text;
    expect(says("green", "red", "red", "unknown")).toBe("2 panels need attention");
    expect(says("green", "unknown", "amber")).toBe("1 panel can't be read");
    expect(says("green", "amber")).toBe("1 panel is worth a look");
    expect(says("green", "off")).toBe("All clear");
    expect(says("off")).toBe("Nothing is being checked");
  });

  test("the board is two large cards and the rest, or two and two without Running costs", () => {
    expect(rows([1, 2, 3, 4, 5])).toEqual([[1, 2], [3, 4, 5]]);
    expect(rows([1, 2, 3, 4])).toEqual([[1, 2], [3, 4]]);
    expect(rows([])).toEqual([]);
  });
});

describe("on a phone", () => {
  test("a list with words beside every colour, nothing to open, and the alert switches", async () => {
    await show();
    await waitFor(() => expect(screen.getByText("1 panel needs attention")).toBeTruthy());
    expect(screen.getByTestId("noc-list")).toBeTruthy();
    for (const [id, word] of [["security", "Needs attention"], ["backups", "No reading"], ["billing", "Worth a look"], ["operations", "All clear"], ["costs", "Not checked"]]) {
      expect(screen.getByTestId("noc-tone-" + id)).toHaveTextContent(word);
    }
    await fireEvent.press(screen.getByTestId("noc-panel-security"));
    expect(open).not.toHaveBeenCalled();
    expect(screen.getByText("The full panels open on a computer or a tablet.")).toBeTruthy();
    await fireEvent(screen.getByTestId("noc-alert-email"), "valueChange", false);
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/notifications/preferences",
      { method: "PUT", body: JSON.stringify({ email: { noc_alerts: false } }) }));
  });

  test("the test button says what was really sent", async () => {
    await show();
    await fireEvent.press(screen.getByTestId("noc-alert-test"));
    await waitFor(() => expect(mockInfo).toHaveBeenLastCalledWith("Test sent", "Push sent to 1 device. The email is on its way."));
    sent = { devices: 0, delivered: 0, email: false };
    await fireEvent.press(screen.getByTestId("noc-alert-test"));
    await waitFor(() => expect(mockInfo).toHaveBeenLastCalledWith("Nothing was sent", expect.any(String)));
  });

  test("coming back to the app reads again, but not straight after a read", async () => {
    await show();
    await waitFor(() => expect(screen.getByText("1 panel needs attention")).toBeTruthy());
    await act(async () => mockVisible());
    expect(reads()).toBe(1);
    const later = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 31_000);
    await act(async () => mockVisible());
    later.mockRestore();
    await waitFor(() => expect(reads()).toBe(2));
  });
});

describe("a reading that can't be trusted", () => {
  test("an old one loses its colour and its headline", async () => {
    jest.useFakeTimers();
    try {
      await show();
      await act(async () => { await jest.advanceTimersByTimeAsync(10); });
      expect(screen.getByTestId("noc-summary")).toHaveTextContent("1 panel needs attention");
      reading = async () => { throw new Error("offline"); };
      await act(async () => { await jest.advanceTimersByTimeAsync(65_000); });
      expect(screen.getByTestId("noc-freshness")).toHaveTextContent(/The last try failed/);
      expect(screen.getByTestId("noc-tone-operations")).toHaveTextContent("All clear");
      await act(async () => { await jest.advanceTimersByTimeAsync(65_000); });
      expect(screen.getByTestId("noc-summary")).toHaveTextContent("Status not current");
      expect(screen.getByTestId("noc-tone-operations")).toHaveTextContent("Last known: All clear");
    } finally {
      jest.useRealTimers();
    }
  });

  test("no answer at all says so, with no panel", async () => {
    reading = async () => { throw new Error("offline"); };
    await show();
    await waitFor(() => expect(screen.getByTestId("noc-summary")).toHaveTextContent("No reading"));
    expect(screen.queryByTestId("noc-panel-operations")).toBeNull();
  });

  test("economy mode reads once, then only when asked", async () => {
    mockManual = true;
    jest.useFakeTimers();
    try {
      await show();
      await act(async () => { await jest.advanceTimersByTimeAsync(240_000); });
      expect(reads()).toBe(1);
      expect(screen.getByTestId("noc-freshness")).toHaveTextContent(/it checks when you ask/);
      await act(async () => { await jest.advanceTimersByTimeAsync(70_000); });
      expect(screen.getByTestId("noc-summary")).toHaveTextContent("Status not current");
      await fireEvent.press(screen.getByTestId("noc-check"));
      await act(async () => { await jest.advanceTimersByTimeAsync(10); });
      expect(reads()).toBe(2);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("on a wide screen", () => {
  beforeEach(() => { [mockWide, mockWidth] = [true, 1440]; });

  test("a board whose cards open their panels, with the alert settings behind a button", async () => {
    await show();
    await waitFor(() => expect(screen.getByTestId("noc-board")).toBeTruthy());
    for (const [id, path] of [["security", "/operations?panel=security"], ["backups", "/backups"]]) {
      await fireEvent.press(await screen.findByTestId("noc-panel-" + id));
      expect(open).toHaveBeenLastCalledWith(path);
    }
    expect(screen.getByLabelText("Security. Needs attention. 2 critical findings open. Open the panel")).toBeTruthy();
    expect(screen.getByText("And 1 more")).toBeTruthy(); // the small cards show two problems
    expect(screen.queryByTestId("noc-alerts")).toBeNull();
    await fireEvent.press(screen.getByTestId("noc-alerts-open"));
    expect(await screen.findByTestId("noc-alerts")).toBeTruthy();
  });
});

describe("a link into one panel", () => {
  const ops = (over: object = {}) => ({ phase: "live", receivedAt: Date.now(), history: [], busy: false, notice: null, refresh: jest.fn(), act: jest.fn(),
    retireStopped: jest.fn(), setScope: jest.fn(), data: { observed_at: "2026-12-01T10:00:00Z", features: { running_costs: true }, database: {}, api: {},
      services: [], incidents: [], deployment: {}, jobs: [], modules: {}, shared_status: "not_configured", shared: null }, ...over });
  const at = (panelName: string | undefined, over?: object, closed = jest.fn()) =>
    [<OperationsScreen key="o" ops={ops(over)} onBack={jest.fn()} panel={panelName} onPanelClosed={closed} />, closed] as const;

  test("opens that panel, and closing it goes back to where the link was", async () => {
    const [ui, closed] = at("security");
    await render(ui);
    await fireEvent.press(screen.getByTestId("security-open"));
    expect(closed).toHaveBeenCalledTimes(1);
  });

  test("a panel opened from the console still closes to the console", async () => {
    const [ui, closed] = at(undefined);
    await render(ui);
    await fireEvent.press(screen.getByTestId("ops-wall"));
    await fireEvent.press(screen.getByTestId("wall-open"));
    expect(closed).not.toHaveBeenCalled();
    expect(screen.getByTestId("ops-wall")).toBeTruthy();
  });

  test("Running costs waits for the server's yes, and a no shows the console", async () => {
    const loading = { phase: "loading", data: null };
    const { rerender } = await render(at("costs", loading)[0]);
    expect(screen.getByTestId("ops-opening")).toBeTruthy();
    expect(screen.queryByTestId("costs-open")).toBeNull();
    await rerender(at("costs")[0]);
    expect(await screen.findByTestId("costs-open")).toBeTruthy();
    await screen.unmount();

    const denied = { data: { ...ops().data, features: { running_costs: false } } };
    const again = await render(at("costs", loading)[0]);
    await again.rerender(at("costs", denied)[0]);
    expect(screen.queryByTestId("costs-open")).toBeNull();
    expect(screen.getByTestId("ops-wall")).toBeTruthy();
  });

  test("an unknown name opens the console", async () => {
    for (const name of ["nothing", "constructor"]) {
      await render(at(name)[0]);
      expect(screen.getByTestId("ops-wall")).toBeTruthy();
      await screen.unmount();
    }
  });
});
