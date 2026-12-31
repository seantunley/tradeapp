import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { bumpAuthGeneration } from "@/src/context/authGeneration";
import Books from "@/src/redesign/recon/management/Books";
import { initialForm, input, today, workshops, type Rates } from "@/src/redesign/recon/management/contract";

const mockApi = jest.fn<(path: string, init?: any) => Promise<unknown>>();
let mockUser: Record<string, unknown>;
let mockActing: string | null;
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: unknown) => mockApi(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => mockActing }));
jest.mock("@/src/redesign/Sheet", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  const R = jest.requireActual<typeof import("react")>("react");
  return { Sheet: ({ headerControl, children, actions, testID }: any) =>
    R.createElement(View, { testID }, headerControl, children, actions) };
});
jest.mock("@/src/redesign/submit/controls", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { Select: View };
});

// Jest's CommonJS runner cannot resolve the on-demand bundle. Exercise the real component directly.
const lazy = jest.spyOn(React, "lazy").mockReturnValueOnce(React.lazy(() => Promise.resolve({ default: Books })));
const { ReconManagement } = require("@/src/redesign/recon/management/Entry");
lazy.mockRestore();

const car = { id: "c1", dealership_id: "d1", reference: "TA00001" };
const choices = {
  operations: { spray: "Respray", tyre_replace: "One tyre", rim_replace: "Replace rim" },
  panel_operations: { fender: ["spray"] }, suppliers: [{ id: "s1", name: "Workshop" }],
};
const rates: Rates = { ...choices, panels: { fender: "Fender" }, provinces: [], rates: [] };
const line = { index: 2, panel: "fender", estimate: 3500, category: "Bodywork", area: "Fender", supplier_id: "s1" };
const invoices = { ...choices, condition_revision: 3, lines: [line] };
const total = { name: "All", count: 1, vehicles: 1, estimated: 3500, actual: 3700, variance: 200, average: 3700, margin_impact: -200, overruns: 1 };
const summary = { overall: total, by_vehicle: [{ ...total, name: "C Class" }], by_agent: [{ ...total, name: "Sales" }], by_supplier: [], truncated: true };
const press = async (id: string) => fireEvent.press(await screen.findByTestId(id));
const enter = (key: string, value: string) => fireEvent.changeText(screen.getByTestId("cost-" + key), value);
const pick = (key: string, option: string) => fireEvent(screen.getByTestId("cost-" + key), "change", option);

beforeEach(() => {
  mockApi.mockReset();
  mockUser = { id: "u1", role: "dealer", is_manager: true, dealership_id: "d1" };
  mockActing = null;
});

