/** The scan screen without the redesign (#334): Take photo of disc opens the phone's camera only once the live barcode
 * camera is gone, Upload asks for no photos permission, both photos are brought down to 2400 px, one at a time however
 * often tapped, and a read started before a session switch or losing focus sends and keeps nothing. */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";

const mockFetch = jest.fn<(path: string, init?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: any) => mockFetch(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "dealer", dealership_id: "D1" } }) }));
const mockRouter = { replace: jest.fn(), back: jest.fn(), canGoBack: () => true };
let mockFocused = true;
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => ({}), useIsFocused: () => mockFocused }));
jest.mock("@/src/redesign/tokens", () => ({ ...(jest.requireActual("@/src/redesign/tokens") as object), REDESIGN: false }));
let mockCameraMounted = false;
jest.mock("expo-camera", () => {
  const { useEffect } = require("react");
  return {
    CameraView: () => {
      useEffect(() => {
        mockCameraMounted = true;
        return () => { mockCameraMounted = false; };
      }, []);
      return null;
    },
    useCameraPermissions: () => [{ granted: true, canAskAgain: true }, jest.fn()],
  };
});
const mockManipulate = jest.fn<(uri: string, actions: any[], save: any) => Promise<any>>();
jest.mock("expo-image-manipulator", () => ({ manipulateAsync: (uri: string, a: any[], s: any) => mockManipulate(uri, a, s), SaveFormat: { JPEG: "jpeg" } }));
const mockPicker = { launchImageLibraryAsync: jest.fn<(o?: any) => Promise<any>>(), launchCameraAsync: jest.fn<(o?: any) => Promise<any>>(),
  requestMediaLibraryPermissionsAsync: jest.fn<() => Promise<any>>(), requestCameraPermissionsAsync: jest.fn<() => Promise<any>>() };
jest.mock("expo-image-picker", () => ({
  launchImageLibraryAsync: (o?: any) => mockPicker.launchImageLibraryAsync(o), launchCameraAsync: (o?: any) => mockPicker.launchCameraAsync(o),
  requestMediaLibraryPermissionsAsync: () => mockPicker.requestMediaLibraryPermissionsAsync(),
  requestCameraPermissionsAsync: () => mockPicker.requestCameraPermissionsAsync(), MediaTypeOptions: { Images: "Images" }, CameraType: { back: "back", front: "front" } }));
jest.mock("react-native-svg", () => {
  const { View } = require("react-native");
  return { __esModule: true, default: View, Circle: View, Path: View };
});
jest.mock("@/src/redesign/fonts", () => ({ body: () => ({}), heading: () => ({}), mono: {}, tabular: {}, TYPE: {} }));

// eslint-disable-next-line import/first
import ScanEntry from "@/app/(app)/scan";
// eslint-disable-next-line import/first
import { bumpAuthGeneration } from "@/src/context/authGeneration";
// eslint-disable-next-line import/first
import { takeScan } from "@/src/features/scan/discScan";
// eslint-disable-next-line import/first
import { toast } from "@/src/components/feedback/toast";

const DECODE = "/api/vehicles/license-disk/decode";
const GOOD = { raw: "%MVL1CC%", parsed: { vin: "AHTKB3CD702614573", licenseNumber: "CA 482-913" } };
const PHOTO = { canceled: false, assets: [{ uri: "file:///IMG_0001.heic", width: 6048, height: 8064, base64: "RlVMTA==" }] }; // 48 MP
const decodes = () => mockFetch.mock.calls.filter(([p]) => p === DECODE).length;
const deferred = () => { let resolve!: (v: any) => void; const promise = new Promise<any>((r) => { resolve = r; }); return { promise, resolve }; };
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const press = (id: string) => act(async () => { void fireEvent.press(screen.getByTestId(id)); await new Promise((r) => setTimeout(r, 0)); });

beforeEach(async () => {
  mockFetch.mockReset();
  mockManipulate.mockReset();
  mockManipulate.mockResolvedValue({ base64: "U0hBUlA=" });
  for (const fn of Object.values(mockPicker)) fn.mockReset();
  mockPicker.requestCameraPermissionsAsync.mockResolvedValue({ granted: true });
  mockFocused = true;
  await AsyncStorage.clear();
});

