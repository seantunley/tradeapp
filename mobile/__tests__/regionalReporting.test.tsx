/** Regional reporting on one page (#972): every dealership with its results, the chosen one's team, and who needs attention. */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";

import { activeTab } from "@/src/redesign/nav";
import { RegionalOverview } from "@/src/redesign/regional/RegionalOverview";
import { RegionalWorkspace } from "@/src/redesign/regional/RegionalWorkspace";

let mockDesk = true;
let mockAnswer: (path: string) => unknown;
const mockFetch = jest.fn(async (path: string, _init?: unknown) => mockAnswer(path));
const mockLogout = jest.fn(async () => {});
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesk }));
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: unknown) => mockFetch(path, init) }));
jest.mock("expo-router", () => ({
  useFocusEffect: (effect: () => void) => require("react").useEffect(effect, [effect]),
  useRouter: () => ({}), usePathname: () => "/", Link: () => null,
}));
jest.mock("@/src/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "r1", role: "regional_manager", email: "r@test", dealer_info: { first_name: "Rea", last_name: "Nkosi" } }, logout: mockLogout }),
}));
jest.mock("@/src/redesign/profile/cards", () => ({ SecurityCard: () => null }));

const site = (name: string, province = "Gauteng") => ({ id: name, name, province, active_users: 2, groups: [{ name: "North Group" }] });
const result = (submissions: number, deals_done = 0, no_deal = 0) => ({ submissions, priced: submissions, deals_done, no_deal,
  unanswered: submissions - deals_done - no_deal, conversion_pct: deals_done + no_deal ? (100 * deals_done) / (deals_done + no_deal) : null });
const people = [
  { id: "1", dealer_info: { first_name: "Ann", job_title: "Buyer" }, active: true },
  { id: "2", dealer_info: { first_name: "Ben" }, active: false },
  { id: "3", dealer_info: { first_name: "Cas" }, active: false, archived_at: "2026-01-01" }];
const settle = () => act(async () => {});
const asked = (text: string) => mockFetch.mock.calls.filter(([path]) => path.includes(text)).length;
const order = () => screen.getAllByTestId(/^regional-sites-row-/).map((row) => row.props.testID.slice("regional-sites-row-".length));

/** Gamma is on the directory's second page; Beta has no valuations. */
const answer = (path: string) => {
  if (path.includes("/team")) return { next_after: null, users: people };
  if (path.includes("/analytics")) return { active_users: 6, current: result(12, 3, 3), previous: result(5, 1), dealerships: [{ id: "Gamma", name: "Gamma", ...result(9, 1, 3) }, { id: "Alpha", name: "Alpha", ...result(3, 2) }] };
  return path.includes("&after=p2") ? { next_after: null, dealerships: [site("Gamma", "Limpopo")] } : { next_after: "p2", dealerships: [site("Alpha"), site("Beta")] };
};

beforeEach(() => { mockFetch.mockClear(); mockLogout.mockClear(); mockAnswer = answer; mockDesk = true; });

test("every dealership is listed with its results, busiest first, and the headings sort them all", async () => {
  await render(<RegionalOverview />);
  await settle();
  expect(order()).toEqual(["Gamma", "Alpha", "Beta"]); // the second page too, and Beta without any valuations
  expect(asked("status=active")).toBe(2);
  await fireEvent.press(screen.getByTestId("regional-sites-sort-name"));
  expect(order()).toEqual(["Alpha", "Beta", "Gamma"]);
  await fireEvent.press(screen.getByTestId("regional-sites-sort-conversion"));
  expect(order()[2]).toBe("Beta"); // no outcomes, so no conversion: last
});

test("the busiest dealership shows beside the list, with who is suspended or archived, and another can be chosen", async () => {
  await render(<RegionalOverview />);
  await settle();
  expect(asked("team?dealership_id=Gamma")).toBe(1);
  const beside = within(screen.getByTestId("regional-dealership"));
  for (const text of ["Ann", "Buyer", "Suspended", "Archived", "9 of 9", "25%"]) expect(beside.getByText(text)).toBeTruthy();
  await fireEvent.press(screen.getByTestId("regional-quiet-Beta"));
  await settle();
  expect(asked("team?dealership_id=Beta")).toBe(1);
});

test("on the phone a dealership opens over the list, which keeps its search", async () => {
  mockDesk = false;
  await render(<RegionalOverview />);
  await settle();
  await fireEvent.changeText(screen.getByTestId("regional-search"), "gam");
  expect(screen.queryByTestId("regional-site-Alpha")).toBeNull();
  await fireEvent.press(screen.getByTestId("regional-site-Gamma"));
  await settle();
  expect(screen.getByText("Buyer")).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("Close Gamma"));
  expect(screen.queryByTestId("regional-site-Alpha")).toBeNull();
  expect(screen.getByTestId("regional-site-Gamma")).toBeTruthy();
});

test("a failed read shows the reason and no results, and Retry reads again", async () => {
  mockAnswer = (path) => { if (path.includes("/analytics")) throw new Error("Not allowed"); return answer(path); };
  await render(<RegionalOverview />);
  await settle();
  expect(screen.getByText("Not allowed")).toBeTruthy();
  expect(screen.queryByTestId("regional-sites")).toBeNull();
  mockAnswer = answer;
  await fireEvent.press(screen.getByTestId("regional-retry"));
  await settle();
  expect(order()).toHaveLength(3);
});

test("a regional manager keeps their search while in Profile and can sign out everywhere", async () => {
  await render(<RegionalWorkspace />);
  await settle();
  await fireEvent.changeText(screen.getByTestId("regional-search"), "gam");
  await fireEvent.press(screen.getByTestId("regional-nav-profile"));
  await fireEvent.press(screen.getByTestId("regional-sign-out-all"));
  await settle();
  expect(mockFetch).toHaveBeenLastCalledWith("/api/auth/regional-sign-out", { method: "POST" });
  expect(mockLogout).toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId("regional-nav-overview"));
  expect(order()).toEqual(["Gamma"]);
});

test("a regional manager can collapse their menu to its icons and open it again (#1551)", async () => {
  await render(<RegionalWorkspace />);
  await settle();
  await fireEvent.press(screen.getByLabelText("Collapse menu"));
  expect(screen.queryByText("Rea Nkosi")).toBeNull();
  expect(screen.getByLabelText("Signed in as Rea Nkosi")).toHaveTextContent("RN");
  for (const name of ["Overview", "Profile", "Help & support", "Sign out"]) expect(screen.getByLabelText(name)).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("Expand menu"));
  expect(screen.getByText("Rea Nkosi")).toBeTruthy();
});

test("regional reporting sits under More on the phone", () => expect(activeTab("/regional")).toBe("more"));
