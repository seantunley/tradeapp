import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import React, { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import type { MarkedPanel, PhotoKey } from "@/src/features/submit/options";
import type { connectInspectionVoice, VoiceConnection } from "@/src/features/submit/inspectionVoice";
import { GuidedInspection } from "@/src/redesign/submit/GuidedInspection";

const mockApi = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockConnect = jest.fn<typeof connectInspectionVoice>();
const mockPick = jest.fn<(...args: unknown[]) => Promise<void>>();
jest.mock("@/src/api", () => ({ apiFetch: (...args: unknown[]) => mockApi(...args) }));
jest.mock("@/src/utils/appConfig", () => ({ readAppConfig: async () => ({ features: { guided_inspection: true } }) }));
jest.mock("@/src/features/submit/inspectionVoice", () => ({
  ...jest.requireActual<typeof import("@/src/features/submit/inspectionVoice")>("@/src/features/submit/inspectionVoice"),
  connectInspectionVoice: (...args: Parameters<typeof connectInspectionVoice>) => mockConnect(...args),
}));
const empty = { front_quarter: "", front: "", driver_side: "", passenger_side: "", rear: "", interior: "" };
const epoch = { current: 0 };
let accepted: MarkedPanel[] = [];
let heard: Parameters<typeof connectInspectionVoice>[2];
let status: Parameters<typeof connectInspectionVoice>[3];
let stopped: ReturnType<typeof jest.fn>;
let documentBefore: PropertyDescriptor | undefined;
const visibility = new Set<() => void>();
let visibilityState = "visible";
function Form({ photos = empty, checking = false }: { photos?: Record<PhotoKey,string>; checking?: boolean }) {
  const [marks, setMarks] = useState<MarkedPanel[]>([{ panel: "left_front_door", state: "Dents", microns: 110, recon_zar: 600 }]);
  React.useEffect(() => { accepted = marks; }, [marks]);
  return <GuidedInspection vm={{ formEpoch: epoch, photos, markedPanels: marks, setMarkedPanels: setMarks,
    pickPhoto: mockPick, photoCheckFor: () => checking ? { status: "checking", uri: "", message: "Checking vehicle photo…" } : undefined } as unknown as SubmitVehicleVM} />;
}
beforeEach(() => {
  accepted = []; visibilityState = "visible"; visibility.clear();
  mockApi.mockReset(); mockConnect.mockReset(); mockPick.mockReset();
  mockPick.mockResolvedValue(undefined);
  documentBefore = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: {
    get visibilityState() { return visibilityState; },
    addEventListener: (type: string, listener: () => void) => { if (type === "visibilitychange") visibility.add(listener); },
    removeEventListener: (type: string, listener: () => void) => { if (type === "visibilitychange") visibility.delete(listener); },
  } });
  mockConnect.mockImplementation(async (_generation, _signal, onText, onStatus) => {
    heard = onText; status = onStatus;
    stopped = jest.fn(() => status("ended"));
    const connection: VoiceConnection = { stop: () => stopped(), close: jest.fn(), isClosed: () => false, resumeAudio: async () => true, photoUpdate: jest.fn() };
    status("listening");
    return connection;
  });
});
afterEach(() => {
  if (documentBefore) Object.defineProperty(globalThis, "document", documentBefore);
  else Reflect.deleteProperty(globalThis, "document");
  visibility.clear();
});
async function start() {
  await render(<Form />);
  await fireEvent.press(screen.getByTestId("inspection-open"));
  await fireEvent.press(await screen.findByTestId("inspection-start-voice"));
  await act(async () => { heard("dealer", "The bonnet is scratched and the car needs a valet."); });
}
describe("guided inspection screen", () => {
  it("prepares the captured findings once on explicit stop and applies compatible entries while retaining conflicts", async () => {
    mockApi.mockResolvedValue({ marks: [
      { panel: "bonnet", state: "Scratches" },
      { panel: "detail_valet", state: "Required", note: "Full clean" },
      { panel: "left_front_door", state: "Scratches", recon_zar: 900 },
    ], unresolved: ["Which bumper?"] });
    await start();
    expect(mockApi).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId("inspection-stop-voice"));
    const apply = await screen.findByText("Apply 2 reviewed findings");
    expect(mockApi).toHaveBeenCalledTimes(1);
    expect(mockApi.mock.calls[0][0]).toBe("/api/inspection/conditions");
    expect(screen.getByText("Which bumper?")).toBeTruthy();
    await fireEvent.press(apply);
    expect(accepted).toEqual(expect.arrayContaining([
      expect.objectContaining({ panel: "bonnet", state: "Scratches" }),
      expect.objectContaining({ panel: "detail_valet", note: "Full clean" }),
      expect.objectContaining({ panel: "left_front_door", state: "Dents", recon_zar: 600 }),
    ]));
    expect(screen.getByText(/Conflicts with existing assessment/)).toBeTruthy();
  });
  it("opens the requested photo modal, uses the same required slot for both choices, and pauses without extraction on background", async () => {
    await start();
    await act(async () => { heard("guide", "Please take the front quarter photo."); });
    await fireEvent.press(await screen.findByTestId("inspection-photo-camera"));
    await fireEvent.press(screen.getByTestId("inspection-photo-gallery"));
    expect(mockPick.mock.calls).toEqual([["front_quarter", "camera", true], ["front_quarter", "gallery", true]]);
    await act(async () => { visibilityState = "hidden"; visibility.forEach(listener => listener()); });
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(mockApi).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText("Continue inspection"));
    expect(screen.getByText(/Voice paused for your phone activity/)).toBeTruthy();
  });
});
