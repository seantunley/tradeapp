/** #623: a dealer opening a VIN report order (`/vin-reports/new?orderId=…`) gets the Car Feed screen with the report in
 *  the prototype's sheet (`reportSheet`), never the classic screen; admins keep the classic one. Opening reads the
 *  stored order only (no order is placed), and the sheet's lines keep the privacy and no-source-name rules. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import React from "react";

import { reportLines } from "@/src/redesign/vin/model";

const ORDER = {
  id: "o1", make: "Toyota", vin: "AHTKB3CD702614573", report_type: "vin_history", report_label: "Accident & Claim History",
  status: "completed", ordered_at: "2026-12-06T10:00:00Z",
  result_data: { claims: [{ accident_date: "2022-03-01", damage_locations: ["Front"], mileage_at_claim: 45000 }] },
};

let mockRole = "dealer";
let mockCalls: string[] = [];
const mockOpenPdf = jest.fn((..._a: unknown[]) => Promise.resolve());
const mockSetParams = jest.fn();
jest.mock("@/src/api", () => ({
  apiFetch: async (path: string) => {
    mockCalls.push(path);
    if (path === "/api/vin-reports/mine") return { orders: [ORDER] };
    if (path === "/api/vin-reports/makes") return { makes: ["Toyota"] };
    if (path === "/api/vin-reports/o1") return { order: ORDER };
    return {};
  },
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: mockRole } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/features/scan/discScan", () => ({ takeScan: () => Promise.resolve(null), takeScannedDisc: () => Promise.resolve(null) }));
jest.mock("@/src/utils/vinReportPdf", () => ({ openVinReportPdf: (...a: unknown[]) => mockOpenPdf(...a) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: jest.fn(), error: jest.fn(), warning: jest.fn() }, subscribeToasts: () => () => {} }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("@/src/components/ScreenBackButton", () => ({ __esModule: true, default: () => null }));
jest.mock("expo-router", () => {
  const R = jest.requireActual<typeof import("react")>("react");
  return {
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), setParams: mockSetParams }),
    useLocalSearchParams: () => ({ orderId: "o1" }),
    useFocusEffect: (fn: () => void | (() => void)) => R.useEffect(fn, []),
  };
});
jest.mock("@/src/redesign/Page", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  const pass = ({ children }: { children?: React.ReactNode }) => React.createElement(View, null, children);
  return { Page: pass, Columns: pass, Main: pass, Rail: pass, PageHead: () => null };
});

const Route = require("../app/(app)/vin-reports/new").default;

beforeEach(() => { mockCalls = []; mockOpenPdf.mockClear(); mockSetParams.mockClear(); });

describe("a VIN report order's detail", () => {
  it("a dealer gets the Car Feed screen with the report in its sheet, never the classic screen", async () => {
    mockRole = "dealer";
    await render(<Route />);
    await waitFor(() => expect(screen.getByText("Claims on file")).toBeTruthy());
    expect(screen.getByTestId("vin-form")).toBeTruthy();          // the Car Feed list and form behind it
    expect(screen.getByTestId("vin-sheet")).toBeTruthy();
    expect(screen.getByText("Toyota · AHTKB3CD702614573")).toBeTruthy();
    expect(screen.getByText("Front · 45 000 km")).toBeTruthy(); // the mileage never splits over two lines
    expect(screen.queryByTestId("vin-report-view-pdf")).toBeNull(); // the classic detail's buttons
    expect(screen.queryByText("Report payload")).toBeNull();
    expect(mockCalls.some((p) => p === "/api/vin-reports/order")).toBe(false); // opening never orders
    await fireEvent.press(screen.getByTestId("vin-sheet-pdf"));
    await act(async () => {});
    expect(mockOpenPdf).toHaveBeenCalledWith(expect.objectContaining({ id: "o1" }), "download");
    await fireEvent.press(screen.getByTestId("vin-sheet-close"));
    expect(mockSetParams).toHaveBeenCalledWith({ orderId: undefined });
  });

  it("an admin keeps the classic screen", async () => {
    mockRole = "admin";
    await render(<Route />);
    await waitFor(() => expect(screen.getByTestId("vin-report-view-pdf")).toBeTruthy());
    expect(screen.queryByTestId("vin-sheet")).toBeNull();
  });
});

describe("the report sheet's lines", () => {
  it("ownership: owners' names and dates, the count, nothing else from the record", () => {
    const r = reportLines({ report_type: "kredo_cartrust", result_data: { ownership_status: "populated", ownership_summary: {
      count: 2, complete: false, last_change: "2023-03-01T00:00:00Z",
      timeline: [{ name: "J Smith", kind: "current", date_iso: "2023-03-01T00:00:00Z" }, { name: "A Brown", kind: "previous" }] } } });
    expect(r.blocks[0].rows).toEqual([["Owners on record", "At least 2"], ["Last change of ownership", "1 Mar 2023"],
      ["Current owner", "J Smith · 1 Mar 2023"], ["Previous owner", "A Brown"]]);
  });

  it("a spec report never names a data source, and shows no nested record", () => {
    const r = reportLines({ report_type: "outvin", result_data: { summary: { model_year: 2020, provider: "OutVIN", raw: { id: 1 } }, options: [1, 2] } });
    expect(r.blocks[0].rows).toEqual([["Model year", "2020"], ["Factory options", "2 decoded"]]);
  });

  it("a service history section titled with a source name is retitled", () => {
    const r = reportLines({ report_type: "kredo_service_history", result_data: { reports: { history: { sections: [{ title: "Kredo records", rows: [{ label: "Last service", value: "2024-01-01" }] }] } } } });
    expect(r.blocks).toEqual([{ title: "Details", rows: [["Last service", "2024-01-01"]] }]);
  });
});