describe("private recon books", () => {
  it("hides reports and invoices for other roles, the group-wide view and other dealerships", async () => {
    mockActing = "all";
    const view = await render(<ReconManagement />);
    expect(screen.queryByTestId("recon-costs")).toBeNull();
    mockActing = "d2";
    await view.rerender(<ReconManagement vehicle={car} />);
    expect(screen.queryByTestId("recon-invoices")).toBeNull();
    mockActing = null;
    mockUser = { ...mockUser, role: "admin" };
    await view.rerender(<ReconManagement />);
    expect(screen.queryByTestId("recon-costs")).toBeNull();
    mockUser = { ...mockUser, role: "dealer", is_manager: false, is_pricing_agent: true };
    await view.rerender(<ReconManagement vehicle={car} />);
    expect(screen.queryByTestId("recon-invoices")).toBeNull();
    expect(mockApi).not.toHaveBeenCalled();
  });

  it("checks operation-specific details and prevents silently coercing a decimal price", () => {
    const edit = { book: rates };
    const draft = { ...initialForm(edit), low: "1200.5", operation: "tyre_replace", as_of: "2023-02-30" };
    expect(input(edit, draft).errors).toMatchObject({ low: expect.any(String), tyre_size: expect.any(String), as_of: expect.any(String) });
    expect(input(edit, { ...draft, tyre_size: "225/?" }).errors.tyre_size).toBeTruthy();
    expect(input(edit, { ...draft, tyre_size: "225/45 R18" }).errors.tyre_size).toBeUndefined();
    expect(input(edit, { ...draft, operation: "rim_replace", source: "supplier" }).errors).toMatchObject({
      supplier_id: expect.any(String), reference: expect.any(String), panel: expect.any(String), model: expect.any(String),
    });
  });

  it("requires a manager to confirm sharing for the acting dealership, then allows withdrawal", async () => {
    mockActing = "d2";
    mockUser = { ...mockUser, dealer_group: { dealerships: [{ id: "d2", name: "Branch Two" }] } };
    mockApi.mockResolvedValueOnce({ ...rates, network: { enabled: false, revision: 0 } })
      .mockResolvedValueOnce({ ...rates, network: { enabled: true, revision: 1 } })
      .mockResolvedValueOnce({ ...rates, network: { enabled: false, revision: 2 } });
    await render(<ReconManagement />);
    await press("recon-costs");
    expect(await screen.findByText("Provincial benchmarks · Off")).toBeTruthy();
    await press("cost-network");
    expect(screen.getByText("Branch Two · Off")).toBeTruthy();
    expect(screen.getByText(/past 90 days/)).toBeTruthy();
    expect(screen.getByText(/5 dealerships and 10 vehicles/)).toBeTruthy();
    await press("cost-network-cancel");
    expect(mockApi).toHaveBeenCalledTimes(1);
    await press("cost-network");
    await press("cost-network-confirm");
    expect(screen.getByText("Provincial benchmarks · On")).toBeTruthy();
    expect(mockApi.mock.calls[1]).toEqual(["/api/recon/network", expect.objectContaining({
      method: "PUT", headers: { "X-Dealership-Id": "d2" }, body: JSON.stringify({ enabled: true, revision: 0 }),
    })]);
    await press("cost-network");
    await press("cost-network-confirm");
    expect(JSON.parse(mockApi.mock.calls[2][1].body)).toEqual({ enabled: false, revision: 1 });
    expect(screen.getByText("Provincial benchmarks · Off")).toBeTruthy();
    expect(mockApi).toHaveBeenCalledTimes(3);
  });

  it("requires a fresh read after a stale sharing decision without retrying the write", async () => {
    mockApi.mockResolvedValueOnce({ ...rates, network: { enabled: false, revision: 0 } })
      .mockRejectedValueOnce({ status: 409 }).mockResolvedValueOnce({ ...rates, network: { enabled: true, revision: 1 } });
    await render(<ReconManagement />);
    await press("recon-costs");
    await press("cost-network");
    await press("cost-network-confirm");
    expect(screen.getByText(/Another manager changed/)).toBeTruthy();
    expect(screen.queryByTestId("cost-network-confirm")).toBeNull();
    await press("cost-network-reload");
    expect(await screen.findByText("Provincial benchmarks · On")).toBeTruthy();
    expect(mockApi.mock.calls.filter(([url]) => url === "/api/recon/network")).toHaveLength(1);
  });

  it("disables repeated confirmation and drops a late response after switching dealerships", async () => {
    let resolve!: (data: unknown) => void;
    mockApi.mockResolvedValueOnce({ ...rates, network: { enabled: false, revision: 0 } })
      .mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const view = await render(<ReconManagement />);
    await press("recon-costs");
    await press("cost-network");
    await press("cost-network-confirm");
    expect(screen.getByTestId("cost-network-confirm")).toBeDisabled();
    mockActing = "d2";
    await view.rerender(<ReconManagement />);
    await act(async () => resolve({ ...rates, network: { enabled: true, revision: 1 } }));
    expect(screen.queryByTestId("cost-book")).toBeNull();
    expect(screen.queryByTestId("cost-network-review")).toBeNull();
  });

  it("loads only when opened, validates a range and reuses the returned rate list", async () => {
    mockApi.mockResolvedValueOnce(rates).mockResolvedValueOnce({
      ...rates, rates: [{ id: "abc", operation: "spray", revision: 1, repairer: "approved", source: "dealer", low: 4000, high: 6000, as_of: today() }],
    }).mockResolvedValueOnce(rates);
    await render(<ReconManagement />);
    expect(mockApi).not.toHaveBeenCalled();
    await press("recon-costs");
    await press("cost-add");
    await pick("operation", "Respray");
    await pick("repairer", "Manufacturer-approved");
    await enter("low", "4 000");
    await enter("high", "3000");
    await press("cost-save");
    expect(screen.getByText(/upper price/)).toBeTruthy();
    expect(mockApi).toHaveBeenCalledTimes(1);
    await enter("high", "6000");
    await press("cost-save");
    expect(screen.getByText("R 4 000 – R 6 000")).toBeTruthy();
    expect(mockApi).toHaveBeenCalledTimes(2);
    const [path, init] = mockApi.mock.calls[1];
    expect(path).toBe("/api/recon/rates");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toMatchObject({ low: 4000, high: 6000, repairer: "approved", source: "dealer", operation: "spray" });
    await press("cost-edit-abc");
    await press("cost-remove");
    expect(mockApi).toHaveBeenCalledTimes(2);
    await press("cost-save");
    expect(mockApi).toHaveBeenLastCalledWith("/api/recon/rates/abc?revision=1", expect.objectContaining({ method: "DELETE" }));
  });

  it("records only the invoice and the expected revisions, leaving the original estimate alone", async () => {
    mockApi.mockResolvedValueOnce(invoices).mockResolvedValueOnce({
      ...invoices, lines: [{ ...line, actual: { amount: 3900, as_of: today(), operation: "spray", revision: 2, invoice: "INV-1" } }],
    }).mockRejectedValueOnce({ status: 409 });
    await render(<ReconManagement vehicle={car} />);
    await press("recon-invoices");
    await press("invoice-2");
    await pick("repairer", "Independent");
    await enter("amount", "3900");
    await enter("reference", "INV-1");
    await press("cost-save");
    const [path, init] = mockApi.mock.calls[1];
    expect(path).toBe("/api/recon/actuals/c1/2");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body)).toEqual({
      amount: 3900, invoice: "INV-1", as_of: today(), condition_revision: 3, revision: 0, operation: "spray",
      repairer: "independent", supplier_id: "s1", paint: null, parts: null, tyre_size: null,
    });
    expect(screen.getByText(/Invoiced R 3 900 · R 400 over/)).toBeTruthy();
    await press("invoice-2");
    await press("cost-remove");
    await press("cost-save");
    expect(mockApi).toHaveBeenLastCalledWith("/api/recon/actuals/c1/2?revision=2&condition_revision=3", expect.objectContaining({ method: "DELETE" }));
    expect(screen.getByText(/record has changed/)).toBeTruthy();
  });

  it("keeps a deleted workshop on the invoice being corrected, and offers it on no other (#1613)", () => {
    const actual = { amount: 3900, as_of: today(), operation: "spray", repairer: "independent" as const, revision: 2, invoice: "INV-1",
      supplier_id: "gone", supplier_name: "Old Workshop" };
    const edit = { book: invoices, line: { ...line, actual } };
    expect(input(edit, { ...initialForm(edit), amount: "3800" }).payload).toMatchObject({ amount: 3800, supplier_id: "gone" });
    expect(workshops(edit)).toEqual([...choices.suppliers, { id: "gone", name: "Old Workshop (deleted)" }]);
    expect(workshops({ book: invoices, line: { ...line, supplier_id: "gone" } })).toEqual(choices.suppliers);
  });

  it("compares only invoiced repairs and switches grouping without a second summary read", async () => {
    mockApi.mockResolvedValueOnce(rates).mockResolvedValueOnce(summary);
    await render(<ReconManagement />);
    await press("recon-costs");
    await press("cost-tab-report");
    expect(screen.getByText("C Class")).toBeTruthy();
    expect(screen.getByText(/Latest 2 000/)).toBeTruthy();
    expect(screen.getByText(/Margin impact −R 200/)).toBeTruthy();
    expect(screen.getByText("6% above budget")).toBeTruthy();
    expect(screen.getByTestId("bar-Invoiced")).toHaveStyle({ width: "100%" });
    expect(screen.getByTestId("bar-Estimated")).toHaveStyle({ width: `${350000 / 3700}%` as const });
    await press("cost-by-by_agent");
    expect(screen.getByText("Sales")).toBeTruthy();
    expect(mockApi).toHaveBeenCalledTimes(2);
  });

  it("avoids percentages without a budget", async () => {
    mockApi.mockResolvedValueOnce(rates).mockResolvedValueOnce({ ...summary,
      overall: { ...total, estimated: 0, variance: 3700, margin_impact: -3700 } });
    await render(<ReconManagement />);
    await press("recon-costs");
    await press("cost-tab-report");
    expect(screen.queryByText(/% above budget/)).toBeNull();
    expect(screen.getByTestId("bar-Estimated")).toHaveStyle({ width: "0%" });
    expect(screen.getByTestId("bar-Invoiced")).toHaveStyle({ width: "100%" });
  });

  it("drops private forms when the session changes and ignores a late reply", async () => {
    let resolve!: (data: unknown) => void;
    mockApi.mockResolvedValueOnce(rates).mockReturnValueOnce(new Promise(done => { resolve = done; }));
    await render(<ReconManagement />);
    await press("recon-costs");
    await press("cost-add");
    await pick("operation", "Respray");
    await pick("repairer", "Independent");
    await enter("low", "2200");
    await press("cost-save");
    expect(screen.getByTestId("cost-save")).toBeDisabled();
    await act(async () => bumpAuthGeneration());
    await act(async () => resolve(rates));
    expect(screen.queryByTestId("cost-editor")).toBeNull();
    expect(screen.queryByTestId("cost-book")).toBeNull();
  });
});
