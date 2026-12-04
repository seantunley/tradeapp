/** Scan licence disc on the web (#211, #240): the live camera only in a secure context, camera access asked for once,
 * Capture only once the camera is ready, the photo fallback when the camera fails to start (missing, in use) or access
 * is refused, the camera held back until the barcode reader has loaded (and the photo fallback if it can't), PDF417 reads going through the same single read with a JPEG frame as the photo, and losing focus removing
 * the camera and dropping a read in flight. Also pins the expo-camera web stream behaviour the screen relies on (tracks
 * stopped on unmount; a failed start reported, then "ready" anyway) and the self-hosted ZXing wasm. */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useState } from "react";
import { Platform } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { useWebCameraStream } from "expo-camera/build/web/useWebCameraStream";

const mockFetch = jest.fn<(path: string, init?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: any) => mockFetch(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "dealer" } }) }));
let mockFocused = true;
jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({}),
  useIsFocused: () => mockFocused,
}));
let mockPermission: any = null;
const mockRequest = jest.fn();
let mockCamera: any = null;
const mockShot = jest.fn<(o: any) => Promise<any>>();
jest.mock("expo-camera", () => {
  const { useEffect } = require("react");
  return {
    CameraView: (props: any) => {
      mockCamera = props;
      useEffect(() => {
        props.ref?.({ takePictureAsync: mockShot });
        return () => { mockCamera = null; };
      }, []); // eslint-disable-line react-hooks/exhaustive-deps
      return null;
    },
    useCameraPermissions: () => [mockPermission, mockRequest],
  };
});
jest.mock("expo-image-picker", () => ({ launchImageLibraryAsync: jest.fn(), launchCameraAsync: jest.fn(async () => ({ canceled: true })), MediaTypeOptions: { Images: "Images" } }));
jest.mock("react-native-svg", () => {
  const { View } = require("react-native");
  return { __esModule: true, default: View, Circle: View, Path: View, Rect: View, Line: View, Defs: View, Pattern: View };
});
jest.mock("@/src/redesign/fonts", () => ({ body: () => ({}), heading: () => ({}), mono: {} }));
const mockReader = jest.fn<() => Promise<void>>();
jest.mock("@/src/redesign/scan/zxingWasm", () => ({ prepareBarcodeReader: () => mockReader() }));

// eslint-disable-next-line import/first
import { ScanRedesign } from "@/src/redesign/scan/ScanRedesign";
// eslint-disable-next-line import/first
import { zxingOverrides } from "@/src/redesign/scan/zxingWasm.web";

const DECODE = "/api/vehicles/license-disk/decode";
const GOOD = { parsed: { vin: "AHTKB3CD702614573", licenseNumber: "CA 482-913" } };
const g = globalThis as any;
const track = () => ({ stop: jest.fn(), getSettings: () => ({ facingMode: "environment" }) });
const fakeStream = () => {
  const tracks = [track()];
  return { id: "s1", tracks, getTracks: () => tracks, getVideoTracks: () => tracks, getAudioTracks: () => [] };
};
const deferred = () => { let resolve!: (v: any) => void; const promise = new Promise<any>((r) => { resolve = r; }); return { promise, resolve }; };
const captureLabel = () => screen.getByTestId("scan-capture");
let restoreOS: () => void = () => {};

beforeEach(() => {
  const os = jest.replaceProperty(Platform, "OS", "web" as any);
  restoreOS = () => os.restore();
  g.isSecureContext = true;
  Object.defineProperty(g.navigator, "mediaDevices", { configurable: true, value: { getUserMedia: jest.fn(async () => fakeStream()) } });
  mockFetch.mockReset();
  mockRequest.mockReset();
  mockShot.mockReset();
  mockReader.mockReset();
  mockReader.mockResolvedValue(undefined);
  (ImagePicker.launchCameraAsync as any).mockClear();
  mockFocused = true;
  mockCamera = null;
  mockPermission = { granted: true, canAskAgain: true, status: "granted" };
});
afterEach(() => {
  restoreOS();
  delete g.isSecureContext;
  delete g.navigator.mediaDevices;
  delete g.OverconstrainedError;
  jest.restoreAllMocks();
});

