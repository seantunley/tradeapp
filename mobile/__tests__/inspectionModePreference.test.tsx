import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { useInspectionMode } from "@/src/features/submit/inspectionModePreference";
import { apiFetch } from "@/src/api";
import { bumpAuthGeneration } from "@/src/context/authGeneration";

jest.mock("@/src/api", () => ({ apiFetch: jest.fn() }));
jest.mock("@/src/utils/storage", () => ({ storage: {
  setItem: async () => true,
  getItem: async (key: string, fallback: string) => key.endsWith(":old") ? "notes" : fallback,
} }));
const request = jest.mocked(apiFetch);
beforeEach(() => { request.mockReset(); });
it("uses this phone's saved mode until a dealer has an account choice", async () => {
  request.mockResolvedValueOnce({ mode: null }).mockResolvedValueOnce({ mode: "guided" });
  const a = await renderHook(() => useInspectionMode("old"));
  expect(a.result.current.mode).toBe("notes");
  await a.unmount();
  const b = await renderHook(() => useInspectionMode("old"));
  expect(b.result.current.mode).toBe("guided");
});
it("shares a mode update and writes only the field the dealer changed", async () => {
  request.mockResolvedValue({ mode: "guided" });
  const a = await renderHook(() => useInspectionMode("shared"));
  const b = await renderHook(() => useInspectionMode("shared"));
  request.mockResolvedValueOnce({ mode: "notes" });
  await act(async () => { a.result.current.select("notes"); });
  expect(b.result.current.mode).toBe("notes");
  expect(request).toHaveBeenLastCalledWith("/api/inspection/preferences",
    expect.objectContaining({ method: "PATCH", body: JSON.stringify({ mode: "notes" }) }));
});
it("keeps a failed mode save temporary and permits retry", async () => {
  request.mockResolvedValueOnce({ mode: null }).mockRejectedValueOnce(new Error()).mockResolvedValueOnce({ mode: "notes" });
  const view = await renderHook(() => useInspectionMode("retry"));
  await act(async () => { view.result.current.select("notes"); });
  expect(view.result.current.mode).toBe("notes");
  expect(view.result.current.saveError).toBe(true);
  await act(async () => { view.result.current.select("notes"); });
  expect(view.result.current.saveError).toBe(false);
});
it("discards late results across sign-ins and omits an unused nickname", async () => {
  let late!: (data: object) => void;
  request.mockImplementationOnce(() => new Promise(resolve => { late = resolve; }))
    .mockResolvedValue({ address: "none", mode: "notes" });
  const a = await renderHook(() => useInspectionMode("dealer"));
  await act(async () => { bumpAuthGeneration(); });
  await act(async () => { late({ nickname: "Dave", mode: "guided" }); });
  expect(a.result.current.nickname).toBe("");
  expect(a.result.current.mode).toBe("notes");
  await act(async () => {
    await a.result.current.save({ address: "none", nickname: "Dave", language: "auto", detail: "brief", pace: "normal" });
  });
  expect(request.mock.calls.at(-1)?.[1]?.body).not.toContain("Dave");
});
it("does not fetch preferences without an enabled account", async () => {
  await renderHook(() => useInspectionMode(undefined));
  expect(request).not.toHaveBeenCalled();
});
it("keeps a temporary mode when saving other Profile settings until the dealer retries", async () => {
  request.mockResolvedValueOnce({ mode: "guided" }).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ mode: "guided", pace: "slower" }).mockResolvedValueOnce({ mode: "notes", pace: "slower" });
  const view = await renderHook(() => useInspectionMode("edit-pace"));
  await act(async () => { view.result.current.select("notes"); });
  await act(async () => {
    await view.result.current.save({ address: "first", nickname: "", language: "auto", detail: "brief", pace: "slower" });
  });
  expect(view.result.current).toMatchObject({ pace: "slower", mode: "notes", saveError: true });
  await act(async () => { view.result.current.select("notes"); });
  expect(view.result.current).toMatchObject({ pace: "slower", mode: "notes", saveError: false });
});

it("saves a displayed fallback once when the account has no mode", async () => {
  request.mockResolvedValueOnce({ mode: null }).mockResolvedValue({ mode: "guided" });
  const view = await renderHook(() => useInspectionMode("device-only"));
  await act(async () => { view.result.current.select("guided"); });
  await act(async () => { view.result.current.select("guided"); });
  expect(request.mock.calls.filter(([, options]) => options?.method === "PATCH")).toHaveLength(1);
});
