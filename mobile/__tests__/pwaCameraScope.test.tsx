/**
 * #617 review, kept by #619: a photo coming back from the camera or the gallery counts only for the session, form and
 * screen that asked for it. After a sign-out or dealership switch (A→B, and A→B→A), a form reset or leaving the screen,
 * a late photo is neither put on the form nor uploaded, whichever source it came from. A picker that fails shows a
 * message and changes nothing. On a phone a slot opens the camera with no question; its gallery button the gallery.
 */
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { Platform } from "react-native";
import { useState } from "react";
import type { MarkedPanel } from "@/src/features/submit/options";

const mockConfig = jest.fn<() => Promise<{ features: { guided_inspection: boolean } }>>();
jest.mock("@/src/utils/appConfig", () => ({ readAppConfig: () => mockConfig() }));

const mockCamera = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockLibrary = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockUpload = jest.fn<(b64: string) => void>();
const mockWarn = jest.fn();
const mockChoose = jest.fn();
const mockAlert = jest.fn<(...a: unknown[]) => Promise<void>>();
const mockCheck = jest.fn<(uri: string) => Promise<import("@/src/features/submit/photoQuality").PhotoProblem | null>>();
jest.mock("expo-image-picker", () => ({
  requestCameraPermissionsAsync: async () => ({ granted: true }),
  launchCameraAsync: (...a: unknown[]) => mockCamera(...a),
  launchImageLibraryAsync: (...a: unknown[]) => mockLibrary(...a),
  MediaTypeOptions: { Images: "Images" }, CameraType: { back: "back", front: "front" },
}));
jest.mock("@/src/utils/photo", () => ({ toUploadDataUrl: async () => "data:image/jpeg;base64,LATE" }));
jest.mock("@/src/utils/photoUploads", () => ({ uploadInBackground: (b64: string) => mockUpload(b64) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { warning: (...a: unknown[]) => mockWarn(...a) } }));
jest.mock("@/src/components/feedback/dialog", () => ({
  dialog: { choose: (...a: unknown[]) => mockChoose(...a) },
  useDialog: () => ({ alert: (...a: unknown[]) => mockAlert(...a) }),
}));
// This suite checks capture lifetime rather than browser canvas decoding (covered in photoQuality.test).
// The mocked picker returns a synthetic data URL, not a decodable image.
jest.mock("@/src/features/submit/photoQuality", () => ({
  ...jest.requireActual<typeof import("@/src/features/submit/photoQuality")>("@/src/features/submit/photoQuality"),
  checkVehiclePhoto: (uri: string) => mockCheck(uri),
}));

import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { type PhotoSource, usePhotosAndRecon } from "@/src/features/submit/hooks/usePhotosAndRecon";

const picked = { canceled: false, assets: [{ uri: "x", base64: "AA" }] };
let release: (v: unknown) => void;

async function setup() {
  const setPhotos = jest.fn();
  const setReconItems = jest.fn();
  const formEpoch = { current: 0 };
  const prev = { photos: {}, reconItems: [{ category: null, amount: "", photos: [] }], setPhotos, setReconItems,
    formEpoch, bumpForm: () => { formEpoch.current += 1; } } as never;
  const view = await renderHook(() => usePhotosAndRecon(prev));
  // The web app on a phone, switched on after rendering (the renderer itself must keep its own platform).
  Object.defineProperty(Platform, "OS", { get: () => "web", configurable: true });
  return { result: view.result, unmount: view.unmount, setPhotos, setReconItems, formEpoch };
}

const nativeOS = Platform.OS;
afterEach(() => { Object.defineProperty(Platform, "OS", { get: () => nativeOS, configurable: true }); });

