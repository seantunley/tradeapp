import React from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Image, Platform, Pressable } from "react-native";

import { type MarkedPanel, panelCostTotal } from "@/src/features/submit/options";
import { mergeReviewedInspectionMarks } from "@/src/features/submit/guidedInspection";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { pendingRepairs, useReconSuggestions } from "@/src/features/submit/useReconSuggestions";
import { PanelSuggestion, ReconContext, ReconSummary } from "@/src/redesign/submit/ReconSuggestions";
import { ReconCosts } from "@/src/redesign/submit/StepRecon";

const mockFetch = jest.fn<(path: string, options: RequestInit) => Promise<unknown>>();
const mockConfirm = jest.fn<() => Promise<boolean>>();
jest.mock("@/src/components/feedback/dialog", () => ({ useDialog: () => ({ confirm: mockConfirm }) }));
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options: RequestInit) => mockFetch(path, options) }));
const mockResize = jest.fn<(...args: unknown[]) => Promise<{ uri: string }>>();
const mockDelete = jest.fn();
const mockJpeg = new Uint8Array([255, 216, 255, 217]).buffer;
jest.mock("expo-image-manipulator", () => ({ manipulateAsync: (...args: unknown[]) => mockResize(...args), SaveFormat: { JPEG: "jpeg" } }));
jest.mock("expo-file-system", () => ({ File: class {
  size = mockJpeg.byteLength;
  arrayBuffer = async () => mockJpeg;
  delete = mockDelete;
} }));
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

const pending = { ...offer, research: "pending", pending_ids: ["a".repeat(64), "b".repeat(64)] };
const completedPaths = ["/api/recon/estimate", "/api/recon/research", "/api/recon/status", "/api/recon/estimate"];
type Props = { enabled?: boolean; unseen?: boolean; review?: boolean; dealership?: string; initial?: MarkedPanel[]; year?: number };
function Inspection({ enabled = true, unseen = false, review = false, dealership = "dealer1", initial = [fender, tyre], year = 2021 }: Props) {
  const [markedPanels, setMarkedPanels] = React.useState(initial);
  const vm = {
    formEpoch: React.useRef(0), unseen, make: "Ford", model: "Ranger", yearOfProduction: year, mileage: "50 000", bodyType: "Double Cab",
    vin: "not-for-research", factoryWarrantyStatus: "active", markedPanels, setMarkedPanels, reconItems: [],
    panelPhotos: { left_front_fender: "data:image/jpeg;base64,ORIGINAL" }, reconTotal: panelCostTotal(markedPanels),
  } as unknown as SubmitVehicleVM;
  const quote = useReconSuggestions(vm, dealership, enabled);
  return <ReconContext.Provider value={enabled && !unseen ? quote : null}>
    <Pressable testID="mark-fender" onPress={() => setMarkedPanels(previous => [...previous, fender])} />
    {review ? <ReconCosts vm={vm} narrow /> : <>
      <ReconSummary />
      <PanelSuggestion panel={fender.panel} />
    </>}
  </ReconContext.Provider>;
}

