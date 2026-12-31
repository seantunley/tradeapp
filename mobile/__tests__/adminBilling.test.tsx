/**
 * Cockpit > Billing (#886): money shown as "R 1 234.56" from cents and typed rands sent as cents; prices sent only when
 * changed; a client's payer, email and own prices; invoices with a validated manual payment; suspending only after a
 * confirmation; "Sync now" re-reading only the small status until the sync has run; and billing switched off. Credits
 * (#1479): whole-credit prices, the bundle editor and an adjustment with its reason. Backend mocked.
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { formatCents, paymentProblem, randsToCents, todaySast } from "@/src/features/admin-billing/money";
import { invoicesPath } from "@/src/features/admin-billing/InvoicesTab";
import AdminBillingScreen from "@/src/features/admin-billing/AdminBillingScreen";

const ITEMS = () => ({
  subscription_cents: 99900, currency: "ZAR", vat_percent: 15, lago_synced_at: "2026-12-10T08:00:00Z", lago_pending: false,
  items: [
    { code: "vin_report", name: "Spec data report", enabled: true, price_cents: 5000, credit_price: 0 },
    { code: "trust_report", name: "Trust Report fee", enabled: false, price_cents: 0, credit_price: 2 },
  ],
});
const CREDITS = () => ({
  bundles: [{ id: "b-1", name: "Starter", credits: 10, price_cents: 45000, enabled: true }],
  balances: [{ payer: "grp-g1", balance: 4, updated_at: "2026-12-20T08:00:00Z" }],
  requests: [{ id: "cr-1", payer: "grp-g1", name: "Starter", credits: 10, price_cents: 45000, at: "2026-12-20T08:00:00Z",
    state: "refused", error: "Couldn't issue the invoice" }],
});
const CLIENTS = () => ({
  clients: [
    { id: "grp-g1", kind: "group", name: "North Motors", dealerships: [{ id: "d1", name: "North Pretoria" }], payer_mode: "group",
      billing_email: null, vat_no: null, overrides: {}, active: false, payers: [], lago_error: null },
  ],
});
const INVOICE = { id: "inv1", number: "TA-001", payer: "grp-g1", issuing_date: "2026-12-01", due_date: "2026-12-08",
  subtotal_cents: 100000, vat_cents: 15000, total_cents: 115000, paid_cents: 15000, state: "open" };

let mockStatus: any;
let mockStatusOff = false;
let mockPending = false;
let mockLeftOver: unknown[] = [];
let mockCreditBalances: unknown[] = [];
let mockNoBalances = false;
let mockByHand: { id: string; name: string; at: string }[] | undefined;
let mockAsked: unknown[] = [];
let mockHeld: string[] = [];
let mockDeleted = false; // the invoice and the hold are a deleted group's, on no client list
let mockNotes: string[] = [];
let mockFail: string[] = []; // GET addresses (their start) that fail for now
let mockInvoiceExtra: Record<string, unknown> = {};
let mockReversal: Record<string, unknown> = {};
const mockOpenPdf = jest.fn((..._a: unknown[]) => Promise.resolve("opened"));
jest.mock("@/src/utils/authedPdf", () => ({ openAuthedPdfWeb: (...a: unknown[]) => mockOpenPdf(...a) }));
const mockCalls: { path: string; method: string; body?: any }[] = [];

jest.mock("@/src/api", () => ({
  apiFetch: jest.fn(async (path: string, opts: { method?: string; body?: string } = {}) => {
    const method = opts.method || "GET";
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    mockCalls.push({ path, method, body });
    const p = path.replace("/api/admin/billing", "");
    if (method === "GET" && mockFail.some((f) => p.startsWith(f))) throw Object.assign(new Error("Server error"), { status: 500 });
    if (p === "/status") {
      if (mockStatusOff) throw Object.assign(new Error("Not Found"), { status: 404 });
      return mockStatus;
    }
    if (method === "POST" && p === "/sync") return { ok: true, requested_at: "2026-12-11T08:00:00+00:00" };
    if (method === "POST" && p === "/credits/grp-g1/adjust") return { payer: "grp-g1", balance: 4 + body.credits };
    if (method === "POST" && p.endsWith("/move")) return { payer: "grp-old", balance: 0, to: body.to, to_balance: body.credits };
    if (method === "PATCH") return { ok: true, notes: mockNotes };
    // Both PUTs answer with what is saved now, as the server does.
    if (method === "PUT" && p === "/items") {
      const now = ITEMS();
      return { ...now, subscription_cents: body.subscription_cents ?? now.subscription_cents,
        items: now.items.map((i) => ({ ...i, ...body.items?.find((x: any) => x.code === i.code) })) };
    }
    if (method === "PUT" && p === "/credits/bundles") return { bundles: body.bundles.map((b: any, n: number) => ({ id: `b-new-${n}`, ...b })) };
    if (method !== "GET") return { ok: true };
    if (p === "/items") return ITEMS();
    if (p === "/credits") return { ...CREDITS(), requests: [...CREDITS().requests, ...mockAsked], balances: mockNoBalances ? [] : [...CREDITS().balances, ...mockCreditBalances] };
    if (p === "/clients") return { clients: [...mockLeftOver, ...CLIENTS().clients.map((x) => ({ ...x, on_hold: mockHeld }))] };
    const gone = mockDeleted ? { payer: "grp-gone", payer_name: "Old Motors" } : {};
    if (p.startsWith("/invoices?")) return { invoices: [{ ...INVOICE, ...gone }] };
    if (p === "/invoices/inv1") {
      return { reversal: mockReversal, invoice: { ...INVOICE, ...gone, ...mockInvoiceExtra, lines: [{ name: "VIN report", units: 20, amount_cents: 100000, vat_cents: 15000 }] },
        payments: [{ id: "pay1", amount_cents: 15000, paid_on: "2026-12-03", reference: "EFT 1", at: "2026-12-03T10:00:00Z" }], hold: null };
    }
    if (p === "/balances?defer=true" && mockPending) {
      mockPending = false;
      return { refreshing: true, as_of: "2026-12-16", payers: [],
        summary: { unpaid_cents: 107000, overdue_cents: 0, month_known_cents: 0, known_cents: 107000, months_unknown: 1 } };
    }
    if (p === "/balances?defer=true" || p === "/balances?fresh=true") {
      return { as_of: "2026-12-16", currency: "ZAR", vat_percent: "15", cache_seconds: 300, payers: [
        { payer: "grp-g1", name: "North Motors", open_invoices: 1, unpaid_cents: 100000, overdue_cents: 100000, total_cents: 127025,
          known_cents: 127025, month_known: true, complete: false, charges_waiting: 2, final_invoices_due: 0, price_change_pending: true,
          by_hand: mockByHand,
          month: { state: "ok", from: "2026-12-01", to: "2026-12-31", subtotal_cents: 23500, vat_cents: 3525, total_cents: 27025, lines: [
            { name: "TradeApp monthly subscription (16 of 31 days)", units: 16, amount_cents: 16000, vat_cents: 2400 },
            { name: "VIN report", units: 3, amount_cents: 7500, vat_cents: null }] } },
        { payer: "dlr-d9", name: "South Cars", open_invoices: 1, unpaid_cents: 7000, overdue_cents: 0, total_cents: null,
          known_cents: 7000, month_known: false, complete: false, charges_waiting: 0, final_invoices_due: 0, price_change_pending: false,
          month: { state: "unavailable" } },
        { payer: "dlr-d7", name: "West Cars", open_invoices: 0, unpaid_cents: 0, overdue_cents: 0, total_cents: null,
          known_cents: 0, month_known: false, complete: false, charges_waiting: 0, final_invoices_due: 1, price_change_pending: false,
          month: { state: "final_invoice_due" } },
        // Stopped and started again: this month reads, but the earlier subscription's final invoice hasn't arrived.
        { payer: "dlr-d5", name: "East Cars", open_invoices: 0, unpaid_cents: 0, overdue_cents: 0, total_cents: null,
          known_cents: 27025, month_known: true, complete: false, charges_waiting: 0, final_invoices_due: 1, price_change_pending: false,
          month: { state: "ok", from: "2026-12-01", to: "2026-12-31", subtotal_cents: 23500, vat_cents: 3525, total_cents: 27025, lines: [] } },
      ], summary: { unpaid_cents: 107000, overdue_cents: 100000, month_known_cents: 54050, known_cents: 161050, complete: false,
        incomplete_payers: 4, months_unknown: 2, charges_waiting: 2, final_invoices_due: 2,
        last_sync_done_at: "2026-12-16T06:34:08Z", last_sync_ok: true } };
    }
    if (p === "/overdue") {
      return { invoices: [{ ...INVOICE, ...gone, days_overdue: 3, hold_on: "2026-12-22", on_hold: false }],
        holds: mockDeleted ? [{ id: "grp-old", payer_name: "Older Motors", active: true, reason: "unpaid", since: "2026-12-01T08:00:00Z" }] : [] };
    }
    throw Object.assign(new Error(`unexpected ${method} ${path}`), { status: 500 });
  }),
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "adm" } }) }));
jest.mock("@/src/features/profile/StepUpPrompt", () => () => null);

const calls = (method: string, part: string) => mockCalls.filter((c) => c.method === method && c.path.includes(part));

async function open() {
  await render(<AdminBillingScreen />);
  await screen.findByTestId("billing-sync");
}

describe("billing money and filters", () => {
  test("cents show as rands with spaces and a decimal point, and typed rands become cents", () => {
    expect(formatCents(123456)).toBe("R 1 234.56");
    expect(formatCents(5)).toBe("R 0.05");
    expect(formatCents(100000000)).toBe("R 1 000 000.00");
    expect(formatCents(null)).toBe("—");
    expect(randsToCents("1 234.56")).toBe(123456);
    expect(randsToCents("1234,5")).toBe(123450);
    expect(randsToCents("R 50")).toBe(5000);
    expect(randsToCents("12.345")).toBeNull();
    expect(randsToCents("abc")).toBeNull();
  });

  test("a manual payment is checked before it is sent", () => {
    expect(paymentProblem("", "2026-12-01", "EFT", 1000)).toMatch(/amount/);
    expect(paymentProblem("0", "2026-12-01", "EFT", 1000)).toMatch(/amount/);
    expect(paymentProblem("10.01", "2026-12-01", "EFT", 1000)).toMatch(/still due/);
    expect(paymentProblem("10", "2026-02-30", "EFT", 1000)).toMatch(/YYYY-MM-DD/);
    expect(paymentProblem("10", "2999-01-01", "EFT", 1000)).toMatch(/future/);
    expect(paymentProblem("10", "2026-12-01", "  ", 1000)).toMatch(/reference/);
    expect(paymentProblem("10", todaySast(), "EFT", 1000)).toBeNull();
  });

  test("the invoice list asks only for the filters that are set, a page at a time", () => {
    expect(invoicesPath({ payer: null, state: "all", from: "", to: "2026-1", limit: 50 })).toBe("/invoices?limit=50");
    expect(invoicesPath({ payer: "grp-g1", state: "open", from: "2026-12-01", to: "", limit: 100 }))
      .toBe("/invoices?payer=grp-g1&state=open&issued_from=2026-12-01&limit=100");
  });
});

describe("cockpit Billing", () => {
  beforeEach(() => {
    mockStatus = { enabled: true, last_pass_at: "2026-12-11T08:00:00Z", last_pass_ok: true, circuit: "closed", pending: 2, sent: 10,
      rejected_now: 0, last_reconciled_at: null };
    mockStatusOff = false;
    mockPending = false;
    mockLeftOver = [];
    mockByHand = undefined;
    mockAsked = [];
    mockDeleted = false;
    mockCreditBalances = [];
    mockNoBalances = false;
    mockFail = [];
    mockNotes = [];
    mockInvoiceExtra = {};
    mockReversal = { reopens: false, credits: null, hold: false };
    mockCalls.length = 0;
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test("says so when billing is switched off on the server", async () => {
    mockStatusOff = true;
    await render(<AdminBillingScreen />);
    expect(await screen.findByText("Billing is switched off on this server")).toBeTruthy();
  });

  test("prices: only what changed is sent, in cents; a bad amount can't be saved", async () => {
    await open();
    await screen.findByTestId("billing-item-vin_report");
    expect(calls("GET", "/clients")).toHaveLength(0); // not read until a tab needs payer names
    await fireEvent.changeText(screen.getByTestId("billing-item-price-vin_report"), "abc");
    expect(screen.getByTestId("billing-prices-problem")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("billing-item-price-vin_report"), "75,50");
    await fireEvent(screen.getByTestId("billing-item-on-trust_report"), "valueChange", true);
    await fireEvent.press(screen.getByTestId("billing-prices-save"));
    await waitFor(() => expect(calls("PUT", "/items")).toHaveLength(1));
    expect(calls("PUT", "/items")[0].body).toEqual({
      items: [{ code: "vin_report", price_cents: 7550 }, { code: "trust_report", enabled: true }],
    });
  });

  test("credit prices: whole credits only, sent only when changed", async () => {
    await open();
    await fireEvent.changeText(await screen.findByTestId("billing-item-credits-vin_report"), "1.5");
    expect(screen.getByTestId("billing-prices-problem")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("billing-item-credits-vin_report"), " 3 ");
    await fireEvent.press(screen.getByTestId("billing-prices-save"));
    await waitFor(() => expect(calls("PUT", "/items")).toHaveLength(1));
    expect(calls("PUT", "/items")[0].body).toEqual({ items: [{ code: "vin_report", credit_price: 3 }] });
  });

  test("credits: bundles are edited and saved whole; a balance is adjusted with a reason and a once-only key", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("billing-tab-credits"));
    expect(await screen.findByTestId("billing-credits-grp-g1")).toBeTruthy();
    expect(screen.getByText("4 credits")).toBeTruthy();
    expect(screen.getByTestId("billing-credit-request-cr-1")).toBeTruthy();
    expect(screen.getByText("Refused by Lago")).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId("billing-bundle-name-0"), " ");
    expect(screen.getByTestId("billing-bundles-problem")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("billing-bundle-name-0"), "Starter pack");
    await fireEvent(screen.getByTestId("billing-bundle-on-0"), "valueChange", false);
    await fireEvent.press(screen.getByTestId("billing-bundle-add"));
    await fireEvent.changeText(screen.getByTestId("billing-bundle-name-1"), "Big");
    await fireEvent.changeText(screen.getByTestId("billing-bundle-credits-1"), "50");
    await fireEvent.changeText(screen.getByTestId("billing-bundle-price-1"), "0");
    expect(screen.getByTestId("billing-bundles-problem")).toBeTruthy(); // never a free bundle
    await fireEvent.changeText(screen.getByTestId("billing-bundle-price-1"), "1 800");
    await fireEvent.press(screen.getByTestId("billing-bundles-save"));
    await waitFor(() => expect(calls("PUT", "/credits/bundles")).toHaveLength(1));
    expect(calls("PUT", "/credits/bundles")[0].body).toEqual({ bundles: [
      { id: "b-1", name: "Starter pack", credits: 10, price_cents: 45000, enabled: false },
      { name: "Big", credits: 50, price_cents: 180000, enabled: true },
    ] });

    await fireEvent.press(screen.getByTestId("billing-credits-adjust-grp-g1"));
    await fireEvent.changeText(screen.getByTestId("billing-credits-adjust-amount"), "-2");
    await fireEvent.press(screen.getByTestId("billing-credits-adjust-confirm"));
    expect(calls("POST", "/adjust")).toHaveLength(0); // no reason yet
    await fireEvent.changeText(screen.getByTestId("billing-credits-adjust-reason"), "Report not delivered");
    await fireEvent.press(screen.getByTestId("billing-credits-adjust-confirm"));
    await waitFor(() => expect(calls("POST", "/credits/grp-g1/adjust")).toHaveLength(1));
    const sent = calls("POST", "/credits/grp-g1/adjust")[0].body;
    expect(sent).toEqual({ credits: -2, reason: "Report not delivered", key: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/) });
  });

  test("saved prices and bundles stay on screen without another read (#1499)", async () => {
    await open();
    await fireEvent.changeText(await screen.findByTestId("billing-item-price-vin_report"), "75.50");
    mockFail = ["/items", "/credits"]; // any read after a save would fail
    await fireEvent.press(screen.getByTestId("billing-prices-save"));
    await waitFor(() => expect(screen.queryByText("Discard changes")).toBeNull());
    expect(screen.getByTestId("billing-item-price-vin_report").props.value).toBe("75.50");

    mockFail = [];
    await fireEvent.press(screen.getByTestId("billing-tab-credits"));
    await fireEvent.changeText(await screen.findByTestId("billing-bundle-name-0"), "Starter pack");
    await fireEvent.press(screen.getByTestId("billing-bundle-add"));
    await fireEvent.changeText(screen.getByTestId("billing-bundle-name-1"), "Big");
    await fireEvent.changeText(screen.getByTestId("billing-bundle-credits-1"), "50");
    await fireEvent.changeText(screen.getByTestId("billing-bundle-price-1"), "1800");
    mockFail = ["/credits"];
    await fireEvent.press(screen.getByTestId("billing-bundles-save"));
    await waitFor(() => expect(screen.queryByText("Discard changes")).toBeNull());
    expect(screen.getByTestId("billing-bundle-name-0").props.value).toBe("Starter pack");
    // The next save sends the new list, with the new bundle's id, and never the old one back.
    await fireEvent.changeText(screen.getByTestId("billing-bundle-credits-1"), "60");
    await fireEvent.press(screen.getByTestId("billing-bundles-save"));
    await waitFor(() => expect(calls("PUT", "/credits/bundles")).toHaveLength(2));
    expect(calls("PUT", "/credits/bundles")[1].body.bundles.map((b: any) => [b.id, b.name, b.credits])).toEqual(
      [["b-1", "Starter pack", 10], ["b-new-1", "Big", 60]]);
  });

  test("a failed read says so: another filter's invoices are never shown, and kept figures are marked (#1499)", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("billing-tab-invoices"));
    expect(await screen.findByTestId("billing-invoice-row-inv1")).toBeTruthy();
    mockFail = ["/invoices?"];
    await fireEvent.press(screen.getByTestId("billing-invoices-state-paid"));
    expect(await screen.findByText("Couldn't load the invoices")).toBeTruthy();
    expect(screen.queryByTestId("billing-invoice-row-inv1")).toBeNull();

    mockFail = [];
    await fireEvent.press(screen.getByTestId("billing-tab-balances"));
    await screen.findByTestId("billing-balance-row-grp-g1");
    mockFail = ["/balances"];
    await fireEvent.press(screen.getByTestId("billing-balances-refresh"));
    expect(await screen.findByText("Couldn't read this again (Server error). It may be out of date.")).toBeTruthy();
    expect(screen.getByTestId("billing-balance-row-grp-g1")).toBeTruthy();
    mockFail = [];
    await fireEvent.press(screen.getByTestId("billing-read-failed-retry"));
    await waitFor(() => expect(screen.queryByTestId("billing-read-failed")).toBeNull());
  });

  test("a client list or item list that failed is never shown as an empty one (#1499)", async () => {
    mockFail = ["/clients", "/credits"];
    await open();
    await fireEvent.press(screen.getByTestId("billing-tab-overdue"));
    expect(await screen.findByTestId("billing-names-failed")).toBeTruthy(); // grp-g1 shows as an id: said why
    mockFail = ["/clients"];
    mockNoBalances = true;
    await fireEvent.press(screen.getByTestId("billing-tab-credits"));
    expect(await screen.findByText("Couldn't load the clients")).toBeTruthy();
    expect(screen.queryByText("No payers yet")).toBeNull();
    mockFail = ["/items"];
    await fireEvent.press(screen.getByTestId("billing-names-failed-retry"));
    expect(await screen.findByText("0 credits")).toBeTruthy();
    expect(screen.queryByTestId("billing-names-failed")).toBeNull();
    await fireEvent.press(screen.getByTestId("billing-tab-clients"));
    await fireEvent.press(await screen.findByTestId("billing-client-row-grp-g1"));
    expect(await screen.findByTestId("billing-client-items-failed")).toBeTruthy();
    expect(screen.queryByTestId("billing-client-override-vin_report")).toBeNull();
  });

  test("credits left with an old payer say so, and are moved to who pays now after a confirmation (#1499)", async () => {
    mockCreditBalances = [{ payer: "grp-old", balance: 30, name: "Old Group",
      move_to: [{ payer: "grp-g1", name: "North Motors" }, { payer: "dlr-d2", name: "South Cars" }] }];
    await open();
    await fireEvent.press(screen.getByTestId("billing-tab-credits"));
    expect((await screen.findByTestId("billing-credits-left-grp-old"))).toHaveTextContent(
      "No longer pays, so these credits can't be used. North Motors, South Cars pay now.");
    expect(screen.getByText("Old Group")).toBeTruthy(); // a deleted group is on no other list
    expect(screen.queryByTestId("billing-credits-move-grp-g1")).toBeNull();
    await fireEvent.press(screen.getByTestId("billing-credits-move-grp-old"));
    await fireEvent.press(screen.getByTestId("billing-credits-move-confirm"));
    expect(calls("POST", "/move")).toHaveLength(0); // two could take them: the admin chooses
    await fireEvent.press(screen.getByTestId("billing-credits-move-to-dlr-d2"));
    await fireEvent.changeText(screen.getByTestId("billing-credits-move-amount"), "31");
    await fireEvent.press(screen.getByTestId("billing-credits-move-confirm"));
    expect(calls("POST", "/move")).toHaveLength(0);
    await fireEvent.changeText(screen.getByTestId("billing-credits-move-amount"), "20");
    await fireEvent.press(screen.getByTestId("billing-credits-move-confirm"));
    await waitFor(() => expect(calls("POST", "/credits/grp-old/move")).toHaveLength(1));
    expect(calls("POST", "/move")[0].body).toEqual({ to: "dlr-d2", credits: 20, key: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/) });
  });

  test("clients: who pays, the billing email and an own price are saved; starting billing is confirmed", async () => {
    mockNotes = ["North Motors: 4 credits can't be used now, because it no longer pays."];
    await open();
    await fireEvent.press(screen.getByTestId("billing-tab-clients"));
    await fireEvent.press(await screen.findByTestId("billing-client-row-grp-g1"));
    await fireEvent.press(screen.getByTestId("billing-client-mode-dealership"));
    await fireEvent.changeText(screen.getByTestId("billing-client-email"), " accounts@north.example ");
    await fireEvent.changeText(screen.getByTestId("billing-client-override-vin_report"), "40");
    await fireEvent.press(screen.getByTestId("billing-client-save"));
    await waitFor(() => expect(calls("PATCH", "/clients/grp-g1")).toHaveLength(1));
    expect(calls("PATCH", "/clients/grp-g1")[0].body).toEqual({
      payer_mode: "dealership", billing_email: "accounts@north.example", overrides: { vin_report: 4000 },
    });
    expect(await screen.findByText(mockNotes[0])).toBeTruthy(); // it stays there, not only in a toast
    await fireEvent.press(screen.getByTestId("billing-client-start"));
    expect(calls("POST", "/start")).toHaveLength(0);
    await fireEvent.press(screen.getByTestId("billing-client-confirm"));
    await waitFor(() => expect(calls("POST", "/clients/grp-g1/start")).toHaveLength(1));
  });

  test("clients: a group's billing address is typed with its other billing details; one without is said before billing starts (#1499)", async () => {
    mockLeftOver = [
      { id: "dlr-d2", kind: "dealership", name: "South Motors", dealerships: [], payer_mode: "dealership", overrides: {}, active: false, payers: [] },
      { id: "grp-g2", kind: "group", name: "East Motors", dealerships: [], payer_mode: "group", overrides: {}, active: true, payers: [],
        address_lines: { street: "1 Main Road", street2: "", suburb: "", city: "Durban", postal_code: "4001" } },
    ];
    await open();
    await fireEvent.press(screen.getByTestId("billing-tab-clients"));
    await fireEvent.press(await screen.findByTestId("billing-client-row-grp-g1"));
    expect(screen.getByTestId("billing-client-no-address")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("billing-client-start"));
    expect(screen.getByText(/This group has no billing address yet, so its tax invoices would go out without one\./)).toBeTruthy();
    await fireEvent.press(screen.getByText("Cancel"));
    await fireEvent.changeText(screen.getByTestId("billing-client-street"), " 5 Group Street ");
    await fireEvent.changeText(screen.getByTestId("billing-client-postal_code"), "2196");
    await fireEvent.press(screen.getByTestId("billing-client-save"));
    await waitFor(() => expect(calls("PATCH", "/clients/grp-g1")).toHaveLength(1));
    expect(calls("PATCH", "/clients/grp-g1")[0].body).toEqual({
      address_lines: { street: "5 Group Street", street2: "", suburb: "", city: "", postal_code: "2196" } });

    await fireEvent.press(screen.getByTestId("billing-client-row-grp-g2"));
    expect(screen.getByTestId("billing-client-city").props.value).toBe("Durban");
    expect(screen.queryByTestId("billing-client-no-address")).toBeNull();
    await fireEvent.press(screen.getByTestId("billing-client-row-dlr-d2")); // a dealership's is on its own record
    expect(screen.queryByTestId("billing-client-street")).toBeNull();
  });

  test("clients: billing can't start over unsaved changes, and stopping keeps them", async () => {
    mockLeftOver = [{ id: "dlr-d2", kind: "dealership", name: "South Motors", dealerships: [], payer_mode: "dealership",
      overrides: {}, active: true, payers: [] }];
    await open();
    await fireEvent.press(screen.getByTestId("billing-tab-clients"));
    await fireEvent.press(await screen.findByTestId("billing-client-row-grp-g1"));
    expect(screen.queryByTestId("billing-client-unsaved")).toBeNull();
    await fireEvent.press(screen.getByTestId("billing-client-mode-dealership"));
    expect(screen.getByTestId("billing-client-unsaved")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("billing-client-start"));
    expect(screen.queryByTestId("billing-client-confirm")).toBeNull();
    expect(calls("POST", "/start")).toHaveLength(0);

    await fireEvent.press(screen.getByTestId("billing-client-row-dlr-d2"));
    await fireEvent.changeText(screen.getByTestId("billing-client-email"), "new@south.example");
    await fireEvent.press(screen.getByTestId("billing-client-stop"));
    await fireEvent.press(screen.getByTestId("billing-client-confirm"));
    await waitFor(() => expect(calls("POST", "/clients/dlr-d2/stop")).toHaveLength(1));
    expect(screen.getByTestId("billing-client-email").props.value).toBe("new@south.example");
  });

  test("clients: one still billed after its dealership joined a group can only be stopped", async () => {
    mockLeftOver = [{ id: "dlr-d1", kind: "dealership", name: "North Pretoria", dealerships: [], payer_mode: "dealership",
      overrides: {}, active: true, payers: ["dlr-d1"], left_over: true }];
    await open();
    await fireEvent.press(screen.getByTestId("billing-tab-clients"));
    const row = await screen.findByTestId("billing-client-row-dlr-d1");
    expect(row).toHaveTextContent(/In a dealer group now, still billed on its own/);
    await fireEvent.press(row);
    expect(screen.getByTestId("billing-client-left-over")).toBeTruthy();
    expect(screen.queryByTestId("billing-client-save")).toBeNull();
    await fireEvent.press(screen.getByTestId("billing-client-stop"));
    await fireEvent.press(screen.getByTestId("billing-client-confirm"));
    await waitFor(() => expect(calls("POST", "/clients/dlr-d1/stop")).toHaveLength(1));
  });

  test("invoices: the detail shows lines, VAT and part payments, and a payment is sent in cents", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("billing-tab-invoices"));
    await fireEvent.press(await screen.findByTestId("billing-invoice-row-inv1"));
    await screen.findByTestId("billing-invoice-panel");
    expect(screen.getAllByText("R 1 150.00").length).toBeGreaterThan(0); // total
    expect(screen.getAllByText("R 1 000.00").length).toBeGreaterThan(0); // still due
    expect(screen.getByTestId("billing-payment-pay1")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("billing-payment-add"));
    await fireEvent.changeText(screen.getByTestId("billing-payment-amount"), "2000");
    expect(screen.getByTestId("billing-payment-problem")).toBeTruthy(); // more than is due
    await fireEvent.changeText(screen.getByTestId("billing-payment-amount"), "500,25");
    await fireEvent.changeText(screen.getByTestId("billing-payment-reference"), " EFT 2 ");
    await fireEvent.press(screen.getByTestId("billing-payment-confirm"));
    await waitFor(() => expect(calls("POST", "/invoices/inv1/payments")).toHaveLength(1));
    expect(calls("POST", "/invoices/inv1/payments")[0].body).toEqual({ amount_cents: 50025, paid_on: todaySast(), reference: "EFT 2" });
    expect(screen.queryByTestId("billing-invoice-pdf")).toBeNull(); // no PDF stored yet
  });

  test("invoices: a payment is reversed with a reason, after saying what it undoes; a reversed one stays listed (#1615)", async () => {
    mockInvoiceExtra = { state: "paid", paid_cents: 115000, reversed_payments: [
      { id: "pay0", amount_cents: 7000, paid_on: "2026-12-02", reference: "EFT 0", reversed_at: "2026-12-04T10:00:00Z", reason: "Typed twice" }] };
    mockReversal = { reopens: true, credits: 10, hold: true };
    await open();
    await fireEvent.press(screen.getByTestId("billing-tab-invoices"));
    await fireEvent.press(await screen.findByTestId("billing-invoice-row-inv1"));
    expect(await screen.findByTestId("billing-reversed-pay0")).toHaveTextContent(/R 70\.00, EFT 0\. Typed twice/);
    await fireEvent.press(screen.getByTestId("billing-payment-reverse-pay1"));
    expect(screen.getByText(/owed again in TradeApp\. Lago may still show it as paid\. The credits it added are taken back.*the account goes on hold\./)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("billing-reverse-confirm")); // no reason yet
    expect(calls("POST", "/reverse")).toHaveLength(0);
    await fireEvent.changeText(screen.getByTestId("billing-reverse-reason"), " Wrong invoice ");
    await fireEvent.press(screen.getByTestId("billing-reverse-confirm"));
    await waitFor(() => expect(calls("POST", "/invoices/inv1/payments/pay1/reverse")).toHaveLength(1));
    expect(calls("POST", "/reverse")[0].body).toEqual({ reason: "Wrong invoice" });
    await waitFor(() => expect(calls("GET", "/invoices/inv1").length).toBeGreaterThan(1)); // read again
  });

  test("invoices: a part payment taken off an invoice Lago reported paid promises nothing it doesn't undo (#1615)", async () => {
    mockInvoiceExtra = { state: "paid", paid_cents: 5000 };
    await open();
    await fireEvent.press(screen.getByTestId("billing-tab-invoices"));
    await fireEvent.press(await screen.findByTestId("billing-invoice-row-inv1"));
    await fireEvent.press(await screen.findByTestId("billing-payment-reverse-pay1"));
    expect(screen.getByText(/recorded by mistake\. The invoice stays paid, because Lago reported it paid\.$/)).toBeTruthy();
    expect(screen.queryByText(/owed again|credits it added|next daily check/)).toBeNull();
  });

  test("invoices: the stored tax invoice PDF opens in a new tab", async () => {
    mockOpenPdf.mockClear();
    mockInvoiceExtra = { pdf_at: "2026-12-01T06:00:00Z" };
    await open();
    await fireEvent.press(screen.getByTestId("billing-tab-invoices"));
    await fireEvent.press(await screen.findByTestId("billing-invoice-row-inv1"));
    await fireEvent.press(await screen.findByTestId("billing-invoice-pdf"));
    await waitFor(() => expect(mockOpenPdf).toHaveBeenCalledTimes(1));
    expect(mockOpenPdf.mock.calls[0][0]).toBe("/api/admin/billing/invoices/inv1/pdf");
  });

  test("invoices: a failed PDF build is shown with its reason", async () => {
    mockInvoiceExtra = { pdf_error: "the totals don't add up" };
    await open();
    await fireEvent.press(screen.getByTestId("billing-tab-invoices"));
    await fireEvent.press(await screen.findByTestId("billing-invoice-row-inv1"));
    expect(await screen.findByText("The tax invoice PDF couldn't be built: the totals don't add up")).toBeTruthy();
    expect(screen.queryByTestId("billing-invoice-pdf")).toBeNull();
  });

  test("invoice totals remain visible until the deferred estimates arrive", async () => {
    await open();
    jest.useFakeTimers();
    mockPending = true;
    await fireEvent.press(screen.getByTestId("billing-tab-balances"));
    await screen.findByText(/Reading monthly estimates/);
    expect(screen.getByTestId("billing-balances-sum-Unpaid")).toHaveTextContent("R 1 070.00");
    expect(screen.getByTestId("billing-balances-sum-Total")).toHaveTextContent("R 1 070.00 + unknown");
    await act(async () => { jest.advanceTimersByTime(1600); });
    await screen.findByTestId("billing-balance-row-grp-g1");
    expect(calls("GET", "/balances?defer=true")).toHaveLength(2);
    expect(screen.queryByText(/Reading monthly estimates/)).toBeNull();
  });

  test("balances: an unknown month is never a zero; estimates are labelled; a row shows its lines; Lago read again on request", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("billing-tab-balances"));
    await screen.findByTestId("billing-balance-row-grp-g1");
    expect(calls("GET", "/balances?defer=true")).toHaveLength(1);
    expect(calls("GET", "/clients")).toHaveLength(0); // the server names the payers itself
    expect(screen.getByTestId("billing-balances-sum-Unpaid")).toHaveTextContent("R 1 070.00");
    expect(screen.getByTestId("billing-balances-sum-This month so far (estimate)")).toHaveTextContent("R 540.50 + unknown");
    expect(screen.getByTestId("billing-balances-sum-Total")).toHaveTextContent("R 1 610.50 + unknown");
    expect(screen.getByTestId("billing-balances-incomplete")).toHaveTextContent("2 clients' months couldn't be read, so these totals are incomplete.");
    expect(screen.getByTestId("billing-balances-finals")).toHaveTextContent("2 final invoices for ended subscriptions haven't arrived from Lago yet, so these totals are incomplete.");
    expect(screen.getByTestId("billing-balances-waiting")).toHaveTextContent("2 charges haven't reached Lago yet and are not in the estimate.");
    expect(screen.getByText("Lago didn't answer")).toBeTruthy();
    expect(screen.getByText("Final invoice on its way")).toBeTruthy();
    expect(screen.getByTestId("billing-balance-total-dlr-d9")).toHaveTextContent("R 70.00 + unknown");
    expect(screen.getByTestId("billing-balance-total-dlr-d7")).toHaveTextContent("R 0.00 + unknown");   // never a plain R 0.00
    expect(screen.getByTestId("billing-balance-total-grp-g1")).toHaveTextContent("R 1 270.25 + unsent charges");
    expect(screen.getByTestId("billing-balance-total-dlr-d5")).toHaveTextContent("R 270.25 + unknown");  // restarted, old invoice due
    await fireEvent.press(screen.getByTestId("billing-balance-row-dlr-d5"));
    expect(screen.getByTestId("billing-balance-panel")).toHaveTextContent(/1 final invoice for ended subscriptions hasn't arrived from Lago yet, so this total is incomplete\./);
    await fireEvent.press(screen.getByTestId("billing-balance-row-dlr-d9"));
    expect(screen.getByTestId("billing-balance-month-note")).toHaveTextContent(/didn't answer/);
    await fireEvent.press(screen.getByTestId("billing-balance-row-dlr-d7"));
    expect(screen.getByTestId("billing-balance-month-note")).toHaveTextContent(/final invoice for the days used hasn't arrived/);
    await fireEvent.press(screen.getByTestId("billing-balance-row-grp-g1"));
    const panel = screen.getByTestId("billing-balance-panel");
    expect(panel).toHaveTextContent(/TradeApp monthly subscription \(16 of 31 days\)/);
    expect(panel).toHaveTextContent(/VIN report/);
    expect(panel).toHaveTextContent(/This month so far \(estimate\)/);
    expect(panel).toHaveTextContent(/A price change hasn't reached Lago yet/);
    expect(calls("GET", "fresh=true")).toHaveLength(0);
    await fireEvent.press(screen.getByTestId("billing-balances-refresh"));
    await waitFor(() => expect(calls("GET", "/balances?fresh=true")).toHaveLength(1));
    await fireEvent.press(screen.getByTestId("billing-balances-refresh"));
    await waitFor(() => expect(calls("GET", "/balances?fresh=true")).toHaveLength(2));
  });

  test("balances: charges to invoice by hand are listed, and marked as invoiced with a reference (#1499)", async () => {
    mockByHand = [{ id: "report:1", name: "VIN report", at: "2026-11-30T08:00:00Z" }, { id: "trust:2", name: "Trust Report", at: "2026-12-01T08:00:00Z" }];
    await open();
    await fireEvent.press(screen.getByTestId("billing-tab-balances"));
    await fireEvent.press(await screen.findByTestId("billing-balance-row-dlr-d9"));
    expect(screen.queryByTestId("billing-by-hand")).toBeNull(); // nothing to invoice by hand
    await fireEvent.press(screen.getByTestId("billing-balance-row-grp-g1"));
    expect(screen.getByTestId("billing-by-hand")).toHaveTextContent(/Lago can't bill these charges, so no invoice will have them\.VIN report30 Nov 2026Trust Report1 Dec 2026/);
    await fireEvent.press(screen.getByTestId("billing-by-hand-open"));
    expect(screen.getByText("Mark 2 charges of North Motors as invoiced by hand?")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("billing-by-hand-confirm"));
    expect(calls("POST", "/by-hand")).toHaveLength(0); // not without a reference
    await fireEvent.changeText(screen.getByTestId("billing-by-hand-reference"), " INV 77 ");
    mockByHand = [];
    await fireEvent.press(screen.getByTestId("billing-by-hand-confirm"));
    await waitFor(() => expect(calls("POST", "/payers/grp-g1/charges/by-hand")).toHaveLength(1));
    expect(calls("POST", "/by-hand")[0].body).toEqual({ ids: ["report:1", "trust:2"], reference: "INV 77" });
    await waitFor(() => expect(screen.queryByTestId("billing-by-hand")).toBeNull());
  });

  test("clients: any payer is put on hold and reinstated, after a confirmation (#1615)", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("billing-tab-clients"));
    await fireEvent.press(await screen.findByTestId("billing-client-row-grp-g1"));
    await fireEvent.press(screen.getByTestId("billing-client-suspend-grp-g1"));
    expect(calls("POST", "/suspend")).toHaveLength(0);
    mockHeld = ["grp-g1", "dlr-d1"]; // the dealership's own hold is from before the group paid: it can be lifted here too
    await fireEvent.press(screen.getByTestId("billing-hold-confirm"));
    await waitFor(() => expect(calls("POST", "/payers/grp-g1/suspend")).toHaveLength(1));
    expect(await screen.findByTestId("billing-client-reinstate-grp-g1")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("billing-client-reinstate-dlr-d1"));
    await fireEvent.press(screen.getByTestId("billing-hold-confirm"));
    await waitFor(() => expect(calls("POST", "/payers/dlr-d1/reinstate")).toHaveLength(1));
  });

  test("credits: a request that was refused or not sent yet can be cancelled, after a confirmation (#1499, #1615)", async () => {
    const asked = { payer: "grp-g1", name: "Starter", credits: 10, price_cents: 45000, at: "2026-12-20T08:00:00Z", state: "requested" };
    mockAsked = [{ ...asked, id: "cr-2", cancellable: true }, { ...asked, id: "cr-3", cancellable: false }];
    await open();
    await fireEvent.press(screen.getByTestId("billing-tab-credits"));
    await screen.findByTestId("billing-credit-request-cr-3");
    expect(screen.queryByTestId("billing-credit-request-cancel-cr-3")).toBeNull();
    expect(screen.queryByTestId("billing-credit-request-cancel-cr-1")).toBeNull(); // refused by Lago
    await fireEvent.press(screen.getByTestId("billing-credit-request-cancel-cr-2"));
    expect(calls("POST", "/cancel")).toHaveLength(0);
    mockAsked = [];
    await fireEvent.press(screen.getByTestId("billing-credit-request-cancel-confirm"));
    await waitFor(() => expect(calls("POST", "/credits/requests/cr-2/cancel")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId("billing-credit-request-cr-2")).toBeNull());
  });

  test("a deleted group's invoices and holds show its name, not its id (#1499)", async () => {
    mockDeleted = true;
    await open();
    await fireEvent.press(screen.getByTestId("billing-tab-invoices"));
    expect(await screen.findByTestId("billing-invoice-row-inv1")).toHaveTextContent(/Old Motors/);
    await fireEvent.press(screen.getByTestId("billing-invoice-row-inv1"));
    expect(await screen.findByTestId("billing-invoice-panel")).toHaveTextContent(/Old Motors/);
    await fireEvent.press(screen.getByTestId("billing-tab-overdue"));
    expect(await screen.findByTestId("billing-overdue-row-inv1")).toHaveTextContent(/Old Motors/);
    expect(screen.getByTestId("billing-hold-grp-old")).toHaveTextContent(/Older Motors/);
    expect(screen.queryByText(/grp-/)).toBeNull();
  });

  test("overdue: suspending a payer is confirmed first", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("billing-tab-overdue"));
    await fireEvent.press(await screen.findByTestId("billing-suspend-inv1"));
    expect(screen.getByTestId("billing-hold-confirm-dialog")).toBeTruthy();
    expect(calls("POST", "/suspend")).toHaveLength(0);
    await fireEvent.press(screen.getByTestId("billing-hold-confirm"));
    await waitFor(() => expect(calls("POST", "/payers/grp-g1/suspend")).toHaveLength(1));
  });

  test("Sync now re-reads only the status, until the pass it asked for has finished, and shows that pass's result", async () => {
    await open();
    jest.useFakeTimers();
    await fireEvent.press(screen.getByTestId("billing-sync-now"));
    await waitFor(() => expect(calls("POST", "/sync")).toHaveLength(1));
    const statusReads = () => calls("GET", "/status").length;
    const first = statusReads();
    await act(async () => { jest.advanceTimersByTime(3000); });
    await waitFor(() => expect(statusReads()).toBe(first + 1)); // not run yet: asks again
    // The pass has started (new start time) but still shows the previous pass's success: not done yet.
    mockStatus = { ...mockStatus, last_pass_at: "2026-12-11T08:05:00+00:00", last_done_at: "2026-12-11T07:00:00+00:00", last_pass_ok: true };
    await act(async () => { jest.advanceTimersByTime(3000); });
    await waitFor(() => expect(statusReads()).toBe(first + 2));
    mockStatus = { ...mockStatus, last_done_at: "2026-12-11T08:05:09+00:00", last_pass_ok: false, last_error: "LagoError: HTTP 503" };
    await act(async () => { jest.advanceTimersByTime(3000); });
    await waitFor(() => expect(statusReads()).toBe(first + 3));
    await act(async () => { jest.advanceTimersByTime(30000); });
    expect(statusReads()).toBe(first + 3); // stopped, on the failed result
    expect(screen.getByTestId("billing-sync-result")).toHaveTextContent("Failed");
    expect(mockCalls.every((c) => c.method !== "GET" || c.path.endsWith("/status") || c.path.endsWith("/items"))).toBe(true);
  });
});
