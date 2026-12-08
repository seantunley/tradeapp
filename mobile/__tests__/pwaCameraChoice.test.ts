/**
 * #616: on a phone, the web app offers its own "Take photo" / "Choose from gallery" choice, because Android 13+'s
 * system Photo Picker shows only Photos and Collections for a plain file input. "Take photo" must open the camera
 * (launchCameraAsync, capture=environment); a computer still gets the file picker directly.
 */
import { beforeEach, expect, jest, test } from "@jest/globals";

const mockChoose = jest.fn<(...a: unknown[]) => Promise<number>>();
const mockCamera = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockLibrary = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock("@/src/components/feedback/dialog", () => ({ dialog: { choose: (...a: unknown[]) => mockChoose(...a) } }));
jest.mock("expo-image-picker", () => ({
  launchCameraAsync: (...a: unknown[]) => mockCamera(...a),
  launchImageLibraryAsync: (...a: unknown[]) => mockLibrary(...a),
  MediaTypeOptions: { Images: "Images" },
}));
jest.mock("@/src/utils/photo", () => ({ toUploadDataUrl: async () => "data:image/jpeg;base64,AA" }));
jest.mock("@/src/utils/photoUploads", () => ({ uploadInBackground: () => {} }));

import { pickPhotoOnWeb } from "@/src/features/submit/hooks/usePhotosAndRecon";

const picked = { canceled: false, assets: [{ uri: "x", base64: "AA" }] };
function screen(touch: boolean) {
  (window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({ matches: touch && q.includes("coarse") });
}

beforeEach(() => {
  mockChoose.mockReset(); mockCamera.mockReset(); mockLibrary.mockReset();
  mockCamera.mockResolvedValue(picked); mockLibrary.mockResolvedValue(picked);
});

test("on a phone, Take photo opens the camera", async () => {
  screen(true); mockChoose.mockResolvedValue(0);
  expect(await pickPhotoOnWeb()).toBe("data:image/jpeg;base64,AA");
  expect(mockCamera).toHaveBeenCalledTimes(1);
  expect(mockLibrary).not.toHaveBeenCalled();
});

test("on a phone, Choose from gallery opens the gallery", async () => {
  screen(true); mockChoose.mockResolvedValue(1);
  await pickPhotoOnWeb();
  expect(mockLibrary).toHaveBeenCalledTimes(1);
  expect(mockCamera).not.toHaveBeenCalled();
});

test("on a phone, Cancel or dismissing opens nothing", async () => {
  screen(true);
  for (const i of [2, -1]) {
    mockChoose.mockResolvedValue(i);
    expect(await pickPhotoOnWeb()).toBeNull();
  }
  expect(mockCamera).not.toHaveBeenCalled();
  expect(mockLibrary).not.toHaveBeenCalled();
});

test("on a computer, the file picker opens directly with no question", async () => {
  screen(false);
  await pickPhotoOnWeb();
  expect(mockChoose).not.toHaveBeenCalled();
  expect(mockLibrary).toHaveBeenCalledTimes(1);
});
