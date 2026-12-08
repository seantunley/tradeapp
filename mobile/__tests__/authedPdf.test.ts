/**
 * @jest-environment jsdom
 */
/** #469 review: the web PDF opener. The tab is reserved in the click; a blocked tab fetches nothing; nothing is sent or
 *  shown after a sign-out (while the session is read, during the fetch or the download) or once the screen moved on;
 *  a tab the user closed cancels; anything that isn't a PDF is refused and the server's refusals are named. */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockSession = jest.fn(async () => ({ headers: { Authorization: "Bearer t" } }) as RequestInit);
let mockActing: string | null = null;
jest.mock("@/src/api", () => ({ withSession: () => mockSession(), getActingDealership: () => mockActing }));

import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { openAuthedPdfWeb } from "@/src/utils/authedPdf";

const pdf = (status = 200, type = "application/pdf", blob = async () => new Blob(["%PDF-"])) =>
  ({ ok: status < 400, status, headers: { get: () => type }, blob }) as any;
const call = (isCurrent = () => true, signal?: AbortSignal) => openAuthedPdfWeb("/api/x.pdf", { isCurrent, signal });

let tab: any;
let fetchMock: any;
beforeEach(() => {
  tab = { closed: false, opener: {}, document: { title: "" }, location: { href: "" }, close: jest.fn(() => { tab.closed = true; }) };
  (window as any).open = jest.fn(() => tab);
  // Replaced outright: reading the global URL here would load Expo's URL polyfill, which this environment can't.
  Object.defineProperty(globalThis, "URL", {
    configurable: true, writable: true, value: { createObjectURL: jest.fn(() => "blob:report"), revokeObjectURL: jest.fn() },
  });
  fetchMock = jest.fn(async () => pdf());
  (global as any).fetch = fetchMock;
  mockSession.mockImplementation(async () => ({ headers: { Authorization: "Bearer t" } }));
  mockActing = null;
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe("openAuthedPdfWeb", () => {
  it("reserves the tab before any await, cuts its opener, and shows the PDF in it with the session in the header", async () => {
    const done = call();
    expect(window.open).toHaveBeenCalledWith("", "_blank");  // synchronously, inside the click
    expect(await done).toBe("opened");
    expect(tab.opener).toBeNull();
    expect(tab.location.href).toBe("blob:report");
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ Authorization: "Bearer t" });
  });

  it("sends a group manager's acting dealership, as apiFetch does (#630 review)", async () => {
    mockActing = "D2";
    expect(await call()).toBe("opened");
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ Authorization: "Bearer t", "X-Dealership-Id": "D2" });
  });

  it("fetches nothing when the browser blocks the tab", async () => {
    (window as any).open = jest.fn(() => null);
    expect(await call()).toBe("blocked");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends nothing when the session changes while it is read", async () => {
    mockSession.mockImplementation(async () => { bumpAuthGeneration(); return { headers: {} }; });
    expect(await call()).toBe("stale");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(tab.close).toHaveBeenCalled();
  });

  it("shows nothing after a sign-out during the fetch or the download, and aborts the request", async () => {
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation(async (_u: string, init: any) => { signal = init.signal; bumpAuthGeneration(); return pdf(); });
    expect(await call()).toBe("stale");
    expect(signal?.aborted).toBe(true);
    tab.closed = false;
    fetchMock.mockImplementation(async () => pdf(200, "application/pdf", async () => { bumpAuthGeneration(); return new Blob(["%PDF-"]); }));
    expect(await call()).toBe("stale");
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("stops when the screen moves on or aborts it, quietly even when the request failed", async () => {
    let current = true;
    fetchMock.mockImplementation(async () => { current = false; return pdf(); });
    expect(await call(() => current)).toBe("stale");
    const ctrl = new AbortController();
    tab.closed = false;
    fetchMock.mockImplementation(async () => { ctrl.abort(); throw new Error("aborted"); });
    expect(await call(() => true, ctrl.signal)).toBe("stale");
    expect(tab.close).toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("treats a tab the user closed as cancelled: nothing is saved", async () => {
    fetchMock.mockImplementation(async () => { tab.closed = true; return pdf(); });
    expect(await call()).toBe("cancelled");
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("refuses what isn't a PDF and names the server's refusals, closing the tab", async () => {
    fetchMock.mockImplementation(async () => pdf(200, "text/html"));
    await expect(call()).rejects.toThrow("didn't send a PDF");
    expect(tab.close).toHaveBeenCalled();
    for (const [status, text] of [[401, "Sign in again"], [403, "can't open"], [404, "isn't stored"], [409, "changed"],
                                   [503, "busy"], [500, "answered 500"]] as const) {
      tab.closed = false;
      fetchMock.mockImplementation(async () => pdf(status));
      await expect(call()).rejects.toThrow(text);
    }
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});
