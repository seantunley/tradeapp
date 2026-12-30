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

const { CockpitMenu } = require("@/src/features/admin-shell/CockpitMenu");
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
