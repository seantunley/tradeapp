/**
 * @jest-environment jsdom
 */
/** #728 review: a verification document is saved as a download on the web, never shown in a tab, even when the
 *  browser allows pop-ups; the session goes in the header; a session change saves nothing; refusals are named. */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockSession = jest.fn(async () => ({ headers: { Authorization: "Bearer t" } }) as RequestInit);
jest.mock("@/src/api", () => ({ withSession: () => mockSession(), getActingDealership: () => null }));

import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { downloadAuthedWeb } from "@/src/utils/authedDownload";

const file = (status = 200, type = "application/pdf") =>
  ({ ok: status < 400, status, headers: { get: () => type }, blob: async () => new Blob(["%PDF-"]) }) as any;

let fetchMock: any;
let clicked: { href: string; download: string }[];
beforeEach(() => {
  (window as any).open = jest.fn(() => ({ closed: false, location: { href: "" } }));  // pop-ups allowed
  Object.defineProperty(globalThis, "URL", {
    configurable: true, writable: true, value: { createObjectURL: jest.fn(() => "blob:doc"), revokeObjectURL: jest.fn() },
  });
  clicked = [];
  jest.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push({ href: this.getAttribute("href") || "", download: this.download });
  });
  fetchMock = jest.fn(async () => file());
  (global as any).fetch = fetchMock;
  mockSession.mockImplementation(async () => ({ headers: { Authorization: "Bearer t" } }));
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe("downloadAuthedWeb", () => {
  it("saves through a download link and never opens a tab, even with pop-ups allowed", async () => {
    expect(await downloadAuthedWeb("/api/admin/onboarding/a/documents/b", "address-12345678.pdf")).toBe("saved");
    expect(window.open).not.toHaveBeenCalled();
    expect(clicked).toEqual([{ href: "blob:doc", download: "address-12345678.pdf" }]);
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ Authorization: "Bearer t" });
  });

  it("saves nothing when the session changes during the fetch", async () => {
    fetchMock.mockImplementation(async () => { bumpAuthGeneration(); return file(); });
    expect(await downloadAuthedWeb("/api/x", "x.pdf")).toBe("stale");
    expect(clicked).toEqual([]);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("refuses an unexpected type and names a missing file", async () => {
    fetchMock.mockImplementation(async () => file(200, "text/html"));
    await expect(downloadAuthedWeb("/api/x", "x.pdf")).rejects.toThrow("unexpected file type");
    fetchMock.mockImplementation(async () => file(404));
    await expect(downloadAuthedWeb("/api/x", "x.pdf")).rejects.toThrow("no longer available");
    expect(clicked).toEqual([]);
  });
});
