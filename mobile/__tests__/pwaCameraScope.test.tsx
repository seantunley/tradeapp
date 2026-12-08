/**
 * #617 review: a photo coming back from the camera or gallery counts only for the session, form and screen that asked
 * for it. After a sign-out or dealership switch (A→B, and A→B→A), a form reset or leaving the screen, a late photo is
 * neither put on the form nor uploaded. A picker that fails shows a message and changes nothing.
 */
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { Platform } from "react-native";

const mockLibrary = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockUpload = jest.fn<(b64: string) => void>();
const mockWarn = jest.fn();
jest.mock("expo-image-picker", () => ({
  launchCameraAsync: (...a: unknown[]) => mockLibrary(...a),
  launchImageLibraryAsync: (...a: unknown[]) => mockLibrary(...a),
  MediaTypeOptions: { Images: "Images" },
}));
jest.mock("@/src/utils/photo", () => ({ toUploadDataUrl: async () => "data:image/jpeg;base64,LATE" }));
jest.mock("@/src/utils/photoUploads", () => ({ uploadInBackground: (b64: string) => mockUpload(b64) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { warning: (...a: unknown[]) => mockWarn(...a) } }));
jest.mock("@/src/components/feedback/dialog", () => ({ dialog: { choose: async () => 1 } }));

import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { usePhotosAndRecon } from "@/src/features/submit/hooks/usePhotosAndRecon";

const picked = { canceled: false, assets: [{ uri: "x", base64: "AA" }] };
let release: (v: unknown) => void;

async function setup() {
  const setPhotos = jest.fn();
  const setReconItems = jest.fn();
  const formEpoch = { current: 0 };
  const prev = { photos: {}, reconItems: [{ category: null, amount: "", photos: [] }], setPhotos, setReconItems,
    formEpoch, bumpForm: () => { formEpoch.current += 1; } } as never;
  const view = await renderHook(() => usePhotosAndRecon(prev));
  // The picker's web path, switched on after rendering (the renderer itself must keep its own platform).
  Object.defineProperty(Platform, "OS", { get: () => "web", configurable: true });
  return { result: view.result, unmount: view.unmount, setPhotos, setReconItems, formEpoch };
}

const nativeOS = Platform.OS;
afterEach(() => { Object.defineProperty(Platform, "OS", { get: () => nativeOS, configurable: true }); });

beforeEach(() => {
  (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false });
  mockLibrary.mockReset(); mockUpload.mockReset(); mockWarn.mockReset();
  const answer = new Promise((r) => { release = r; });  // the picker stays open until released
  mockLibrary.mockImplementation(() => answer);
});

type Setup = Awaited<ReturnType<typeof setup>>;
async function pickWhile(during: (h: Setup) => void | Promise<void>, recon = false) {
  const h = await setup();
  const done = recon ? h.result.current.addReconPhoto(0) : h.result.current.pickPhoto("front");
  await during(h);
  await act(async () => { release(picked); await done; });
  return h;
}

test("a photo picked in the same session and form is kept and uploaded", async () => {
  const h = await pickWhile(() => {});
  expect(h.setPhotos).toHaveBeenCalledTimes(1);
  expect(mockUpload).toHaveBeenCalledWith("data:image/jpeg;base64,LATE");
});

test("A→B: a session change while the picker is open drops the photo, with no upload", async () => {
  const h = await pickWhile(() => bumpAuthGeneration());
  expect(h.setPhotos).not.toHaveBeenCalled();
  expect(mockUpload).not.toHaveBeenCalled();
});

test("A→B→A: switching away and back still drops the late photo", async () => {
  const h = await pickWhile(() => { bumpAuthGeneration(); bumpAuthGeneration(); });
  expect(h.setPhotos).not.toHaveBeenCalled();
  expect(mockUpload).not.toHaveBeenCalled();
});

test("a form reset while the picker is open drops the photo (car photos and recon photos)", async () => {
  const a = await pickWhile((h) => { h.formEpoch.current += 1; });
  expect(a.setPhotos).not.toHaveBeenCalled();
  const b = await pickWhile((h) => { h.formEpoch.current += 1; }, true);
  expect(b.setReconItems).not.toHaveBeenCalled();
  expect(mockUpload).not.toHaveBeenCalled();
});

test("leaving the screen while the picker is open drops the photo", async () => {
  const h = await pickWhile(async (x) => { await x.unmount(); });
  expect(h.setPhotos).not.toHaveBeenCalled();
  expect(mockUpload).not.toHaveBeenCalled();
});

test("a picker that fails shows a message and changes nothing", async () => {
  mockLibrary.mockImplementation(async () => { throw new Error("no file input"); });
  const h = await setup();
  await h.result.current.pickPhoto("front");
  expect(mockWarn).toHaveBeenCalledTimes(1);
  expect(h.setPhotos).not.toHaveBeenCalled();
  expect(mockUpload).not.toHaveBeenCalled();
});
