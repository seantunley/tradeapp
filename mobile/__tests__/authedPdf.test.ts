/**
 * @jest-environment jsdom
 */
/** #469 review: the web PDF opener reserves the tab in the click, falls back to a download when it's blocked, refuses
 *  anything that isn't a PDF, says what went wrong, and never shows a report after sign-out or a change of car. */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/src/api", () => ({ withSession: async () => ({ headers: { Authorization: "Bearer t" } }) }));

import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { openAuthedPdfWeb } from "@/src/utils/authedPdf";

const pdf = (status = 200, type = "application/pdf") =>
  ({ ok: status < 400, status, headers: { get: () => type }, blob: async () => new Blob(["%PDF-"]) }) as any;

let tab: any;
beforeEach(() => {
  tab = { closed: false, opener: {}, document: { title: "" }, location: { href: "" }, close: jest.fn(() => { tab.closed = true; }) };
  (window as any).open = jest.fn(() => tab);
  (URL as any).createObjectURL = jest.fn(() => "blob:report");
  (URL as any).revokeObjectURL = jest.fn();
});
afterEach(() => jest.restoreAllMocks());

describe("openAuthedPdfWeb", () => {
  it("reserves the tab before any await, cuts its opener, and shows the PDF in it", async () => {
    (global as any).fetch = jest.fn(async () => pdf());
    const done = openAuthedPdfWeb("/api/x.pdf", { isCurrent: () => true, filename: "x.pdf" });
    expect(window.open).toHaveBeenCalledWith("", "_blank");  // synchronously, inside the click
    expect(await done).toBe("opened");
    expect(tab.opener).toBeNull();
    expect(tab.location.href).toBe("blob:report");
    expect((global as any).fetch.mock.calls[0][1].headers).toEqual({ Authorization: "Bearer t" });  // the header, not a link token
  });

  it("downloads instead when the browser blocks the tab", async () => {
    (window as any).open = jest.fn(() => null);
    (global as any).fetch = jest.fn(async () => pdf());
    const click = jest.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    expect(await openAuthedPdfWeb("/api/x.pdf", { isCurrent: () => true, filename: "x.pdf" })).toBe("downloaded");
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("shows nothing and closes the tab after a sign-out or a change of car, and says nothing", async () => {
    (global as any).fetch = jest.fn(async () => { bumpAuthGeneration(); return pdf(); });
    expect(await openAuthedPdfWeb("/api/x.pdf", { isCurrent: () => true, filename: "x.pdf" })).toBe("stale");
    expect(tab.close).toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    let current = true;
    (global as any).fetch = jest.fn(async () => { current = false; return pdf(); });
    tab.closed = false;
    expect(await openAuthedPdfWeb("/api/x.pdf", { isCurrent: () => current, filename: "x.pdf" })).toBe("stale");
    (global as any).fetch = jest.fn(async () => { current = false; return pdf(500); });  // a failure after moving on: quiet
    tab.closed = false;
    expect(await openAuthedPdfWeb("/api/x.pdf", { isCurrent: () => current, filename: "x.pdf" })).toBe("stale");
  });

  it("refuses what isn't a PDF and names the server's refusals, closing the tab", async () => {
    (global as any).fetch = jest.fn(async () => pdf(200, "text/html"));
    await expect(openAuthedPdfWeb("/api/x.pdf", { isCurrent: () => true, filename: "x.pdf" })).rejects.toThrow("didn't send a PDF");
    expect(tab.close).toHaveBeenCalled();
    for (const [status, text] of [[401, "Sign in again"], [403, "can't open"], [404, "isn't stored"], [409, "changed"],
                                   [503, "busy"], [500, "answered 500"]] as const) {
      tab.closed = false;
      (global as any).fetch = jest.fn(async () => pdf(status));
      await expect(openAuthedPdfWeb("/api/x.pdf", { isCurrent: () => true, filename: "x.pdf" })).rejects.toThrow(text);
    }
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});