describe("scan screen photos (#334)", () => {
  test("Take photo of disc: camera access asked, the live camera gone before the phone's opens, the photo read and kept", async () => {
    mockFetch.mockResolvedValue(GOOD);
    let liveAtOpen: boolean | null = null;
    mockPicker.launchCameraAsync.mockImplementation(async () => { liveAtOpen = mockCameraMounted; return PHOTO; });
    await render(<ScanEntry />);
    expect(mockCameraMounted).toBe(true);
    await press("take-photo-btn");
    expect(mockPicker.requestCameraPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(mockPicker.launchCameraAsync).not.toHaveBeenCalled(); // the live camera's session is given time to stop
    expect(mockCameraMounted).toBe(false);
    await wait(400);
    expect(liveAtOpen).toBe(false);
    expect(mockManipulate).toHaveBeenCalledWith("file:///IMG_0001.heic", [{ resize: { width: 1800, height: 2400 } }], expect.objectContaining({ format: "jpeg" }));
    const [, init] = mockFetch.mock.calls.find(([p]) => p === DECODE)!;
    expect(JSON.parse(init.body)).toEqual({ image_base64: "data:image/jpeg;base64,U0hBUlA=" });
    expect(typeof init.generation).toBe("number"); // refused by apiFetch under another session
    expect(mockCameraMounted).toBe(true); // the live camera is back
    expect((await takeScan("u1", "submit"))?.photo).toBe("data:image/jpeg;base64,U0hBUlA=");
  });

  test("Upload asks for no photos permission and brings a large photo down to 2400 px", async () => {
    mockFetch.mockResolvedValue(GOOD);
    mockPicker.launchImageLibraryAsync.mockResolvedValue(PHOTO);
    await render(<ScanEntry />);
    await press("upload-photo-btn");
    expect(mockPicker.requestMediaLibraryPermissionsAsync).not.toHaveBeenCalled(); // the system picker needs none
    expect(mockManipulate.mock.calls[0][1]).toEqual([{ resize: { width: 1800, height: 2400 } }]);
    expect(decodes()).toBe(1);
  });

  test("a second tap while a photo is under way does nothing", async () => {
    const asked = deferred();
    mockPicker.requestCameraPermissionsAsync.mockImplementationOnce(() => asked.promise);
    await render(<ScanEntry />);
    await act(async () => {
      void fireEvent.press(screen.getByTestId("take-photo-btn"));
      void fireEvent.press(screen.getByTestId("take-photo-btn"));
      void fireEvent.press(screen.getByTestId("upload-photo-btn"));
    });
    expect(mockPicker.requestCameraPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(mockPicker.launchImageLibraryAsync).not.toHaveBeenCalled();
    await act(async () => { asked.resolve({ granted: false }); });
  });

  test("another session while iOS asks, or while the camera is open, opens and sends nothing; so does losing focus", async () => {
    const error = jest.spyOn(toast, "error");
    mockFetch.mockResolvedValue(GOOD);
    const asked = deferred();
    mockPicker.requestCameraPermissionsAsync.mockImplementationOnce(() => asked.promise);
    await render(<ScanEntry />);
    await press("take-photo-btn");
    await act(async () => { bumpAuthGeneration(); });
    await act(async () => { asked.resolve({ granted: true }); });
    await wait(400);
    expect(mockPicker.launchCameraAsync).not.toHaveBeenCalled();

    const taken = deferred();
    mockPicker.launchCameraAsync.mockImplementationOnce(() => taken.promise);
    await press("take-photo-btn");
    await wait(400);
    expect(mockPicker.launchCameraAsync).toHaveBeenCalledTimes(1);
    await act(async () => { bumpAuthGeneration(); });
    await act(async () => { taken.resolve(PHOTO); });

    const picked = deferred();
    mockPicker.launchImageLibraryAsync.mockImplementationOnce(() => picked.promise);
    await press("upload-photo-btn");
    mockFocused = false;
    await screen.rerender(<ScanEntry />);
    await act(async () => { picked.resolve(PHOTO); });

    expect(decodes()).toBe(0);
    expect(await takeScan("u1", "submit")).toBeNull();
    expect(error).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  test("camera access refused, or a photo that can't be opened, says so", async () => {
    const warning = jest.spyOn(toast, "warning");
    const error = jest.spyOn(toast, "error");
    mockPicker.requestCameraPermissionsAsync.mockResolvedValueOnce({ granted: false });
    await render(<ScanEntry />);
    await press("take-photo-btn");
    expect(mockPicker.launchCameraAsync).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith("Camera access needed", expect.stringMatching(/camera access/));
    mockPicker.launchImageLibraryAsync.mockResolvedValueOnce({ canceled: false, assets: [{}] }); // no file, no picture
    await press("upload-photo-btn");
    expect(error).toHaveBeenCalledWith("Couldn't read the photo", undefined, expect.stringMatching(/couldn't be opened/));
    expect(decodes()).toBe(0);
    jest.restoreAllMocks();
  });
});
