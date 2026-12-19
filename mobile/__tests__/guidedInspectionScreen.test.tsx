import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import React, { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import type { MarkedPanel, PhotoKey } from "@/src/features/submit/options";
import type { connectInspectionVoice, VoiceConnection } from "@/src/features/submit/inspectionVoice";
import { GuidedInspection } from "@/src/redesign/submit/GuidedInspection";

let mockMode: "guided" | "notes" = "guided";
const mockApi = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockConnect = jest.fn<typeof connectInspectionVoice>();
const mockPick = jest.fn<(...args: unknown[]) => Promise<void>>();
const mockDamage = jest.fn<(...args: unknown[]) => Promise<boolean>>();
let contextSent: Parameters<typeof connectInspectionVoice>[5];
let photoContext: ReturnType<typeof jest.fn>;
jest.mock("@/src/api", () => ({ apiFetch: (...args: unknown[]) => mockApi(...args) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "inspection-test" } }) }));
jest.mock("@/src/features/submit/inspectionModePreference", () => ({
  useInspectionMode: () => {
    const [mode, setMode] = jest.requireActual<typeof import("react")>("react").useState(mockMode);
    return { mode, ready: true, saving: false, saveError: false, select: setMode };
  },
}));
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
let paused: ReturnType<typeof jest.fn<() => boolean>>;
let resumed: ReturnType<typeof jest.fn<() => Promise<boolean>>>;
let documentBefore: PropertyDescriptor | undefined;
const visibility = new Set<() => void>();
let visibilityState = "visible";
function Form({ photos = empty, checking = false, rejected = false }: { photos?: Record<PhotoKey,string>; checking?: boolean; rejected?: boolean }) {
  const [marks, setMarks] = useState<MarkedPanel[]>([{ panel: "left_front_door", state: "Dents", microns: 110, recon_zar: 600 }]);
  React.useEffect(() => { accepted = marks; }, [marks]);
  return <GuidedInspection vm={{ formEpoch: epoch, photos, markedPanels: marks, setMarkedPanels: setMarks,
    pickPhoto: mockPick, pickGuidedPartPhoto: mockDamage, panelPhotos: {}, photoCheckFor: () => checking ? { status: "checking", uri: "", message: "Checking vehicle photo…" } : rejected ? { status: "rejected", uri: "", message: "Photo rejected" } : undefined } as unknown as SubmitVehicleVM} />;
}
beforeEach(() => {
  mockMode = "guided"; accepted = []; visibilityState = "visible"; visibility.clear();
  mockApi.mockReset(); mockConnect.mockReset(); mockPick.mockReset(); mockDamage.mockReset(); mockDamage.mockResolvedValue(true);
  mockPick.mockResolvedValue(undefined);
  documentBefore = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: {
    get visibilityState() { return visibilityState; },
    addEventListener: (type: string, listener: () => void) => { if (type === "visibilitychange") visibility.add(listener); },
    removeEventListener: (type: string, listener: () => void) => { if (type === "visibilitychange") visibility.delete(listener); },
  } });
  mockConnect.mockImplementation(async (_generation, _signal, onText, onStatus, _blocked, context) => {
    heard = onText; status = onStatus; contextSent = context;
    stopped = jest.fn(() => status("ended"));
    paused = jest.fn<() => boolean>(() => true);
    resumed = jest.fn<() => Promise<boolean>>().mockResolvedValue(true);
    photoContext = jest.fn();
    const connection: VoiceConnection = { stop: () => stopped(), close: jest.fn(), isClosed: () => false, resumeAudio: async () => true, photoUpdate: photoContext, pauseForPhoto: paused, resumeAfterPhoto: resumed };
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
  it("opens the requested photo modal, mutes during the picker, and resumes the original connection", async () => {
    await start();
    await act(async () => { heard("guide", "Please take the front quarter photo."); });
    let returnPhoto!: () => void;
    mockPick.mockImplementationOnce(() => new Promise<void>(resolve => { returnPhoto = resolve; }));
    await fireEvent.press(await screen.findByTestId("inspection-photo-camera"));
    expect(paused).toHaveBeenCalledTimes(1);
    await act(async () => { visibilityState = "hidden"; visibility.forEach(listener => listener()); });
    expect(stopped).not.toHaveBeenCalled();
    await act(async () => { returnPhoto(); });
    expect(resumed).not.toHaveBeenCalled();
    await act(async () => { visibilityState = "visible"; visibility.forEach(listener => listener()); });
    expect(resumed).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByTestId("inspection-photo-gallery"));
    expect(mockPick.mock.calls).toEqual([["front_quarter", "camera", true], ["front_quarter", "gallery", true]]);
    expect(paused).toHaveBeenCalledTimes(2);
    expect(resumed).toHaveBeenCalledTimes(2);
    expect(mockConnect).toHaveBeenCalledTimes(1);
    expect(mockApi).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText("Continue inspection"));
    // Hiding the app without an explicit picker still stops the microphone.
    await act(async () => { visibilityState = "hidden"; visibility.forEach(listener => listener()); });
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(mockApi).not.toHaveBeenCalled();
    expect(screen.getByText(/Voice paused for your phone activity/)).toBeTruthy();
  });
});

