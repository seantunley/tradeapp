/**
 * #940: Email on the web. A computer saves an Outlook draft; a phone's browser can't send one, so it shares the PDF
 * itself, or downloads it where the browser can't share files. A Dealer File can be sent neither way.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";
import { Platform } from "react-native";

let mockTouch = true;
const mockToast = { info: jest.fn(), error: jest.fn() };
jest.mock("@/src/features/submit/hooks/usePhotosAndRecon", () => ({ isTouchScreen: () => mockTouch }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: mockToast }));
jest.mock("@/src/utils/guardedPdf", () => ({ openGuardedPdf: jest.fn() }));
jest.mock("@/src/utils/authedPdf", () => ({ fetchAuthedPdf: async () => new Blob(["%PDF-1.4"], { type: "application/pdf" }) }));
jest.mock("@/src/redesign/Sheet", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  const R = jest.requireActual<typeof import("react")>("react");
  return { Sheet: ({ children, actions }: any) => R.createElement(View, null, children, actions) };
});
const { TrustReportSheet } = require("@/src/redesign/TrustReportSheet");

const g = globalThis as any;
const links: { download: string; click: () => void; remove: () => void }[] = [];
let os: { restore: () => void };
let before: Record<string, unknown>;
beforeEach(() => {
  os = jest.replaceProperty(Platform, "OS", "web" as any);
  before = { document: g.document, navigator: g.navigator, create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  links.length = 0;
  mockTouch = true;
  mockToast.info.mockClear();
  g.document = { addEventListener: () => {}, body: { appendChild: () => {} }, createElement: () => {
    const link = { download: "", click: () => {}, remove: () => {} };
    links.push(link);
    return link;
  } };
  URL.createObjectURL = () => "blob:report";
  URL.revokeObjectURL = () => {};
});
afterEach(() => {
  os.restore();
  g.document = before.document;
  Object.defineProperty(g, "navigator", { value: before.navigator, configurable: true, writable: true });
  URL.createObjectURL = before.create as typeof URL.createObjectURL;
  URL.revokeObjectURL = before.revoke as typeof URL.revokeObjectURL;
});

async function email(nav: object, ownerCopy = "customer") {
  Object.defineProperty(g, "navigator", { value: nav, configurable: true, writable: true });
  await render(<TrustReportSheet path="/api/submissions/s1/valuation.pdf" filename="report.pdf" ownerCopy={ownerCopy} onClose={() => {}} />);
  await act(async () => { await Promise.resolve(); });
  await fireEvent.press(screen.getByTestId("trust-report-email"));
}

describe("emailing the Trust Report from a phone's browser", () => {
  it("shares the PDF itself, never an .eml", async () => {
    const share = jest.fn(async (_: { files: File[] }) => {});
    await email({ canShare: () => true, share });
    expect(share).toHaveBeenCalledTimes(1);
    const [file] = share.mock.calls[0][0].files;
    expect([file.name, file.type, file.size]).toEqual(["report.pdf", "application/pdf", 8]);
    expect(links).toHaveLength(0);
  });

  it("downloads the PDF where the browser can't share files", async () => {
    await email({});
    expect(links.map((l) => l.download)).toEqual(["report.pdf"]);
    expect(mockToast.info).toHaveBeenCalledWith("PDF downloaded", "Attach it in your email app.");
  });

  it("never sends a Dealer File", async () => {
    const share = jest.fn(async () => {});
    await email({ canShare: () => true, share }, "internal");
    expect(share).not.toHaveBeenCalled();
    expect(links).toHaveLength(0);
  });

  it("a computer doesn't share, even when its browser can", async () => {
    mockTouch = false;
    const share = jest.fn(async () => {});
    g.FileReader = class { readAsDataURL() {} abort() {} };
    await email({ canShare: () => true, share });
    expect(share).not.toHaveBeenCalled();
  });
});
