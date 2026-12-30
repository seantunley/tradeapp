/** Saving a Give cover search (#1499): a double tap saves it once, and the search the server already had is listed once. */
import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react-native";
import React from "react";

const mockFetch = jest.fn<(path: string, init?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: object) => mockFetch(path, init) }));
jest.mock("@/src/components/feedback/toast", () => ({ ...jest.requireActual<object>("@/src/components/feedback/toast"), toast: { error: jest.fn() } }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));

const { NO_FILTERS } = require("@/src/redesign/give/filters");
const { useSaved } = require("@/src/redesign/give/useSaved");
const { SaveSearch } = require("@/src/redesign/give/SavedSearches");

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

/** Save this search, over the real hook: its saved searches come from `listed`. */
async function open(listed: object, props: object = {}, waiting: object[] = []) {
  mockFetch.mockImplementation((_path, init) => Promise.resolve(init?.method === "PATCH"
    ? { saved_search: { ...stored, ...JSON.parse(init.body) } } : listed));
  const Host = () => {
    const saved = useSaved({ ...NO_FILTERS, q: "golf" }, waiting, null);
    return <SaveSearch g={{ saved, res: [], f: NO_FILTERS, flash: () => {}, setAll: () => {} }} {...props} />;
  };
  await render(<Host />);
  await fireEvent.press(await screen.findByTestId("save-search"));
}

it("suggests a name the server takes, however many filters are on (#1613)", async () => {
  const f = { ...NO_FILTERS, make: ["Mercedes-Benz", "Volkswagen", "Land Rover", "Alfa Romeo", "Mitsubishi", "Haval", "Toyota"], q: "diesel automatic" };
  const save = jest.fn(async () => true);
  await render(<SaveSearch g={{ saved: { rows: [], save, preview: () => null, isCurrent: () => false }, res: [], f, flash: () => {}, setAll: () => {} }} />);
  await fireEvent.press(await screen.findByTestId("save-search"));
  const name = screen.getByDisplayValue(/^Mercedes-Benz/).props.value;
  expect(name.length).toBeLessThanOrEqual(80);
  expect(name).toBe(name.trim());
});

it("corrects the name and channels of a saved search (#1613)", async () => {
  await open({ saved_searches: [stored] });
  await fireEvent.press(await screen.findByLabelText("Edit Polos"));
  await fireEvent.changeText(screen.getByTestId("edit-search-name"), " My Polos ");
  await fireEvent.press(screen.getByTestId("channel-Push"));
  expect(screen.getByText("No messages: new matches only show in Alerts.")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("channel-Email"));
  await fireEvent.press(screen.getByTestId("edit-search-save"));
  const [path, init] = mockFetch.mock.calls.find(([, i]) => i?.method === "PATCH")!;
  expect([path, JSON.parse(init.body)]).toEqual(["/api/cover/saved-searches/s1", { name: "My Polos", channels: ["Email"] }]);
  expect(screen.queryByTestId("edit-search")).toBeNull();
});

it("offers WhatsApp only when it can be sent, and says why a saved WhatsApp choice isn't (#1613)", async () => {
  const why = "WhatsApp alerts aren't available yet.";
  await open({ saved_searches: [{ ...stored, channels: ["WhatsApp"] }], whatsapp_off: why });
  expect(screen.queryByTestId("channel-WhatsApp")).toBeNull();
  expect(screen.getByText(why)).toBeTruthy();
  expect(screen.getByText(/No messages, only shown in Alerts · WhatsApp isn't sent/)).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("Edit Polos"));
  await fireEvent.press(screen.getByTestId("channel-WhatsApp")); // still there to take off, and then gone
  expect(screen.queryByTestId("channel-WhatsApp")).toBeNull();
});

it("offers a preview only when a saved search matches a car (#1613)", async () => {
  const onPing = jest.fn();
  await open({ saved_searches: [stored] }, { onPing }, [{ id: "c1", make_name: "Ford", model_name: "Fiesta" }]);
  expect(screen.queryByTestId("preview-alert")).toBeNull();
  await screen.unmount();
  const polo = { id: "c2", make_name: "Volkswagen", model_name: "Polo" };
  await open({ saved_searches: [stored] }, { onPing }, [polo]);
  await fireEvent.press(await screen.findByTestId("preview-alert"));
  expect(onPing).toHaveBeenCalledWith({ s: stored, car: polo });
});

it("offers WhatsApp when it can reach the dealer", async () => {
  await open({ saved_searches: [], whatsapp_off: null });
  expect(screen.getByTestId("channel-WhatsApp")).toBeTruthy();
  expect(screen.queryByTestId("whatsapp-off")).toBeNull();
});
