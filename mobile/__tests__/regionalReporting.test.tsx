/** Regional reporting in the dealer design (#972): the list, a team, and a regional manager's own short menu. */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { activeTab } from "@/src/redesign/nav";
import { RegionalPages } from "@/src/redesign/regional/RegionalPages";
import { RegionalWorkspace } from "@/src/redesign/regional/RegionalWorkspace";

let mockAnswer: (path: string) => unknown;
const mockFetch = jest.fn(async (path: string, _init?: unknown) => mockAnswer(path));
const mockLogout = jest.fn(async () => {});
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: unknown) => mockFetch(path, init) }));
jest.mock("expo-router", () => ({
  useFocusEffect: (effect: () => void) => require("react").useEffect(effect, [effect]),
  useRouter: () => ({}), usePathname: () => "/", Link: () => null,
}));
jest.mock("@/src/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "r1", role: "regional_manager", email: "r@test", dealer_info: { first_name: "Rea", last_name: "Nkosi" } }, logout: mockLogout }),
}));
jest.mock("@/src/redesign/profile/cards", () => ({ SecurityCard: () => null }));

const list = (names: string[], next: string | null = null) => ({ next_after: next,
  dealerships: names.map((name) => ({ id: name, name, province: "Gauteng", active_users: 2, groups: [{ name: "North Group" }] })) });
const settle = () => act(async () => {});

beforeEach(() => { mockFetch.mockClear(); mockLogout.mockClear(); mockAnswer = () => list(["Alpha", "Beta"]); });

test("the list asks for live dealerships, loads the next page and opens a team", async () => {
  mockAnswer = (path) => path.includes("&after=a1") ? list(["Gamma"]) : list(["Alpha", "Beta"], "a1");
  const go = jest.fn();
  await render(<RegionalPages view={{ tab: "dealerships" }} go={go} />);
  await settle();
  expect(mockFetch.mock.calls[0][0]).toContain("status=active");
  expect(screen.getByText("North Group · view only")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("regional-more"));
  await settle();
  expect(screen.getByText("Alpha")).toBeTruthy(); // the first page stays
  await fireEvent.press(screen.getByTestId("regional-site-Gamma"));
  expect(go).toHaveBeenCalledWith({ tab: "dealerships", site: { id: "Gamma", name: "Gamma" } });
});

test("a failed list shows the reason and no dealerships, and Retry reads it again", async () => {
  mockAnswer = () => { throw new Error("Not allowed"); };
  await render(<RegionalPages view={{ tab: "dealerships" }} go={jest.fn()} />);
  await settle();
  expect(screen.getByText("Not allowed")).toBeTruthy();
  mockAnswer = () => list(["Alpha"]);
  await fireEvent.press(screen.getByTestId("regional-retry"));
  await settle();
  expect(screen.getByText("Alpha")).toBeTruthy();
});

test("a team shows who is active, suspended or archived", async () => {
  mockAnswer = () => ({ next_after: null, users: [
    { id: "1", dealer_info: { first_name: "Ann", job_title: "Buyer" }, active: true },
    { id: "2", dealer_info: { first_name: "Ben" }, active: false },
    { id: "3", dealer_info: { first_name: "Cas" }, active: false, archived_at: "2026-01-01" }] });
  await render(<RegionalPages view={{ tab: "dealerships", site: { id: "A", name: "Alpha" } }} go={jest.fn()} />);
  await settle();
  expect(mockFetch.mock.calls[0][0]).toContain("dealership_id=A");
  for (const text of ["Alpha", "Buyer", "Active", "Suspended", "Archived"]) expect(screen.getByText(text)).toBeTruthy();
});

test("a regional manager has three pages and can sign out everywhere", async () => {
  await render(<RegionalWorkspace />);
  await settle();
  for (const key of ["dealerships", "performance", "security"]) expect(screen.getByTestId(`regional-nav-${key}`)).toBeTruthy();
  await fireEvent.press(screen.getByTestId("regional-nav-security"));
  await fireEvent.press(screen.getByTestId("regional-sign-out-all"));
  await settle();
  expect(mockFetch).toHaveBeenLastCalledWith("/api/auth/regional-sign-out", { method: "POST" });
  expect(mockLogout).toHaveBeenCalled();
});

test("every regional address sits under More on the phone", () => {
  for (const path of ["/regional", "/regional/performance", "/regional/team"]) expect(activeTab(path)).toBe("more");
});