it("retains the photo walkthrough and offers explicit in-modal voice recovery", async () => {
  await start();
  await act(async () => { heard("guide", "Please take the front quarter photo."); });
  resumed.mockResolvedValueOnce(false);
  await fireEvent.press(await screen.findByTestId("inspection-photo-camera"));
  expect(stopped).toHaveBeenCalledTimes(1);
  expect(mockConnect).toHaveBeenCalledTimes(1);
  expect(mockApi).not.toHaveBeenCalled();
  await fireEvent.press(await screen.findByTestId("inspection-photo-resume-voice"));
  expect(mockConnect).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId("inspection-photo-gallery")).toBeTruthy();
  expect(mockApi).not.toHaveBeenCalled();
});
it("hides both sides of the conversation by default, including at review", async () => {
  mockApi.mockResolvedValue({ marks: [], unresolved: [] });
  await start();
  await act(async () => { heard("guide", "Which side is damaged?"); });
  expect(screen.queryByTestId("inspection-live-transcript")).toBeNull();
  expect(screen.queryByText("Which side is damaged?")).toBeNull();
  expect(screen.queryByText(/The bonnet is scratched/)).toBeNull();
  await fireEvent.press(screen.getByTestId("inspection-transcript-toggle"));
  expect(screen.getByTestId("inspection-live-transcript").props.children).toContain("The bonnet is scratched");
  expect(screen.getByTestId("inspection-live-transcript").props.children).toContain("Which side is damaged?");
  await fireEvent.press(screen.getByTestId("inspection-transcript-toggle"));
  expect(screen.queryByTestId("inspection-live-transcript")).toBeNull();
  await fireEvent.press(screen.getByTestId("inspection-stop-voice"));
  expect(mockApi).toHaveBeenCalledTimes(1);
  expect(screen.queryByLabelText("Inspection observations")).toBeNull();
  await fireEvent.press(screen.getByTestId("inspection-transcript-toggle"));
  expect(screen.getByLabelText("Inspection observations").props.value).toContain("The bonnet is scratched");
});

it("moves the actual walkthrough via completed spoken cues, shows corrected provisional recon and requires a tap for evidence", async () => {
  await start();
  await act(async () => { heard("guide", "Noted: bonnet, scratches, R800. Correction: bonnet, scratches, R1500."); });
  expect(screen.getByTestId("inspection-spoken-total").props.children).toBe("R 1 500");
  expect(accepted).not.toEqual(expect.arrayContaining([expect.objectContaining({ panel: "bonnet" })]));
  await act(async () => { heard("guide", "Would you like a damage photo of the bonnet?"); });
  expect(mockDamage).not.toHaveBeenCalled();
  await fireEvent.press(await screen.findByTestId("inspection-damage-camera"));
  expect(mockDamage).toHaveBeenCalledWith("bonnet", expect.objectContaining({ panel: "bonnet", state: "Scratches" }), "camera");
  await fireEvent.press(screen.getByText("Back to inspection"));
  await act(async () => { heard("guide", "Reviewed Bodywork. Moving to Interior. Skipping Interior for now. Moving to Tyres and rims."); });
  await fireEvent.press(screen.getByTestId("inspection-coverage-toggle"));
  expect(screen.getByText("1 of 5 sections reviewed · 0 of 6 photos")).toBeTruthy();
  expect(screen.getByText("Skipped")).toBeTruthy();
});
it("pauses the same session and resumes without another supplier request, then seeds explicit replacement with retained context", async () => {
  await start();
  await fireEvent.press(screen.getByTestId("inspection-pause-voice"));
  expect(paused).toHaveBeenCalledWith("break");
  await fireEvent.press(screen.getByTestId("inspection-resume-paused"));
  expect(resumed).toHaveBeenCalledTimes(1);
  expect(mockConnect).toHaveBeenCalledTimes(1);
  expect(mockApi).not.toHaveBeenCalled();
  await act(async () => { status("unconfirmed"); });
  await fireEvent.press(screen.getByTestId("inspection-start-voice"));
  expect(contextSent?.history).toEqual(expect.arrayContaining([expect.objectContaining({ role: "user", text: expect.stringContaining("bonnet") })]));
});

