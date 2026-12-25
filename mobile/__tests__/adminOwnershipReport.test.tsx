/** #468 and the #469 review: the admin cockpit's ownership report card. Its state; Open report and (only when stored)
 *  Kredo's original, each asking for the right PDF; one open at a time; an open for one car is stopped when the admin
 *  switches car (A → B → A included) or leaves; a blocked tab is explained; a failure is told, a stale one not. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

const mockOpen = jest.fn<(...a: any[]) => Promise<string>>();
const mockToast = { error: jest.fn(), info: jest.fn() };
jest.mock("@/src/utils/authedPdf", () => ({ openAuthedPdfWeb: (...a: any[]) => mockOpen(...a) }));
jest.mock("@/src/components/feedback/toast", () => ({  // looked up when called: the factory runs before mockToast is set
  toast: { error: (...a: any[]) => mockToast.error(...a), info: (...a: any[]) => mockToast.info(...a) },
}));
jest.mock("lucide-react-native/icons/file-text", () => ({ __esModule: true, default: () => null }));
jest.mock("@/src/components/ComparableListingsCard", () => () => null);
jest.mock("@/src/components/WeBuyCarsListingsCard", () => () => null);
jest.mock("@/src/features/admin-shell/ui", () => {
  const React = require("react");
  const { Pressable, Text, View } = require("react-native");
  return {
    useAdminUi: () => ({ c: { textSecondary: "#888" } }),
    Badge: ({ label, testID }: any) => React.createElement(Text, { testID }, label),
    Card: ({ children, actions }: any) => React.createElement(View, null, actions, children),
    Button: ({ label, onPress, disabled, testID }: any) =>
      React.createElement(Pressable, { testID, onPress: disabled ? undefined : onPress }, React.createElement(Text, null, label)),
  };
});

import { OwnershipCard as SubmissionOwnershipReport } from "@/src/features/admin-dashboard/sections/car/ReportsTab";
import { ownershipState } from "@/src/features/admin-dashboard/sections/car/model";

const car = (id: string, report: any) => ({ selected: { id, reference: id, reports: { kredo_cartrust: report } } }) as any;
const done = { status: "completed", has_original_pdf: true };
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => {
  mockOpen.mockReset();
  mockToast.error.mockReset();
  mockToast.info.mockReset();
});

describe("admin ownership report", () => {
  it("names each state, and only a completed report can be opened", async () => {
    expect(ownershipState(null)).toEqual({ label: "Not ordered", tone: "neutral", ready: false });
    expect(ownershipState({ status: "pending" })).toMatchObject({ label: "Ordered, waiting for the report", ready: false });
    expect(ownershipState({ status: "failed" })).toMatchObject({ label: "Failed", tone: "danger", ready: false });
    expect(ownershipState({ status: "completed" })).toEqual({ label: "Completed", tone: "ok", ready: true });
    await render(<SubmissionOwnershipReport screen={car("A", { status: "pending" })} />);
    expect(screen.queryByTestId("admin-ownership-open")).toBeNull();
  });

  it("opens TradeApp's report and, when stored, Kredo's original; one open at a time", async () => {
    let finish: (v: string) => void = () => {};
    mockOpen.mockImplementation(() => new Promise((r) => { finish = r; }));
    await render(<SubmissionOwnershipReport screen={car("A", done)} />);
    await fireEvent.press(screen.getByTestId("admin-ownership-open"));
    await fireEvent.press(screen.getByTestId("admin-ownership-open"));  // a double tap while it opens
    expect(mockOpen).toHaveBeenCalledTimes(1);
    expect(mockOpen.mock.calls[0][0]).toMatch(/^\/api\/kredo\/cartrust\/pdf\/A\?t=\d+$/);
    await act(async () => finish("opened"));
    await tick();
    mockOpen.mockResolvedValue("opened");
    await fireEvent.press(screen.getByTestId("admin-ownership-original"));
    expect(mockOpen.mock.calls[1][0]).toMatch(/&original=1$/);
  });

  it("offers the certificate only when the server says one is stored, and asks for it (#471)", async () => {
    mockOpen.mockResolvedValue("opened");
    const view = await render(<SubmissionOwnershipReport screen={car("A", { status: "completed" })} />);
    expect(screen.queryByTestId("admin-ownership-certificate")).toBeNull();
    await view.rerender(<SubmissionOwnershipReport screen={car("A", { status: "completed", has_certificate: true })} />);
    await fireEvent.press(screen.getByTestId("admin-ownership-certificate"));
    expect(mockOpen.mock.calls[0][0]).toMatch(/^\/api\/kredo\/cartrust\/pdf\/A\?t=\d+&certificate=1$/);
  });

  it("stops an open when the admin switches car, even back to the same one, or leaves", async () => {
    mockOpen.mockImplementation(() => new Promise(() => {}));  // still opening
    const view = await render(<SubmissionOwnershipReport screen={car("A", done)} />);
    await fireEvent.press(screen.getByTestId("admin-ownership-open"));
    const first = mockOpen.mock.calls[0][1] as { isCurrent: () => boolean; signal: AbortSignal };
    expect(first.isCurrent()).toBe(true);
    await view.rerender(<SubmissionOwnershipReport screen={car("B", done)} />);
    await view.rerender(<SubmissionOwnershipReport screen={car("A", done)} />);  // A → B → A: still a different visit
    expect(first.isCurrent()).toBe(false);
    expect(first.signal.aborted).toBe(true);
    const leaving = await render(<SubmissionOwnershipReport screen={car("C", done)} />);
    await fireEvent.press(leaving.getAllByTestId("admin-ownership-open").slice(-1)[0]);
    const second = mockOpen.mock.calls.slice(-1)[0][1] as { signal: AbortSignal };
    await leaving.unmount();
    expect(second.signal.aborted).toBe(true);
  });

  it("explains a blocked tab, says when Kredo's original isn't stored, and tells a failure but not a stale one", async () => {
    mockOpen.mockResolvedValue("blocked");
    await render(<SubmissionOwnershipReport screen={car("A", { status: "completed", has_original_pdf: false })} />);
    expect(screen.getByTestId("admin-ownership-no-original")).toBeTruthy();
    expect(screen.queryByTestId("admin-ownership-original")).toBeNull();
    await fireEvent.press(screen.getByTestId("admin-ownership-open"));
    await tick();
    expect(mockToast.info).toHaveBeenCalledTimes(1);
    mockOpen.mockRejectedValue(new Error("This report isn't stored, or can't be opened."));
    await fireEvent.press(screen.getByTestId("admin-ownership-open"));
    await tick();
    expect(mockToast.error).toHaveBeenCalledTimes(1);
    mockOpen.mockResolvedValue("stale");
    await fireEvent.press(screen.getByTestId("admin-ownership-open"));
    await tick();
    expect(mockToast.error).toHaveBeenCalledTimes(1);
  });
});
