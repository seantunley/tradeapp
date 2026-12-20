import React from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Image } from "react-native";

import { type MarkedPanel, panelCostTotal } from "@/src/features/submit/options";
import { mergeReviewedInspectionMarks } from "@/src/features/submit/guidedInspection";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { pendingRepairs, useReconSuggestions } from "@/src/features/submit/useReconSuggestions";
import { PanelSuggestion, ReconContext, ReconSummary } from "@/src/redesign/submit/ReconSuggestions";
import { StepRecon } from "@/src/redesign/submit/StepRecon";

const mockFetch = jest.fn<(path: string, options: RequestInit) => Promise<unknown>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options: RequestInit) => mockFetch(path, options) }));
jest.mock("expo-image-manipulator", () => ({ manipulateAsync: async () => ({ base64: "small" }), SaveFormat: { JPEG: "jpeg" } }));
jest.mock("@/src/features/submit/hooks/usePhotosAndRecon", () => ({ isTouchScreen: () => false }));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => false }));

const fender = { panel: "left_front_fender", state: "Scratches", additional_states: ["Dents"], microns: 120 };
const tyre = { panel: "left_front_tyre", state: "Needs replacing", microns: null };
const repair = {
  panel: fender.panel, operation: "body_repair", label: "Repair and respray", samples: 3,
  low: 4000, amount: 5000, high: 6000, confidence: "High", source: "Workshop invoices", as_of: "2026-12-19",
  options: [{ key: "body_repair", label: "Repair and respray" }, { key: "body_spray", label: "Respray" }],
  reason: "Median of comparable prices.",
};
const offer = {
  checks: ["Check service history"], research: "available", photo_available: true,
  repairer: "approved", lines: [repair, { ...repair, panel: tyre.panel, label: "Replace tyre", amount: 4000 }],
};

type Props = { enabled?: boolean; unseen?: boolean; review?: boolean; dealership?: string; initial?: MarkedPanel[] };
function Inspection({ enabled = true, unseen = false, review = false, dealership = "dealer1", initial = [fender, tyre] }: Props) {
  const [markedPanels, setMarkedPanels] = React.useState(initial);
  const vm = {
    formEpoch: React.useRef(0), unseen, make: "Ford", model: "Ranger", yearOfProduction: 2021, mileage: "50 000", bodyType: "Double Cab",
    vin: "not-for-research", factoryWarrantyStatus: "active", markedPanels, setMarkedPanels, reconItems: [],
    panelPhotos: { left_front_fender: "data:image/jpeg;base64,ORIGINAL" }, reconTotal: panelCostTotal(markedPanels),
  } as unknown as SubmitVehicleVM;
  const quote = useReconSuggestions(vm, dealership, enabled);
  return <ReconContext.Provider value={enabled && !unseen ? quote : null}>
    {review ? <StepRecon vm={vm} narrow /> : <>
      <ReconSummary />
      <PanelSuggestion panel={fender.panel} />
    </>}
  </ReconContext.Provider>;
}

