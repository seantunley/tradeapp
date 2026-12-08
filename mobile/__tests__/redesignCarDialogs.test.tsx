/**
 * #621: the owner's car page opens Car Feed dialogs (photos, live listings, a VIN report, ordering one), and a car a
 * dealer can't open (expired, or a failed load) is a Car Feed page that keeps the snapshot download. Admins keep the
 * classic cards.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import React from "react";

let mockVm: Record<string, any> = {};
let mockUser: Record<string, unknown> = { id: "u1", role: "dealer" };
const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn() };

jest.mock("@/src/api", () => ({ apiFetch: jest.fn(() => new Promise(() => {})), TOKEN_KEY: "t", withSession: jest.fn(async () => ({})) }));
const mockGuardedPdf = jest.fn((..._a: unknown[]) => Promise.resolve("done"));
jest.mock("@/src/utils/guardedPdf", () => ({ openGuardedPdf: (...a: unknown[]) => mockGuardedPdf(...a) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/features/vehicle/useVehicleDetail", () => ({ useVehicleDetail: () => mockVm, deriveVehicleDetailView: () => ({}) }));
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => ({ id: "s1" }), Redirect: () => null, usePathname: () => "/", Link: ({ children }: { children?: React.ReactNode }) => children ?? null }));
jest.mock("@/src/redesign/Sheet", () => {
  const { View, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  return { Sheet: ({ open, title, children, actions, testID }: any) =>
    (open ? React.createElement(View, { testID }, React.createElement(Text, null, title), children, actions) : null) };
});

const { Overlays } = require("@/src/redesign/vehicle/Overlays");
const VehicleRoute = require("@/app/(app)/vehicle/[id]").default;

const sub = { id: "s1", make_name: "Toyota", model_name: "Hilux", year_of_production: 2019, vin: "AHTKB3CD702614573" };
const v = (extra: object = {}) => ({
  sub, liveListingsOpen: false, liveListingsBrand: "autotrader", setLiveListingsBrand: jest.fn(), setLiveListingsOpen: jest.fn(),
  carouselIdx: null, carouselPhotos: [{ uri: "https://x/1.jpg", label: "Front Quarter" }, { uri: "https://x/2.jpg", label: "Rear" }],
  setCarouselIdx: jest.fn(), confirmReport: null, orderingReportType: null, setConfirmReport: jest.fn(), submitReportOrder: jest.fn(),
  viewingReport: null, setViewingReport: jest.fn(), handleOpenReportPdf: jest.fn(), ...extra,
});

beforeEach(() => {
  mockUser = { id: "u1", role: "dealer" };
  Object.values(mockRouter).forEach((f) => f.mockClear());
});

describe("the owner's car page dialogs are Car Feed sheets (#621)", () => {
  it("photos: every photo with its label", async () => {
    await render(<Overlays v={v({ carouselIdx: 0 })} />);
    expect(screen.getByTestId("photos-sheet")).toBeTruthy();
    expect(screen.getByText("Front Quarter")).toBeTruthy();
    expect(screen.getByText("Rear")).toBeTruthy();
  });

  it("live listings: the site's adverts, with the sites to switch between", async () => {
    const x = v({ liveListingsOpen: true });
    await render(<Overlays v={x} />);
    expect(screen.getByTestId("listings-sheet")).toBeTruthy();
    expect(screen.getByTestId("live-listings-loading")).toBeTruthy(); // the shared results, reading this car's search
    await fireEvent.press(screen.getByTestId("listings-site-webuycars"));
    expect(x.setLiveListingsBrand).toHaveBeenCalledWith("webuycars");
  });

  it("a VIN report: its result and the full PDF", async () => {
    const x = v({ viewingReport: { type: "bmw_options", name: "BMW factory options", status: "delivered",
      result_data: { status: "ok", vin: sub.vin, options: [{ code: "S2VB", kind: "S", description: "Tyre pressure monitor" }] } } });
    await render(<Overlays v={x} />);
    expect(screen.getByTestId("report-sheet")).toBeTruthy();
    expect(screen.getByText("Tyre pressure monitor")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("open-report-pdf"));
    expect(x.handleOpenReportPdf).toHaveBeenCalledWith("bmw_options");
  });

  it("ordering a report: what and for which VIN, then the existing order", async () => {
    const x = v({ confirmReport: { type: "kredo_vin_history", name: "Accident & claim history" } });
    await render(<Overlays v={x} />);
    expect(screen.getByText(`The report will be run against VIN ${sub.vin}.`)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("confirm-report-order"));
    expect(x.submitReportOrder).toHaveBeenCalled();
  });
});

describe("a car a dealer can't open (#621)", () => {
  const base = { loading: false, sub: null, styles: {}, colors: {}, router: mockRouter, id: "s1", setLoading: jest.fn(), loadSub: jest.fn(), _winWidth: 1440 };

  it("expired: the Car Feed page, and the snapshot download goes through the guarded PDF delivery", async () => {
    mockVm = { ...base, expired: true, loadError: null, isAdmin: false };
    mockGuardedPdf.mockClear();
    await render(<VehicleRoute />);
    expect(screen.getByTestId("submission-expired-state")).toBeTruthy();
    expect(screen.getByText("This car has expired")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("expired-download-pdf"));
    await waitFor(() => expect(mockGuardedPdf).toHaveBeenCalled());
    const [path, name, mode, opts] = mockGuardedPdf.mock.calls[0] as [string, string, string, { isCurrent: () => boolean }];
    expect([path, name, mode]).toEqual(["/api/submissions/s1/valuation.pdf", "TradeAPP_Trust_Report_s1_expired.pdf", "download"]);
    expect(opts.isCurrent()).toBe(true); // while the page is open; false once it closes
  });

  it("a failed load: why, with Retry", async () => {
    mockVm = { ...base, expired: false, loadError: "Server error", isAdmin: false };
    await render(<VehicleRoute />);
    expect(screen.getByText("Couldn't open this car")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("car-load-retry"));
    expect(mockVm.loadSub).toHaveBeenCalled();
  });

  it("an admin keeps the classic card", async () => {
    mockUser = { id: "adm", role: "admin" };
    mockVm = { ...base, expired: true, loadError: null, isAdmin: true };
    await render(<VehicleRoute />);
    expect(screen.getByText("This submission has expired")).toBeTruthy();
    expect(screen.queryByText("This car has expired")).toBeNull();
  });
});
