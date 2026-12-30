/** An admin edits their own name and mobile number from their name in the cockpit's menu, and another admin's from
 *  Platform admins (#1610). */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

const mockFetch = jest.fn<(path: string, options?: any) => Promise<any>>();
const mockRefresh = jest.fn(async () => undefined);
jest.mock("@/src/api", () => ({
  ...jest.requireActual<typeof import("@/src/api")>("@/src/api"),
  apiFetch: (path: string, options?: any) => mockFetch(path, options),
}));
jest.mock("@/src/context/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "adm", role: "admin", email: "nia@example.com", dealer_info: { first_name: "Nia", last_name: "Cole", phone: "" } },
    logout: jest.fn(), refreshUser: mockRefresh,
  }),
}));
jest.mock("expo-router", () => ({ useRouter: () => ({ replace: jest.fn(), push: jest.fn() }), usePathname: () => "/" }));
jest.mock("@/src/features/profile/SecuritySection", () => () => null);
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ rewards: false }) }));
jest.mock("expo-video", () => ({ VideoView: () => null }));

const { CockpitMenu } = require("@/src/features/admin-shell/CockpitMenu");
// Loaded here, not inside a test: reading a whole screen's modules counted towards that test's 30 seconds.
const { ProfilePhone } = require("@/src/features/profile/sections/ProfilePhone");
const { HomeHeroAndActions } = require("@/src/features/home/sections/HomeHeroAndActions");
const saves = () => mockFetch.mock.calls.filter(([, o]) => o?.method === "PATCH");

beforeEach(() => {
  mockFetch.mockReset();
  mockFetch.mockResolvedValue({ open: 0 });
  mockRefresh.mockClear();
});

test("the admin's name opens their details; saving sends them and reads the account again", async () => {
  await render(<CockpitMenu active="home" navigate={jest.fn()} />);
  expect(screen.queryByTestId("admin-details-phone")).toBeNull();
  await act(async () => { fireEvent.press(screen.getByTestId("admin-my-details")); });
  expect(screen.getByTestId("admin-details-first").props.value).toBe("Nia");
  await act(async () => { fireEvent.changeText(screen.getByTestId("admin-details-phone"), "082 555 0142"); });
  await act(async () => { fireEvent.press(screen.getByTestId("admin-details-confirm")); });
  expect(saves()).toHaveLength(1);
  expect(saves()[0][0]).toBe("/api/auth/me");
  expect(JSON.parse(saves()[0][1].body)).toEqual({ first_name: "Nia", last_name: "Cole", phone: "082 555 0142" });
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("admin-details-phone")).toBeNull();
});

test("on a phone, the admin's profile opens the same details", async () => {
  const user = { id: "adm", role: "admin", email: "nia@example.com", dealer_info: { first_name: "Nia", last_name: "Cole", phone: "" } };
  const page = await render(<ProfilePhone view={{ user, styles: {}, colors: {}, mode: "dark" } as any} />);
  expect(screen.queryByTestId("admin-details-phone")).toBeNull();
  await act(async () => { fireEvent.press(screen.getByTestId("profile-my-details")); });
  await act(async () => { fireEvent.changeText(screen.getByTestId("admin-details-phone"), "082 555 0142"); });
  await act(async () => { fireEvent.press(screen.getByTestId("admin-details-confirm")); });
  expect(saves()[0][0]).toBe("/api/auth/me");
  expect(screen.queryByTestId("admin-details-phone")).toBeNull();
  // Only an admin has it: anyone else's details are kept by TradeApp.
  await page.rerender(<ProfilePhone view={{ user: { ...user, role: "regional_manager" }, styles: {}, colors: {}, mode: "dark" } as any} />);
  expect(screen.queryByTestId("profile-my-details")).toBeNull();
});

test("the phone Home says which sections are on a computer", async () => {
  await render(<HomeHeroAndActions view={{ styles: {}, colors: {}, quickActions: [] } as any} />);
  expect(screen.getByText("Billing, notifications, operations and the other sections are on a computer.")).toBeTruthy();
});

