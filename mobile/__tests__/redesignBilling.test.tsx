/** Billing for dealers (#887): managers see their invoices in Profile, nobody else sees the section or reads it, a held
 * account shows the server's message and how to pay, and a refusal for being on hold (402) says so wherever it fails. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

import { describeError } from "@/src/components/feedback/toast";
import type { User } from "@/src/context/AuthContext";
import { balance, canSeeBilling, invoiceStatus, paidOf, type Invoice } from "@/src/redesign/billing/model";
import { cents } from "@/src/redesign/format";
import { ProfileRedesign } from "@/src/redesign/profile/ProfileRedesign";
import { refusal } from "@/src/utils/authedPdf";

type Pending = { path: string; resolve: (v: unknown) => void; reject: (e: unknown) => void };
let mockPending: Pending[] = [];
const mockApiFetch = jest.fn((path: string, _init?: unknown) => new Promise((resolve, reject) => { mockPending.push({ path, resolve, reject }); }));
let mockUser: Record<string, unknown> = {};
let mockFeatures = { loaded: true, billingOff: false };
jest.mock("@/src/utils/features", () => ({ useFeatures: () => mockFeatures }));

jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: unknown) => mockApiFetch(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
const mockOpenPdf = jest.fn((..._a: unknown[]) => Promise.resolve("done"));
jest.mock("@/src/utils/guardedPdf", () => ({ openGuardedPdf: (...a: unknown[]) => mockOpenPdf(...a) }));
jest.mock("@/src/redesign/TopBar", () => ({ HeaderActions: () => null, Logo: () => null }));
jest.mock("@/src/features/profile/useProfile", () => ({
  useProfile: () => ({ user: mockUser, handleLogout: () => {}, setInvoiceOpen: () => {}, setDeleteAccountOpen: () => {}, referralCode: null }),
}));
jest.mock("@/src/features/profile/ProfileModals", () => ({ ProfileModals: () => null }));
jest.mock("@/src/redesign/profile/useDetails", () => ({ useDetails: () => ({ dealership: null, canEdit: false }) }));
jest.mock("@/src/redesign/profile/cards", () => ({ DetailCard: () => null, NotificationsCard: () => null, SecurityCard: () => null }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) };
});
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return { useRouter: () => ({ push: jest.fn() }), useFocusEffect: (fn: () => void | (() => void)) => { useEffect(fn, [fn]); } };
});
jest.mock("@/src/redesign/Sheet", () => {
  const { View, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const R = jest.requireActual<typeof import("react")>("react");
  return { Sheet: ({ open, title, children, actions, testID, onClose }: any) => (open ? R.createElement(View, { testID },
    R.createElement(Text, null, title), R.createElement(Text, { onPress: onClose, testID: "sheet-close" }, "Close"), children, actions) : null) };
});


const HOLD = "Your account is on hold for an unpaid invoice. You can still view your vehicles and invoices.";
const PAY = "EFT to the account on your invoice, with the invoice number as reference";
const dealer = { id: "u1", email: "d@example.com", role: "dealer", dealer_info: { first_name: "Dave", last_name: "N", phone: "" } };
const invoice: Invoice = { id: "i1", number: "TRA-0001", issuing_date: "2026-12-01", due_date: "2026-12-07", subtotal_cents: 100000,
  vat_cents: 15000, total_cents: 115000, paid_cents: 50000, state: "open" };
const answer = async (path: string, value: unknown) => {
  const p = mockPending.find((x) => x.path === path);
  if (!p) throw new Error(`no request for ${path}`);
  mockPending = mockPending.filter((x) => x !== p);
  await act(async () => { p.resolve(value); });
};

const fail = async (path: string, error: Error) => {
  const p = mockPending.find((x) => x.path === path);
  if (!p) throw new Error(`no request for ${path}`);
  mockPending = mockPending.filter((x) => x !== p);
  await act(async () => { p.reject(error); });
};

beforeEach(() => {
  mockPending = [];
  mockApiFetch.mockClear();
  mockFeatures = { loaded: true, billingOff: false };
});

describe("billing model", () => {
  it("shows money from cents and each invoice's status in SAST days", () => {
    expect([123456, 0, 5, 100000000, -2550].map(cents)).toEqual(["R 1 234.56", "R 0.00", "R 0.05", "R 1 000 000.00", "−R 25.50"]);
    expect(invoiceStatus(invoice, "2026-12-07").label).toBe("Part paid");
    expect(invoiceStatus(invoice, "2026-12-08").label).toBe("Overdue");
    expect(invoiceStatus({ ...invoice, paid_cents: 0 }, "2026-12-07").label).toBe("Unpaid");
    expect(invoiceStatus({ ...invoice, state: "paid", paid_cents: 115000 }, "2026-12-30").label).toBe("Paid");
    // marked paid in Lago before every payment was recorded here: paid in full, nothing owing
    expect([paidOf({ ...invoice, state: "paid", paid_cents: 0 }), balance({ ...invoice, state: "paid", paid_cents: 0 })]).toEqual([115000, 0]);
  });

  it("is for managers and group managers only", () => {
    expect(canSeeBilling({ ...dealer, is_manager: true } as User)).toBe(true);
    expect(canSeeBilling({ ...dealer, dealer_group_id: "g1" } as User)).toBe(true);
    expect(canSeeBilling({ ...dealer, is_manager: false, is_cover_agent: true } as User)).toBe(false);
    expect(canSeeBilling({ ...dealer, role: "admin", is_manager: true } as User)).toBe(false);
  });
});

describe("billing in Profile", () => {
  it("shows phone contact details and keeps the dealership read-only when editing is unavailable", async () => {
    mockUser = { ...dealer, is_manager: false };
    await render(<ProfileRedesign />);
    expect(screen.getByTestId("profile-phone")).toBeTruthy();
    expect(screen.getByText(dealer.email)).toBeTruthy();
    expect(screen.queryByText("Province")).toBeNull();
    await fireEvent.press(screen.getByTestId("profile-address"));
    expect(screen.getByText("Province")).toBeTruthy();
    expect(screen.queryByText("Edit")).toBeNull();
    expect(screen.queryByText("Add")).toBeNull();
  });

  it("lists a manager's invoices with their totals, and opens one with its lines and VAT", async () => {
    mockUser = { ...dealer, is_manager: true };
    await render(<ProfileRedesign />);
    await answer("/api/billing/account", { on_hold: false, message: null, how_to_pay: null, outstanding: [{ id: "i1", total_cents: 115000, due_cents: 65000 }] });
    await answer("/api/billing/invoices", { invoices: [invoice] });
    expect(screen.queryByTestId("billing-hold")).toBeNull();
    expect(screen.getByText("TRA-0001")).toBeTruthy();
    expect(screen.getByText("Issued 1 Dec 2026 · Due 7 Dec 2026")).toBeTruthy();
    expect(screen.getByText("Total R 1 150.00 · Paid R 500.00")).toBeTruthy();
    expect(screen.getByText("R 650.00")).toBeTruthy(); // balance
    await act(async () => { fireEvent.press(screen.getByTestId("billing-row-i1")); });
    await answer("/api/billing/invoices/i1", { invoice: { ...invoice, lines: [{ name: "TradeApp monthly", units: 1, amount_cents: 100000, vat_cents: 15000 }] } });
    expect(screen.getByText("Invoice TRA-0001")).toBeTruthy();
    expect(screen.getByText("TradeApp monthly")).toBeTruthy();
    expect(screen.getByText("VAT (15%)")).toBeTruthy();
    expect(screen.getByText("R 150.00")).toBeTruthy();
    expect(screen.queryByText(/download/i)).toBeNull(); // no invoice PDF yet, so no button
    expect(mockApiFetch.mock.calls.map((c) => c[0]).filter((path) => path.startsWith("/api/billing/")).sort()).toEqual(
      ["/api/billing/account", "/api/billing/credits", "/api/billing/invoices", "/api/billing/invoices/i1"]);
    expect(screen.queryByTestId("billing-credits")).toBeNull(); // credits not answered yet: nothing shown
  });

  it("shows the credit balance, asks for a bundle's invoice after a confirm, and lists credit invoices and movements (#1479)", async () => {
    mockUser = { ...dealer, is_manager: true };
    await render(<ProfileRedesign />);
    await answer("/api/billing/account", { on_hold: false, message: null, how_to_pay: null, outstanding: [] });
    await answer("/api/billing/invoices", { invoices: [{ ...invoice, id: "c1", number: "TRA-0002", credits: 10, paid_cents: 0 }] });
    await answer("/api/billing/credits", {
      available: true, balance: 3, requests: [],
      bundles: [{ id: "b1", name: "Starter", credits: 10, price_cents: 45000 }],
      history: [{ kind: "use", delta: -2, balance: 3, at: "2026-12-22T10:00:00Z", name: "Spec data report" },
        { kind: "purchase", delta: 5, balance: 5, at: "2026-12-20T10:00:00Z" }],
    });
    expect(screen.getByText("3 credits")).toBeTruthy();
    expect(screen.getByText("Starter · 10 credits")).toBeTruthy();
    expect(screen.getByText("R 450.00 excl. VAT")).toBeTruthy();
    expect(screen.getByText("Invoice TRA-0002 · 10 credits")).toBeTruthy();
    expect(screen.getByText("Spec data report · 22 Dec 2026")).toBeTruthy();
    expect(screen.getByText("−2")).toBeTruthy();
    expect(screen.getByText("Bought · 20 Dec 2026")).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByTestId("credits-request-b1")); });
    expect(mockApiFetch.mock.calls.filter((c) => c[0] === "/api/billing/credits/requests")).toEqual([]); // not before the confirm
    await act(async () => { fireEvent.press(screen.getByTestId("credits-confirm-b1")); });
    const asks = () => mockApiFetch.mock.calls.filter((c) => c[0] === "/api/billing/credits/requests").map((c) => c[1] as any);
    expect(asks()[0]).toEqual({ method: "POST", headers: { "Idempotency-Key": expect.any(String) }, body: JSON.stringify({ bundle_id: "b1" }) });
    // No answer comes back: asking again is the same request (#1499), not a second invoice.
    await fail("/api/billing/credits/requests", new Error("Network request failed"));
    await act(async () => { fireEvent.press(screen.getByTestId("credits-confirm-b1")); });
    expect(asks()).toHaveLength(2);
    expect(asks()[1]).toEqual(asks()[0]);
    await answer("/api/billing/credits/requests", { request: { id: "cr-1", state: "requested" } });
    await answer("/api/billing/credits", {
      available: true, balance: 3, bundles: [{ id: "b1", name: "Starter", credits: 10, price_cents: 45000 }], history: [],
      requests: [{ id: "cr-1", name: "Starter", credits: 10, price_cents: 45000, at: "2026-12-23T10:00:00Z", state: "requested" }],
    });
    expect(screen.getByText("Invoice being prepared")).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByTestId("credits-request-b1")); });
    await act(async () => { fireEvent.press(screen.getByTestId("credits-confirm-b1")); });
    expect(asks()[2].headers["Idempotency-Key"]).not.toBe(asks()[0].headers["Idempotency-Key"]); // answered: the next is a new one
    await act(async () => { fireEvent.press(screen.getByTestId("credits-invoice-c1")); });
    expect(screen.getByText("Invoice TRA-0002")).toBeTruthy(); // the same invoice sheet, with Download once its PDF is stored
  });

  it("shows no credits section when the server offers none", async () => {
    mockUser = { ...dealer, is_manager: true };
    await render(<ProfileRedesign />);
    await answer("/api/billing/account", { on_hold: false, message: null, how_to_pay: null, outstanding: [] });
    await answer("/api/billing/invoices", { invoices: [] });
    await answer("/api/billing/credits", { available: false, balance: 0, bundles: [], history: [], requests: [] });
    expect(screen.queryByTestId("billing-credits")).toBeNull();
    expect(screen.getByTestId("billing-invoices")).toBeTruthy();
  });

  it("offers the tax invoice for download once its PDF is stored", async () => {
    mockUser = { ...dealer, is_manager: true };
    mockOpenPdf.mockClear();
    const built = { ...invoice, pdf_at: "2026-12-01T06:00:00Z" };
    await render(<ProfileRedesign />);
    await answer("/api/billing/account", { on_hold: false, message: null, how_to_pay: null, outstanding: [] });
    await answer("/api/billing/invoices", { invoices: [built] });
    await act(async () => { fireEvent.press(screen.getByTestId("billing-row-i1")); });
    await answer("/api/billing/invoices/i1", { invoice: { ...built, lines: [] } });
    await act(async () => { fireEvent.press(screen.getByTestId("billing-download")); });
    expect(mockOpenPdf).toHaveBeenCalledTimes(1);
    expect(mockOpenPdf.mock.calls[0].slice(0, 3)).toEqual(["/api/billing/invoices/i1/pdf", "TradeApp_Tax_Invoice_TRA-0001.pdf", "download"]);
  });

  it("asks again on reopening while the PDF was still being built, and then offers it", async () => {
    mockUser = { ...dealer, is_manager: true };
    await render(<ProfileRedesign />);
    await answer("/api/billing/account", { on_hold: false, message: null, how_to_pay: null, outstanding: [] });
    await answer("/api/billing/invoices", { invoices: [invoice] });
    await act(async () => { fireEvent.press(screen.getByTestId("billing-row-i1")); });
    await answer("/api/billing/invoices/i1", { invoice: { ...invoice, lines: [] } });
    expect(screen.queryByTestId("billing-download")).toBeNull();
    await act(async () => { fireEvent.press(screen.getByTestId("sheet-close")); });
    await act(async () => { fireEvent.press(screen.getByTestId("billing-row-i1")); });
    await answer("/api/billing/invoices/i1", { invoice: { ...invoice, pdf_at: "2026-12-01T06:00:00Z", lines: [] } });
    expect(screen.getByTestId("billing-download")).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByTestId("sheet-close")); });
    await act(async () => { fireEvent.press(screen.getByTestId("billing-row-i1")); });
    expect(mockPending.filter((p) => p.path === "/api/billing/invoices/i1")).toEqual([]); // ready: kept, not asked again
    expect(screen.getByTestId("billing-download")).toBeTruthy();
  });

  it("shows nothing of billing to a dealer who isn't a manager, and asks the server nothing", async () => {
    mockUser = { ...dealer, is_manager: false, is_cover_agent: true };
    await render(<ProfileRedesign />);
    expect(screen.queryByTestId("billing-invoices")).toBeNull();
    expect(screen.queryByTestId("billing-hold")).toBeNull();
    expect(mockApiFetch.mock.calls.filter((c) => String(c[0]).startsWith("/api/billing"))).toEqual([]);
  });

  it("hides the section while billing is off (the routes answer 404)", async () => {
    mockUser = { ...dealer, is_manager: true };
    await render(<ProfileRedesign />);
    const p = mockPending.find((x) => x.path === "/api/billing/account")!;
    await act(async () => { p.reject(Object.assign(new Error("Not Found"), { status: 404 })); });
    expect(screen.queryByTestId("billing-invoices")).toBeNull();
  });

  it("asks nothing while the server's settings say billing is off, or haven't answered yet (#924)", async () => {
    mockUser = { ...dealer, is_manager: true };
    for (const f of [{ loaded: true, billingOff: true }, { loaded: false, billingOff: false }]) {
      mockFeatures = f;
      await render(<ProfileRedesign />);
      expect(mockApiFetch.mock.calls.filter((c) => String(c[0]).startsWith("/api/billing"))).toEqual([]);
    }
  });

  it("shows the server's hold message and how to pay while on hold", async () => {
    mockUser = { ...dealer, dealer_group_id: "g1" };
    await render(<ProfileRedesign />);
    await answer("/api/billing/account", { on_hold: true, message: HOLD, how_to_pay: PAY, outstanding: [{ id: "i1", total_cents: 115000, due_cents: 115000 }] });
    expect(screen.getAllByText("Account on hold").length).toBeGreaterThan(0);
    expect(screen.getAllByText(HOLD).length).toBeGreaterThan(0);
    expect(screen.getAllByText(PAY).length).toBeGreaterThan(0);
  });
});

describe("an action refused while on hold (402)", () => {
  it("shows the server's message and where to see the invoice, for any request through apiFetch", () => {
    const e = Object.assign(new Error(HOLD), { status: 402 });
    expect(describeError(e)).toEqual({ detail: HOLD, hint: expect.stringMatching(/outstanding invoice in Profile/) });
  });

  it("gives a refused download the server's message too", async () => {
    const e = await refusal({ status: 402, json: async () => ({ detail: HOLD }) });
    expect(e.message).toBe(HOLD);
    expect((e as any).status).toBe(402);
    expect((await refusal({ status: 402, json: async () => { throw new Error("not JSON"); } })).message).toMatch(/on hold/);
    expect((await refusal({ status: 403, json: async () => ({ detail: "x" }) })).message).toBe("You can't open this report.");
  });
});
