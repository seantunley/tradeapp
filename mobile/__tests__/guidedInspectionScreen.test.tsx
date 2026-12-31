import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import React, { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import type { MarkedPanel } from "@/src/features/submit/options";
import type { connectInspectionVoice, VoiceConnection } from "@/src/features/submit/inspectionVoice";
import { GuidedInspection } from "@/src/redesign/submit/GuidedInspection";
import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { localInspectionCues, notesHolder, readInspectionCues } from "@/src/features/submit/guidedInspection";

let mockMode: "guided" | "notes" = "guided";
const mockApi = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockConnect = jest.fn<typeof connectInspectionVoice>();
const mockPick = jest.fn<(...args: unknown[]) => Promise<void>>();
const mockDamage = jest.fn<(...args: unknown[]) => Promise<boolean>>();
let contextSent: Parameters<typeof connectInspectionVoice>[5];
let photoContext: ReturnType<typeof jest.fn>;
jest.mock("@/src/api", () => ({ apiFetch: (...args: unknown[]) => mockApi(...args) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "inspection-test" } }) }));
jest.mock("@/src/features/ava/settings", () => ({ useAvaFeatures: () => ({ live_video: true, recon_voice: true, learning: true }) }));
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
const capture = jest.fn();
const setFilling = jest.fn<(pending: boolean) => void>();
const epoch = { current: 0 };
let kept = notesHolder(); // the form keeps this while the dealer is on another step
let accepted: MarkedPanel[] = [];
let heard: Parameters<typeof connectInspectionVoice>[2];
let status: Parameters<typeof connectInspectionVoice>[3];
let stopped: ReturnType<typeof jest.fn>;
let paused: ReturnType<typeof jest.fn<() => boolean>>;
let resumed: ReturnType<typeof jest.fn<() => Promise<boolean>>>;
let documentBefore: PropertyDescriptor | undefined;
const visibility = new Set<() => void>();
let visibilityState = "visible";
let changeMarks: React.Dispatch<React.SetStateAction<MarkedPanel[]>>;
function Form({ error = "" }: { error?: string }) {
  const [marks, setMarks] = useState<MarkedPanel[]>([{ panel: "left_front_door", state: "Dents", microns: 110, recon_zar: 600 }]);
  React.useEffect(() => { accepted = marks; changeMarks = setMarks; }, [marks]);
  return <GuidedInspection vm={{ formEpoch: epoch, inspectionNotes: kept, inspectionAudio: { capture, setFilling, recording: true, saving: false, error, retry: error ? jest.fn() : undefined }, markedPanels: marks, setMarkedPanels: setMarks,
    pickPhoto: mockPick, pickGuidedPartPhoto: mockDamage, panelPhotos: {} } as unknown as SubmitVehicleVM} />;
}
beforeEach(() => {
  setFilling.mockClear();
  kept = notesHolder(); epoch.current = 0; mockMode = "guided"; accepted = []; visibilityState = "visible"; visibility.clear();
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
async function start(video = false) {
  await render(<Form />);
  await fireEvent.press(screen.getByTestId("inspection-open"));
  if (video) await fireEvent(await screen.findByTestId("inspection-allow-video"), "valueChange", true);
  await fireEvent.press(await screen.findByTestId("inspection-start-voice"));
  await act(async () => { heard("dealer", "The bonnet is scratched and the car needs a valet."); });
}
const press = (name: string) => fireEvent.press(screen.getByTestId("inspection-" + name));

it("keeps late price-question fragments from admitting Ava's answer into the notes", async () => {
  mockApi.mockResolvedValue({ marks: [] });
  await start();
  await act(async () => {
    heard("dealer", " How much to respray");
    mockConnect.mock.calls[0][8]!.onEstimate!();
    heard("dealer", " the bonnet");
    heard("guide", "The estimate is ", { startMs: 3000 });
    heard("dealer", "?", { startMs: 2000 });
    heard("guide", "1900 rand.", { startMs: 3200 });
    heard("dealer", "Okay.", { startMs: 4000 });
    heard("guide", "Is the left front door dented?", { startMs: 5000 });
    heard("dealer", "Yes.", { startMs: 6000 });
  });
  await press("stop-voice");
  const transcript = JSON.parse((mockApi.mock.calls[0][1] as { body: string }).body).transcript;
  expect(transcript).not.toMatch(/estimate|1900/i);
  expect(transcript).toContain("Guide: Is the left front door dented?\nDealer: Yes.");
});

it.each(["video", "estimate"])("keeps %s advice out of form extraction while retaining dealer observations", async kind => {
  mockApi.mockResolvedValue({ marks: [] });
  await start(kind === "video");
  const options = mockConnect.mock.calls[0][8]!;
  expect(!!options.onCamera).toBe(kind === "video");
  await act(async () => {
    if (kind === "video") options.onCamera!({} as MediaStream);
    else options.onEstimate!();
    heard("guide", "I see a chipped windscreen. The estimate is 1900 rand.");
    heard("dealer", "The rear bumper needs replacing.");
    if (kind === "video") {
      heard("guide", "The bumper looks cracked.");
      options.onCamera!("off");
    }
    heard("guide", "Is the left front door dented?");
    heard("dealer", "Yes, it is.");
    heard("guide", "Noted: bonnet, scratches, R800.");
  });
  expect(screen.getByTestId("inspection-spoken-total").props.children).toBe("R 800");
  await press("stop-voice");
  expect(mockApi).toHaveBeenCalledTimes(1);
  const request = mockApi.mock.calls[0][1] as { body: string };
  expect(JSON.parse(request.body).transcript).toContain("needs a valet.\nDealer: The rear bumper needs replacing.\nGuide: Is the left front door dented?\nDealer: Yes, it is.");
  const body = JSON.stringify(mockApi.mock.calls[0]);
  expect(body).toContain("The rear bumper needs replacing.");
  expect(body).not.toContain("1900");
  expect(body).not.toContain("chipped windscreen");
  expect(body).not.toContain("looks cracked");
});
const findings = { marks: [
  { panel: "bonnet", state: "Scratches" },
  { panel: "detail_valet", state: "Required", note: "Full clean" },
  { panel: "body_other", state: "Other", other: "Front badge missing", recon_zar: 1000 },
  { panel: "boot", state: "Other", other: "Badge missing", recon_zar: 1000 },
], unresolved: [] };

it.each(["guided", "notes"] as const)("starts %s only after the recording notice, then fills the form on one Finish", async mode => {
  mockMode = mode;
  mockApi.mockResolvedValue(findings);
  await render(<Form />);
  await press("open");
  expect(await screen.findByText(/recorded and saved privately/)).toBeTruthy();
  expect(mockConnect).not.toHaveBeenCalled();
  await press("start-voice");
  expect(mockConnect.mock.calls[0][6]).toBe(mode);
  expect(mockConnect.mock.calls[0][7]).toBe(capture);
  expect(screen.getByText(/Recording · Ava is listening/)).toBeTruthy();
  expect(screen.queryByTestId("inspection-mode-notes")).toBeNull();
  expect(!!screen.queryByTestId("inspection-note-taker")).toBe(mode === "notes");
  expect(!!screen.queryByTestId("inspection-coverage-toggle")).toBe(mode === "guided");
  await act(async () => {
    heard("dealer", "Bonnet scratched, full valet, front badge missing and boot badge missing, R1000 each.");
    heard("guide", "Moving to Photos. Please take the front quarter photo. Would you like a damage photo of the bonnet?");
  });
  expect(screen.queryByTestId("inspection-photo-camera")).toBeNull();
  expect(screen.queryByTestId("inspection-damage-camera")).toBeNull();
  expect(screen.queryByTestId("inspection-spoken-summary")).toBeNull();
  expect(mockPick).not.toHaveBeenCalled();
  expect(mockDamage).not.toHaveBeenCalled();
  expect(photoContext).not.toHaveBeenCalled();
  expect(mockApi).not.toHaveBeenCalled();
  await press("stop-voice");
  expect(stopped).toHaveBeenCalledTimes(1);
  expect(mockApi).toHaveBeenCalledTimes(1);
  expect(mockApi.mock.calls[0][0]).toBe("/api/inspection/conditions");
  expect(accepted).toEqual(expect.arrayContaining(findings.marks.map(mark => expect.objectContaining(mark))));
  expect(screen.getByTestId("inspection-applied")).toBeTruthy();
  expect(screen.queryByText(/Needs clarification|Prepare condition entries|reviewed findings/i)).toBeNull();
  expect(screen.queryByTestId("inspection-live-transcript")).toBeNull();
});

it.each(["guided", "notes"] as const)("handles a spoken finish in %s once, including the last dealer correction", async mode => {
  mockMode = mode;
  mockApi.mockResolvedValue({ marks: [{ panel: "bonnet", state: "Dents" }] });
  await start();
  await act(async () => {
    heard("dealer", " Actually a dent. I'm done.");
    heard("guide", "Inspection fini");
  });
  expect(stopped).not.toHaveBeenCalled();
  await act(async () => {
    heard("guide", "shed.");
    status("ended");
    heard("guide", "Inspection finished.");
  });
  expect(stopped).toHaveBeenCalledTimes(1);
  expect(mockApi).toHaveBeenCalledTimes(1);
  expect((mockApi.mock.calls[0][1] as { body: string }).body).toContain("Actually a dent");
  expect(accepted).toContainEqual(expect.objectContaining({ panel: "bonnet", state: "Dents" }));
});

it.each(["guided", "notes"] as const)("only an intact guide close can finish mixed-language %s", async mode => {
  const cues = localInspectionCues({ Afrikaans: ["Inspeksie voltooi"] });
  mockMode = mode;
  mockApi.mockResolvedValue({ marks: [{ panel: "boot", state: "Other", other: "Badge missing", recon_zar: 950 }] });
  await start();
  await act(async () => {
    heard("dealer", "Inspeksie voltooi.", undefined, cues);
    heard("guide", "Inspeksie voltooi? ", undefined, cues);
    heard("guide", "Inspeksie ", undefined, cues);
    heard("dealer", "Nee, maak die boot badge nine fifty.");
    heard("guide", "voltooi.", undefined, cues);
  });
  expect(stopped).not.toHaveBeenCalled();
  await act(async () => {
    heard("dealer", "Nou is ons klaar.");
    heard("guide", "Inspeksie vol", undefined, cues);
    heard("guide", "tooi!", undefined, cues);
    heard("guide", "Inspeksie voltooi.", undefined, cues);
  });
  expect(stopped).toHaveBeenCalledTimes(1);
  expect(mockApi).toHaveBeenCalledTimes(1);
  expect((mockApi.mock.calls[0][1] as { body: string }).body).toContain("maak die boot badge nine fifty");
  expect(accepted).toContainEqual(expect.objectContaining({ panel: "boot", other: "Badge missing", recon_zar: 950 }));
});

it.each(["guided", "notes"] as const)("finishes %s when the dealer's earlier words arrive mid-cue", async mode => {
  mockMode = mode;
  mockApi.mockResolvedValue({ marks: [] });
  await start();
  await act(async () => {
    heard("dealer", " Right, I'm", { startMs: 5000, endMs: 5400 });
    heard("guide", "Inspection fini", { startMs: 6000, endMs: 6500 });
    heard("dealer", " done.", { startMs: 5400, endMs: 5700 });
    heard("guide", "shed.", { startMs: 6500, endMs: 6800 });
  });
  expect(stopped).toHaveBeenCalledTimes(1);
  expect(mockApi).toHaveBeenCalledTimes(1);
  expect((mockApi.mock.calls[0][1] as { body: string }).body).toContain("Right, I'm done.");
});

it("uses the start of the unfinished guide sentence, including after a completed sentence", async () => {
  const cues = localInspectionCues({ Afrikaans: ["Inspeksie voltooi"] });
  mockApi.mockResolvedValue({ marks: [] });
  await start();
  await act(async () => {
    heard("guide", "Reg", { startMs: 100 }, cues);
    heard("guide", ". Inspeksie ", { startMs: 2000 }, cues);
    heard("dealer", " Klaar.", { startMs: 1500 });
    heard("guide", "vol", { startMs: 2300 }, cues);
    heard("dealer", " Wag!", { startMs: 2100 });
    heard("guide", "tooi.", { startMs: 2600 }, cues);
  });
  expect(stopped).not.toHaveBeenCalled();
  await act(async () => {
    heard("guide", "Reg", { startMs: 3000 }, cues);
    heard("guide", ". Inspeksie ", { startMs: 5000 }, cues);
    heard("dealer", " Nou is ek klaar.", { startMs: 4200 });
    heard("guide", "voltooi.", { startMs: 5300 }, cues);
  });
  expect(stopped).toHaveBeenCalledTimes(1);
});

it("keeps the first bonnet entry and shows the second dictation's price as a conflict", async () => {
  mockApi.mockResolvedValue({ marks: [{ panel: "bonnet", state: "Other", other: "Check description 1", recon_zar: 800 }] });
  await start();
  await act(async () => {
    changeMarks(() => [{ panel: "bonnet", state: "Other", other: "Check description 1", microns: null }]);
  });
  await press("stop-voice");
  expect(accepted[0].recon_zar).toBeUndefined();
  expect(screen.getByText(/Your entry for Bonnet was kept/)).toBeTruthy();
  await press("transcript-toggle");
  expect(screen.getByText(/R 800.*Existing value kept/)).toBeTruthy();
});

it("distinguishes saved prices needing a description from observations that could not be added", async () => {
  mockApi.mockResolvedValue({ marks: [
    { panel: "interior_other", state: "Other", other: "Check description 1", recon_zar: 500 },
    { panel: "interior_other_2", state: "Other", other: "Check description 2", recon_zar: 700 },
  ], unresolved: Array(24).fill("Check the observation in the captured notes."), unresolved_count: 28 });
  await start();
  await press("stop-voice");
  expect(screen.getByText(/2 entries need an English description/)).toBeTruthy();
  expect(screen.getByText(/28 observations weren’t added/)).toBeTruthy();
  expect(accepted.map(m => m.recon_zar)).toEqual(expect.arrayContaining([500, 700]));
});

it("keeps local navigation separate from closing and ignores unknown or malformed phrases", () => {
  const cues = localInspectionCues({
    Afrikaans: ["Inspeksie voltooi", "Volgende", "Ons is klaar met", "Ons los",
      ["bakwerk", "binnekant", "bande en vellings", "meganiese dele", "skoonmaak"]],
    isiZulu: ["Ukuhlola kuqediwe"], Tshivenda: ["Ṱhoḓisiso yo fhela"],
    invalid: ["Do this", "skip", "done", "leave", [1, 2, 3, 4, 5]],
  });
  expect(readInspectionCues("", "Ons is klaar met bakwerk. Volgende, binnekant. Ons los binnekant.", cues).cues)
    .toEqual([{ kind: "coverage", stage: 0, outcome: "reviewed" }, { kind: "stage", stage: 1 },
      { kind: "coverage", stage: 1, outcome: "skipped" }]);
  expect(readInspectionCues("", "Do this. Ons is klaar. Is die inspeksie voltooi? Hy sê inspeksie voltooi.", cues).cues).toEqual([]);
  expect(readInspectionCues("", "Ukuhlola kuqediwe.", cues).cues).toEqual([{ kind: "finish" }]);
  expect(readInspectionCues("", "Thodisiso yo fhela.", cues).cues).toEqual([{ kind: "finish" }]);
  expect(readInspectionCues("", "Inspeksie voltooi.", localInspectionCues(undefined)).cues).toEqual([]);
});

it("keeps manual edits made during extraction and surfaces just those conflicts with the collapsed conversation", async () => {
  let resolve!: (result: unknown) => void;
  mockApi.mockReturnValue(new Promise(done => { resolve = done; }));
  await start();
  await press("stop-voice");
  expect(screen.getByText("Filling in the form…")).toBeTruthy();
  expect(setFilling.mock.calls).toEqual([[true]]);
  await act(async () => { changeMarks(existing => [...existing, { panel: "bonnet", state: "Dents", microns: 105, recon_zar: 100 }]); });
  await act(async () => { resolve({ marks: [
    { panel: "bonnet", state: "Scratches", recon_zar: 300 },
    { panel: "left_front_door", state: "Scratches", recon_zar: 900 },
    { panel: "detail_valet", state: "Required" },
  ], unresolved: ["no allowed part ID"] }); });
  expect(setFilling.mock.calls).toEqual([[true], [false]]);
  expect(accepted).toContainEqual({ panel: "bonnet", state: "Dents", microns: 105, recon_zar: 100 });
  expect(accepted).toContainEqual({ panel: "left_front_door", state: "Dents", microns: 110, recon_zar: 600 });
  expect(accepted).toContainEqual(expect.objectContaining({ panel: "detail_valet", state: "Required" }));
  expect(screen.queryByText(/allowed part ID/)).toBeNull();
  expect(screen.getByText(/Kept 2 existing entries/)).toBeTruthy();
  expect(screen.getByText(/1 observation wasn’t added/)).toBeTruthy();
  expect(screen.queryByTestId("inspection-live-transcript")).toBeNull();
  await press("transcript-toggle");
  expect(screen.getAllByText(/Existing value kept/)).toHaveLength(2);
});

it("keeps both sides of the conversation collapsed during capture and after applying", async () => {
  mockApi.mockResolvedValue(findings);
  await start();
  await act(async () => { heard("guide", "Moving to Interior."); });
  expect(screen.queryByTestId("inspection-live-transcript")).toBeNull();
  await press("transcript-toggle");
  expect(screen.getByTestId("inspection-live-transcript").props.children).toContain("The bonnet is scratched");
  expect(screen.getByTestId("inspection-live-transcript").props.children).toContain("Moving to Interior.");
  await press("stop-voice");
  expect(screen.queryByTestId("inspection-live-transcript")).toBeNull();
  await press("transcript-toggle");
  expect(screen.getByTestId("inspection-live-transcript").props.children).toContain("The bonnet is scratched");
});

it("tracks five sections and corrected provisional costs without recording a condition during speech", async () => {
  await start();
  await act(async () => { heard("guide", "Noted: bonnet, scratches, R800. Correction: bonnet, scratches, R1500."); });
  expect(screen.getByTestId("inspection-spoken-total").props.children).toBe("R 1 500");
  expect(accepted).not.toContainEqual(expect.objectContaining({ panel: "bonnet" }));
  await act(async () => { heard("guide", "Reviewed Bodywork. Moving to Interior. Skipping Interior for now. Moving to Tyres and rims."); });
  await press("coverage-toggle");
  expect(screen.getByTestId("inspection-section-4")).toBeTruthy();
  expect(screen.queryByTestId("inspection-section-5")).toBeNull();
  expect(screen.getByText("Skipped")).toBeTruthy();
  expect(screen.getByText("Checked")).toBeTruthy();
});

it("pauses and resumes one paid session and seeds the next connection after interruption", async () => {
  await start();
  await press("pause-voice");
  expect(paused).toHaveBeenCalledWith("break");
  await press("resume-paused");
  expect(resumed).toHaveBeenCalledTimes(1);
  expect(mockConnect).toHaveBeenCalledTimes(1);
  expect(mockApi).not.toHaveBeenCalled();
  await act(async () => { status("unconfirmed"); });
  await press("start-voice");
  expect(contextSent?.history).toEqual(expect.arrayContaining([expect.objectContaining({ role: "user", text: expect.stringContaining("bonnet") })]));
});

it("stops on backgrounding, retains the notes, and waits for explicit Finish", async () => {
  mockApi.mockResolvedValue(findings);
  await start();
  await act(async () => { visibilityState = "hidden"; visibility.forEach(listener => listener()); });
  expect(stopped).toHaveBeenCalledTimes(1);
  expect(mockApi).not.toHaveBeenCalled();
  await act(async () => { visibilityState = "visible"; visibility.forEach(listener => listener()); });
  await press("finish-retained");
  expect(mockApi).toHaveBeenCalledTimes(1);
  expect(accepted).toContainEqual(expect.objectContaining({ panel: "bonnet", state: "Scratches" }));
});

it("an interrupted session's notes are still there after another step, and fill the form (#1499)", async () => {
  mockApi.mockResolvedValue(findings);
  await start();
  await act(async () => { heard("guide", "[[inspection:finding panel=bonnet state=Scratches]]"); status("unconfirmed"); });
  await screen.unmount(); // Continue or Back
  expect(kept.get()?.text).toContain("The bonnet is scratched");
  await render(<Form />);
  expect(screen.getByTestId("inspection-voice-message")).toHaveTextContent(/Your notes are still here/);
  await act(async () => { await Promise.resolve(); });
  await press("finish-retained");
  expect(JSON.stringify(mockApi.mock.calls[0])).toContain("The bonnet is scratched");
  expect(accepted).toContainEqual(expect.objectContaining({ panel: "bonnet", state: "Scratches" }));
  expect(kept.get()).toBeNull(); // used: nothing left to ask about
});

it("words only the assistant said are not notes", async () => {
  await render(<Form />);
  await press("open");
  await fireEvent.press(await screen.findByTestId("inspection-start-voice"));
  await act(async () => { heard("guide", "Let us walk around the car."); status("ended"); });
  expect(kept.get()).toBeNull();
});

it("keeps the form busy while the last words arrive after tapping Finish", async () => {
  mockApi.mockResolvedValue(findings);
  await start();
  stopped.mockImplementationOnce(() => undefined);
  await press("stop-voice");
  expect(setFilling).toHaveBeenLastCalledWith(true);
  expect(mockApi).not.toHaveBeenCalled();
  await act(async () => { heard("dealer", "Boot badge missing."); status("ended"); });
  expect(JSON.stringify(mockApi.mock.calls[0])).toContain("Boot badge missing");
  expect(setFilling).toHaveBeenLastCalledWith(false);
});

it("retains notes for an explicit retry if extraction fails", async () => {
  let reject!: (err: Error) => void;
  mockApi.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; })).mockResolvedValueOnce(findings);
  await start();
  await press("stop-voice");
  expect(setFilling).toHaveBeenLastCalledWith(true);
  await act(async () => { reject(new Error("offline")); });
  await press("transcript-toggle");
  expect(screen.getByLabelText("Inspection observations").props.value).toContain("The bonnet is scratched");
  expect(setFilling.mock.calls).toEqual([[true], [false]]);
  expect(accepted).toHaveLength(1);
  await press("finish-retained");
  expect(mockApi).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId("inspection-applied")).toBeTruthy();
  await press("open");
  await press("start-voice");
  expect(contextSent).toBeUndefined();
});

it.each(["form", "session"])("drops late conditions after a %s change", async change => {
  let resolve!: (result: unknown) => void;
  mockApi.mockReturnValue(new Promise(done => { resolve = done; }));
  await start();
  await press("stop-voice");
  await act(async () => { if (change === "form") epoch.current++; else bumpAuthGeneration(); });
  if (change === "session") expect(setFilling.mock.calls).toEqual([[true], [false]]);
  await act(async () => { resolve(findings); });
  expect(setFilling.mock.calls).toEqual([[true], [false]]);
  expect(accepted).toHaveLength(1);
  expect(screen.queryByTestId("inspection-applied")).toBeNull();
});

it("explains a failed recording and prevents a new recorder overwriting it", async () => {
  await render(<Form error="Recording upload failed." />);
  await press("open");
  expect(await screen.findByText(/Check the recording below/)).toBeTruthy();
  expect(screen.getByTestId("inspection-start-voice").props.accessibilityState.disabled).toBe(true);
});
