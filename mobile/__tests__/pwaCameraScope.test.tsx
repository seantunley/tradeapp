/**
 * #617 review, kept by #619: a photo coming back from the camera or the gallery counts only for the session, form and
 * screen that asked for it. After a sign-out or dealership switch (A→B, and A→B→A), a form reset or leaving the screen,
 * a late photo is neither put on the form nor uploaded, whichever source it came from. A picker that fails shows a
 * message and changes nothing. On a phone a slot opens the camera with no question; its gallery button the gallery.
 */
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { Platform } from "react-native";

const mockCamera = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockLibrary = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockUpload = jest.fn<(b64: string) => void>();
const mockWarn = jest.fn();
const mockChoose = jest.fn();
jest.mock("expo-image-picker", () => ({
  launchCameraAsync: (...a: unknown[]) => mockCamera(...a),
  launchImageLibraryAsync: (...a: unknown[]) => mockLibrary(...a),
  MediaTypeOptions: { Images: "Images" }, CameraType: { back: "back", front: "front" },
}));
jest.mock("@/src/utils/photo", () => ({ toUploadDataUrl: async () => "data:image/jpeg;base64,LATE" }));
jest.mock("@/src/utils/photoUploads", () => ({ uploadInBackground: (b64: string) => mockUpload(b64) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { warning: (...a: unknown[]) => mockWarn(...a) } }));
jest.mock("@/src/components/feedback/dialog", () => ({ dialog: { choose: (...a: unknown[]) => mockChoose(...a) } }));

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
  for (const m of [mockCamera, mockLibrary, mockUpload, mockWarn, mockChoose]) m.mockReset();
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
