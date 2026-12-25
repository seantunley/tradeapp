/** A dealership's cars for a regional manager, view only (#1054): the way in, the outcomes, paging, one car and back. */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";

import { placeOf } from "@/src/redesign/regional/place";
import { RegionalOverview } from "@/src/redesign/regional/RegionalOverview";

let mockDesk = true;
let mockAnswer: (path: string) => unknown;
const mockFetch = jest.fn(async (path: string, _init?: unknown) => mockAnswer(path));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesk }));
jest.mock("@/src/api", () => ({ ...jest.requireActual<object>("@/src/api"), apiFetch: (path: string, init?: unknown) => mockFetch(path, init) }));
jest.mock("expo-router", () => ({
  useFocusEffect: (effect: () => void) => require("react").useEffect(effect, [effect]),
  useRouter: () => ({}), usePathname: () => "/", Link: () => null,
}));

const result = { submissions: 3, priced: 3, deals_done: 1, no_deal: 1, unanswered: 1, conversion_pct: 50 };
const car = (id: string, outcome: unknown = null, covers = 0) => ({ id, year: 2021, make_name: "Toyota", model_name: `Hilux ${id}`, mileage: 1000,
  created_at: "2026-12-01T08:00:00+00:00", tu_values_trade: 300000, covers, highest_cover_zar: covers ? 310000 : null, outcome });
const deal = { kind: "deal", buyer: "cover", sale_price_zar: 312000 };
const opened = (id: string) => ({ car: { ...car(id, deal), colour: "White", vin: "VIN123", submitted_by_name: "Ann Dlamini", photos: {}, tu_values_retail: 360000 },
  covers: [{ dealership: "West Motors", price_zar: 312000, status: "accepted", placed_at: "2026-12-02T08:00:00+00:00", bought: true },
    { dealership: "East Motors", price_zar: 290000, status: "closed", placed_at: "2026-12-02T09:00:00+00:00" }] });
const answer = (path: string) => {
  if (path.includes("/car?")) return opened(path.split("id=")[1]);
  if (path.includes("/cars?")) {
    if (path.includes("outcome=deal")) return { cars: [car("A", deal, 2)], next_offset: null };
    // A car loaded while paging moved B onto the second page as well.
    return path.includes("offset=2") ? { cars: [car("B"), car("C")], next_offset: null } : { cars: [car("A", deal, 2), car("B")], next_offset: 2 };
  }
  if (path.includes("/team")) return { next_after: null, users: [] };
  if (path.includes("/analytics")) return { active_users: 1, current: result, previous: result, dealerships: [{ id: "North", name: "North", ...result }] };
  return { next_after: null, dealerships: [{ id: "North", name: "North", province: "Gauteng", active_users: 1, groups: [] }] };
};
const settle = () => act(async () => {});
const asked = (text: string) => mockFetch.mock.calls.filter(([path]) => path.includes(text)).length;
const open = async () => { await render(<RegionalOverview />); await settle(); await fireEvent.press(screen.getByTestId("regional-view-cars")); await settle(); };

beforeEach(() => { mockFetch.mockClear(); mockAnswer = answer; mockDesk = true; });

test("the cars open from the dealership, with the newest car beside them, and Back keeps the Overview's search", async () => {
  await render(<RegionalOverview />);
  await settle();
  await fireEvent.changeText(screen.getByTestId("regional-search"), "nor");
  await fireEvent.press(screen.getByTestId("regional-view-cars"));
  await settle();
  expect(asked("cars?dealership_id=North&days=30&outcome=all")).toBe(1);
  const beside = within(screen.getByTestId("regional-car"));
  for (const text of ["West Motors", "Bought the car", "VIN123", "No photos of this car"]) expect(beside.getByText(text)).toBeTruthy();
  expect(beside.getByText(/^Sold for a cover/)).toBeTruthy();
  expect(beside.getByText("Closed")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("regional-cars-back"));
  expect(screen.queryByTestId("regional-cars")).toBeNull();
  expect(screen.getByTestId("regional-search").props.value).toBe("nor");
});

test("more cars load once each, and an outcome reads its own list", async () => {
  await open();
  await fireEvent.press(screen.getByTestId("regional-cars-more"));
  await settle();
  expect(screen.getAllByTestId(/^regional-cars-table-row-/)).toHaveLength(3); // B came twice
  expect(screen.queryByTestId("regional-cars-more")).toBeNull();
  await fireEvent.press(screen.getByTestId("regional-cars-deal"));
  await settle();
  expect(asked("outcome=deal")).toBe(1);
  expect(screen.getAllByTestId(/^regional-cars-table-row-/)).toHaveLength(1);
});

test("on the phone a car opens over the list", async () => {
  mockDesk = false;
  await render(<RegionalOverview />);
  await settle();
  await fireEvent.press(screen.getByTestId("regional-site-North"));
  await settle();
  await fireEvent.press(screen.getByTestId("regional-view-cars"));
  await settle();
  expect(asked("/car?")).toBe(0);
  await fireEvent.press(screen.getByTestId("regional-car-B"));
  await settle();
  expect(asked("/car?id=B")).toBe(1);
  expect(within(screen.getByTestId("regional-car")).getByText("West Motors")).toBeTruthy();
});

test("a car that can no longer be opened says so", async () => {
  mockAnswer = (path) => { if (path.includes("/car?")) throw new Error("Car not found"); return answer(path); };
  await open();
  expect(screen.getByText("Car not found")).toBeTruthy();
});

test("a dealer with regional reporting has no way in to the cars", async () => {
  await render(<RegionalOverview dealer />);
  await settle();
  expect(screen.getByTestId("regional-dealership")).toBeTruthy();
  expect(screen.queryByTestId("regional-view-cars")).toBeNull();
});

test("a refresh on an older car, past the first page, reads its own period and that car (#1538 review)", async () => {
  await render(<RegionalOverview place={placeOf("?dealership=North&cars=1&car=C&days=90")} go={jest.fn()} />);
  await settle();
  expect(asked("analytics?days=90")).toBe(1);
  expect(asked("cars?dealership_id=North&days=90&outcome=all")).toBe(1);
  expect(asked("days=30")).toBe(0);
  expect(screen.queryByTestId("regional-cars-table-row-C")).toBeNull(); // on the second page
  expect(asked("/car?id=C")).toBe(1);
  expect(screen.getByText(/last 90 days/)).toBeTruthy();
});

test("choosing a period changes the address in place", async () => {
  const go = jest.fn();
  await render(<RegionalOverview place={placeOf("")} go={go} />);
  await settle();
  await fireEvent.press(screen.getByTestId("regional-days-60"));
  expect(go).toHaveBeenCalledWith({ days: 60 }, { replace: true });
});

test("a mixed list names the source of each trade value, and an estimate is never TransUnion's (#1538 review)", async () => {
  const estimated = { ...car("B"), tu_values_trade: undefined, value_estimate: { trade: 190000 } };
  mockAnswer = (path) => path.includes("/cars?") ? { cars: [car("A"), estimated], next_offset: null } : answer(path);
  await open();
  const [valued, guessed] = ["A", "B"].map((id) => within(screen.getByTestId(`regional-cars-table-row-${id}`)));
  expect(valued.getByText("TransUnion")).toBeTruthy();
  expect(guessed.getByText("R 190 000")).toBeTruthy();
  expect(guessed.getByText("Estimate")).toBeTruthy();
  expect(within(screen.getByTestId("regional-cars-table")).queryByText("TransUnion trade")).toBeNull();
});