test("a refused number stays in the dialog with the reason", async () => {
  await render(<CockpitMenu active="home" navigate={jest.fn()} />);
  await act(async () => { fireEvent.press(screen.getByTestId("admin-my-details")); });
  mockFetch.mockRejectedValue(new Error("Enter a mobile number like 082 555 0142"));
  await act(async () => { fireEvent.press(screen.getByTestId("admin-details-confirm")); });
  expect(screen.getByTestId("admin-details-confirm-error")).toBeTruthy();
  expect(mockRefresh).not.toHaveBeenCalled();
});

test("another admin's details are saved to their account, and the list is read again", async () => {
  const { AdminDetailsDialog } = require("@/src/features/admin-users/AdminDetailsDialog");
  const saved = jest.fn();
  const target = { id: "adm2", me: false, name: "Sam Naidoo", first_name: "Sam", last_name: "Naidoo", phone: "082 555 0143" };
  await render(<AdminDetailsDialog target={target} onClose={jest.fn()} onSaved={saved} />);
  expect(screen.getByTestId("admin-details-phone").props.value).toBe("082 555 0143"); // theirs, not mine
  await act(async () => { fireEvent.changeText(screen.getByTestId("admin-details-last"), "Dlamini"); });
  await act(async () => { fireEvent.press(screen.getByTestId("admin-details-confirm")); });
  expect(saves()[0][0]).toBe("/api/admin/staff/adm2");
  expect(JSON.parse(saves()[0][1].body)).toEqual({ first_name: "Sam", last_name: "Dlamini", phone: "082 555 0143" });
  expect(saved).toHaveBeenCalledTimes(1);
  expect(mockRefresh).not.toHaveBeenCalled(); // my own session is untouched
});

test("a help desk user's name and mobile are edited from their row", async () => {
  const { DeskStaff } = require("@/src/features/admin-users/DeskStaff");
  mockFetch.mockResolvedValue({ staff: [{ id: "d1", name: "Pat Smtih", first_name: "Pat", last_name: "Smtih", phone: "",
    email: "pat@example.com", role: "helpdesk_agent", active: true, version: 0 }] });
  await render(<DeskStaff />);
  await act(async () => { fireEvent.press(await screen.findByTestId("desk-edit-d1")); });
  await act(async () => { fireEvent.changeText(screen.getByTestId("admin-details-last"), "Smith"); });
  await act(async () => { fireEvent.press(screen.getByTestId("admin-details-confirm")); });
  expect(saves()[0][0]).toBe("/api/admin/staff/d1");
  expect(JSON.parse(saves()[0][1].body)).toEqual({ first_name: "Pat", last_name: "Smith", phone: "" });
});

test("a regional manager's details are read when Edit is pressed, and the page shows the corrected name", async () => {
  const { RegionalManagersPanel } = require("@/src/features/admin-dealers/RegionalManagersPanel");
  const person = { id: "r1", name: "Lee Jnoes", email: "lee@example.com", office: true, status: "active", mode: "none", manager: false,
    cover: false, provinces: [], direct: [], reporting_group_id: "g1", scope_version: 0, base: "Group office", external_reader: false };
  mockFetch.mockImplementation(async (path: string) => path === "/api/admin/regional-managers/r1"
    ? { dealer_info: { first_name: "Lee", last_name: "Jnoes", phone: "082 555 0145" } } : {});
  const saved = jest.fn();
  await render(<RegionalManagersPanel org={{ id: "g1", name: "North", kind: "group", size: 0 }} sites={[]} initial={person}
    onClose={jest.fn()} onSaved={saved} />);
  await act(async () => { fireEvent.press(screen.getByTestId("regional-edit")); });
  expect(screen.getByTestId("admin-details-phone").props.value).toBe("082 555 0145");
  await act(async () => { fireEvent.changeText(screen.getByTestId("admin-details-last"), "Jones"); });
  await act(async () => { fireEvent.press(screen.getByTestId("admin-details-confirm")); });
  expect(saves()[0][0]).toBe("/api/admin/staff/r1");
  expect(saved).toHaveBeenCalledWith(expect.objectContaining({ id: "r1", name: "Lee Jones" }));
  expect(screen.getByText("Lee Jones")).toBeTruthy();
});
