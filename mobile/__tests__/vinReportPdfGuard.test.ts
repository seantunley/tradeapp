/** Review on #630: a VIN report PDF (it can hold owners' names) is delivered only to the session, dealership and screen
 *  that asked for it. A sign-out or switch, or the screen letting go, drops it ("stale": nothing shared, no error) and
 *  cancels the download; a reply that isn't a PDF is refused; the phone's downloaded copy never stays behind. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

import { bumpAuthGeneration } from "@/src/context/authGeneration";

type Done = { status: number; headers: Record<string, string>; uri: string } | undefined;
let finish!: (r: Done) => void;
const mockCancel = jest.fn(() => Promise.resolve());
const mockDelete = jest.fn((..._a: unknown[]) => Promise.resolve());
const mockShare = jest.fn((..._a: unknown[]) => Promise.resolve());
const mockCreate = jest.fn((..._a: unknown[]) => ({
  downloadAsync: () => new Promise<Done>((ok) => { finish = ok; }),
  cancelAsync: mockCancel,
}));

jest.mock("@/src/api", () => ({
  withSession: () => Promise.resolve({ headers: { Authorization: "Bearer t" } }),
  getActingDealership: () => "D1",
  grantedUrl: () => Promise.resolve("https://api.example/x"),
}));
jest.mock("@/src/utils/authedPdf", () => ({ FAILURES: { 403: "You can't open this report." }, openAuthedPdfWeb: jest.fn() }));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  createDownloadResumable: (...a: unknown[]) => mockCreate(...a),
  deleteAsync: (...a: unknown[]) => mockDelete(...a),
  makeDirectoryAsync: () => Promise.resolve(),
}));
jest.mock("expo-sharing", () => ({ isAvailableAsync: () => Promise.resolve(true), shareAsync: (...a: unknown[]) => mockShare(...a) }));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn() }));

const { openVinReportPdf } = require("@/src/utils/vinReportPdf");
const ORDER = { id: "o1", vin: "AHTKB3CD702614573", report_type: "kredo_cartrust" };
const NAME = "vin-report_kredo-cartrust_AHTKB3CD702614573.pdf";
const FILE = `file:///cache/x/${NAME}`; // what the mocked download reports back
/** The n-th download's own folder (each opening downloads into one of its own). */
const dirOf = (n: number) => { const f = mockCreate.mock.calls[n][1] as string; return f.slice(0, f.lastIndexOf("/") + 1); };
const tick = () => new Promise((ok) => setTimeout(ok, 0));

beforeEach(() => { [mockCancel, mockDelete, mockShare, mockCreate].forEach((f) => f.mockClear()); });

describe("VIN report PDF delivery", () => {
  it("is sent with the session and acting dealership, shared, then its copy deleted", async () => {
    const p = openVinReportPdf(ORDER, "download");
    await tick();
    expect((mockCreate.mock.calls[0][2] as any).headers).toEqual({ Authorization: "Bearer t", "X-Dealership-Id": "D1" });
    finish({ status: 200, headers: { "Content-Type": "application/pdf" }, uri: FILE });
    await expect(p).resolves.toBe("done");
    expect(mockShare).toHaveBeenCalledTimes(1);
    expect(mockCreate.mock.calls[0][1]).toBe(`${dirOf(0)}${NAME}`); // the friendly name, in its own folder
    expect(dirOf(0)).toMatch(/^file:\/\/\/cache\/vin-report-/);
    expect(mockDelete).toHaveBeenCalledWith(dirOf(0), { idempotent: true });
  });

  it("a sign-out or dealership switch mid-download drops it: cancelled, nothing shared, the copy deleted, no error", async () => {
    const p = openVinReportPdf(ORDER, "download");
    await tick();
    bumpAuthGeneration();
    expect(mockCancel).toHaveBeenCalled();
    finish({ status: 200, headers: { "Content-Type": "application/pdf" }, uri: FILE });
    await expect(p).resolves.toBe("stale");
    expect(mockShare).not.toHaveBeenCalled();
    expect(mockDelete).toHaveBeenCalledWith(dirOf(0), { idempotent: true });
  });

  it("the screen letting go (closed sheet) drops a late answer", async () => {
    const ctrl = new AbortController();
    const p = openVinReportPdf(ORDER, "download", { signal: ctrl.signal });
    await tick();
    ctrl.abort();
    finish({ status: 200, headers: { "Content-Type": "application/pdf" }, uri: FILE });
    await expect(p).resolves.toBe("stale");
    expect(mockShare).not.toHaveBeenCalled();
  });

  it("refuses anything that isn't a PDF, and a refusal, deleting the copy", async () => {
    let p = openVinReportPdf(ORDER, "download");
    await tick();
    finish({ status: 200, headers: { "Content-Type": "text/html" }, uri: FILE });
    await expect(p).rejects.toThrow("The server didn't send a PDF.");
    p = openVinReportPdf(ORDER, "download");
    await tick();
    finish({ status: 403, headers: { "Content-Type": "application/json" }, uri: FILE });
    await expect(p).rejects.toThrow("You can't open this report.");
    expect(mockShare).not.toHaveBeenCalled();
    expect(mockDelete).toHaveBeenCalledWith(dirOf(1), { idempotent: true });
  });

  it("a close and reopen of the same VIN and type: each opening has its own file; the old one's cleanup never touches the new", async () => {
    const finishes: ((r: Done) => void)[] = [];
    const ctrl = new AbortController();
    const a = openVinReportPdf(ORDER, "download", { signal: ctrl.signal });
    await tick();
    finishes.push(finish);
    ctrl.abort(); // the sheet closed; its download is still finishing
    const b = openVinReportPdf(ORDER, "download");
    await tick();
    finishes.push(finish);
    expect(dirOf(0)).not.toBe(dirOf(1));
    finishes[0]({ status: 200, headers: { "Content-Type": "application/pdf" }, uri: FILE });
    await expect(a).resolves.toBe("stale");
    expect(mockDelete.mock.calls.map((c) => c[0])).toEqual([dirOf(0)]); // only the old opening's own folder
    finishes[1]({ status: 200, headers: { "Content-Type": "application/pdf" }, uri: FILE });
    await expect(b).resolves.toBe("done");
    expect(mockShare).toHaveBeenCalledTimes(1);
    expect(mockShare.mock.calls[0][0]).toBe(`${dirOf(1)}${NAME}`); // the new opening shares its own file
  });
});
