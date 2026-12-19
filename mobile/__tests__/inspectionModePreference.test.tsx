import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { useInspectionMode } from "@/src/features/submit/inspectionModePreference";

const mockValues = new Map<string, string>();
const mockRead = jest.fn<(key: string, fallback: string) => Promise<string>>();
const mockWrite = jest.fn<(key: string, value: string) => Promise<boolean>>();
jest.mock("@/src/utils/storage", () => ({ storage: {
  getItem: (key: string, fallback: string) => mockRead(key, fallback),
  setItem: (key: string, value: string) => mockWrite(key, value),
} }));
beforeEach(() => {
  mockValues.clear(); mockRead.mockReset(); mockWrite.mockReset();
  mockRead.mockImplementation(async (key, fallback) => mockValues.get(key) ?? fallback);
  mockWrite.mockImplementation(async (key, value) => { mockValues.set(key, value); return true; });
});
const key = (id: string) => "tradeapp.inspection.mode.v1:" + encodeURIComponent(id);
it("defaults to guided, loads a saved choice and keeps account preferences separate", async () => {
  mockValues.set(key("saved-user"), "notes");
  const a = await renderHook(() => useInspectionMode("saved-user"));
  const b = await renderHook(() => useInspectionMode("other-user"));
  expect(a.result.current.mode).toBe("notes");
  expect(b.result.current.mode).toBe("guided");
  await act(async () => { b.result.current.select("notes"); });
  expect(mockWrite).toHaveBeenCalledWith(key("other-user"), "notes");
  expect(mockValues.get(key("saved-user"))).toBe("notes");
  expect(b.result.current.mode).toBe("notes");
});
it("updates mounted settings and inspection together without another read", async () => {
  const a = await renderHook(() => useInspectionMode("shared-user"));
  const b = await renderHook(() => useInspectionMode("shared-user"));
  expect(mockRead).toHaveBeenCalledTimes(1);
  await act(async () => { a.result.current.select("notes"); });
  expect(b.result.current.mode).toBe("notes");
  expect(mockWrite).toHaveBeenCalledTimes(1);
  expect(b.result.current.saving).toBe(false);
  await a.unmount(); await b.unmount();
  const reopened = await renderHook(() => useInspectionMode("shared-user"));
  expect(reopened.result.current.mode).toBe("notes");
});
it("keeps a failed device save as a visible temporary choice and allows retry", async () => {
  const view = await renderHook(() => useInspectionMode("retry-user"));
  mockWrite.mockResolvedValueOnce(false);
  await act(async () => { view.result.current.select("notes"); });
  expect(view.result.current.mode).toBe("notes");
  expect(view.result.current.saveError).toBe(true);
  await act(async () => { view.result.current.select("notes"); });
  expect(view.result.current.saveError).toBe(false);
  expect(mockValues.get(key("retry-user"))).toBe("notes");
});
