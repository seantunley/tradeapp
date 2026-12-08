/**
 * #619: on a phone, a photo slot opens the live camera straight away, with no question first; the gallery is its own
 * button. The web app asks for the camera with launchCameraAsync (capture=environment), because Android 13+'s Photo
 * Picker never offers the camera for a plain file input (#616). A computer still gets the file picker. The native app
 * asks for camera permission first and says how to fix it when refused.
 */
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { Platform } from "react-native";

const mockChoose = jest.fn();
const mockCamera = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockLibrary = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockPermission = jest.fn<() => Promise<{ granted: boolean }>>();
const mockWarn = jest.fn();
jest.mock("@/src/components/feedback/dialog", () => ({ dialog: { choose: (...a: unknown[]) => mockChoose(...a) } }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { warning: (...a: unknown[]) => mockWarn(...a) } }));
jest.mock("expo-image-picker", () => ({
  launchCameraAsync: (...a: unknown[]) => mockCamera(...a),
  launchImageLibraryAsync: (...a: unknown[]) => mockLibrary(...a),
  requestCameraPermissionsAsync: () => mockPermission(),
  MediaTypeOptions: { Images: "Images" }, CameraType: { back: "back", front: "front" },
}));
jest.mock("@/src/utils/photo", () => ({ toUploadDataUrl: async () => "data:image/jpeg;base64,AA" }));
jest.mock("@/src/utils/photoUploads", () => ({ uploadInBackground: () => {} }));

import { isTouchScreen, pickImage } from "@/src/features/submit/hooks/usePhotosAndRecon";

const picked = { canceled: false, assets: [{ uri: "x", base64: "AA" }] };
const nativeOS = Platform.OS;
function on(os: string, touch = false) {
  Object.defineProperty(Platform, "OS", { get: () => os, configurable: true });
  (window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({ matches: touch && q.includes("coarse") });
}

beforeEach(() => {
  for (const m of [mockChoose, mockCamera, mockLibrary, mockPermission, mockWarn]) m.mockReset();
  mockCamera.mockResolvedValue(picked); mockLibrary.mockResolvedValue(picked);
  mockPermission.mockResolvedValue({ granted: true });
});
afterEach(() => { Object.defineProperty(Platform, "OS", { get: () => nativeOS, configurable: true }); });

test("a phone on the web opens the camera at once, with no question", async () => {
  on("web", true);
  expect(isTouchScreen()).toBe(true);
  expect(await pickImage()).toBe("data:image/jpeg;base64,AA");
  expect(mockCamera).toHaveBeenCalledTimes(1);
  expect(mockCamera.mock.calls[0][0]).toMatchObject({ cameraType: "back" }); // the rear camera, not the selfie one
  expect(mockLibrary).not.toHaveBeenCalled();
  expect(mockChoose).not.toHaveBeenCalled();
  expect(mockPermission).not.toHaveBeenCalled(); // the browser asks for the camera itself
});

test("the gallery button opens the gallery, on the web and in the app", async () => {
  for (const os of ["web", "android", "ios"]) {
    on(os, true);
    await pickImage("gallery");
  }
  expect(mockLibrary).toHaveBeenCalledTimes(3);
  expect(mockCamera).not.toHaveBeenCalled();
  expect(mockPermission).not.toHaveBeenCalled();
});

test("a computer opens the file picker, as before", async () => {
  on("web", false);
  expect(isTouchScreen()).toBe(false);
  await pickImage();
  expect(mockLibrary).toHaveBeenCalledTimes(1);
  expect(mockLibrary.mock.calls[0][0]).toMatchObject({ allowsEditing: false });
  expect(mockCamera).not.toHaveBeenCalled();
  expect(mockChoose).not.toHaveBeenCalled();
});

test("the app asks for camera permission, then opens the camera at once", async () => {
  on("android");
  expect(isTouchScreen()).toBe(true);
  expect(await pickImage()).toBe("data:image/jpeg;base64,AA");
  expect(mockPermission).toHaveBeenCalledTimes(1);
  expect(mockCamera).toHaveBeenCalledTimes(1);
  expect(mockCamera.mock.calls[0][0]).toMatchObject({ allowsEditing: true });
});

test("the app with camera permission refused says how to fix it and opens nothing", async () => {
  on("ios");
  mockPermission.mockResolvedValue({ granted: false });
  expect(await pickImage()).toBeNull();
  expect(mockWarn).toHaveBeenCalledWith("Camera access needed", expect.stringContaining("Settings"));
  expect(mockCamera).not.toHaveBeenCalled();
  expect(mockLibrary).not.toHaveBeenCalled();
});

test("cancelling the camera adds nothing", async () => {
  on("web", true);
  mockCamera.mockResolvedValue({ canceled: true, assets: [] });
  expect(await pickImage()).toBeNull();
});