async function open() {
  const view = await render(<ScanRedesign />);
  await act(async () => {});
  jest.spyOn(Date, "now").mockReturnValue(Date.now() + 5000); // past the settle window
  return view;
}

describe("scan screen on the web", () => {
  test("not a secure context (plain http): no live camera, no camera request, Capture explained", async () => {
    g.isSecureContext = false;
    mockPermission = { granted: false, canAskAgain: true, status: "undetermined" };
    await open();
    expect(mockCamera).toBeNull();
    expect(mockRequest).not.toHaveBeenCalled();
    expect(mockReader).not.toHaveBeenCalled(); // nothing to read with: the reader isn't loaded
    expect(screen.getByTestId("scan-note")).toBeTruthy();
  });

  test("the camera mounts only once the barcode reader is ready; until then Capture takes a photo", async () => {
    let loaded!: () => void;
    mockReader.mockReturnValue(new Promise<void>((r) => { loaded = r; }));
    await open();
    expect(mockCamera).toBeNull();
    expect(screen.queryByTestId("scan-note")).toBeNull();
    await act(async () => { await fireEvent.press(captureLabel()); });
    expect(ImagePicker.launchCameraAsync).toHaveBeenCalledTimes(1);
    await act(async () => { loaded(); });
    expect(mockCamera).not.toBeNull();
  });

  test("the barcode reader fails to load (wasm missing or blocked): no camera, the reason shown, Capture takes a photo", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockReader.mockRejectedValue(new Error("CompileError: wasm"));
    await open();
    expect(mockCamera).toBeNull();
    expect(screen.getByTestId("scan-note").props.children).toMatch(/barcode reader couldn't load/);
    expect(warn).toHaveBeenCalledTimes(1);
    await act(async () => { await fireEvent.press(captureLabel()); });
    expect(ImagePicker.launchCameraAsync).toHaveBeenCalledTimes(1);
  });

  test("secure: camera access asked for once, even when the browser keeps saying it can ask again", async () => {
    mockPermission = { granted: false, canAskAgain: true, status: "undetermined" };
    const view = await open();
    expect(mockRequest).toHaveBeenCalledTimes(1);
    mockPermission = { granted: false, canAskAgain: true, status: "denied" }; // refused
    await view.rerender(<ScanRedesign />);
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockCamera).toBeNull();
    expect(screen.getByTestId("scan-note")).toBeTruthy();
  });

  test("Capture waits for the camera to be ready, then takes the still from it", async () => {
    mockShot.mockResolvedValue({ base64: "data:image/jpeg;base64,QUJD" });
    mockFetch.mockResolvedValue({ ...GOOD, raw: "%MVL1CC%" });
    await open();
    expect(screen.getByText("Starting camera…")).toBeTruthy();
    await fireEvent.press(captureLabel());
    expect(mockShot).not.toHaveBeenCalled();
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
    await act(async () => { mockCamera.onCameraReady(); });
    await act(async () => { await fireEvent.press(captureLabel()); });
    expect(mockShot).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ image_base64: "data:image/jpeg;base64,QUJD" });
  });

  test("the camera fails to start (missing or in use): no camera, the reason shown, Capture takes a photo", async () => {
    await open();
    await act(async () => {
      mockCamera.onMountError({ nativeEvent: { name: "NotReadableError" } });
      mockCamera?.onCameraReady?.(); // expo-camera's web stream reports ready after a failure too
    });
    expect(mockCamera).toBeNull();
    expect(screen.getByTestId("scan-note").props.children).toMatch(/couldn't start/);
    await act(async () => { await fireEvent.press(captureLabel()); });
    expect(ImagePicker.launchCameraAsync).toHaveBeenCalledTimes(1);
    expect(mockShot).not.toHaveBeenCalled();
  });

  test("the live camera reads PDF417, and repeated reads decode once with a JPEG frame", async () => {
    mockShot.mockResolvedValue({ base64: "data:image/jpeg;base64,QUJD" }); // the web camera's whole data URL
    mockFetch.mockResolvedValue(GOOD);
    await open();
    expect(mockCamera.barcodeScannerSettings).toEqual({ barcodeTypes: ["pdf417"] });
    await act(async () => {
      mockCamera.onBarcodeScanned({ data: "%MVL1CC%0154%" });
      mockCamera.onBarcodeScanned({ data: "%MVL1CC%0154%" });
    });
    expect(mockFetch.mock.calls.filter(([p]) => p === DECODE)).toHaveLength(1);
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ raw: "%MVL1CC%0154%" });
    expect(mockShot).toHaveBeenCalledWith(expect.objectContaining({ imageType: "jpg", base64: true }));
    expect(screen.getByTestId("disc-sheet")).toBeTruthy();
  });

  test("losing focus removes the camera and drops a decode still in flight; scanning starts afresh on return", async () => {
    const decode = deferred();
    mockShot.mockResolvedValue({ base64: "data:image/jpeg;base64,QUJD" });
    mockFetch.mockImplementation(() => decode.promise);
    const view = await open();
    await act(async () => { mockCamera.onBarcodeScanned({ data: "%MVL1CC%" }); });
    expect(screen.getByText("Reading…")).toBeTruthy();
    mockFocused = false;
    await view.rerender(<ScanRedesign />);
    expect(mockCamera).toBeNull();
    await act(async () => { decode.resolve(GOOD); });
    mockFocused = true;
    await view.rerender(<ScanRedesign />);
    expect(mockCamera).not.toBeNull();
    expect(screen.queryByTestId("disc-sheet")).toBeNull(); // the late result is never shown
    expect(screen.getByText("Starting camera…")).toBeTruthy(); // not stuck on "Reading…"
    await view.unmount();
    expect(mockCamera).toBeNull();
  });
});

