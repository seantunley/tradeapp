/** Dealer portal redesign (#211), Scan licence disc (#240): one read at a time however often the camera calls back,
 * stale results dropped after Re-scan, nothing offered without a VIN or registration, and the hand-over to Submit
 * taken once and only by the account that scanned. The server's decode is stubbed. */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { StrictMode } from "react";
import { requestDiscPhoto } from "@/src/redesign/scan/galleryRequest";

const mockFetch = jest.fn<(path: string, init?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: any) => mockFetch(path, init) }));
let mockUser: any = { id: "u1", role: "dealer", dealership_id: "D1" };
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
const mockRouter = { replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => true };
let mockParams: Record<string, string> = {};
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => mockParams, useIsFocused: () => true }));
let mockPermission: any = { granted: true, canAskAgain: true };
let mockCamera: any = {};
const mockTake = jest.fn<(o?: any) => Promise<any>>();
jest.mock("expo-camera", () => {
  const { useEffect } = require("react");
  return {
    CameraView: (props: any) => {
      mockCamera = props;
      useEffect(() => { props.ref?.({ takePictureAsync: (o: any) => mockTake(o) }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
      return null;
    },
    useCameraPermissions: () => [mockPermission, jest.fn()],
  };
});
const mockRecord = jest.fn<(e: any, o?: any) => void>();
jest.mock("@/src/features/scan/scanEvents", () => ({ recordScan: (e: any, o: any) => mockRecord(e, o) }));
const mockManipulate = jest.fn<(uri: string, actions: any[], save: any) => Promise<any>>();
jest.mock("expo-image-manipulator", () => ({ manipulateAsync: (uri: string, a: any[], s: any) => mockManipulate(uri, a, s), SaveFormat: { JPEG: "jpeg" } }));
const mockPicker = { launchImageLibraryAsync: jest.fn<(o?: any) => Promise<any>>(), launchCameraAsync: jest.fn<(o?: any) => Promise<any>>(),
  requestMediaLibraryPermissionsAsync: jest.fn<() => Promise<any>>(), requestCameraPermissionsAsync: jest.fn<() => Promise<any>>(),
  MediaTypeOptions: { Images: "Images" }, CameraType: { back: "back", front: "front" } };
jest.mock("expo-image-picker", () => ({ // read when called: the mocks above aren't set yet when this module loads
  launchImageLibraryAsync: (o?: any) => mockPicker.launchImageLibraryAsync(o), launchCameraAsync: (o?: any) => mockPicker.launchCameraAsync(o),
  requestMediaLibraryPermissionsAsync: () => mockPicker.requestMediaLibraryPermissionsAsync(),
  requestCameraPermissionsAsync: () => mockPicker.requestCameraPermissionsAsync(), MediaTypeOptions: { Images: "Images" }, CameraType: { back: "back", front: "front" } }));
jest.mock("react-native-svg", () => {
  const { View } = require("react-native");
  return { __esModule: true, default: View, Circle: View, Path: View, Rect: View, Line: View, Defs: View, Pattern: View };
});
jest.mock("@/src/redesign/fonts", () => ({ body: () => ({}), heading: () => ({}), mono: {}, tabular: {}, TYPE: {} }));

// eslint-disable-next-line import/first
import { clearScan, decodePhoto, endScanSession, stashScan, takeScan, takeScannedDisc, usableDisc } from "@/src/features/scan/discScan";
// eslint-disable-next-line import/first
import { storage } from "@/src/utils/storage";
// eslint-disable-next-line import/first
import { ScanRedesign } from "@/src/redesign/scan/ScanRedesign";
// eslint-disable-next-line import/first
import { authGeneration, bumpAuthGeneration } from "@/src/context/authGeneration";
// eslint-disable-next-line import/first
import { toast } from "@/src/components/feedback/toast";

const DECODE = "/api/vehicles/license-disk/decode";
const GOOD = { parsed: { vin: "AHTKB3CD702614573", licenseNumber: "CA 482-913", make: "TOYOTA", model: "HILUX" } };
const decodes = () => mockFetch.mock.calls.filter(([p]) => p === DECODE).length;
const deferred = () => { let resolve!: (v: any) => void; const promise = new Promise<any>((r) => { resolve = r; }); return { promise, resolve }; };

beforeEach(async () => {
  mockFetch.mockReset();
  mockTake.mockReset();
  await new Promise((r) => setTimeout(r, 0)); // the last test's screen, unmounted after it, is measured a tick later
  mockRecord.mockReset();
  mockUser = { id: "u1", role: "dealer", dealership_id: "D1" };
  mockManipulate.mockReset();
  mockManipulate.mockResolvedValue({ base64: "U0hBUlA=" });
  mockRouter.replace.mockClear();
  mockRouter.push.mockClear();
  mockRouter.back.mockClear();
  mockParams = {};
  mockPermission = { granted: true, canAskAgain: true };
  await AsyncStorage.clear();
});

async function open() {
  await render(<ScanRedesign />);
  await act(async () => {});
  jest.spyOn(Date, "now").mockReturnValue(Date.now() + 5000); // past the settle window after opening
}
/** Take photo (#334), and the wait for the live camera to be let go before the phone's camera opens. */
const pressTake = () => act(async () => {
  void fireEvent.press(screen.getByTestId("scan-take-photo"));
  await new Promise((r) => setTimeout(r, 0));
});
const released = () => act(async () => { await new Promise((r) => setTimeout(r, 400)); });
/** Let queued storage work (the hand-over queue) finish. */
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe("plate for a VIN report (#273)", () => {
  test("is the licence number, never the register number (the server's legacy `registration`)", async () => {
    const base = { raw: "%MVL1CC%", photo: "data:image/jpeg;base64,AA" };
    const to = { owner: "u1", target: "vinReports" };
    await stashScan({ ...base, parsed: { vin: "X1", registration: "CKD125X", registerNumber: "CKD125X" } as any }, to);
    expect((await takeScannedDisc("u1"))?.plate).toBe(""); // left empty: the dealer types it
    await stashScan({ ...base, parsed: { vin: "X1", licenseNumber: "jx52llgp", registration: "CKD125X" } as any }, to);
    expect((await takeScannedDisc("u1"))?.plate).toBe("JX52LLGP");
  });
});

describe("hand-over storage", () => {
  const scan = { raw: "%MVL1CC%", parsed: { vin: "X1" } as any, photo: "data:image/jpeg;base64,AA" };
  const u1 = { owner: "u1", target: "submit" };

  test("is taken once, only by the account and screen it was left for, and not when stale", async () => {
    await stashScan(scan, u1);
    expect(await takeScan("u2", "submit")).toBeNull(); // another account: removed, never given
    expect(await takeScan("u1", "submit")).toBeNull();
    await stashScan(scan, { owner: "u1", target: "attach:sub-1" });
    expect(await takeScan("u1", "vinReports")).toBeNull(); // left for a car's attach disc, not a VIN report
    await stashScan(scan, u1);
    const [a, b] = await Promise.all([takeScan("u1", "submit"), takeScan("u1", "submit")]);
    expect([a, b].filter(Boolean)).toEqual([scan]); // two readers at once: one gets it
    await stashScan(scan, u1);
    jest.spyOn(Date, "now").mockReturnValue(Date.now() + 11 * 60 * 1000);
    expect(await takeScan("u1", "submit")).toBeNull();
    jest.restoreAllMocks();
  });

  test("stash, clear and take run in the order called, whatever the storage timing", async () => {
    const first = stashScan(scan, u1);
    const cleared = clearScan();
    const second = stashScan({ ...scan, raw: "SECOND" }, u1);
    const took = takeScan("u1", "submit");
    await Promise.all([first, cleared, second]);
    expect((await took)?.raw).toBe("SECOND"); // the clear removed the first, never the second
    expect(await takeScan("u1", "submit")).toBeNull();
  });

  test("sign-out while a write is queued: nothing is written, and an earlier scan can't be read after", async () => {
    await stashScan(scan, u1);
    const pending = stashScan({ ...scan, raw: "LATE" }, u1);
    await endScanSession();
    expect(await pending).toBe(false);
    expect(await storage.getItem("app.scan.stash", "")).toBe("");
    await stashScan(scan, u1); // the same user signs in again: a new session, a fresh hand-over works
    expect((await takeScan("u1", "submit"))?.raw).toBe(scan.raw);
  });

  test("a write superseded before its turn (Re-scan) is dropped; a failed write is reported", async () => {
    let current = true;
    const held = stashScan(scan, { ...u1, current: () => current });
    current = false;
    expect(await held).toBe(false);
    expect(await takeScan("u1", "submit")).toBeNull();
    jest.spyOn(storage, "setItem").mockResolvedValueOnce(false as never);
    await expect(stashScan(scan, u1)).rejects.toThrow(/couldn't be saved/);
    jest.restoreAllMocks();
  });

  test("an empty decode is not a disc", async () => {
    expect(usableDisc({ raw: "", parsed: {} as any, photo: null })).toBe(false);
    expect(usableDisc({ raw: "", parsed: { licenseNumber: " " } as any, photo: null })).toBe(false);
    expect(usableDisc({ raw: "", parsed: { registration: "CA 1" } as any, photo: null })).toBe(true);
    mockFetch.mockResolvedValue({ raw: "", parsed: {} });
    await expect(decodePhoto("data:image/jpeg;base64,AA")).rejects.toThrow(/VIN or registration/);
  });
});

describe("scan screen", () => {
  test("barcode callbacks arriving together start one read", async () => {
    mockFetch.mockResolvedValue(GOOD);
    await open();
    await act(async () => {
      mockCamera.onBarcodeScanned({ data: "%MVL1CC%0154%" });
      mockCamera.onBarcodeScanned({ data: "%MVL1CC%0154%" });
      mockCamera.onBarcodeScanned({ data: "%MVL1CC%0154%" });
    });
    expect(decodes()).toBe(1);
    expect(screen.getByTestId("disc-sheet")).toBeTruthy();
    jest.restoreAllMocks();
  });

  test("a read with no VIN or registration isn't offered, and the camera keeps trying", async () => {
    mockFetch.mockResolvedValue({ parsed: { make: "VW" } });
    await open();
    await act(async () => { mockCamera.onBarcodeScanned({ data: "junk" }); });
    expect(screen.queryByTestId("disc-sheet")).toBeNull();
    mockFetch.mockResolvedValue(GOOD);
    await act(async () => { mockCamera.onBarcodeScanned({ data: "%MVL1CC%0154%" }); });
    expect(screen.getByTestId("disc-sheet")).toBeTruthy();
    jest.restoreAllMocks();
  });

  test("Re-scan drops a send still in flight; a fresh read is offered", async () => {
    mockParams = { link: "L1" };
    const post = deferred();
    mockFetch.mockImplementation((path: string) => (path === DECODE ? Promise.resolve(GOOD) : post.promise));
    await open();
    await act(async () => { mockCamera.onBarcodeScanned({ data: "%MVL1CC%" }); });
    await fireEvent.press(screen.getByTestId("scan-continue"));
    await fireEvent.press(screen.getByTestId("scan-rescan"));
    jest.spyOn(Date, "now").mockReturnValue(Date.now() + 5000); // past the settle window Re-scan restarts
    await act(async () => { post.resolve({ ok: true }); });
    expect(screen.queryByTestId("scan-done")).toBeNull();
    expect(screen.queryByTestId("disc-sheet")).toBeNull();
    await act(async () => { mockCamera.onBarcodeScanned({ data: "%MVL1CC%" }); });
    expect(screen.getByTestId("disc-sheet")).toBeTruthy();
    jest.restoreAllMocks();
  });

  test("Continue hands the disc to Submit for this account only, back to the caller (attach disc)", async () => {
    mockParams = { returnPath: "attachDisk", submissionId: "sub-1" };
    mockFetch.mockResolvedValue(GOOD);
    await open();
    await act(async () => { mockCamera.onBarcodeScanned({ data: "%MVL1CC%" }); });
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-continue")); });
    await flush();
    expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: "/(app)/vehicle/[id]", params: { id: "sub-1", attach: "1" } });
    jest.restoreAllMocks();
    expect((await takeScan("u1", "attach:sub-1"))?.parsed).toEqual(GOOD.parsed); // left for that car
  });

  test("from the TransUnion value lookup: Use these details goes back to it with the disc, Type it goes back (#1231)", async () => {
    mockParams = { returnPath: "tuLookup" };
    mockFetch.mockResolvedValue(GOOD);
    await open();
    await act(async () => { mockCamera.onBarcodeScanned({ data: "%MVL1CC%" }); });
    expect(screen.getByTestId("scan-continue")).toHaveTextContent("Use these details");
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-continue")); });
    await flush();
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
    jest.restoreAllMocks();
    expect(await takeScannedDisc("u1", "tuLookup")).toEqual({ vin: "AHTKB3CD702614573", make: "TOYOTA", plate: "CA 482-913" });
    await screen.unmount();
    mockRouter.back.mockClear();
    await open();
    await fireEvent.press(screen.getByTestId("scan-manual"));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.push).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  test("a disc for a report form goes back to the form it was opened from, which keeps what was typed (#1499)", async () => {
    mockParams = { returnPath: "vinReports" };
    mockFetch.mockResolvedValue(GOOD);
    await open();
    await act(async () => { mockCamera.onBarcodeScanned({ data: "%MVL1CC%" }); });
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-continue")); });
    await flush();
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).not.toHaveBeenCalled();
    jest.restoreAllMocks();
    expect(await takeScannedDisc("u1", "vinReports")).toEqual({ vin: "AHTKB3CD702614573", make: "TOYOTA", plate: "CA 482-913" });
  });

  test("a failed hand-over is said, and Continue works again", async () => {
    mockFetch.mockResolvedValue(GOOD);
    await open();
    await act(async () => { mockCamera.onBarcodeScanned({ data: "%MVL1CC%" }); });
    await flush(); // the screen's opening clear has run
    jest.spyOn(storage, "setItem").mockResolvedValueOnce(false as never);
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-continue")); });
    await flush();
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(screen.getByTestId("disc-sheet")).toBeTruthy();
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-continue")); });
    await flush();
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.push).toHaveBeenCalledWith(expect.stringMatching(/^\/submit\?scan=\w+$/)); // a form of its own (#1499)
    jest.restoreAllMocks();
    expect((await takeScan("u1", "submit"))?.parsed).toEqual(GOOD.parsed);
  });

  test("Re-scan from the form goes back to that form with the disc, or without one (#1499)", async () => {
    mockParams = { returnPath: "submit" };
    mockFetch.mockResolvedValue(GOOD);
    await open();
    await act(async () => { mockCamera.onBarcodeScanned({ data: "%MVL1CC%" }); });
    await flush();
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-continue")); });
    await flush();
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(mockRouter.replace).not.toHaveBeenCalled();
    jest.restoreAllMocks();
    expect((await takeScan("u1", "submit"))?.parsed).toEqual(GOOD.parsed);
    await screen.unmount();
    mockRouter.back.mockClear();
    await open();
    await fireEvent.press(screen.getByTestId("scan-manual"));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.push).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  test("the light switches the camera's torch", async () => {
    await open();
    expect(mockCamera.enableTorch).toBe(false);
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-torch")); });
    expect(mockCamera.enableTorch).toBe(true);
    expect(mockCamera.barcodeScannerSettings).toEqual({ barcodeTypes: ["pdf417"] });
    jest.restoreAllMocks();
  });

  test("Upload photo opens the system photo picker, no photos permission asked, and reads the picked photo (owner's request)", async () => {
    mockFetch.mockResolvedValue(GOOD);
    mockPicker.requestMediaLibraryPermissionsAsync.mockClear();
    mockPicker.launchImageLibraryAsync.mockResolvedValue({ canceled: false, assets: [{ base64: "AAAA" }] });
    await open();
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-upload")); });
    expect(mockPicker.requestMediaLibraryPermissionsAsync).not.toHaveBeenCalled(); // PHPicker / Android's photo picker need none
    expect(mockFetch).toHaveBeenCalledWith(DECODE, expect.objectContaining({ body: JSON.stringify({ image_base64: "data:image/jpeg;base64,AAAA" }) }));
    expect(screen.getByTestId("disc-sheet")).toBeTruthy();
    jest.restoreAllMocks();
  });

  test("Get cover opens the picker once, reuses the checked handoff and ignores a replayed URL", async () => {
    mockFetch.mockResolvedValue(GOOD);
    mockPicker.launchImageLibraryAsync.mockReset().mockResolvedValue({ canceled: false, assets: [{ base64: "AAAA" }] });
    mockParams = { gallery: requestDiscPhoto() };
    const view = await render(<StrictMode><ScanRedesign /></StrictMode>);
    expect(await screen.findByTestId("disc-sheet")).toBeTruthy();
    expect(decodes()).toBe(1);
    await view.unmount();
    await render(<ScanRedesign />);
    await act(async () => { await new Promise(r => setTimeout(r, 10)); });
    expect(mockPicker.launchImageLibraryAsync).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("disc-sheet")).toBeNull();
  });

  test("a different session cannot trigger the gallery", async () => {
    mockPicker.launchImageLibraryAsync.mockReset();
    mockParams = { gallery: requestDiscPhoto() };
    bumpAuthGeneration();
    await render(<ScanRedesign />);
    await act(async () => { await new Promise(r => setTimeout(r, 10)); });
    expect(mockPicker.launchImageLibraryAsync).not.toHaveBeenCalled();
  });

  test("Upload photo cancelled sends nothing, and Upload works again", async () => {
    mockPicker.launchImageLibraryAsync.mockReset();
    mockPicker.launchImageLibraryAsync.mockResolvedValue({ canceled: true, assets: null });
    await open();
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-upload")); });
    expect(decodes()).toBe(0);
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-upload")); });
    expect(mockPicker.launchImageLibraryAsync).toHaveBeenCalledTimes(2);
    jest.restoreAllMocks();
  });

  test("Take photo (#334) asks for the camera, opens the phone's camera with the live one let go, and reads the photo", async () => {
    mockFetch.mockResolvedValue(GOOD);
    mockPicker.requestCameraPermissionsAsync.mockResolvedValue({ granted: true });
    const taken = deferred();
    let liveAtOpen: boolean | null = null;
    mockPicker.launchCameraAsync.mockImplementationOnce(() => { liveAtOpen = !!screen.queryByTestId("scan-torch"); return taken.promise; });
    await open();
    await pressTake();
    expect(mockPicker.requestCameraPermissionsAsync).toHaveBeenCalled();
    expect(screen.queryByTestId("scan-torch")).toBeNull(); // the live camera is let go
    expect(mockPicker.launchCameraAsync).not.toHaveBeenCalled(); // ...and its session given time to stop first
    await released(); // the camera stays open
    expect(mockPicker.launchCameraAsync).toHaveBeenCalledWith(expect.objectContaining({ mediaTypes: "Images" }));
    expect(liveAtOpen).toBe(false);
    // An iPhone's 48 MP portrait photo: brought down to 2400 px on its long edge, as JPEG.
    await act(async () => { taken.resolve({ canceled: false, assets: [{ uri: "file:///taken.heic", width: 6048, height: 8064, base64: "VEFLRU4=" }] }); });
    expect(mockManipulate).toHaveBeenCalledWith("file:///taken.heic", [{ resize: { width: 1800, height: 2400 } }], { compress: 0.9, format: "jpeg", base64: true });
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ image_base64: "data:image/jpeg;base64,U0hBUlA=" });
    expect(screen.getByTestId("disc-sheet")).toBeTruthy();
    expect(screen.getByTestId("scan-torch")).toBeTruthy(); // the live camera is back
    jest.restoreAllMocks();
  });

  test("Take photo without camera access, a photo that can't be opened and a Capture that took none say so (#334)", async () => {
    const error = jest.spyOn(toast, "error");
    const said = (re: RegExp) => expect(error).toHaveBeenLastCalledWith("Couldn't read the disc", expect.objectContaining({ message: expect.stringMatching(re) }), expect.any(String));
    mockPicker.launchCameraAsync.mockClear();
    mockPicker.requestCameraPermissionsAsync.mockResolvedValue({ granted: false });
    await open();
    await pressTake();
    expect(mockPicker.launchCameraAsync).not.toHaveBeenCalled();
    said(/camera access/);
    mockPicker.requestCameraPermissionsAsync.mockResolvedValue({ granted: true });
    mockPicker.launchCameraAsync.mockResolvedValueOnce({ canceled: true, assets: null });
    await pressTake();
    await released();
    expect(mockPicker.launchCameraAsync).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1); // cancelled: nothing to say
    mockPicker.launchCameraAsync.mockResolvedValueOnce({ canceled: false, assets: [{}] }); // no file, no picture
    await pressTake();
    await released();
    said(/couldn't be opened/);
    mockTake.mockResolvedValueOnce(undefined);
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-capture")); });
    said(/didn't take the photo/);
    expect(decodes()).toBe(0);
    jest.restoreAllMocks();
  });

  test("Take photo: a second tap does nothing, and another session while iOS asks or the camera is open sends nothing (#334)", async () => {
    mockFetch.mockResolvedValue(GOOD);
    mockPicker.launchCameraAsync.mockClear();
    mockPicker.requestCameraPermissionsAsync.mockReset();
    const asked = deferred();
    mockPicker.requestCameraPermissionsAsync.mockImplementationOnce(() => asked.promise);
    await open();
    await act(async () => {
      void fireEvent.press(screen.getByTestId("scan-take-photo"));
      void fireEvent.press(screen.getByTestId("scan-take-photo"));
    });
    expect(mockPicker.requestCameraPermissionsAsync).toHaveBeenCalledTimes(1);
    await act(async () => { bumpAuthGeneration(); }); // the acting dealership switched while iOS asked
    await act(async () => { asked.resolve({ granted: true }); });
    await released();
    expect(mockPicker.launchCameraAsync).not.toHaveBeenCalled();

    mockPicker.requestCameraPermissionsAsync.mockResolvedValue({ granted: true });
    const taken = deferred();
    mockPicker.launchCameraAsync.mockImplementationOnce(() => taken.promise);
    await pressTake();
    await released();
    expect(mockPicker.launchCameraAsync).toHaveBeenCalledTimes(1);
    await act(async () => { bumpAuthGeneration(); }); // and again while the camera was open
    await act(async () => { taken.resolve({ canceled: false, assets: [{ uri: "file:///t.jpg", width: 3024, height: 4032 }] }); });
    expect(decodes()).toBe(0);
    expect(screen.queryByTestId("disc-sheet")).toBeNull();
    jest.restoreAllMocks();
  });

  test("zoom steps 1x, 2x, 3x on the camera, and the camera focuses continuously (#268)", async () => {
    await open();
    expect(mockCamera.zoom).toBe(0);
    expect(mockCamera.autofocus).toBe("off"); // expo-camera's continuous autofocus ("on" focuses once and locks)
    expect(screen.getByTestId("scan-zoom").props.accessibilityLabel).toBe("Zoom 1x. Tap for 2x");
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-zoom")); });
    expect(mockCamera.zoom).toBe(0.25);
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-zoom")); });
    expect(mockCamera.zoom).toBe(0.4);
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-zoom")); });
    expect(mockCamera.zoom).toBe(0);
    jest.restoreAllMocks();
  });

  test("Capture takes a full-quality photo and sends the circle's square, at most 2400 px, at JPEG 0.9 (#269)", async () => {
    mockFetch.mockResolvedValue(GOOD);
    await open();
    // A 400x650 camera area: the circle is at (200, 273), 125 across.
    await act(async () => { await fireEvent(screen.getByTestId("scan-camera-area"), "layout", { nativeEvent: { layout: { width: 400, height: 650 } } }); });
    // A 12 MP portrait photo (~3 MB at the old quality 0.8): its circle's square is ~2171 px, sent as it is (~1.5 MB).
    mockTake.mockResolvedValueOnce({ uri: "file:///12mp.jpg", width: 3024, height: 4032 });
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-capture")); });
    expect(mockTake).toHaveBeenCalledWith({ quality: 1 });
    const [uri, actions, save] = mockManipulate.mock.calls[0];
    expect(uri).toBe("file:///12mp.jpg");
    expect(actions).toHaveLength(1); // cropped, not resized
    expect(actions[0].crop.width).toBeCloseTo(2171, -1);
    expect(actions[0].crop.height).toBe(actions[0].crop.width);
    expect(actions[0].crop.originX + actions[0].crop.width / 2).toBeCloseTo(1512, -1); // centred on the circle
    expect(save).toEqual({ compress: 0.9, format: "jpeg", base64: true });
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ image_base64: "data:image/jpeg;base64,U0hBUlA=" });
    // A 50 MP photo (which the server refused): its square, ~4400 px, comes down to 2400.
    await fireEvent.press(screen.getByTestId("scan-rescan"));
    mockTake.mockResolvedValueOnce({ uri: "file:///50mp.jpg", width: 6120, height: 8160 });
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-capture")); });
    expect(mockManipulate.mock.calls[1][1][1]).toEqual({ resize: { width: 2400, height: 2400 } });
    jest.restoreAllMocks();
  });

  test("an uploaded photo over 2400 px is brought down to 2400 on its long edge; a smaller one goes as it is (#269)", async () => {
    mockFetch.mockResolvedValue(GOOD);
    mockPicker.launchImageLibraryAsync.mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///big.jpg", width: 4000, height: 3000, base64: "QklH" }] });
    await open();
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-upload")); });
    expect(mockManipulate).toHaveBeenCalledWith("file:///big.jpg", [{ resize: { width: 2400, height: 1800 } }], expect.objectContaining({ compress: 0.9 }));
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ image_base64: "data:image/jpeg;base64,U0hBUlA=" });
    await fireEvent.press(screen.getByTestId("scan-rescan"));
    mockPicker.launchImageLibraryAsync.mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///small.jpg", width: 2000, height: 1500, base64: "U01BTEw=" }] });
    await act(async () => { await fireEvent.press(screen.getByTestId("scan-upload")); });
    expect(mockManipulate).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toEqual({ image_base64: "data:image/jpeg;base64,U01BTEw=" });
    jest.restoreAllMocks();
  });

  describe("a VIN read from the printed text (#266)", () => {
    const OCR = { ...GOOD, raw: null, source: "ocr", vin_needs_confirmation: true, vin_checks: { wmi_matches_make: false } };
    const upload = async () => {
      mockPicker.launchImageLibraryAsync.mockResolvedValueOnce({ canceled: false, assets: [{ base64: "AAAA" }] });
      await act(async () => { await fireEvent.press(screen.getByTestId("scan-upload")); });
    };

    test("holds Continue until the dealer confirms it (after an edit), and says when it doesn't fit the make", async () => {
      mockFetch.mockResolvedValue(OCR);
      await open();
      await upload();
      expect(screen.getByText("Check this VIN against the disc")).toBeTruthy();
      expect(screen.getByTestId("vin-value").props.children).toBe(GOOD.parsed.vin);
      expect(screen.getByTestId("vin-make-warning").props.children).toBe("The VIN doesn't look like a Toyota — check it");
      expect(screen.getByTestId("scan-continue").props.accessibilityState).toEqual({ disabled: true });
      expect(screen.getByTestId("scan-continue").props.accessibilityLabel).toBe("Check the VIN first, then carry on");
      await act(async () => { await fireEvent.press(screen.getByTestId("scan-continue")); });
      await flush();
      expect(mockRouter.replace).not.toHaveBeenCalled();
      expect(mockRouter.push).not.toHaveBeenCalled();
      await act(async () => { await fireEvent.press(screen.getByTestId("vin-edit")); });
      await act(async () => { await fireEvent.changeText(screen.getByTestId("vin-input"), "ahtkb3cd70261457"); }); // one short
      expect(screen.getByTestId("vin-ok").props.accessibilityState).toEqual({ disabled: true });
      await act(async () => { await fireEvent.changeText(screen.getByTestId("vin-input"), "ahtkb3cd702614574"); });
      await act(async () => { await fireEvent.press(screen.getByTestId("vin-ok")); });
      expect(screen.queryByTestId("vin-check")).toBeNull();
      await act(async () => { await fireEvent.press(screen.getByTestId("scan-continue")); });
      await flush();
      expect(mockRouter.push).toHaveBeenCalledWith(expect.stringMatching(/^\/submit\?scan=\w+$/));
      jest.restoreAllMocks();
      expect((await takeScan("u1", "submit"))?.parsed?.vin).toBe("AHTKB3CD702614574"); // the corrected VIN goes on
    });

    test("no warning when the prefix fits or is unknown; nothing to confirm when the server doesn't ask", async () => {
      mockFetch.mockResolvedValue({ ...OCR, vin_checks: { wmi_matches_make: null } });
      await open();
      await upload();
      expect(screen.getByTestId("vin-check")).toBeTruthy();
      expect(screen.queryByTestId("vin-make-warning")).toBeNull();
      await fireEvent.press(screen.getByTestId("scan-rescan"));
      mockFetch.mockResolvedValue({ ...GOOD, source: "ocr" }); // an older server: no vin_needs_confirmation
      await upload();
      expect(screen.queryByTestId("vin-check")).toBeNull();
      expect(screen.getByTestId("scan-continue").props.accessibilityState).toEqual({ disabled: false });
      jest.restoreAllMocks();
    });
  });

  describe("how the scan ended is measured once per visit (#261)", () => {
    const results = () => mockRecord.mock.calls.map(([e]) => e.result);
    const upload = async () => {
      mockPicker.launchImageLibraryAsync.mockResolvedValueOnce({ canceled: false, assets: [{ base64: "AAAA" }] });
      await act(async () => { await fireEvent.press(screen.getByTestId("scan-upload")); });
    };

    test("a live read, once, however often the camera calls back; Continue and leaving add nothing", async () => {
      mockFetch.mockResolvedValue(GOOD);
      await open();
      await act(async () => {
        mockCamera.onBarcodeScanned({ data: "%MVL1CC%" });
        mockCamera.onBarcodeScanned({ data: "%MVL1CC%" });
      });
      await act(async () => { await fireEvent.press(screen.getByTestId("scan-continue")); }); // the scan's success was the read
      await flush();
      await screen.unmount();
      await flush();
      expect(results()).toEqual(["live"]);
      const [event] = mockRecord.mock.calls[0];
      expect(Object.keys(event).sort()).toEqual(["ms_to_result", "result", "stream"]); // nothing about the disc
      expect(event.ms_to_result).toBeGreaterThanOrEqual(5000); // opened 5 s before the read
      expect(event.stream).toBeNull(); // the app's camera: no stream size
      expect(JSON.stringify(mockRecord.mock.calls)).not.toMatch(/AHTKB3CD|CA 482|TOYOTA|base64/);
      jest.restoreAllMocks();
    });

    test("Capture, Upload and a text read are told apart", async () => {
      for (const [press, answer, result] of [
        ["capture", GOOD, "photo"], ["upload", GOOD, "upload"], ["upload", { ...GOOD, source: "ocr" }, "ocr"]] as const) {
        mockRecord.mockReset();
        mockFetch.mockResolvedValue(answer);
        mockTake.mockResolvedValueOnce({ uri: "file:///p.jpg", width: 1000, height: 1000 });
        await open();
        if (press === "upload") await upload();
        else await act(async () => { await fireEvent.press(screen.getByTestId("scan-capture")); });
        await screen.unmount();
        await flush();
        expect(results()).toEqual([result]);
        jest.restoreAllMocks();
      }
    });

    test("Re-scan records nothing and the visit stays measured once", async () => {
      mockFetch.mockResolvedValue(GOOD);
      await open();
      await upload();
      await fireEvent.press(screen.getByTestId("scan-rescan"));
      await upload();
      await fireEvent.press(screen.getByTestId("scan-rescan"));
      await screen.unmount(); // left after a Re-scan: not "cancelled"
      await flush();
      expect(results()).toEqual(["upload"]);
      jest.restoreAllMocks();
    });

    test("leaving without a disc is cancelled; Enter details manually is manual; each once", async () => {
      await open();
      await screen.unmount();
      await flush();
      expect(results()).toEqual(["cancelled"]);
      mockRecord.mockReset();
      await open();
      await fireEvent.press(screen.getByTestId("scan-manual"));
      await screen.unmount();
      await flush();
      expect(results()).toEqual(["manual"]);
      jest.restoreAllMocks();
    });

    /** What signing in as someone else does: the account changes and so does the session generation (src/api.ts). */
    const switchTo = async (user: any) => {
      mockUser = user;
      await act(async () => { bumpAuthGeneration(); });
      await screen.rerender(<ScanRedesign />);
    };

    test("another account signing in starts a new visit: nothing is sent for the last one, before or after", async () => {
      mockFetch.mockResolvedValue(GOOD);
      await open();
      await switchTo({ id: "u2", role: "dealer", dealership_id: "D2" }); // switched while scanning, no disc yet
      await flush();
      expect(results()).toEqual([]); // u1's visit dropped, not "cancelled" under u2
      await upload();
      expect(results()).toEqual(["upload"]); // u2's own visit, not suppressed by anything before
      expect(mockRecord.mock.calls[0][1]).toEqual({ generation: authGeneration() }); // apiFetch sends it only under this
      await switchTo({ id: "u1", role: "dealer", dealership_id: "D1" }); // A → B → A: still a new session
      await upload();
      expect(results()).toEqual(["upload", "upload"]); // u2's success doesn't hide this one
      await switchTo(null); // signed out, then the screen goes
      await screen.unmount();
      await flush();
      expect(results()).toEqual(["upload", "upload"]); // nothing sent without the session the visit began under
      jest.restoreAllMocks();
    });

    test("left, then signed out or switched before the leave is measured: nothing is sent", async () => {
      await open();
      jest.useFakeTimers(); // the leave is measured on a timer: run it only after the switch, whatever the machine's speed
      try {
        await screen.unmount();
        expect(results()).toEqual([]); // not yet
        bumpAuthGeneration(); // before the tick that would record "cancelled"
        jest.runOnlyPendingTimers();
      } finally {
        jest.useRealTimers();
      }
      expect(results()).toEqual([]);
      jest.restoreAllMocks();
    });

    test("a photo picked, or a decode answered, after another session began is never shown, sent or measured", async () => {
      const picked = deferred();
      mockPicker.launchImageLibraryAsync.mockImplementationOnce(() => picked.promise);
      mockFetch.mockResolvedValue(GOOD);
      await open();
      await act(async () => { void fireEvent.press(screen.getByTestId("scan-upload")); }); // the picker stays open
      await act(async () => { bumpAuthGeneration(); }); // same user: the acting dealership switched meanwhile
      await act(async () => { picked.resolve({ canceled: false, assets: [{ base64: "AAAA" }] }); });
      expect(decodes()).toBe(0); // the photo isn't sent under the new dealership
      expect(screen.queryByTestId("disc-sheet")).toBeNull();
      expect(results()).toEqual([]);

      const answer = deferred(); // now a decode in flight across a session renewal (A -> A)
      mockFetch.mockImplementationOnce(() => answer.promise);
      await upload();
      const asked = mockFetch.mock.calls.find(([p]) => p === DECODE)![1];
      expect(asked.generation).toBe(authGeneration()); // apiFetch sends it only under this session
      await act(async () => { bumpAuthGeneration(); });
      await act(async () => { answer.resolve(GOOD); });
      expect(screen.queryByTestId("disc-sheet")).toBeNull(); // the old answer lands nowhere
      expect(results()).toEqual([]);

      await upload(); // the new visit works as normal, and is measured once
      expect(screen.getByTestId("disc-sheet")).toBeTruthy();
      expect(results()).toEqual(["upload"]);
      expect(mockRecord.mock.calls[0][1].generation).toBe(authGeneration());
      jest.restoreAllMocks();
    });

    test("a group manager switching the acting dealership starts a new visit (same user)", async () => {
      mockFetch.mockResolvedValue(GOOD);
      await open();
      await upload();
      const first = mockRecord.mock.calls[0][1].generation;
      await act(async () => { bumpAuthGeneration(); }); // setActingDealership bumps the generation (src/api.ts)
      expect(screen.queryByTestId("disc-sheet")).toBeNull(); // the disc read for the other dealership is cleared
      await upload();
      expect(results()).toEqual(["upload", "upload"]); // a new visit, for the other dealership
      expect(mockRecord.mock.calls[1][1].generation).toBe(authGeneration());
      expect(mockRecord.mock.calls[1][1].generation).not.toBe(first);
      jest.restoreAllMocks();
    });

    test("StrictMode's rehearsal unmount isn't a cancelled scan; the visit is still measured once", async () => {
      mockFetch.mockResolvedValue(GOOD);
      await render(<StrictMode><ScanRedesign /></StrictMode>);
      await act(async () => {});
      jest.spyOn(Date, "now").mockReturnValue(Date.now() + 5000);
      await flush();
      expect(results()).toEqual([]);
      await upload();
      await screen.unmount();
      await flush();
      expect(results()).toEqual(["upload"]);
      jest.restoreAllMocks();
    });
  });

  test("camera permission denied: no camera, Capture and Enter details manually remain", async () => {
    mockPermission = { granted: false, canAskAgain: false };
    mockCamera = {};
    await open();
    expect(mockCamera.onBarcodeScanned).toBeUndefined();
    expect(screen.getByTestId("scan-capture")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("scan-manual"));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.push).toHaveBeenCalledWith(expect.stringMatching(/^\/submit\?new=\w+$/)); // an empty form (#1499)
    jest.restoreAllMocks();
  });
});