const advance = async (ms = 500) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const press = (id: string) => fireEvent.press(screen.getByTestId(id));
beforeEach(() => {
  jest.useFakeTimers();
  mockFetch.mockReset().mockResolvedValue(offer);
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

it("keeps one operation per physical part and excludes explicit prices, readings and all-clears", () => {
  const marks = [fender, fender, { ...tyre, recon_zar: 0 }, { ...tyre, panel: "spare_tyre", recon_zar: 1250 },
    { panel: "engine", state: "No issues found", microns: null }, { panel: "roof", state: null, microns: 115 }];
  expect(pendingRepairs(marks, {})).toEqual([{ panel: fender.panel, states: ["Scratches", "Dents"] }]);
  const work = { [fender.panel]: { operation: "body_spray", states: "Scratches" } };
  expect(pendingRepairs(marks, work)[0].operation).toBeUndefined();
  expect(pendingRepairs([{ ...fender, additional_states: [] }], work)[0].operation).toBe("body_spray");
});

it("keeps checking a slow search without buying it twice and flags undated guide prices", async () => {
  mockFetch.mockResolvedValueOnce({ ...offer, search_required: true })
    .mockResolvedValue({ ...offer, research: "pending" });
  await render(<Inspection review initial={[fender]} />);
  await advance();
  await advance(1200);
  for (const delay of [2000, 4000, 6000, 8000, 10000, 10000, 10000, 10000, 10000, 10000]) await advance(delay);
  mockFetch.mockResolvedValueOnce({ ...offer, research: "review", lines: [
    { ...repair, market: true, provisional: true, guide: true, samples: 2, as_of: null, source: "SA price guide" },
  ] });
  await advance(10000);
  expect(mockFetch.mock.calls.filter(([path]) => path.endsWith("/research"))).toHaveLength(1);
  expect(screen.getByText(/SA price guide · 2 prices · Confirm local cost and VAT/)).toBeTruthy();
  expect(screen.queryByText(/Provisional market average/)).toBeNull();
});

it("requires individual acceptance for guide prices", async () => {
  mockFetch.mockResolvedValue({ ...offer, lines: offer.lines.map(line => ({ ...line, market: true, guide: true })) });
  await render(<Inspection review />);
  await advance();
  expect(screen.queryByTestId("use-recon-estimates")).toBeNull();
  expect(screen.getByTestId("use-estimate-" + fender.panel)).toBeTruthy();
});

it("makes no requests while off, unseen or editing faster than the debounce", async () => {
  const view = await render(<Inspection enabled={false} />);
  await advance();
  await view.rerender(<Inspection unseen />);
  await advance();
  await view.rerender(<Inspection />);
  await advance(200);
  await view.rerender(<Inspection enabled={false} />);
  await advance();
  expect(mockFetch).not.toHaveBeenCalled();
  expect(screen.queryByTestId("recon-suggestions")).toBeNull();
});

it("keeps previous paintwork unpriced, offers a choice of work and sends only selected price options", async () => {
  mockFetch.mockResolvedValue({ ...offer, lines: [{ ...repair, amount: null, operation: null, label: "Choose the work needed" }] });
  await render(<Inspection initial={[{ panel: fender.panel, state: "Resprayed", microns: 250 }]} />);
  await advance();
  expect(JSON.parse(mockFetch.mock.calls[0][1].body as string).marks).toEqual([{ panel: fender.panel, states: ["Resprayed"] }]);
  expect(screen.queryByTestId("use-estimate-" + fender.panel)).toBeNull();
  expect(screen.getByTestId("work-" + fender.panel)).toBeTruthy();
  await press("recon-basis");
  await fireEvent.press(screen.getByText("Metallic"));
  await fireEvent.press(screen.getByText("Alternative"));
  await fireEvent.changeText(screen.getByLabelText("Tyre size"), "225/45 R18");
  await advance();
  expect(mockFetch).toHaveBeenCalledTimes(2);
  expect(JSON.parse(mockFetch.mock.calls[1][1].body as string).vehicle).toMatchObject({
    paint: "metallic", parts: "alternative", tyre_size: "225/45 R18",
  });
});

it("prices both marks in one local read, exposes evidence and adds each accepted cost once", async () => {
  await render(<Inspection review />);
  await advance();
  expect(mockFetch).toHaveBeenCalledTimes(1);
  const [path, init] = mockFetch.mock.calls[0];
  expect(path).toBe("/api/recon/estimate");
  expect(init.headers).toEqual({ "X-Dealership-Id": "dealer1" });
  expect(JSON.parse(init.body as string)).toEqual({
    vehicle: { make: "Ford", model: "Ranger", year: 2021, mileage: 50000, warranty: "active", body_type: "Double Cab" },
    marks: [{ panel: fender.panel, states: ["Scratches", "Dents"] }, { panel: tyre.panel, states: ["Needs replacing"] }],
  });
  expect(screen.queryByTestId("recon-panel-" + fender.panel)).toBeNull();
  expect(screen.getByText("Check service history", { exact: false })).toBeTruthy();
  await fireEvent.press(screen.getAllByText("How calculated")[0]);
  expect(screen.getByText(repair.reason)).toBeTruthy();
  expect(screen.getByText(/Workshop invoices · 3 prices · 19 Dec 2026/)).toBeTruthy();
  await press("use-recon-estimates");
  expect(screen.getByTestId("recon-panel-" + fender.panel)).toHaveTextContent(/R 5 000/);
  expect(screen.getByTestId("recon-panel-" + tyre.panel)).toHaveTextContent(/R 4 000/);
  expect(screen.getByText(/Recon estimate.*R 9 000/)).toBeTruthy();
  await advance();
  expect(screen.queryByTestId("use-recon-estimates")).toBeNull();
});

it("preserves reviewed costs and keeps external price research separate from polling", async () => {
  const { marks } = mergeReviewedInspectionMarks([], [
    { panel: fender.panel, state: "Dents", recon_zar: 2350 },
    { panel: tyre.panel, state: "Needs replacing" },
  ]);
  await render(<Inspection review initial={marks} />);
  await advance();
  expect(JSON.parse(mockFetch.mock.calls[0][1].body as string).marks).toEqual([{ panel: tyre.panel, states: ["Needs replacing"] }]);
  expect(screen.queryByTestId("use-estimate-" + fender.panel)).toBeNull();
  mockFetch.mockResolvedValueOnce({ ...offer, research: "pending" });
  await press("recon-research");
  await advance(2400);
  expect(mockFetch.mock.calls.map(c => c[0])).toEqual(["/api/recon/estimate", "/api/recon/research", "/api/recon/estimate"]);
  await press("use-estimate-" + tyre.panel);
  expect(screen.getByTestId("recon-panel-" + fender.panel)).toHaveTextContent(/R 2 350/);
  expect(screen.getByText(/Recon estimate.*R 6 350/)).toBeTruthy();
});

it("automatically searches after edits settle, polls without repurchasing and allows dealership-only prices", async () => {
  const ready = { ...offer, research: "review", lines: [{ ...repair, market: true, provisional: true,
    source: "Market average", amount: 4750 }] };
  mockFetch.mockResolvedValueOnce({ ...offer, search_required: true })
    .mockResolvedValueOnce({ ...offer, research: "pending" }).mockResolvedValueOnce(ready)
    .mockResolvedValueOnce({ ...offer, research: "local" });
  await render(<Inspection review initial={[fender]} />);
  await advance(1600);
  expect(mockFetch).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("use-estimate-" + fender.panel)).toBeNull();
  await advance(2200);
  expect(mockFetch.mock.calls.map(c => c[0])).toEqual(["/api/recon/estimate", "/api/recon/research", "/api/recon/estimate"]);
  expect(screen.getByText("Provisional market average · 3 prices")).toBeTruthy();
  expect(screen.getByText("R 4 750")).toBeTruthy();
  expect(screen.queryByTestId("recon-panel-" + fender.panel)).toBeNull();
  await press("recon-basis");
  await fireEvent.press(screen.getByText("Dealership only"));
  await advance(5000);
  expect(JSON.parse(mockFetch.mock.calls[3][1].body as string).vehicle.pricing).toBe("local");
  expect(mockFetch).toHaveBeenCalledTimes(4);
  expect(screen.queryByText("R 4 750")).toBeNull();
});

it("cancels a scheduled search when the user opts out", async () => {
  mockFetch.mockResolvedValue({ ...offer, search_required: true });
  const view = await render(<Inspection />);
  await advance();
  await view.rerender(<Inspection enabled={false} />);
  await advance(5000);
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

it("drops a late estimate when the dealership changes and retains a manual route on error", async () => {
  let finish!: (v: unknown) => void;
  mockFetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockRejectedValueOnce(new Error("private"));
  const view = await render(<Inspection review />);
  await advance();
  await view.rerender(<Inspection review dealership="dealer2" />);
  await act(async () => { finish(offer); });
  await advance();
  expect(screen.queryByTestId("estimate-" + fender.panel)).toBeNull();
  expect(screen.getByTestId("recon-add")).toBeTruthy();
  expect(screen.getByText(/still enter costs/)).toBeTruthy();
  expect(screen.queryByText(/private/)).toBeNull();
});

it("sends only a reduced first image on explicit consent and never changes a finding", async () => {
  jest.spyOn(Image, "getSize").mockImplementation((_uri, success) => { success(1200, 1600); });
  await render(<Inspection />);
  await advance();
  mockFetch.mockResolvedValueOnce({ hint: "Confirm the paint finish." });
  await press("recon-photo-hint-" + fender.panel);
  expect(mockFetch).toHaveBeenCalledTimes(2);
  expect(mockFetch.mock.calls[1][0]).toBe("/api/recon/photo");
  expect(JSON.parse(mockFetch.mock.calls[1][1].body as string)).toEqual({
    panel: fender.panel, image: "data:image/jpeg;base64,small",
  });
  expect(screen.getByText("Confirm the paint finish.")).toBeTruthy();
  expect(screen.getByTestId("use-estimate-" + fender.panel)).toBeTruthy();
});
