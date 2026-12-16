/** Scan licence disc on the web (#211, #240): the live camera only in a secure context, camera access asked for once,
 * Capture always a real photo from the phone's camera, the photo fallback when the camera fails to start (missing, in
 * use) or access is refused, the camera held back until the barcode reader has loaded (and the photo fallback if it
 * can't), PDF417 reads going through the same single read with a JPEG frame as the photo (and a buzz), the light where
 * the camera has one, and losing focus removing the camera and dropping a read in flight. Also the web disc camera
 * itself (a high-resolution back camera, ready and torch reported, the camera let go; the crop it reads) and the
 * self-hosted ZXing wasm. */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Platform } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { requestDiscPhoto } from "@/src/redesign/scan/galleryRequest";

const mockFetch = jest.fn<(path: string, init?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: any) => mockFetch(path, init) }));
let mockUser = { id: "u1", role: "dealer" };
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
let mockFocused = true;
let mockParams: { gallery?: string } = {};
jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => mockParams,
  useIsFocused: () => mockFocused,
}));
let mockPermission: any = null;
const mockRequest = jest.fn();
let mockCamera: any = null;
const mockShot = jest.fn<(o: any) => Promise<any>>();
jest.mock("expo-camera", () => ({ CameraView: () => null, useCameraPermissions: () => [mockPermission, mockRequest] }));
jest.mock("@/src/redesign/scan/WebDiscCamera", () => {
  const { useEffect } = require("react");
  return {
    WebDiscCamera: (props: any) => {
      mockCamera = props;
      useEffect(() => {
        props.ref?.({ takePictureAsync: mockShot });
        return () => { mockCamera = null; };
      }, []); // eslint-disable-line react-hooks/exhaustive-deps
      return null;
    },
  };
});
jest.mock("expo-image-picker", () => ({ launchImageLibraryAsync: jest.fn(async () => ({ canceled: true })), launchCameraAsync: jest.fn(async () => ({ canceled: true })),
  requestMediaLibraryPermissionsAsync: jest.fn(), MediaTypeOptions: { Images: "Images" }, CameraType: { back: "back", front: "front" } }));
jest.mock("react-native-svg", () => {
  const { View } = require("react-native");
  return { __esModule: true, default: View, Circle: View, Path: View, Rect: View, Line: View, Defs: View, Pattern: View };
});
jest.mock("@/src/redesign/fonts", () => ({ body: () => ({}), heading: () => ({}), mono: {}, tabular: {}, TYPE: {} }));
const mockReader = jest.fn<() => Promise<void>>();
jest.mock("@/src/redesign/scan/zxingWasm", () => ({ prepareBarcodeReader: () => mockReader(), barcodeReaders: () => [] }));
const mockRecord = jest.fn<(e: any, o?: any) => void>();
jest.mock("@/src/features/scan/scanEvents", () => ({ recordScan: (e: any, o: any) => mockRecord(e, o) }));

// eslint-disable-next-line import/first
import { ScanRedesign } from "@/src/redesign/scan/ScanRedesign";
// eslint-disable-next-line import/first
import { WebDiscCamera } from "@/src/redesign/scan/WebDiscCamera.web";
// eslint-disable-next-line import/first
import { discCrop } from "@/src/redesign/scan/discCrop";
// eslint-disable-next-line import/first
import { zxingOverrides } from "@/src/redesign/scan/zxingWasm.web";