beforeEach(() => {
  (window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({ matches: q.includes("coarse") });
  for (const m of [mockCamera, mockLibrary, mockUpload, mockWarn, mockChoose, mockAlert, mockCheck]) m.mockReset();
  mockCheck.mockResolvedValue(null);
  mockAlert.mockResolvedValue(undefined);
  const answer = new Promise((r) => { release = r; });  // the picker stays open until released
  mockCamera.mockImplementation(() => answer);
  mockLibrary.mockImplementation(() => answer);
});

type Setup = Awaited<ReturnType<typeof setup>>;
// A tap on the slot (the camera on a phone), and its gallery button.
const SOURCES: [string, PhotoSource | undefined][] = [["camera", undefined], ["gallery", "gallery"]];
async function pickWhile(during: (h: Setup) => void | Promise<void>, source?: PhotoSource, recon = false) {
  const h = await setup();
  const done = recon ? h.result.current.addReconPhoto(0, source) : h.result.current.pickPhoto("front", source);
  await during(h);
  await act(async () => { release(picked); await done; });
  return h;
}

test("a phone tap opens the camera with no question; the photo is kept and uploaded", async () => {
  const h = await pickWhile(() => {});
  expect(mockCamera).toHaveBeenCalledTimes(1);
  expect(mockLibrary).not.toHaveBeenCalled();
  expect(mockChoose).not.toHaveBeenCalled();
  expect(h.setPhotos).toHaveBeenCalledTimes(1);
  expect(mockUpload).toHaveBeenCalledWith("data:image/jpeg;base64,LATE");
});

test("the gallery button opens the gallery, for car photos and recon photos", async () => {
  const a = await pickWhile(() => {}, "gallery");
  expect(a.setPhotos).toHaveBeenCalledTimes(1);
  const b = await pickWhile(() => {}, "gallery", true);
  expect(b.setReconItems).toHaveBeenCalledTimes(1);
  expect(mockLibrary).toHaveBeenCalledTimes(2);
  expect(mockCamera).not.toHaveBeenCalled();
});

test("a recon line's camera button opens the camera on a phone", async () => {
  const h = await pickWhile(() => {}, undefined, true);
  expect(mockCamera).toHaveBeenCalledTimes(1);
  expect(h.setReconItems).toHaveBeenCalledTimes(1);
  expect(mockUpload).toHaveBeenCalledWith("data:image/jpeg;base64,LATE"); // up at once, as a car photo (#1029)
});

test("a computer opens the file picker", async () => {
  (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false });
  await pickWhile(() => {});
  expect(mockLibrary).toHaveBeenCalledTimes(1);
  expect(mockCamera).not.toHaveBeenCalled();
  expect(mockCheck).not.toHaveBeenCalled();
  expect(mockUpload).toHaveBeenCalledTimes(1);
});

test("a guided gallery upload skips local and external checks even on a phone", async () => {
  const h = await setup();
  mockCheck.mockResolvedValue("dark");
  mockLibrary.mockResolvedValue(picked);
  await act(async () => { await h.result.current.pickPhoto("front", "gallery", true); });
  expect(mockCheck).not.toHaveBeenCalled();
  expect(mockAlert).not.toHaveBeenCalled();
  expect(h.result.current.photoCheckFor("front")).toBeUndefined();
  expect(mockUpload).toHaveBeenCalledTimes(1);
  expect(h.setPhotos).toHaveBeenCalledTimes(1);
});

test.each(["ios", "android"])("%s requires landscape only for new vehicle camera shots", async os => {
  const h = await setup();
  Object.defineProperty(Platform, "OS", { get: () => os, configurable: true });
  const portrait = { canceled: false, assets: [{ width: 500, height: 960, uri: "p", base64: "AA" }] };
  mockCamera.mockResolvedValueOnce(portrait);
  mockLibrary.mockResolvedValueOnce(portrait);
  await act(async () => { await h.result.current.pickPhoto("front", "camera", true); });
  expect(mockAlert).toHaveBeenCalledWith("Landscape photo required", expect.any(String));
  expect(mockUpload).not.toHaveBeenCalled();
  await act(async () => { await h.result.current.pickPhoto("front", "gallery", true); });
  expect(mockUpload).toHaveBeenCalledTimes(1);
  expect(mockAlert).toHaveBeenCalledTimes(1);
  mockCamera.mockResolvedValueOnce({ canceled: false, assets: [{ width: 960, height: 500, uri: "l", base64: "AA" }] });
  await act(async () => { await h.result.current.pickPhoto("front", "camera", true); });
  expect(mockUpload).toHaveBeenCalledTimes(2);
});

