/** #687: a car saved for later in Give cover is kept on the server per user; a press shows at once, and is undone with
 *  a message if the server refuses it. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

let mockCalls: { path: string; method: string }[] = [];
let mockFail = false;
const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock("@/src/api", () => ({
  apiFetch: async (path: string, init?: { method?: string }) => {
    mockCalls.push({ path, method: init?.method ?? "GET" });
    if (path === "/api/cover/saved-cars") return { ids: ["a"] };
    if (mockFail) throw new Error("Server error");
    return { saved: init?.method === "PUT" };
  },
}));
jest.mock("@/src/components/feedback/toast", () => ({ toast: mockToast }));

const { useSavedCars } = require("@/src/redesign/give/useSavedCars");

beforeEach(() => { mockCalls = []; mockFail = false; mockToast.success.mockClear(); mockToast.error.mockClear(); });

describe("Save for later (#687)", () => {
  it("loads the saved cars, saves and removes one through the server", async () => {
    const { result } = await renderHook(() => useSavedCars());
    await act(async () => {});
    expect(result.current.has("a")).toBe(true);
    await act(async () => { await result.current.toggle("b"); });
    expect(result.current.has("b")).toBe(true);
    expect(mockCalls).toContainEqual({ path: "/api/cover/saved-cars/b", method: "PUT" });
    expect(mockToast.success).toHaveBeenLastCalledWith("Saved for later");
    await act(async () => { await result.current.toggle("a"); });
    expect(result.current.has("a")).toBe(false);
    expect(mockCalls).toContainEqual({ path: "/api/cover/saved-cars/a", method: "DELETE" });
  });

  it("a refused save is undone and said", async () => {
    const { result } = await renderHook(() => useSavedCars());
    await act(async () => {});
    mockFail = true;
    await act(async () => { await result.current.toggle("c"); });
    expect(result.current.has("c")).toBe(false);
    expect(mockToast.error).toHaveBeenCalled();
  });
});
