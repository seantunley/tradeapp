/** Scan licence disc on the web (#211, #240): the live camera only in a secure context, camera access asked for once,
 * PDF417 reads going through the same single read with a JPEG frame as the photo, and the camera gone when the screen
 * loses focus. Also pins expo-camera's web stream hook stopping the camera tracks on unmount, which the screen relies on. */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, render, screen } from "@testing-library/react-native";
import { useState } from "react";
import { Platform } from "react-native";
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
jest.mock("expo-image-picker", () => ({ launchImageLibraryAsync: jest.fn(), launchCameraAsync: jest.fn(), MediaTypeOptions: { Images: "Images" } }));
jest.mock("react-native-svg", () => {
  const { View } = require("react-native");
  return { __esModule: true, default: View, Circle: View, Path: View, Rect: View, Line: View, Defs: View, Pattern: View };
});
jest.mock("@/src/redesign/fonts", () => ({ body: () => ({}), heading: () => ({}), mono: {} }));

// eslint-disable-next-line import/first
import { ScanRedesign } from "@/src/redesign/scan/ScanRedesign";

const DECODE = "/api/vehicles/license-disk/decode";
const g = globalThis as any;
const track = () => ({ stop: jest.fn(), getSettings: () => ({ facingMode: "environment" }) });
const fakeStream = () => {
  const tracks = [track()];
  return { id: "s1", tracks, getTracks: () => tracks, getVideoTracks: () => tracks, getAudioTracks: () => [] };
};
let restoreOS: () => void = () => {};

beforeEach(() => {
  const os = jest.replaceProperty(Platform, "OS", "web" as any);
  restoreOS = () => os.restore();
  g.isSecureContext = true;
  Object.defineProperty(g.navigator, "mediaDevices", { configurable: true, value: { getUserMedia: jest.fn(async () => fakeStream()) } });
  mockFetch.mockReset();
  mockRequest.mockReset();
  mockShot.mockReset();
  mockFocused = true;
  mockCamera = null;
  mockPermission = { granted: true, canAskAgain: true, status: "granted" };
});
afterEach(() => {
  restoreOS();
  delete g.isSecureContext;
  delete g.navigator.mediaDevices;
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
    expect(screen.getByTestId("scan-note")).toBeTruthy();
    expect(screen.getByTestId("scan-capture")).toBeTruthy();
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

  test("secure and allowed: the live camera reads PDF417, and repeated reads decode once with a JPEG frame", async () => {
    mockShot.mockResolvedValue({ base64: "data:image/jpeg;base64,QUJD" }); // the web camera's whole data URL
    mockFetch.mockResolvedValue({ parsed: { vin: "AHTKB3CD702614573", licenseNumber: "CA 482-913" } });
    await open();
    expect(mockCamera.barcodeScannerSettings).toEqual({ barcodeTypes: ["pdf417"] });
    expect(screen.queryByTestId("scan-note")).toBeNull();
    await act(async () => {
      mockCamera.onBarcodeScanned({ data: "%MVL1CC%0154%" });
      mockCamera.onBarcodeScanned({ data: "%MVL1CC%0154%" });
    });
    expect(mockFetch.mock.calls.filter(([p]) => p === DECODE)).toHaveLength(1);
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ raw: "%MVL1CC%0154%" });
    expect(mockShot).toHaveBeenCalledWith(expect.objectContaining({ imageType: "jpg", base64: true }));
    expect(screen.getByTestId("disc-sheet")).toBeTruthy();
  });

  test("the camera goes when the screen loses focus, and when it closes", async () => {
    const view = await open();
    expect(mockCamera).not.toBeNull();
    mockFocused = false;
    await view.rerender(<ScanRedesign />);
    expect(mockCamera).toBeNull();
    mockFocused = true;
    await view.rerender(<ScanRedesign />);
    expect(mockCamera).not.toBeNull();
    await view.unmount();
    expect(mockCamera).toBeNull();
  });
});

describe("expo-camera's web stream", () => {
  function Probe() {
    const [video] = useState<{ current: any }>({ current: null });
    useWebCameraStream(video as any, "back" as any, {} as any, {});
    return null;
  }

  test("stops the camera tracks when unmounted", async () => {
    const stream = fakeStream();
    g.navigator.mediaDevices.getUserMedia = jest.fn(async () => stream);
    const view = await render(<Probe />);
    await act(async () => {});
    expect(g.navigator.mediaDevices.getUserMedia).toHaveBeenCalled();
    expect(stream.tracks[0].stop).not.toHaveBeenCalled();
    await view.unmount();
    expect(stream.tracks[0].stop).toHaveBeenCalled();
  });
});
