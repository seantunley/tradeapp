/** The PDFs of a car (#1499): the full report on the owner's page, and the Trust Report and the reconditioning sheet on
 *  an admin's phone. The tab is taken at the press, and a refusal is said. Deleting a car says it can be restored (#1614). */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { Platform } from "react-native";

const mockError = jest.fn();
const mockSuccess = jest.fn();
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: (...a: unknown[]) => mockSuccess(...a), warning: jest.fn(), error: (...a: unknown[]) => mockError(...a) } }));
const mockConfirm = jest.fn((..._a: unknown[]) => Promise.resolve(true));
jest.mock("@/src/utils/vehicle-detail", () => ({ confirmAsync: (...a: unknown[]) => mockConfirm(...a) }));

const mockShare = jest.fn((..._a: unknown[]) => Promise.resolve());
jest.mock("expo-sharing", () => ({ isAvailableAsync: () => Promise.resolve(true), shareAsync: (...a: unknown[]) => mockShare(...a) }));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: () => Promise.reject(new Error("No browser")) }));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/", makeDirectoryAsync: () => Promise.resolve(), deleteAsync: () => Promise.resolve(),
  createDownloadResumable: () => ({ cancelAsync: () => Promise.resolve(),
    downloadAsync: () => Promise.resolve({ status: 200, headers: { "Content-Type": "application/pdf" } }) }),
}));

const { useVehicleDocuments } = require("@/src/features/vehicle/hooks/useVehicleDocuments");

const steps: string[] = [];
let answer: any;
const tab = { closed: false, close: () => { steps.push("tab closed"); }, document: { title: "" }, location: { href: "" } };
const open = jest.fn((): unknown => { steps.push("tab"); return tab; });

async function openReport(handler = "handleOpenReportPdf") {
  const noop = () => {};
  const hook = await renderHook(() => useVehicleDocuments({ id: "s1", sub: { id: "s1", reference: "TA-1", report_orders: [] }, colors: {},
    router: { push: noop, back: noop }, setSub: noop, setDeleting: noop, setOrderingReportType: noop, confirmReport: null,
    setConfirmReport: noop, setDownloadingPdf: noop, fetchKredoHistory: noop, orderCartrust: noop }));
  await act(async () => { await (hook.result.current as any)[handler]("factory_options"); });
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
    expect.objectContaining({ message: "Your browser blocked the new tab. Allow pop-ups for TradeApp, then try again." })); // no Download button here
});

it("closes the tab and gives the server's own reason when the account is on hold", async () => {
  answer = { ok: false, status: 402, json: async () => ({ detail: "Your account is on hold. Pay the invoice in Profile." }) };
  await openReport();
  expect(steps.at(-1)).toBe("tab closed");
  expect(mockError).toHaveBeenCalledWith("Couldn't open the report PDF",
    expect.objectContaining({ message: "Your account is on hold. Pay the invoice in Profile." }));
});

it("deleting a car says it goes to the trash and can be restored, before and after (#1614)", async () => {
  answer = { ok: true, status: 200, headers: { get: () => "application/json" }, text: async () => "{}", json: async () => ({}) };
  await openReport("handleDelete");
  expect(mockConfirm).toHaveBeenCalledWith("Delete submission?", "TA-1 moves to the trash. It can be restored from Audit and logs.", "Delete");
  expect(steps).toEqual([expect.stringMatching(/\/api\/admin\/submissions\/s1$/)]);
  expect(mockSuccess).toHaveBeenCalledWith("Submission deleted", "It is in the trash and can be restored from Audit and logs.");
});

describe.each([
  ["Trust Report", "handleDownloadPdf", "valuation.pdf", "Couldn't open the Trust Report"],
  ["reconditioning sheet", "handleDownloadReconditioningPdf", "reconditioning.pdf", "Couldn't open the reconditioning sheet"],
])("the %s on an admin's phone", (_name, handler, file, failed) => {
  it("takes its tab at the press, before the file is read", async () => {
    await openReport(handler);
    expect(steps).toEqual(["tab", `read /api/submissions/s1/${file}`]);
    expect(tab.location.href).toBe("blob:report");
    expect(mockError).not.toHaveBeenCalled();
  });

  it("says so when the browser blocks the tab, and reads nothing", async () => {
    open.mockReturnValueOnce(null);
    await openReport(handler);
    expect(steps).toEqual([]);
    expect(mockError).toHaveBeenCalledWith(failed, expect.objectContaining({ message: expect.stringContaining("Allow pop-ups") }));
  });

  it("never shows the server's raw answer", async () => {
    answer = { ok: false, status: 500, text: async () => "Traceback: secret", json: async () => ({ detail: "Traceback: secret" }) };
    await openReport(handler);
    expect(steps.at(-1)).toBe("tab closed");
    expect(mockError).toHaveBeenCalledWith(failed, expect.objectContaining({ message: "The report couldn't be opened (the server answered 500)." }));
  });

  it("is handed over to share on a phone that can't show it", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "android" });
    answer = { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ grant: "g1" }), text: async () => "{}" };
    mockShare.mockClear();
    await openReport(handler);
    expect(mockShare).toHaveBeenCalledTimes(1);
    expect(mockError).not.toHaveBeenCalled();
  });
});