const advance = async (ms = 500) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const press = (id: string) => fireEvent.press(screen.getByTestId(id));
beforeEach(() => {
  jest.useFakeTimers();
  mockConfirm.mockReset();
  mockFetch.mockReset().mockResolvedValue(offer);
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

it("keeps one operation per physical part and excludes explicit prices, readings and all-clears", () => {
  const marks = [fender, fender, { ...tyre, recon_zar: 0 }, { ...tyre, panel: "spare_tyre", recon_zar: 1250 },
    { panel: "body_other_2", state: "Other", other: "Aerial broken", microns: null },
    { panel: "engine", state: "No issues found", microns: null }, { panel: "roof", state: null, microns: 115 }];
  expect(pendingRepairs(marks, {})).toEqual([{ panel: fender.panel, states: ["Scratches", "Dents"] }]);
  const work = { [fender.panel]: { operation: "body_spray", states: "Scratches" } };
  expect(pendingRepairs(marks, work)[0].operation).toBeUndefined();
  expect(pendingRepairs([{ ...fender, additional_states: [] }], work)[0].operation).toBe("body_spray");
});

it("keeps checking a slow search without buying it twice and flags undated guide prices", async () => {
  mockFetch.mockResolvedValueOnce({ ...offer, search_required: true })
    .mockResolvedValueOnce(pending).mockResolvedValue({ pending: true });
  await render(<Inspection review initial={[]} />);
  await press("mark-fender");
  await advance();
  await advance(1200);
  for (const delay of [2000, 4000, 6000, 8000, 10000, 10000, 10000, 10000, 10000, 10000]) await advance(delay);
  expect(mockFetch.mock.calls.filter(([path]) => path.endsWith("/estimate"))).toHaveLength(1);
  expect(mockFetch.mock.calls.slice(2)).toHaveLength(10);
  for (const [path, init] of mockFetch.mock.calls.slice(2)) {
    expect(path).toBe("/api/recon/status");
    expect(JSON.parse(init.body as string)).toEqual({ ids: pending.pending_ids });
    expect(init.headers).toEqual({ "X-Dealership-Id": "dealer1" });
  }
  mockFetch.mockResolvedValueOnce({ pending: false }).mockResolvedValueOnce({ ...offer, research: "review", lines: [
    { ...repair, market: true, provisional: true, guide: true, samples: 2, as_of: null, source: "SA price guide" },
  ] });
  await advance(10000);
  expect(mockFetch.mock.calls.filter(([path]) => path.endsWith("/research"))).toHaveLength(1);
  expect(mockFetch.mock.calls.filter(([path]) => path.endsWith("/estimate"))).toHaveLength(2);
  await press("toggle-estimate-" + fender.panel);
  expect(screen.getByText(/SA price guide · 2 prices · Confirm local cost and VAT/)).toBeTruthy();
  expect(screen.queryByText(/Provisional market average/)).toBeNull();
});

it("stops after 12 status checks and never buys work for a restored pending claim", async () => {
  mockFetch.mockResolvedValueOnce(pending).mockResolvedValue({ pending: true });
  await render(<Inspection review />);
  await advance(130000);
  expect(mockFetch.mock.calls.map(([path]) => path)).toEqual(["/api/recon/estimate", ...Array(12).fill("/api/recon/status")]);
  expect(screen.getByText("Check results")).toBeTruthy();
});

it("never polls the full estimate when a previous server supplies no pending ids", async () => {
  mockFetch.mockResolvedValue({ ...offer, research: "pending" });
  await render(<Inspection review />);
  await advance(15000);
  expect(mockFetch).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Check results")).toBeTruthy();
});

it("keeps tyre edits local until blur and never pays for a size change", async () => {
  mockFetch.mockResolvedValue({ ...offer, search_required: true });
  await render(<Inspection review />);
  await advance();
  await press("recon-basis");
  const input = screen.getByLabelText("Tyre size");
  for (const size of ["205", "205/55"]) {
    await fireEvent.changeText(input, size);
    await advance(3000);
  }
  await fireEvent(input, "blur");
  await advance(3000);
  expect(screen.getByText(/Enter a full size/)).toBeTruthy();
  expect(mockFetch).toHaveBeenCalledTimes(1);
  await fireEvent.changeText(input, "205/55 r16");
  await fireEvent(input, "blur");
  await advance(5000);
  expect(mockFetch.mock.calls.map(([path]) => path)).toEqual(["/api/recon/estimate", "/api/recon/estimate"]);
  expect(JSON.parse(mockFetch.mock.calls[1][1].body as string).vehicle.tyre_size).toBe("205/55 R16");
  expect(screen.getByTestId("recon-research")).toBeTruthy();
});

it("requires individual acceptance for guide prices", async () => {
  mockFetch.mockResolvedValue({ ...offer, lines: offer.lines.map(line => ({ ...line, market: true, guide: true })) });
  await render(<Inspection review />);
  await advance();
  expect(screen.queryByTestId("use-recon-estimates")).toBeNull();
  await press("toggle-estimate-" + fender.panel);
  expect(screen.getByTestId("use-estimate-" + fender.panel)).toBeTruthy();
});

it("keeps planning allowances out of bulk acceptance and requires confirmation", async () => {
  const allowance = { ...repair, indicative: true, confidence: "Low", source: "Planning allowance", as_of: null, samples: 0 };
  mockFetch.mockResolvedValue({ ...offer, lines: [allowance, offer.lines[1]] });
  mockConfirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await render(<Inspection review />);
  await advance();
  expect(screen.getByText("Includes R 5 000 in allowances")).toBeTruthy();
  expect(screen.getByTestId("suggested-amount")).toHaveTextContent("R 9 000");
  await press("toggle-estimate-" + fender.panel);
  expect(screen.getByText(/Planning allowance · No comparable prices/)).toBeTruthy();
  expect(screen.queryByTestId("use-recon-estimates")).toBeNull();
  await press("use-estimate-" + fender.panel);
  expect(screen.queryByTestId("recon-panel-" + fender.panel)).toBeNull();
  await press("use-estimate-" + fender.panel);
  expect(screen.getByTestId("recon-panel-" + fender.panel)).toHaveTextContent(/R 5 000/);
  expect(mockConfirm).toHaveBeenCalledTimes(2);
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
  await fireEvent(screen.getByLabelText("Tyre size"), "blur");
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
  expect(screen.queryByText(repair.reason)).toBeNull();
  expect(screen.getByTestId("suggested-amount")).toHaveTextContent("R 9 000");
  await press("recon-checks");
  expect(screen.getByText("Check service history", { exact: false })).toBeTruthy();
  await press("toggle-estimate-" + fender.panel);
  expect(screen.getByText(repair.reason)).toBeTruthy();
  expect(screen.getByText(/Workshop invoices · 3 prices · 19 Dec 2026/)).toBeTruthy();
  await press("toggle-estimate-" + fender.panel);
  expect(screen.queryByText(repair.reason)).toBeNull();
  expect(mockFetch).toHaveBeenCalledTimes(1);
  await press("use-recon-estimates");
  expect(screen.queryByTestId("suggested-amount")).toBeNull();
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
  mockFetch.mockResolvedValueOnce(pending).mockResolvedValueOnce({ pending: false });
  await press("recon-research");
  await advance(2400);
  expect(mockFetch.mock.calls.map(c => c[0])).toEqual(completedPaths);
  expect(screen.getByTestId("suggested-amount")).toHaveTextContent("R 4 000");
  expect(screen.getByTestId("suggested-totals")).toHaveTextContent(/In valuationR 2 350/);
  await press("toggle-estimate-" + tyre.panel);
  await press("use-estimate-" + tyre.panel);
  expect(screen.getByTestId("recon-panel-" + fender.panel)).toHaveTextContent(/R 2 350/);
  expect(screen.getByText(/Recon estimate.*R 6 350/)).toBeTruthy();
});

it("automatically searches after edits settle, polls without repurchasing and allows dealership-only prices", async () => {
  const ready = { ...offer, research: "review", lines: [{ ...repair, market: true, provisional: true,
    source: "Market average", amount: 4750 }] };
  mockFetch.mockResolvedValueOnce({ ...offer, lines: [{ ...repair, search_pending: true }], search_required: true })
    .mockResolvedValueOnce(pending).mockResolvedValueOnce({ pending: false }).mockResolvedValueOnce(ready)
    .mockResolvedValueOnce({ ...offer, research: "local" });
  await render(<Inspection review initial={[]} />);
  await press("mark-fender");
  await advance(1600);
  expect(mockFetch).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("use-estimate-" + fender.panel)).toBeNull();
  await advance(2200);
  expect(mockFetch.mock.calls.map(c => c[0])).toEqual(completedPaths);
  await press("toggle-estimate-" + fender.panel);
  expect(screen.getByText("Provisional market average · 3 prices")).toBeTruthy();
  expect(screen.getByTestId("estimate-" + fender.panel)).toHaveTextContent(/R 4 750/);
  expect(screen.queryByTestId("recon-panel-" + fender.panel)).toBeNull();
  await press("recon-basis");
  await fireEvent.press(screen.getByText("Dealership only"));
  await advance(5000);
  expect(JSON.parse(mockFetch.mock.calls[4][1].body as string).vehicle.pricing).toBe("local");
  expect(mockFetch).toHaveBeenCalledTimes(5);
  expect(screen.queryByText("R 4 750")).toBeNull();
});

it("cancels a scheduled search when the user opts out", async () => {
  mockFetch.mockResolvedValue({ ...offer, search_required: true });
  const view = await render(<Inspection initial={[]} />);
  await press("mark-fender");
  await advance();
  await view.rerender(<Inspection enabled={false} />);
  await advance(5000);
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

it("only reads on opening, refocus and retry until the dealer asks for remaining prices", async () => {
  const restored = { ...offer, search_required: true };
  mockFetch.mockResolvedValueOnce(restored).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(restored);
  const view = await render(<Inspection review />);
  await advance(5000);
  await view.rerender(<Inspection enabled={false} />);
  await view.rerender(<Inspection review />);
  await advance(5000);
  await fireEvent.press(screen.getByText("Retry"));
  await advance(5000);
  expect(mockFetch.mock.calls.map(c => c[0])).toEqual(Array(3).fill("/api/recon/estimate"));
  await press("recon-research");
  expect(mockFetch.mock.calls[3][0]).toBe("/api/recon/research");
});

it.each(["learned", "network", "market", "local"])("retains %s prices while another item runs across steps", async source => {
  const partial = { ...offer, search_required: true, lines: [
    { ...repair, search_pending: true }, { ...offer.lines[1], [source]: true, search_pending: false },
  ] };
  mockFetch.mockResolvedValueOnce(partial).mockResolvedValueOnce({ ...pending, lines: partial.lines })
    .mockResolvedValueOnce({ pending: false })
    .mockResolvedValueOnce({ ...offer, research: "ready" });
  const view = await render(<Inspection initial={[tyre]} />);
  await press("mark-fender");
  await advance(1750);
  await view.rerender(<Inspection review />);
  await press("toggle-estimate-" + fender.panel);
  await press("toggle-estimate-" + tyre.panel);
  expect(screen.getByTestId("suggested-amount")).toHaveTextContent("R 4 000");
  expect(screen.getByText(/1 unpriced/)).toBeTruthy();
  expect(screen.queryByTestId("use-estimate-" + fender.panel)).toBeNull();
  expect(screen.getByTestId("use-estimate-" + tyre.panel)).toBeTruthy();
  await advance(2100);
  expect(screen.getByTestId("use-estimate-" + fender.panel)).toBeTruthy();
  expect(mockFetch.mock.calls.map(c => c[0])).toEqual(completedPaths);
});

it("still researches the new mark if another estimate is accepted during debounce", async () => {
  mockFetch.mockResolvedValue({ ...offer, search_required: true, lines: [
    { ...repair, search_pending: true }, { ...offer.lines[1], learned: true, search_pending: false },
  ] });
  await render(<Inspection review initial={[tyre]} />);
  await press("mark-fender");
  await advance();
  await press("toggle-estimate-" + tyre.panel);
  await press("use-estimate-" + tyre.panel);
  await advance(2000);
  const searches = mockFetch.mock.calls.filter(([path]) => path.endsWith("/research"));
  expect(searches).toHaveLength(1);
  expect(JSON.parse(searches[0][1].body as string).marks).toEqual([{ panel: fender.panel, states: ["Scratches", "Dents"] }]);
});

it("retains dealership-only mode through vehicle corrections and ignores a late market reply", async () => {
  let finish!: (v: unknown) => void;
  mockFetch.mockResolvedValueOnce({ ...offer, search_required: true })
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue({ ...offer, research: "local" });
  const view = await render(<Inspection initial={[]} />);
  await press("mark-fender");
  await advance(1800);
  await press("recon-basis");
  await fireEvent.press(screen.getByText("Dealership only"));
  await view.rerender(<Inspection review year={2022} />);
  await advance(600);
  await act(async () => { finish({ ...offer, lines: [{ ...repair, amount: 5555 }], research: "pending" }); });
  await advance(12000);
  expect(mockFetch.mock.calls[1][1].signal?.aborted).toBe(true);
  expect(JSON.parse(mockFetch.mock.calls[2][1].body as string).vehicle.pricing).toBe("local");
  expect(mockFetch).toHaveBeenCalledTimes(3);
  expect(screen.queryByText("R 5 555")).toBeNull();
  expect(screen.getByTestId("suggested-amount")).toHaveTextContent("R 5 000");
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

it.each(["ios", "web"] as const)("sends only a reduced binary copy on explicit consent on %s", async device => {
  const original = Platform.OS;
  const before = { Image: globalThis.Image, document: globalThis.document };
  const small = { type: "image/jpeg", size: 4 };
  const canvas = { getContext: () => ({ drawImage: jest.fn() }), toBlob: jest.fn((done: (blob: typeof small) => void) => done(small)) };
  try {
    Platform.OS = device;
    mockResize.mockReset().mockResolvedValueOnce({ uri: "file:///small.jpg" });
    jest.spyOn(Image, "getSize").mockImplementation((_uri, success) => { success(1200, 1600); });
    mockFetch.mockResolvedValueOnce({ ...offer, lines: [{ ...repair, options: [] }] });
    await render(<Inspection />);
    await advance();
    if (device === "web") Object.assign(globalThis, {
      document: { createElement: () => canvas },
      Image: class {
        naturalWidth = 1200;
        naturalHeight = 1600;
        onload!: () => void;
        set src(uri: string) { if (uri) this.onload(); }
      },
    });
    expect(mockResize).not.toHaveBeenCalled();
    mockFetch.mockResolvedValueOnce({ hint: "Confirm the paint finish." });
    await press("recon-photo-hint-" + fender.panel);
    if (device === "web") {
      expect(canvas).toMatchObject({ width: 576, height: 768 });
      expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), "image/jpeg", 0.65);
    } else {
      expect(mockResize).toHaveBeenCalledWith("data:image/jpeg;base64,ORIGINAL", [{ resize: { height: 768 } }],
        { format: "jpeg", compress: 0.65 });
      expect(mockDelete).toHaveBeenCalledTimes(1);
    }
    expect(mockFetch).toHaveBeenCalledTimes(2);
    const [path, request] = mockFetch.mock.calls[1];
    expect(path).toBe("/api/recon/photo?panel=left_front_fender");
    expect(request.headers).toEqual({ "Content-Type": "image/jpeg", "X-Dealership-Id": "dealer1" });
    expect(request.body).toBe(device === "web" ? small : mockJpeg);
    expect(screen.getByText("Confirm the paint finish.")).toBeTruthy();
    expect(screen.getByTestId("use-estimate-" + fender.panel)).toBeTruthy();
  } finally {
    Platform.OS = original;
    Object.assign(globalThis, before);
  }
});