it("keeps a manual pause through a required photograph and only unmutes on explicit resume", async () => {
  await start();
  await fireEvent.press(screen.getByTestId("inspection-pause-voice"));
  paused.mockReturnValue(false); // An already-muted connection must never be paused twice.
  await fireEvent.press(screen.getByTestId("inspection-coverage-toggle"));
  await fireEvent.press(screen.getByTestId("inspection-section-5"));
  let returnPhoto!: () => void;
  mockPick.mockImplementationOnce(() => new Promise<void>(resolve => { returnPhoto = resolve; }));
  await fireEvent.press(await screen.findByTestId("inspection-photo-camera"));
  await act(async () => { visibilityState = "hidden"; visibility.forEach(listener => listener()); });
  await act(async () => { returnPhoto(); });
  await act(async () => { visibilityState = "visible"; visibility.forEach(listener => listener()); });
  expect(paused).toHaveBeenCalledTimes(1);
  expect(stopped).not.toHaveBeenCalled();
  expect(resumed).not.toHaveBeenCalled();
  expect(mockPick).toHaveBeenCalledWith("front_quarter", "camera", true);
  expect(mockConnect).toHaveBeenCalledTimes(1);
  expect(mockApi).not.toHaveBeenCalled();
  await fireEvent.press(await screen.findByTestId("inspection-photo-resume-paused"));
  expect(resumed).toHaveBeenCalledTimes(1);
  expect(mockConnect).toHaveBeenCalledTimes(1);
});
it("keeps manual voice pause during optional damage evidence", async () => {
  await start();
  await act(async () => { heard("guide", "Noted: bonnet, scratches, R800."); });
  await fireEvent.press(screen.getByTestId("inspection-pause-voice"));
  paused.mockReturnValue(false);
  await fireEvent.press(screen.getByTestId("inspection-spoken-findings"));
  await fireEvent.press(screen.getByText("Add evidence · Bonnet"));
  await fireEvent.press(await screen.findByTestId("inspection-damage-gallery"));
  expect(mockDamage).toHaveBeenCalledTimes(1);
  expect(paused).toHaveBeenCalledTimes(1);
  expect(stopped).not.toHaveBeenCalled();
  expect(resumed).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId("inspection-damage-resume-paused"));
  expect(resumed).toHaveBeenCalledTimes(1);
});