test.each(SOURCES)("A→B: a session change while the %s picker is open drops the photo, with no upload", async (_name, source) => {
  const h = await pickWhile(() => bumpAuthGeneration(), source);
  expect(h.setPhotos).not.toHaveBeenCalled();
  expect(mockUpload).not.toHaveBeenCalled();
});

test.each(SOURCES)("A→B→A: switching away and back still drops the late photo (%s)", async (_name, source) => {
  const h = await pickWhile(() => { bumpAuthGeneration(); bumpAuthGeneration(); }, source);
  expect(h.setPhotos).not.toHaveBeenCalled();
  expect(mockUpload).not.toHaveBeenCalled();
});

test.each(SOURCES)("a form reset while the %s picker is open drops the photo (car photos and recon photos)", async (_name, source) => {
  const a = await pickWhile((h) => { h.formEpoch.current += 1; }, source);
  expect(a.setPhotos).not.toHaveBeenCalled();
  const b = await pickWhile((h) => { h.formEpoch.current += 1; }, source, true);
  expect(b.setReconItems).not.toHaveBeenCalled();
  expect(mockUpload).not.toHaveBeenCalled();
});

test.each(SOURCES)("leaving the screen while the %s picker is open drops the photo", async (_name, source) => {
  const h = await pickWhile(async (x) => { await x.unmount(); }, source);
  expect(h.setPhotos).not.toHaveBeenCalled();
  expect(mockUpload).not.toHaveBeenCalled();
});

test("a picker that fails shows a message and changes nothing", async () => {
  mockCamera.mockImplementation(async () => { throw new Error("no file input"); });
  const h = await setup();
  await h.result.current.pickPhoto("front");
  expect(mockWarn).toHaveBeenCalledTimes(1);
  expect(h.setPhotos).not.toHaveBeenCalled();
  expect(mockUpload).not.toHaveBeenCalled();
});


test.each(["previous", ""])("a pending camera shot blocks Continue and Submit with previous slot '%s'", async front => {
  let finish!: () => void;
  mockConfig.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ features: { guided_inspection: false } });
  }));
  const formEpoch = { current: 0 };
  const h = await renderHook(() => {
    const [photos, setPhotos] = useState({ front_quarter: "fq", front, driver_side: "driver",
      passenger_side: "passenger", rear: "rear", interior: "interior" });
    const hook = usePhotosAndRecon({ formEpoch, photos, setPhotos, vin: "TBC", yearRegistered: 2021,
      yearOfProduction: 2021, make: "Volkswagen", model: "Polo", derivative: "TSI", colour: "White",
      fuelType: "Petrol", transmission: "Manual", mileage: "40000", bodyType: "Hatchback", serviceHistory: "Full",
      mechanicalRating: 4, cosmeticRating: 4, interiorRating: 4, historyRating: 4, markedPanels: [], reconItems: [] } as never);
    return { ...hook, photos };
  });
  Object.defineProperty(Platform, "OS", { get: () => "web", configurable: true });
  await act(async () => { release(picked); await h.result.current.pickPhoto("front", "camera", true); });
  expect(h.result.current.photos.front).toBe(front);
  expect(mockUpload).not.toHaveBeenCalled();
  const pending = "Please wait for the vehicle photo checks to finish.";
  expect(h.result.current.validateStep(2)).toBe(pending);
  expect(h.result.current.validate()).toBe(pending);
  await act(async () => { finish(); });
  expect(h.result.current.photos.front).toBe("data:image/jpeg;base64,LATE");
  expect(h.result.current.validateStep(2)).toBeNull();
  expect(h.result.current.validate()).toBeNull();
});

test("a rejected standard photo shows retake guidance without staging an upload", async () => {
  mockCheck.mockResolvedValue("orientation");
  const h = await pickWhile(() => {});
  expect(mockCheck).toHaveBeenCalledWith("data:image/jpeg;base64,LATE");
  expect(mockAlert).toHaveBeenCalledWith("Landscape photo required", expect.stringContaining("Turn your phone sideways"));
  expect(h.setPhotos).not.toHaveBeenCalled();
  expect(mockUpload).not.toHaveBeenCalled();
});

