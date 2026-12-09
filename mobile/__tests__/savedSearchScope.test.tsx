import { act, renderHook } from "@testing-library/react-native";
import { beforeEach, expect, it, jest } from "@jest/globals";
import { NO_FILTERS } from "@/src/redesign/give/filters";
import { useSaved } from "@/src/redesign/give/useSaved";
import { bumpAuthGeneration, authGeneration } from "@/src/context/authGeneration";

let mockPending: { method: string; generation: number; resolve: (x: any) => void }[] = [];
jest.mock("@/src/api", () => ({ apiFetch: (_path: string, init: any) => new Promise((resolve) => mockPending.push({ method: init.method ?? "GET", generation: init.generation, resolve })) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { error: jest.fn() } }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "dealer", role: "dealer" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));

const row = { id: "a", name: "Toyota", filters: NO_FILTERS, alerts: false, channels: [] };
beforeEach(() => { mockPending = []; });
it("drops an old generation's list and writes; refuses conflicting same-row presses", async () => {
  const h = await renderHook(() => useSaved(NO_FILTERS, [], null));
  const old = mockPending.shift()!;
  await act(async () => { bumpAuthGeneration(); });
  const next = mockPending.shift()!;
  await act(async () => { old.resolve({ saved_searches: [row] }); });
  expect(h.result.current.rows).toEqual([]);
  await act(async () => { next.resolve({ saved_searches: [row] }); });
  expect(h.result.current.rows).toEqual([row]);
  let write: Promise<boolean>;
  await act(async () => { write = h.result.current.toggle(row); });
  expect(mockPending[0].generation).toBe(authGeneration());
  expect(await h.result.current.remove("a")).toBe(false);
  expect(mockPending).toHaveLength(1);
  const patch = mockPending.shift()!;
  await act(async () => { bumpAuthGeneration(); });
  await act(async () => { patch.resolve({ saved_search: { ...row, alerts: true } }); });
  expect(await write!).toBe(false);
  expect(h.result.current.rows).toEqual([]);
});