it("announces accepted first photo and immediately offers the next slot without dealer speech", async () => {
  const view = await render(<Form />);
  await fireEvent.press(screen.getByTestId("inspection-open"));
  await fireEvent.press(await screen.findByTestId("inspection-start-voice"));
  await act(async () => { heard("guide", "Please take the front quarter photo."); });
  let returnPhoto!: () => void;
  mockPick.mockImplementationOnce(() => new Promise<void>(resolve => { returnPhoto = resolve; }));
  await fireEvent.press(await screen.findByTestId("inspection-photo-camera"));
  await act(async () => { visibilityState = "hidden"; visibility.forEach(listener => listener()); });
  await act(async () => { returnPhoto(); });
  await view.rerender(<Form checking />);
  await act(async () => { visibilityState = "visible"; visibility.forEach(listener => listener()); });
  expect(photoContext).toHaveBeenCalledWith("The Front Quarter photograph is being checked. Wait for the result.");
  expect(photoContext.mock.calls.filter(call => call[1] === true)).toHaveLength(0);
  await view.rerender(<Form photos={{ ...empty, front_quarter: "accepted" }} />);
  expect(photoContext).toHaveBeenCalledWith("Front Quarter photo accepted. Please take the Front photo next.", true);
  expect(screen.getByText("1 of 6 photos captured · Next: Front")).toBeTruthy();
  await view.rerender(<Form photos={{ ...empty, front_quarter: "accepted" }} />);
  expect(photoContext.mock.calls.filter(call => call[1] === true)).toHaveLength(1);
  await fireEvent.press(screen.getByTestId("inspection-photo-camera"));
  expect(mockPick).toHaveBeenLastCalledWith("front", "camera", true);
  expect(mockConnect).toHaveBeenCalledTimes(1);
  expect(mockApi).not.toHaveBeenCalled();
});
it("requests a retake, not the next view, when the first photo is rejected", async () => {
  const view = await render(<Form />);
  await fireEvent.press(screen.getByTestId("inspection-open"));
  await fireEvent.press(await screen.findByTestId("inspection-start-voice"));
  await act(async () => { heard("guide", "Please take the front quarter photo."); });
  let returnPhoto!: () => void;
  mockPick.mockImplementationOnce(() => new Promise<void>(resolve => { returnPhoto = resolve; }));
  await fireEvent.press(await screen.findByTestId("inspection-photo-camera"));
  await view.rerender(<Form rejected />);
  await act(async () => { returnPhoto(); });
  expect(photoContext).toHaveBeenCalledWith("The Front Quarter photo was rejected. Please retake that same view.", true);
  expect(screen.getByText("0 of 6 photos captured · Next: Front Quarter")).toBeTruthy();
  expect(mockConnect).toHaveBeenCalledTimes(1);
});
it("announces completion after the last accepted required photograph", async () => {
  const almost = { front_quarter: "a", front: "b", driver_side: "c", passenger_side: "d", rear: "e", interior: "" };
  const view = await render(<Form photos={almost} />);
  await fireEvent.press(screen.getByTestId("inspection-open"));
  await fireEvent.press(await screen.findByTestId("inspection-start-voice"));
  await act(async () => { heard("guide", "Please take the interior photo."); });
  let returnPhoto!: () => void;
  mockPick.mockImplementationOnce(() => new Promise<void>(resolve => { returnPhoto = resolve; }));
  await fireEvent.press(await screen.findByTestId("inspection-photo-camera"));
  await view.rerender(<Form photos={{ ...almost, interior: "accepted" }} />);
  await act(async () => { returnPhoto(); });
  expect(photoContext).toHaveBeenCalledWith("Interior photo accepted. All six required photographs are present. You can finish the photo walkthrough.", true);
  expect(screen.getByText("6 of 6 photos captured · Complete")).toBeTruthy();
  expect(screen.queryByTestId("inspection-photo-camera")).toBeNull();
});
it("announces the same view again when the camera is cancelled", async () => {
  await render(<Form />);
  await fireEvent.press(screen.getByTestId("inspection-open"));
  await fireEvent.press(await screen.findByTestId("inspection-start-voice"));
  await act(async () => { heard("guide", "Please take the front quarter photo."); });
  mockPick.mockResolvedValueOnce(undefined);
  await fireEvent.press(await screen.findByTestId("inspection-photo-camera"));
  await act(async () => {});
  expect(photoContext).toHaveBeenCalledWith("Ready for the Front Quarter photo. Please take that view.", true);
  expect(photoContext.mock.calls.filter(call => call[1] === true)).toHaveLength(1);
  expect(screen.getByText("0 of 6 photos captured · Next: Front Quarter")).toBeTruthy();
  expect(mockConnect).toHaveBeenCalledTimes(1);
});
it("note-taker has no stages, missing-item reminders or automatic photo/damage requests, and applies free-form observations", async () => {
  mockMode = "notes";
  mockApi.mockResolvedValue({ marks: [
    { panel: "left_rear_door", state: "Dents", recon_zar: 1500 },
    { panel: "left_front_tyre", state: "Needs replacing" },
    { panel: "right_front_tyre", state: "Needs replacing" },
    { panel: "detail_valet", state: "Required" },
  ], unresolved: ["Which bumper has the scratch?"] });
  await start();
  expect(mockConnect.mock.calls[0][6]).toBe("notes");
  expect(screen.getByTestId("inspection-note-taker")).toBeTruthy();
  expect(screen.queryByTestId("inspection-coverage-toggle")).toBeNull();
  expect(screen.queryByTestId("inspection-spoken-summary")).toBeNull();
  expect(photoContext).not.toHaveBeenCalled();
  await act(async () => {
    heard("dealer", "Left rear door dent, fifteen hundred rand. Both front tyres need replacing. Full valet. There is a scratch on one bumper.");
    heard("guide", "Got it. Moving to Photos. Please take the front quarter photo. Would you like a damage photo of the left rear door?");
  });
  expect(screen.queryByTestId("inspection-photo-camera")).toBeNull();
  expect(screen.queryByTestId("inspection-damage-camera")).toBeNull();
  expect(screen.queryByTestId("inspection-live-transcript")).toBeNull();
  expect(mockApi).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId("inspection-stop-voice"));
  expect(mockApi).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Still to review:/)).toBeNull();
  expect(await screen.findByText("Unclear notes · optional review")).toBeTruthy();
  await fireEvent.press(await screen.findByText("Apply 4 reviewed findings"));
  expect(accepted).toEqual(expect.arrayContaining([
    expect.objectContaining({ panel: "left_rear_door", recon_zar: 1500 }),
    expect.objectContaining({ panel: "left_front_tyre", state: "Needs replacing" }),
    expect.objectContaining({ panel: "right_front_tyre", state: "Needs replacing" }),
    expect.objectContaining({ panel: "detail_valet", state: "Required" }),
  ]));
});
it("switches personality only between sessions and retains the captured conversation", async () => {
  mockApi.mockResolvedValue({ marks: [], unresolved: [] });
  await start();
  expect(mockConnect.mock.calls[0][6]).toBe("guided");
  expect(screen.queryByTestId("inspection-mode-notes")).toBeNull();
  await fireEvent.press(screen.getByTestId("inspection-stop-voice"));
  await fireEvent.press(await screen.findByTestId("inspection-mode-notes"));
  await fireEvent.press(screen.getByTestId("inspection-start-voice"));
  expect(mockConnect.mock.calls[1][6]).toBe("notes");
  expect(mockConnect.mock.calls[1][5]?.history).toEqual(expect.arrayContaining([expect.objectContaining({ role: "user", text: expect.stringContaining("bonnet") })]));
  expect(mockConnect).toHaveBeenCalledTimes(2);
});


