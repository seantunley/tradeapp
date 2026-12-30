/** An admin edits their own name and mobile number from their name in the cockpit's menu (#1610). */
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
  expect(screen.queryByTestId("my-details-phone")).toBeNull();
  await act(async () => { fireEvent.press(screen.getByTestId("admin-my-details")); });
  expect(screen.getByTestId("my-details-first").props.value).toBe("Nia");
  await act(async () => { fireEvent.changeText(screen.getByTestId("my-details-phone"), "082 555 0142"); });
  await act(async () => { fireEvent.press(screen.getByTestId("my-details-confirm")); });
  expect(saves()).toHaveLength(1);
  expect(saves()[0][0]).toBe("/api/auth/me");
  expect(JSON.parse(saves()[0][1].body)).toEqual({ first_name: "Nia", last_name: "Cole", phone: "082 555 0142" });
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("my-details-phone")).toBeNull();
});

test("a refused number stays in the dialog with the reason", async () => {
  await render(<CockpitMenu active="home" navigate={jest.fn()} />);
  await act(async () => { fireEvent.press(screen.getByTestId("admin-my-details")); });
  mockFetch.mockRejectedValue(new Error("Enter a mobile number like 082 555 0142"));
  await act(async () => { fireEvent.press(screen.getByTestId("my-details-confirm")); });
  expect(screen.getByTestId("my-details-confirm-error")).toBeTruthy();
  expect(mockRefresh).not.toHaveBeenCalled();
});