const DECODE = "/api/vehicles/license-disk/decode";
const GOOD = { parsed: { vin: "AHTKB3CD702614573", licenseNumber: "CA 482-913" } };
const g = globalThis as any;
const track = () => ({ stop: jest.fn(), getSettings: () => ({ facingMode: "environment" }), getCapabilities: () => ({ torch: true }),
  applyConstraints: jest.fn(async (_c: any) => {}) });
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
  (ImagePicker.launchImageLibraryAsync as any).mockClear();
  mockFocused = true;
  mockParams = {};
  mockUser = { id: "u1", role: "dealer" };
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
    expect(screen.getByTestId("scan-note").props.children).toBe("Your camera isn't available here. Capture takes a photo of the disc instead."); // #417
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
    expect(screen.getByTestId("scan-note").props.children).toMatch(/^Camera access is off for this site/); // the real reason, not https (#417)
  });

  test("Capture always takes a real photo with the phone's camera, never a frame of the live video", async () => {
    (ImagePicker.launchCameraAsync as any).mockResolvedValueOnce({ canceled: false, assets: [{ base64: "UEhPVE8=" }] });
    mockFetch.mockResolvedValue({ ...GOOD, raw: "%MVL1CC%" });
    await open();
    await act(async () => { mockCamera.onCameraReady(); });
    expect(screen.getByText("Capture")).toBeTruthy();
    await act(async () => { await fireEvent.press(captureLabel()); });
    expect(mockShot).not.toHaveBeenCalled();
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ image_base64: "data:image/jpeg;base64,UEhPVE8=" });
    expect(screen.getByTestId("disc-sheet")).toBeTruthy();
  });

  test("the live camera is let go while the photo picker is open, and comes back when it closes (cancelled)", async () => {
    const picked = deferred();
    (ImagePicker.launchCameraAsync as any).mockImplementationOnce(() => picked.promise);
    await open();
    await act(async () => { mockCamera.onCameraReady(); });
    await act(async () => { void fireEvent.press(captureLabel()); }); // not awaited: the picker is still open
    expect(ImagePicker.launchCameraAsync).toHaveBeenCalledTimes(1);
    expect(mockCamera).toBeNull(); // unmounted: its stream stopped, the phone's camera app can have the camera
    await act(async () => { picked.resolve({ canceled: true }); });
    expect(mockCamera).not.toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(screen.getByText("Capture")).toBeTruthy();
  });

  test("the light shows only when the web camera has a torch, switches it, and goes back off when it fails", async () => {
    await open();
    expect(screen.queryByTestId("scan-torch")).toBeNull();
    await act(async () => { mockCamera.onTorchAvailable(true); mockCamera.onCameraReady(); });
    expect(mockCamera.torch).toBe(false);
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-torch")); });
    expect(mockCamera.torch).toBe(true);
    await act(async () => { mockCamera.onTorchFailed(); });
    expect(mockCamera.torch).toBe(false);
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
    const vibrate = jest.fn();
    g.navigator.vibrate = vibrate;
    await open();
    expect(mockCamera.circle).toEqual(expect.objectContaining({ r: 125 })); // reads around the circle
    await act(async () => {
      mockCamera.onBarcodeScanned({ data: "%MVL1CC%0154%" });
      mockCamera.onBarcodeScanned({ data: "%MVL1CC%0154%" });
    });
    expect(mockFetch.mock.calls.filter(([p]) => p === DECODE)).toHaveLength(1);
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ raw: "%MVL1CC%0154%" });
    expect(mockShot).toHaveBeenCalledWith(expect.objectContaining({ imageType: "jpg", base64: true }));
    expect(screen.getByTestId("disc-sheet")).toBeTruthy();
    expect(vibrate).toHaveBeenCalledTimes(1);
    delete g.navigator.vibrate;
  });

  test("a barcode read whose frame arrives after the screen was left, or after another account signed in, sends nothing", async () => {
    for (const leave of [() => { mockFocused = false; }, () => { mockUser = { id: "u2", role: "dealer" }; }]) {
      const frame = deferred();
      mockShot.mockReturnValueOnce(frame.promise);
      const view = await open();
      await act(async () => { mockCamera.onBarcodeScanned({ data: "%MVL1CC%" }); });
      leave();
      await view.rerender(<ScanRedesign />);
      await act(async () => { frame.resolve({ base64: "data:image/jpeg;base64,QUJD" }); });
      expect(mockFetch).not.toHaveBeenCalled();
      expect(screen.queryByTestId("disc-sheet")).toBeNull();
      await view.unmount();
      mockFocused = true;
      mockUser = { id: "u1", role: "dealer" }; // no restoreAllMocks here: it would undo Platform.OS = "web"
    }
  });

  test("zoom shows once the camera says how far it goes, and steps through what it offers (#268)", async () => {
    await open();
    expect(screen.queryByTestId("scan-zoom")).toBeNull();
    await act(async () => { mockCamera.onZoomMax(2); mockCamera.onCameraReady(); }); // no camera zoom: 2x by hand
    expect(mockCamera.zoom).toBe(1);
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-zoom")); });
    expect(mockCamera.zoom).toBe(2);
    expect(screen.getByTestId("scan-zoom").props.accessibilityLabel).toBe("Zoom 2x. Tap for 1x");
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-zoom")); });
    expect(mockCamera.zoom).toBe(1);
    await act(async () => { mockCamera.onZoomMax(5); });
    for (const z of [2, 3, 1]) {
      await act(async () => { await fireEvent.press(screen.getByTestId("scan-zoom")); });
      expect(mockCamera.zoom).toBe(z);
    }
  });

  test("leaving without a disc is measured once as cancelled, with the camera's stream size; back is a new visit (#261)", async () => {
    await new Promise((r) => setTimeout(r, 0)); // the last test's screen, unmounted after it, is measured a tick later
    mockRecord.mockReset();
    const view = await open();
    await act(async () => { mockCamera.onStream("1920x1080"); mockCamera.onCameraReady(); });
    mockFocused = false;
    await view.rerender(<ScanRedesign />);
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord.mock.calls[0][0]).toEqual(expect.objectContaining({ result: "cancelled", stream: "1920x1080" }));
    mockFocused = true;
    await view.rerender(<ScanRedesign />);
    mockFetch.mockResolvedValue(GOOD);
    jest.spyOn(Date, "now").mockReturnValue(Date.now() + 5000); // past the settle window again
    await act(async () => { mockCamera.onBarcodeScanned({ data: "%MVL1CC%" }); });
    await view.unmount();
    expect(mockRecord.mock.calls.map(([e]) => e.result)).toEqual(["cancelled", "live"]);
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
    expect(screen.getByText("Capture")).toBeTruthy(); // not stuck on "Reading…"
    await view.unmount();
    expect(mockCamera).toBeNull();
  });
});

