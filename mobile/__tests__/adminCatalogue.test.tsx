/** Make catalogue in the cockpit: the bulk buttons change only what the list shows, and ask first (#1499). */
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Alert } from "react-native";

const mockFetch = jest.fn<(path: string, o?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, o?: any) => mockFetch(path, o) }));
jest.mock("@/src/components/admin/FlatfileUploader", () => ({ __esModule: true, default: () => null }));

const model = (name: string, enabled = true) => ({ name, enabled, submission_count: 0 });
const make = (name: string, enabled: boolean, models: ReturnType<typeof model>[]) =>
  ({ name, enabled, submission_count: 0, model_count: models.length, models });
let makes: ReturnType<typeof make>[];
let asked: string[] = [];
let agree = true; // the answer to every question: its confirming button, or Cancel
const saves = () => mockFetch.mock.calls.filter(([, o]) => o?.method === "PATCH").map(([, o]) => {
  const { changes: _changes, ...sets } = JSON.parse(o.body);
  return sets;
});
const changes = () => mockFetch.mock.calls.filter(([, o]) => o?.method === "PATCH").map(([, o]) => JSON.parse(o.body).changes);
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
const open = async () => {
  const Screen = require("@/src/components/AdminCatalogueScreen").default;
  await render(<Screen />);
  await screen.findByTestId("catalogue-search");
};
const press = async (id: string) => { await fireEvent.press(screen.getByTestId(id)); await wait(); };

beforeEach(() => {
  asked = [];
  agree = true;
  makes = [make("Kia", true, [model("Rio", false)]), make("Toyota", true, [model("Corolla"), model("Hilux")])];
  mockFetch.mockReset().mockImplementation(async (_p, o) => (o?.method === "PATCH" ? { status: "ok" }
    : { makes, total_makes: makes.length, enabled_makes: makes.filter((m) => m.enabled).length }));
  jest.spyOn(Alert, "alert").mockImplementation((title, message, buttons) => {
    asked.push(`${title} ${message}`);
    buttons?.[agree ? 1 : 0].onPress?.();
  });
});
afterEach(() => { jest.restoreAllMocks(); });

test("Hide these after searching a model hides that model, not its make, and only once confirmed", async () => {
  await open();
  await fireEvent.changeText(screen.getByTestId("catalogue-search"), "corolla");
  agree = false;
  await press("catalogue-deselect-all");
  expect(asked[0]).toMatch(/^Hide 1 model\? Toyota Corolla\. /);
  expect(saves()).toEqual([]);
  agree = true;
  await press("catalogue-deselect-all");
  expect(saves()).toEqual([{ disabled_makes: [], disabled_models: { Kia: ["Rio"], Toyota: ["Corolla"] } }]);
});

test("quick ticks send only what changed, one after another, and the page then shows what the server holds", async () => {
  const answers: (() => void)[] = [];
  mockFetch.mockImplementation(async (_p, o) => (o?.method === "PATCH"
    // Another admin hid Kia meanwhile: the server's answer has it.
    ? new Promise((r) => { answers.push(() => r({ disabled_makes: ["Kia", "Toyota"], disabled_models: {} })); })
    : { makes, total_makes: 2, enabled_makes: 2 }));
  await open();
  await press("catalogue-make-toggle-Toyota");
  await fireEvent.press(screen.getByText("Kia"));
  await press("catalogue-model-toggle-Kia-Rio");
  expect(changes()).toEqual([[{ make: "Toyota", enabled: false }]]); // the second waits for the first
  await act(async () => { answers[0](); });
  await wait();
  expect(changes().at(-1)).toEqual([{ make: "Kia", model: "Rio", enabled: true }]);
  await act(async () => { answers[1](); });
  await wait();
  expect(screen.getByText(/^0 of 2 makes are offered/)).toBeTruthy();
});

test("a failed save is said, and the page goes back to what is stored once the others are answered", async () => {
  let n = 0;
  mockFetch.mockImplementation(async (_p, o) => {
    if (o?.method !== "PATCH") return { makes, total_makes: 2, enabled_makes: 2 };
    if (++n === 1) throw new Error("offline");
    return { disabled_makes: [], disabled_models: {} };
  });
  await open();
  await press("catalogue-make-toggle-Toyota");
  expect(screen.getByText(/^2 of 2 makes are offered/)).toBeTruthy();
  expect(mockFetch.mock.calls.filter(([, o]) => !o)).toHaveLength(2);
});

test("a search that matches the make's name hides the make", async () => {
  await open();
  await fireEvent.changeText(screen.getByTestId("catalogue-search"), "toy");
  await press("catalogue-deselect-all");
  expect(asked[0]).toMatch(/^Hide 1 make\? Toyota\. /);
  expect(saves()[0].disabled_makes).toEqual(["Toyota"]);
});

test("Offer these on the Hidden tab offers the hidden models too, and the tab empties", async () => {
  await open();
  await press("catalogue-show-hidden");
  expect(screen.getByText("Kia")).toBeTruthy();
  await press("catalogue-select-all");
  expect(asked[0]).toMatch(/^Offer 1 model\? Kia Rio\. /);
  expect(saves()).toEqual([{ disabled_makes: [], disabled_models: {} }]);
  expect(screen.queryByText("Kia")).toBeNull();
  expect(screen.getByText("Nothing is hidden")).toBeTruthy();
});

test("offering one model of a hidden make doesn't offer its other models", async () => {
  makes = [make("Toyota", false, [model("Corolla"), model("Hilux")])];
  await open();
  await fireEvent.changeText(screen.getByTestId("catalogue-search"), "corolla");
  await press("catalogue-select-all");
  expect(asked[0]).toMatch(/^Offer 1 model\? Toyota Corolla\. /);
  expect(saves()).toEqual([{ disabled_makes: [], disabled_models: { Toyota: ["Hilux"] } }]);
});

test("Hide all asks first, and a list that is already hidden asks nothing", async () => {
  await open();
  agree = false;
  await press("catalogue-deselect-all");
  expect(asked[0]).toMatch(/^Hide every make\? /);
  expect(saves()).toEqual([]);
  agree = true;
  await press("catalogue-deselect-all");
  expect(saves()).toHaveLength(1);
  await press("catalogue-deselect-all");
  expect(asked).toHaveLength(2);
  expect(saves()).toHaveLength(1);
});
