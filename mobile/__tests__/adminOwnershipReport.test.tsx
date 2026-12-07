/** #468 and the #469 review: the admin cockpit's ownership report card. Its state; Open report and (only when stored)
 *  Kredo's original, each asking for the right PDF; one open at a time; a failure told, a stale one not. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";

const mockOpen = jest.fn<(...a: any[]) => Promise<string>>();
const mockToast = { error: jest.fn(), info: jest.fn() };
jest.mock("@/src/utils/authedPdf", () => ({ openAuthedPdfWeb: (...a: any[]) => mockOpen(...a) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: mockToast }));
jest.mock("lucide-react-native", () => ({ FileText: () => null }));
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

import { ownershipState, SubmissionOwnershipReport } from "@/src/features/admin-dashboard/sections/SubmissionOwnershipReport";

const car = (report: any) => ({ selected: { id: "sub-1", reference: "TA-000001", reports: { kredo_cartrust: report } } }) as any;

beforeEach(() => {
  mockOpen.mockReset();
  mockToast.error.mockReset();
});

describe("admin ownership report", () => {
  it("names each state, and only a completed report can be opened", () => {
    expect(ownershipState(null)).toEqual({ label: "Not ordered", tone: "neutral", ready: false });
    expect(ownershipState({ status: "pending" })).toMatchObject({ label: "Ordered, waiting for the report", ready: false });
    expect(ownershipState({ status: "failed" })).toMatchObject({ label: "Failed", tone: "danger", ready: false });
    expect(ownershipState({ status: "completed" })).toEqual({ label: "Completed", tone: "ok", ready: true });
    render(<SubmissionOwnershipReport screen={car({ status: "pending" })} />);
    expect(screen.queryByTestId("admin-ownership-open")).toBeNull();
  });

  it("opens TradeAPP's report and, when stored, Kredo's original; one open at a time", async () => {
    let finish: (v: string) => void = () => {};
    mockOpen.mockImplementation(() => new Promise((r) => { finish = r; }));
    render(<SubmissionOwnershipReport screen={car({ status: "completed", has_original_pdf: true })} />);
    fireEvent.press(screen.getByTestId("admin-ownership-open"));
    fireEvent.press(screen.getByTestId("admin-ownership-open"));  // a double tap while it opens
    expect(mockOpen).toHaveBeenCalledTimes(1);
    expect(mockOpen.mock.calls[0][0]).toMatch(/^\/api\/kredo\/cartrust\/pdf\/sub-1\?t=\d+$/);
    finish("opened");
    await screen.findByTestId("admin-ownership-original");
    await new Promise((r) => setTimeout(r, 0));
    fireEvent.press(screen.getByTestId("admin-ownership-original"));
    expect(mockOpen.mock.calls[1][0]).toMatch(/&original=1$/);
  });

  it("says when Kredo's original isn't stored, and tells a failure but not a stale one", async () => {
    mockOpen.mockRejectedValue(new Error("This report isn't stored, or can't be opened."));
    render(<SubmissionOwnershipReport screen={car({ status: "completed", has_original_pdf: false })} />);
    expect(screen.getByTestId("admin-ownership-no-original")).toBeTruthy();
    expect(screen.queryByTestId("admin-ownership-original")).toBeNull();
    fireEvent.press(screen.getByTestId("admin-ownership-open"));
    await new Promise((r) => setTimeout(r, 0));
    expect(mockToast.error).toHaveBeenCalledTimes(1);
    mockOpen.mockResolvedValue("stale");
    fireEvent.press(screen.getByTestId("admin-ownership-open"));
    await new Promise((r) => setTimeout(r, 0));
    expect(mockToast.error).toHaveBeenCalledTimes(1);
  });
});