describe("Upload photo on the web", () => {
  const press = () => act(async () => { void fireEvent.press(screen.getByTestId("scan-upload")); }); // the picker may stay open
  const pickWith = (base64: string) => ({ canceled: false, assets: [{ base64 }] });

  test("Get cover hands off a single selected image without prompting for camera access or picking twice", async () => {
    mockPermission = { granted: false, canAskAgain: true, status: "undetermined" };
    mockParams = { gallery: requestDiscPhoto({
      canceled: false, assets: [{ uri: "data:image/jpeg;base64,UEhPVE8=", width: 1, height: 1, base64: "UEhPVE8=" }],
    }) };
    mockFetch.mockResolvedValue(GOOD);
    const view = await render(<ScanRedesign />);
    expect(await screen.findByTestId("disc-sheet")).toBeTruthy();
    expect(mockRequest).not.toHaveBeenCalled();
    expect(mockCamera).toBeNull();
    expect(mockFetch).toHaveBeenCalledWith(DECODE, expect.objectContaining({
      body: JSON.stringify({ image_base64: "data:image/jpeg;base64,UEhPVE8=" }),
    }));
    await view.unmount();
    await render(<ScanRedesign />);
    await act(async () => { await new Promise(r => setTimeout(r, 10)); });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
    expect(screen.queryByTestId("disc-sheet")).toBeNull();
  });

  test("the file picker opens (the live camera let go meanwhile), no permission asked, and the photo is read", async () => {
    const picked = deferred();
    (ImagePicker.launchImageLibraryAsync as any).mockImplementationOnce(() => picked.promise);
    mockFetch.mockResolvedValue(GOOD);
    await open();
    await press();
    expect(ImagePicker.requestMediaLibraryPermissionsAsync).not.toHaveBeenCalled();
    expect(mockCamera).toBeNull();
    await act(async () => { picked.resolve(pickWith("UEhPVE8=")); });
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ image_base64: "data:image/jpeg;base64,UEhPVE8=" });
    expect(screen.getByTestId("disc-sheet")).toBeTruthy();
  });

  test("a photo chosen after the screen was left, or after another account signed in, is never sent", async () => {
    for (const leave of [() => { mockFocused = false; }, () => { mockUser = { id: "u2", role: "dealer" }; }]) {
      const picked = deferred();
      (ImagePicker.launchImageLibraryAsync as any).mockImplementationOnce(() => picked.promise);
      const view = await open();
      await press();
      leave();
      await view.rerender(<ScanRedesign />);
      await act(async () => { picked.resolve(pickWith("UEhPVE8=")); });
      expect(mockFetch).not.toHaveBeenCalled();
      expect(screen.queryByTestId("disc-sheet")).toBeNull();
      await view.unmount();
      mockFocused = true;
      mockUser = { id: "u1", role: "dealer" };
      jest.restoreAllMocks();
    }
  });

  test("a photo the server refuses (too large, not an image) is said, and Upload works again", async () => {
    (ImagePicker.launchImageLibraryAsync as any).mockResolvedValue(pickWith("UEhPVE8="));
    mockFetch.mockRejectedValueOnce(Object.assign(new Error("That photo is too large."), { status: 413 }));
    mockFetch.mockResolvedValueOnce(GOOD);
    await open();
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-upload")); });
    expect(screen.queryByTestId("disc-sheet")).toBeNull();
    expect(screen.getByText("Capture")).toBeTruthy(); // not stuck on "Reading…"
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-upload")); });
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("disc-sheet")).toBeTruthy();
    (ImagePicker.launchImageLibraryAsync as any).mockReset();
  });
});

