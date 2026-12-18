import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { authGeneration, bumpAuthGeneration } from "@/src/context/authGeneration";
import type { PhotoKey } from "@/src/features/submit/options";
const mockApi = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockConfig = jest.fn<() => Promise<{ features: { guided_inspection: boolean } }>>();
jest.mock("@/src/api", () => ({ apiFetch: (...args: unknown[]) => mockApi(...args) }));
jest.mock("@/src/utils/appConfig", () => ({ readAppConfig: () => mockConfig() }));
jest.mock("@/src/features/submit/standardPhotoChecks", () => ({
  ...jest.requireActual<typeof import("@/src/features/submit/standardPhotoChecks")>("@/src/features/submit/standardPhotoChecks"),
  smallInspectionPhoto: async () => ({ size: 3 }),
  inspectionPhotoDigest: async () => "same-digest",
}));
import { useStandardPhotoChecks } from "@/src/features/submit/hooks/useStandardPhotoChecks";

const photos = { front_quarter: "", front: "previous", driver_side: "", passenger_side: "", rear: "", interior: "" };
const candidate = "data:image/jpeg;base64,CANDIDATE";
const nonVehicle = { status: "retake", issues: ["not_vehicle"] };
async function setup() {
  const epoch = { current: 0 };
  const h = await renderHook(() => useStandardPhotoChecks(epoch, photos));
  const accept = jest.fn();
  const capture = (key: PhotoKey = "front") => h.result.current.capture(key, candidate, epoch.current, authGeneration(), accept);
  return { ...h, capture, accept, epoch };
}
beforeEach(() => {
  mockApi.mockReset();
  mockConfig.mockReset();
  mockConfig.mockResolvedValue({ features: { guided_inspection: true } });
});
describe("standard vehicle candidate gate", () => {
  it("keeps the prior photo and never calls staging on a rejected image, including repeat and other slot", async () => {
    mockApi.mockResolvedValue(nonVehicle);
    const h = await setup();
    await act(async () => { h.capture(); });
    expect(h.accept).not.toHaveBeenCalled();
    expect(h.result.current.photoCheckFor("front")).toMatchObject({ uri: "previous", status: "rejected" });
    await act(async () => { h.capture(); });
    await act(async () => { h.capture("rear"); });
    expect(h.accept).not.toHaveBeenCalled();
    expect(mockApi).toHaveBeenCalledTimes(1);
    expect(h.result.current.photoCheckFor("rear")?.status).toBe("rejected");
    expect(h.result.current.hasPending()).toBe(false);
  });
  it("does not stage while pending, then stages exactly once on success", async () => {
    let finish!: (v: unknown) => void;
    let began!: () => void;
    const started = new Promise<void>(r => { began = r; });
    mockApi.mockImplementation(() => { began(); return new Promise(r => { finish = r; }); });
    const h = await setup();
    await act(async () => { h.capture(); await started; });
    expect(h.accept).not.toHaveBeenCalled();
    expect(h.result.current.hasPending()).toBe(true);
    await act(async () => { finish({ status: "ok", issues: [] }); });
    expect(h.accept).toHaveBeenCalledTimes(1);
    expect(h.result.current.hasPending()).toBe(false);
  });
  it("discards a late response after auth changes", async () => {
    let finish!: (v: unknown) => void;
    let began!: () => void;
    const started = new Promise<void>(r => { began = r; });
    mockApi.mockImplementation(() => { began(); return new Promise(r => { finish = r; }); });
    const h = await setup();
    await act(async () => { h.capture(); await started; });
    await act(async () => { bumpAuthGeneration(); finish({ status: "ok", issues: [] }); });
    expect(h.accept).not.toHaveBeenCalled();
    expect(h.result.current.hasPending()).toBe(false);
  });
  it("retains ordinary capture when disabled and manual fallback on unavailable service", async () => {
    mockConfig.mockResolvedValue({ features: { guided_inspection: false } });
    const disabled = await setup();
    await act(async () => { disabled.capture(); });
    expect(disabled.accept).toHaveBeenCalledTimes(1);
    expect(mockApi).not.toHaveBeenCalled();
    await disabled.unmount();
    mockConfig.mockResolvedValue({ features: { guided_inspection: true } });
    mockApi.mockRejectedValue(new Error("unavailable"));
    const fallback = await setup();
    await act(async () => { fallback.capture(); });
    expect(fallback.accept).toHaveBeenCalledTimes(1);
  });
});