it("keeps note-taking open through the spoken recap, confirmation and late correction, then prepares once on Finish", async () => {
  mockMode = "notes";
  mockApi.mockResolvedValue({ marks: [{ panel: "right_rear_rim", state: "Other", other: "Damaged" }], unresolved: [] });
  await start();
  await act(async () => {
    heard("dealer", "The right rear rim is damaged. I'm done.");
    heard("guide", "I've got the bonnet scratch, the valet and the damaged right rear rim. Is that everything?");
  });
  expect(stopped).not.toHaveBeenCalled();
  expect(mockApi).not.toHaveBeenCalled();
  await act(async () => {
    heard("dealer", "Actually, no valet. That's everything.");
    heard("guide", "Understood. Is that everything now?");
    heard("dealer", "Yes.");
    heard("guide", "Thanks. Tap Finish and review notes to end the session.");
  });
  expect(stopped).not.toHaveBeenCalled();
  expect(mockApi).not.toHaveBeenCalled();
  expect(screen.queryByTestId("inspection-coverage-toggle")).toBeNull();
  expect(screen.queryByTestId("inspection-spoken-summary")).toBeNull();
  expect(photoContext).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId("inspection-stop-voice"));
  expect(stopped).toHaveBeenCalledTimes(1);
  expect(mockApi).toHaveBeenCalledTimes(1);
  expect(mockApi.mock.calls[0][0]).toBe("/api/inspection/conditions");
  expect((mockApi.mock.calls[0][1] as { body: string }).body).toContain("Actually, no valet.");
  expect(await screen.findByText("Apply 1 reviewed findings")).toBeTruthy();
});