describe("the web disc camera", () => {
  const circle = { x: 200, y: 273, r: 125 };

  test("asks for a high-resolution back camera, says whether it has a torch and that it's ready, switches the torch "
    + "keeping the size, and lets the camera go when unmounted", async () => {
    const stream = fakeStream();
    const gum = jest.fn(async (_c: any) => stream);
    g.navigator.mediaDevices.getUserMedia = gum;
    const calls: string[] = [];
    const props = { circle, onCameraReady: () => calls.push("ready"), onTorchAvailable: (t: boolean) => calls.push(`torch ${t}`) };
    const view = await render(<WebDiscCamera {...props} torch={false} />);
    await act(async () => {});
    expect(gum.mock.calls[0][0].video).toEqual(expect.objectContaining({ facingMode: { ideal: "environment" }, width: { ideal: 2560 }, height: { ideal: 1440 } }));
    expect(calls).toEqual(["torch true", "ready"]);
    await view.rerender(<WebDiscCamera {...props} torch />);
    expect(stream.tracks[0].applyConstraints).toHaveBeenLastCalledWith(expect.objectContaining({ width: { ideal: 2560 }, advanced: [{ torch: true }] }));
    expect(stream.tracks[0].stop).not.toHaveBeenCalled();
    await view.unmount();
    expect(stream.tracks[0].stop).toHaveBeenCalled();
  });

  test("zooms with the camera's own zoom where it has one (keeping the torch), else enlarges the preview around the circle", async () => {
    const stream = fakeStream();
    (stream.tracks[0] as any).getCapabilities = () => ({ torch: true, zoom: { min: 1, max: 5, step: 0.1 } });
    (stream.tracks[0] as any).getSettings = () => ({ width: 1920, height: 1080 });
    g.navigator.mediaDevices.getUserMedia = jest.fn(async () => stream);
    const max = jest.fn();
    const size = jest.fn();
    const view = await render(<WebDiscCamera circle={circle} torch zoom={1} onZoomMax={max} onStream={size} />);
    await act(async () => {});
    expect(max).toHaveBeenCalledWith(5);
    expect(size).toHaveBeenCalledWith("1920x1080"); // the stream the browser gave, for the scan measurement
    await view.rerender(<WebDiscCamera circle={circle} torch zoom={3} onZoomMax={max} />);
    expect(stream.tracks[0].applyConstraints).toHaveBeenLastCalledWith(expect.objectContaining({ width: { ideal: 2560 }, advanced: [{ torch: true }, { zoom: 3 }] }));
    expect((view.toJSON() as any).props.style.transform).toBeUndefined();
    await view.unmount();

    const plain = fakeStream(); // a torch, no zoom
    g.navigator.mediaDevices.getUserMedia = jest.fn(async () => plain);
    const digital = await render(<WebDiscCamera circle={circle} torch={false} zoom={1} onZoomMax={max} />);
    await act(async () => {});
    expect(max).toHaveBeenLastCalledWith(2);
    await digital.rerender(<WebDiscCamera circle={circle} torch={false} zoom={2} onZoomMax={max} />);
    expect(plain.tracks[0].applyConstraints).not.toHaveBeenCalled();
    expect((digital.toJSON() as any).props.style).toEqual(expect.objectContaining({ transform: "scale(2)", transformOrigin: "200px 273px" }));
  });

  test("a camera that can't start is reported, and never said to be ready", async () => {
    g.navigator.mediaDevices.getUserMedia = jest.fn(async () => { throw Object.assign(new Error("Requested device not found"), { name: "NotFoundError" }); });
    const calls: string[] = [];
    await render(<WebDiscCamera circle={circle} torch={false} onMountError={() => calls.push("fail")} onCameraReady={() => calls.push("ready")} />);
    await act(async () => {});
    expect(calls).toEqual(["fail"]);
  });

  /** Give the test renderer's <video> a play(): its elements have none. */
  async function withPlay(play: () => Promise<void>, run: () => Promise<void>) {
    let proto: any = null;
    const probe = await render(<video ref={(v: any) => { proto ??= v && Object.getPrototypeOf(v); }} />);
    await probe.unmount();
    proto.play = play;
    try { await run(); } finally { delete proto.play; }
  }

  test("a stream that won't play is a camera that couldn't start; one that plays and then ends is reported too", async () => {
    const stream = fakeStream();
    g.navigator.mediaDevices.getUserMedia = jest.fn(async () => stream);
    const calls: string[] = [];
    const props = { circle, torch: false, onMountError: () => calls.push("fail"), onCameraReady: () => calls.push("ready") };
    await withPlay(async () => { throw Object.assign(new Error("play() failed"), { name: "NotAllowedError" }); }, async () => {
      await render(<WebDiscCamera {...props} />);
      await act(async () => {});
    });
    expect(calls).toEqual(["fail"]);

    calls.length = 0;
    const ended: (() => void)[] = [];
    (stream.tracks[0] as any).addEventListener = (type: string, fn: () => void) => { if (type === "ended") ended.push(fn); };
    await withPlay(async () => {}, async () => {
      await render(<WebDiscCamera {...props} />);
      await act(async () => {});
      await act(async () => { ended.forEach((fn) => fn()); }); // another app took the camera
    });
    expect(calls).toEqual(["ready", "fail"]);
  });

  test("a torch that refuses, or doesn't come on, is reported", async () => {
    const stream = fakeStream();
    g.navigator.mediaDevices.getUserMedia = jest.fn(async () => stream);
    const failed = jest.fn();
    const view = await render(<WebDiscCamera circle={circle} torch={false} onTorchFailed={failed} />);
    await act(async () => {});
    stream.tracks[0].applyConstraints.mockRejectedValueOnce(new Error("NotReadableError"));
    await act(async () => { await view.rerender(<WebDiscCamera circle={circle} torch onTorchFailed={failed} />); });
    expect(failed).toHaveBeenCalledTimes(1);
    await act(async () => { await view.rerender(<WebDiscCamera circle={circle} torch={false} onTorchFailed={failed} />); });
    (stream.tracks[0] as any).getSettings = () => ({ torch: false }); // accepted, but still off
    await act(async () => { await view.rerender(<WebDiscCamera circle={circle} torch onTorchFailed={failed} />); });
    expect(failed).toHaveBeenCalledTimes(2);
  });

  test("reads the square around the circle at the video's own resolution, enlarged to at least 1400 px", () => {
    // A 1440x2560 portrait stream filling (object-fit: cover) a 400x650 camera area: 3.6 video px per screen px.
    const c = discCrop(1440, 2560, 400, 650, circle);
    expect(c.x).toBeCloseTo(90, 0);
    expect(c.w).toBeCloseTo(1260, 0); // 1.4 x the circle's 250 px across, in video pixels
    expect(c.h).toBeCloseTo(1260, 0);
    expect([c.outW, c.outH]).toEqual([1400, 1400]);
    // A coarse 640x480 landscape stream: the crop stays inside the frame and is enlarged a lot.
    const coarse = discCrop(640, 480, 400, 650, circle);
    expect(coarse.x).toBeGreaterThanOrEqual(0);
    expect(coarse.y).toBeGreaterThanOrEqual(0);
    expect(coarse.x + coarse.w).toBeLessThanOrEqual(640);
    expect(coarse.y + coarse.h).toBeLessThanOrEqual(480);
    expect(Math.max(coarse.outW, coarse.outH)).toBe(1400);
  });
});

describe("self-hosted ZXing wasm", () => {
  // prepareBarcodeReader's lazy import() can't run under Jest (no VM modules): the mapping it hands the library is checked.
  test("the polyfill's wasm is loaded from this site, anything else as the library would", () => {
    expect(zxingOverrides.locateFile("zxing_reader.wasm", "https://cdn/")).toBe("/zxing_reader.wasm");
    expect(zxingOverrides.locateFile("other.js", "https://cdn/")).toBe("https://cdn/other.js");
  });
});