describe("expo-camera's web stream", () => {
  function Probe({ onReady, onFail }: { onReady?: () => void; onFail?: () => void }) {
    const [video] = useState<{ current: any }>({ current: null });
    useWebCameraStream(video as any, "back" as any, {} as any, { onCameraReady: onReady, onMountError: onFail });
    return null;
  }

  test("stops the camera tracks when unmounted", async () => {
    const stream = fakeStream();
    g.navigator.mediaDevices.getUserMedia = jest.fn(async () => stream);
    const view = await render(<Probe />);
    await act(async () => {});
    expect(stream.tracks[0].stop).not.toHaveBeenCalled();
    await view.unmount();
    expect(stream.tracks[0].stop).toHaveBeenCalled();
  });

  test("no camera: reports the mount error, then 'ready' anyway (why the screen keeps a failure)", async () => {
    g.OverconstrainedError = class extends Error {}; // what expo-camera checks for before giving up
    g.navigator.mediaDevices.getUserMedia = jest.fn(async () => { throw Object.assign(new Error("Requested device not found"), { name: "NotFoundError" }); });
    const calls: string[] = [];
    await render(<Probe onFail={() => calls.push("fail")} onReady={() => calls.push("ready")} />);
    await act(async () => {});
    expect(calls).toEqual(["fail", "ready"]);
  });
});

describe("self-hosted ZXing wasm", () => {
  // prepareBarcodeReader's lazy import() can't run under Jest (no VM modules): the mapping it hands the library is checked.
  test("the polyfill's wasm is loaded from this site, anything else as the library would", () => {
    expect(zxingOverrides.locateFile("zxing_reader.wasm", "https://cdn/")).toBe("/zxing_reader.wasm");
    expect(zxingOverrides.locateFile("other.js", "https://cdn/")).toBe("https://cdn/other.js");
  });
});
