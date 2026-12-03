/** Dealer portal redesign (#211), Scan licence disc (#240): one read at a time however often the camera calls back,
 * stale results dropped after Re-scan, nothing offered without a VIN or registration, and the hand-over to Submit
 * taken once and only by the account that scanned. The server's decode is stubbed. */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";

const mockFetch = jest.fn<(path: string, init?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: any) => mockFetch(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "dealer" } }) }));
const mockRouter = { replace: jest.fn(), back: jest.fn(), canGoBack: () => true };
let mockParams: Record<string, string> = {};
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => mockParams }));
let mockPermission: any = { granted: true, canAskAgain: true };
let mockCamera: any = {};
jest.mock("expo-camera", () => ({
  CameraView: (props: any) => { mockCamera = props; return null; },
  useCameraPermissions: () => [mockPermission, jest.fn()],
}));
jest.mock("expo-image-picker", () => ({ launchImageLibraryAsync: jest.fn(), MediaTypeOptions: { Images: "Images" } }));
jest.mock("react-native-svg", () => {
  const { View } = require("react-native");
  return { __esModule: true, default: View, Circle: View, Path: View, Rect: View, Line: View, Defs: View, Pattern: View };
});
jest.mock("@/src/redesign/fonts", () => ({ body: () => ({}), heading: () => ({}), mono: {} }));

// eslint-disable-next-line import/first
import { decodePhoto, stashScan, takeScan, usableDisc } from "@/src/features/scan/discScan";
// eslint-disable-next-line import/first
import { ScanRedesign } from "@/src/redesign/scan/ScanRedesign";

const DECODE = "/api/vehicles/license-disk/decode";
const GOOD = { parsed: { vin: "AHTKB3CD702614573", licenseNumber: "CA 482-913", make: "TOYOTA", model: "HILUX" } };
const decodes = () => mockFetch.mock.calls.filter(([p]) => p === DECODE).length;
const deferred = () => { let resolve!: (v: any) => void; const promise = new Promise<any>((r) => { resolve = r; }); return { promise, resolve }; };

beforeEach(async () => {
  mockFetch.mockReset();
  mockRouter.replace.mockClear();
  mockParams = {};
  mockPermission = { granted: true, canAskAgain: true };
  await AsyncStorage.clear();
});

async function open() {
  await render(<ScanRedesign />);
  await act(async () => {});
  jest.spyOn(Date, "now").mockReturnValue(Date.now() + 5000); // past the settle window after opening
}

describe("hand-over storage", () => {
  test("is taken once, only by the account that scanned, and not when stale", async () => {
    const scan = { raw: "%MVL1CC%", parsed: { vin: "X1" } as any, photo: "data:image/jpeg;base64,AA" };
    await stashScan(scan, "u1");
    expect(await takeScan("u2")).toBeNull(); // another account: removed, never given
    expect(await takeScan("u1")).toBeNull();
    await stashScan(scan, "u1");
    const [a, b] = await Promise.all([takeScan("u1"), takeScan("u1")]);
    expect([a, b].filter(Boolean)).toEqual([scan]); // two readers at once: one gets it
    await stashScan(scan, "u1");
    const later = Date.now() + 11 * 60 * 1000;
    jest.spyOn(Date, "now").mockReturnValue(later);
    expect(await takeScan("u1")).toBeNull();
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
    expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: "/(app)/vehicle/[id]", params: { id: "sub-1", attach: "1" } });
    jest.restoreAllMocks();
    expect((await takeScan("u1"))?.parsed).toEqual(GOOD.parsed);
  });

  test("camera permission denied: no camera, Capture and Enter details manually remain", async () => {
    mockPermission = { granted: false, canAskAgain: false };
    mockCamera = {};
    await open();
    expect(mockCamera.onBarcodeScanned).toBeUndefined();
    expect(screen.getByTestId("scan-capture")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("scan-manual"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/submit");
    jest.restoreAllMocks();
  });
});
