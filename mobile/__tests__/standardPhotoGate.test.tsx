import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { useState } from "react";
import { authGeneration, bumpAuthGeneration } from "@/src/context/authGeneration";
import type { PhotoKey } from "@/src/features/submit/options";
const mockApi = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockConfig = jest.fn<() => Promise<{ features: { guided_inspection: boolean } }>>();
jest.mock("@/src/api", () => ({ apiFetch: (...args: unknown[]) => mockApi(...args) }));
jest.mock("@/src/utils/appConfig", () => ({ readAppConfig: () => mockConfig() }));
jest.mock("@/src/features/submit/standardPhotoChecks", () => ({
  ...jest.requireActual<typeof import("@/src/features/submit/standardPhotoChecks")>("@/src/features/submit/standardPhotoChecks"),
  smallInspectionPhoto: async (uri: string) => ({ size: 3, uri }),
  inspectionPhotoDigest: async (blob: { uri: string }) => blob.uri,
}));
import { useStandardPhotoChecks } from "@/src/features/submit/hooks/useStandardPhotoChecks";

const photos = { front_quarter: "", front: "previous", driver_side: "", passenger_side: "", rear: "", interior: "" };
const candidate = "data:image/jpeg;base64,CANDIDATE";
const nonVehicle = { status: "retake", issues: ["not_vehicle"] };
async function setup() {
  const epoch = { current: 0 };
  const h = await renderHook(() => {
    const [accepted, setAccepted] = useState(photos);
    const gate = useStandardPhotoChecks(epoch, accepted);
    return { ...gate, setAccepted };
  });
  const accept = jest.fn();
  const capture = (key: PhotoKey = "front", uri = candidate) => h.result.current.capture(key, uri, epoch.current, authGeneration(), () => {
    accept();
    h.result.current.setAccepted(p => ({ ...p, [key]: uri }));
  });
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
    expect(h.result.current.photoCheckFor("front")).toMatchObject({ uri: "previous", status: "rejected",
      message: "New photo rejected: no vehicle is visible. Retake the required vehicle photograph. Your previous photo is kept." });
    await act(async () => { h.capture(); });
    await act(async () => { h.capture("rear"); });
    expect(h.accept).not.toHaveBeenCalled();
    expect(mockApi).toHaveBeenCalledTimes(1);
    expect(h.result.current.photoCheckFor("rear")?.status).toBe("rejected");
    expect(h.result.current.hasPending()).toBe(false);
  });
  it("rechecks a superseded request that was aborted rather than accepting the cancelled image", async () => {
    let fail!: (e: Error) => void;
    let began!: () => void;
    const started = new Promise<void>(r => { began = r; });
    mockApi.mockImplementationOnce(() => { began(); return new Promise((_r, reject) => { fail = reject; }); });
    mockApi.mockResolvedValueOnce({ status: "ok", issues: [] }).mockResolvedValueOnce(nonVehicle);
    const h = await setup();
    await act(async () => { h.capture(); await started; });
    await act(async () => { h.capture("front", "data:image/jpeg;base64,OTHER"); fail(new Error("aborted")); });
    expect(h.accept).toHaveBeenCalledTimes(1);
    await act(async () => { h.capture(); });
    expect(mockApi).toHaveBeenCalledTimes(3);
    expect(h.accept).toHaveBeenCalledTimes(1);
    expect(h.result.current.photoCheckFor("front")?.status).toBe("rejected");
  });
  it("retains a completed rejected verdict even when the original candidate has been superseded", async () => {
    let finish!: (v: unknown) => void;
    let began!: () => void;
    const started = new Promise<void>(r => { began = r; });
    mockApi.mockImplementationOnce(() => { began(); return new Promise(r => { finish = r; }); });
    mockApi.mockResolvedValueOnce({ status: "ok", issues: [] });
    const h = await setup();
    await act(async () => { h.capture(); await started; });
    await act(async () => { h.capture("front", "data:image/jpeg;base64,OTHER"); finish(nonVehicle); });
    expect(h.accept).toHaveBeenCalledTimes(1);
    await act(async () => { h.capture("rear"); });
    expect(mockApi).toHaveBeenCalledTimes(2);
    expect(h.accept).toHaveBeenCalledTimes(1);
    expect(h.result.current.photoCheckFor("rear")?.status).toBe("rejected");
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
  it("blocks duplicate camera shots locally even when external checks are off", async () => {
    mockConfig.mockResolvedValue({ features: { guided_inspection: false } });
    const h = await setup();
    await act(async () => { h.capture("rear", "previous"); });
    expect(h.result.current.photoCheckFor("rear")?.status).toBe("duplicate");
    expect(h.accept).not.toHaveBeenCalled();
    expect(mockConfig).not.toHaveBeenCalled();
    expect(mockApi).not.toHaveBeenCalled();
  });
  it("discards a late camera verdict while a selected gallery file is still converting", async () => {
    let finish!: (v: unknown) => void;
    let began!: () => void;
    const started = new Promise<void>(r => { began = r; });
    mockApi.mockImplementation(() => { began(); return new Promise(r => { finish = r; }); });
    const h = await setup();
    await act(async () => { h.capture(); await started; });
    await act(async () => { h.result.current.cancelCamera("front"); });
    await act(async () => { finish({ status: "ok", issues: [] }); });
    expect(h.accept).not.toHaveBeenCalled();
    expect(h.result.current.photoCheckFor("front")).toBeUndefined();
    expect(h.result.current.hasPending()).toBe(false);
  });
  it("a gallery replacement clears the pending camera result and permits identical uploads", async () => {
    let finish!: (v: unknown) => void;
    let began!: () => void;
    const started = new Promise<void>(r => { began = r; });
    mockApi.mockImplementation(() => { began(); return new Promise(r => { finish = r; }); });
    const h = await setup();
    await act(async () => { h.capture(); await started; });
    await act(async () => {
      h.result.current.replaceUnchecked("front", candidate);
      h.result.current.replaceUnchecked("rear", candidate);
      h.result.current.setAccepted({ ...photos, front: candidate, rear: candidate });
    });
    expect(h.result.current.hasPending()).toBe(false);
    await act(async () => { finish({ status: "ok", issues: [] }); });
    expect(h.accept).not.toHaveBeenCalled();
    expect(mockApi).toHaveBeenCalledTimes(1);
    expect(h.result.current.photoCheckFor("front")).toBeUndefined();
    expect(h.result.current.photoCheckFor("rear")).toBeUndefined();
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