test("recon evidence bypasses the standard quality gate", async () => {
  mockCheck.mockResolvedValue("orientation");
  const h = await pickWhile(() => {}, undefined, true);
  expect(mockCheck).not.toHaveBeenCalled();
  expect(mockAlert).not.toHaveBeenCalled();
  expect(h.setReconItems).toHaveBeenCalledTimes(1);
  expect(mockUpload).toHaveBeenCalledTimes(1);
});

test("a dealership change while the quality check is pending discards the result", async () => {
  let finish!: (problem: null) => void;
  let began!: () => void;
  const started = new Promise<void>(r => { began = r; });
  mockCheck.mockImplementation(() => {
    began();
    return new Promise<null>(r => { finish = r; });
  });
  const h = await setup();
  const done = h.result.current.pickPhoto("front");
  await act(async () => { release(picked); await started; bumpAuthGeneration(); finish(null); await done; });
  expect(h.setPhotos).not.toHaveBeenCalled();
  expect(mockUpload).not.toHaveBeenCalled();
});

/** Exercise actual evidence staging, not just the guide's modal callback. */
async function evidenceForm(initialMarks: MarkedPanel[] = [], initialPhotos: Record<string,string> = {}) {
  const epoch = { current: 0 };
  const view = await renderHook(() => {
    const [markedPanels, setMarkedPanels] = useState(initialMarks);
    const [panelPhotos, setPanelPhotos] = useState(initialPhotos);
    const hook = usePhotosAndRecon({ photos: {}, reconItems: [], markedPanels, setMarkedPanels,
      panelPhotos, setPanelPhotos, formEpoch: epoch } as never);
    return { ...hook, markedPanels, panelPhotos };
  });
  Object.defineProperty(Platform, "OS", { get: () => "web", configurable: true });
  return { ...view, epoch };
}
const damage: MarkedPanel = { panel: "bonnet", state: "Scratches", microns: null, recon_zar: 1500 };
test("guided damage evidence adds only the confirmed condition and uses the next unoccupied part slot", async () => {
  const view = await evidenceForm([], { bonnet: "existing" });
  const done = view.result.current.pickGuidedPartPhoto("bonnet", damage, "camera");
  await act(async () => { release(picked); expect(await done).toBe(true); });
  expect(view.result.current.markedPanels).toEqual([expect.objectContaining({ panel: "bonnet", state: "Scratches" })]);
  expect(view.result.current.markedPanels[0].recon_zar).toBeUndefined();
  expect(view.result.current.panelPhotos).toEqual({ bonnet: "existing", bonnet__2: "data:image/jpeg;base64,LATE" });
  expect(mockUpload).toHaveBeenCalledTimes(1);
  expect(mockCheck).not.toHaveBeenCalled();
});
test("guided evidence cancellation and stale form result do not mark, attach or upload", async () => {
  const view = await evidenceForm();
  let done = view.result.current.pickGuidedPartPhoto("bonnet", damage, "gallery");
  await act(async () => { release({ canceled: true }); expect(await done).toBe(false); });
  expect(view.result.current.markedPanels).toEqual([]);
  expect(view.result.current.panelPhotos).toEqual({});
  let finish!: (value: unknown) => void;
  mockLibrary.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  done = view.result.current.pickGuidedPartPhoto("bonnet", damage, "gallery");
  view.epoch.current += 1;
  await act(async () => { finish(picked); expect(await done).toBe(false); });
  expect(view.result.current.markedPanels).toEqual([]);
  expect(view.result.current.panelPhotos).toEqual({});
  expect(mockUpload).not.toHaveBeenCalled();
});
test("guided evidence refuses a mismatched part and full evidence slots without opening a picker", async () => {
  const view = await evidenceForm([damage], { bonnet: "a", bonnet__2: "b", bonnet__3: "c" });
  expect(await view.result.current.pickGuidedPartPhoto("bonnet", null, "camera")).toBe(false);
  expect(await view.result.current.pickGuidedPartPhoto("left_front_door", damage, "camera")).toBe(false);
  expect(mockCamera).not.toHaveBeenCalled();
  expect(mockUpload).not.toHaveBeenCalled();
});
