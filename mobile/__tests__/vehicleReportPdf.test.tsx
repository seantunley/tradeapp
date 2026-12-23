/** "Open the full report PDF" on the owner's car page (#1499): the tab is taken at the press, and a refusal is said. */
import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { Platform } from "react-native";

const mockError = jest.fn();
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: jest.fn(), warning: jest.fn(), error: (...a: unknown[]) => mockError(...a) } }));

const { useVehicleDocuments } = require("@/src/features/vehicle/hooks/useVehicleDocuments");

const steps: string[] = [];
let answer: any;
const tab = { closed: false, close: () => { steps.push("tab closed"); }, document: { title: "" }, location: { href: "" } };
const open = jest.fn((): unknown => { steps.push("tab"); return tab; });

async function openReport() {
  const noop = () => {};
  const hook = await renderHook(() => useVehicleDocuments({ id: "s1", sub: { id: "s1", reference: "TA-1", report_orders: [] }, colors: {},
    router: { push: noop, back: noop }, setSub: noop, setDeleting: noop, setOrderingReportType: noop, confirmReport: null,
    setConfirmReport: noop, setDownloadingPdf: noop, fetchKredoHistory: noop, orderCartrust: noop }));
  await act(async () => { await (hook.result.current as any).handleOpenReportPdf("factory_options"); });
}

beforeEach(() => {
  steps.length = 0;
  mockError.mockClear();
  tab.location.href = "";
  answer = { ok: true, status: 200, headers: { get: () => "application/pdf" }, blob: async () => ({}) };
  Object.defineProperty(Platform, "OS", { configurable: true, value: "web" });
  const page = globalThis as any;
  page.window = page;
  page.open = open;
  page.fetch = jest.fn(async (url: string) => { steps.push("read " + new URL(url, "https://api.test").pathname); return answer; });
  page.URL.createObjectURL = () => "blob:report";
  page.URL.revokeObjectURL = () => {};
});

it("takes its tab at the press, before the report is read, so the browser lets it open", async () => {
  await openReport();
  expect(steps).toEqual(["tab", "read /api/submissions/s1/reports/factory_options.pdf"]);
  expect(tab.location.href).toBe("blob:report");
  expect(mockError).not.toHaveBeenCalled();
});

it("says so when the browser blocks the tab, and reads nothing", async () => {
  open.mockReturnValueOnce(null);
  await openReport();
  expect(steps).toEqual([]);
  expect(mockError).toHaveBeenCalledWith("Couldn't open the report PDF",
    expect.objectContaining({ message: "Your browser blocked the new tab. Allow pop-ups for TradeAPP, then try again." })); // no Download button here
});

it("closes the tab and gives the server's own reason when the account is on hold", async () => {
  answer = { ok: false, status: 402, json: async () => ({ detail: "Your account is on hold. Pay the invoice in Profile." }) };
  await openReport();
  expect(steps.at(-1)).toBe("tab closed");
  expect(mockError).toHaveBeenCalledWith("Couldn't open the report PDF",
    expect.objectContaining({ message: "Your account is on hold. Pay the invoice in Profile." }));
});
