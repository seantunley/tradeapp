/** Saving a Give cover search (#1499): a double tap saves it once, and the search the server already had is listed once. */
import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

const mockFetch = jest.fn<(path: string, init?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: object) => mockFetch(path, init) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { error: jest.fn() } }));

const { NO_FILTERS } = require("@/src/redesign/give/filters");
const { useSaved } = require("@/src/redesign/give/useSaved");

const filters = { ...NO_FILTERS, q: "polo" };
const stored = { id: "s1", name: "Polos", filters: { q: "polo" }, channels: ["Push"], alerts: true };
let answer: (value: unknown) => void;
const posts = () => mockFetch.mock.calls.filter(([, init]) => init?.method === "POST").length;

beforeEach(() => {
  mockFetch.mockReset();
  mockFetch.mockImplementation((_path, init) => (init?.method === "POST" ? new Promise((resolve) => { answer = resolve; })
    : Promise.resolve({ saved_searches: [] })));
});

it("a double tap on Save sends and lists the search once", async () => {
  const { result } = await renderHook(() => useSaved(filters, [], null));
  let taps: Promise<boolean[]>;
  await act(async () => { taps = Promise.all([(result.current as any).save("Polos", ["Push"]), (result.current as any).save("Polos", ["Push"])]); });
  expect(posts()).toBe(1);
  expect((result.current as any).saving).toBe(true); // the button is off
  await act(async () => { answer({ saved_search: stored }); });
  expect(await taps!).toEqual([true, false]);
  expect((result.current as any).rows).toEqual([stored]);
  expect((result.current as any).saving).toBe(false);
});

it("lists a search once when the server answers with the one it already had", async () => {
  const { result } = await renderHook(() => useSaved(filters, [], null));
  for (const name of ["Polos", "My Polos"]) {
    let done: Promise<unknown>;
    await act(async () => { done = (result.current as any).save(name, ["Push"]); });
    await act(async () => { answer({ saved_search: { ...stored, name } }); await done; });
  }
  expect((result.current as any).rows.map((s: any) => s.name)).toEqual(["My Polos"]);
});
