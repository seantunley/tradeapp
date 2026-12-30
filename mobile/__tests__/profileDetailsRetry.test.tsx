/** Profile's dealership details after a failed load (#1499): Retry reads them again, on the phone and the desktop. */
import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

type Pending = { resolve: (v: unknown) => void; reject: (e: unknown) => void };
let mockPending: Pending[] = [];
let mockDesk = false;
const mockUser = { id: "u1", email: "d@example.com", role: "dealer", dealer_info: { first_name: "Dave", last_name: "N" } };
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => (path === "/api/my-dealership"
  ? new Promise((resolve, reject) => { mockPending.push({ resolve, reject }); }) : new Promise(() => {})) }));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesk }));
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ loaded: true, billingOff: true }) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("@/src/redesign/TopBar", () => ({ HeaderActions: () => null, Logo: () => null }));
jest.mock("@/src/features/profile/useProfile", () => ({ useProfile: () => ({ user: mockUser, handleLogout: () => {}, referralCode: null }) }));
jest.mock("@/src/features/profile/ProfileModals", () => ({ ProfileModals: () => null }));
jest.mock("@/src/redesign/recon/preference", () => ({ ReconPreference: () => null }));
jest.mock("@/src/redesign/profile/cards", () => {
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const R = jest.requireActual<typeof import("react")>("react");
  return { DetailCard: ({ testID, rows, note }: any) => R.createElement(R.Fragment, null, R.createElement(Text, { testID }, rows.map((r: any) => r.v).join("|")), note),
    NotificationsCard: () => null, SecurityCard: () => null };
});
jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) };
});
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }), useFocusEffect: () => {} }));

const { ProfileRedesign } = require("@/src/redesign/profile/ProfileRedesign");

beforeEach(() => { mockPending = []; });

it.each([["phone", false], ["desktop", true]])("Retry reads the details again after a failed load, on the %s", async (_name, desk) => {
  mockDesk = desk;
  await render(<ProfileRedesign />);
  if (desk) await fireEvent.press(screen.getByText("Dealership"));
  expect(screen.getByText("Loading dealership details…")).toBeTruthy();
  expect(screen.queryByTestId("profile-invoice")).toBeNull(); // nor "Not set" for what is still on its way
  await act(async () => { mockPending[0].reject(new Error("offline")); });
  expect(screen.getByText(/Couldn’t load dealership details/)).toBeTruthy();
  expect(screen.queryByTestId("profile-invoice")).toBeNull(); // never "Not set" for what wasn't read
  await fireEvent.press(screen.getByTestId("profile-details-retry"));
  expect(mockPending).toHaveLength(2);
  expect(screen.queryByTestId("profile-details-retry")).toBeNull(); // one read at a time
  await act(async () => { mockPending[1].resolve({ dealership: { id: "D1", name: "Ann Motors", website: "ann.example" } }); });
  expect(screen.queryByText(/Couldn’t load/)).toBeNull();
  expect(screen.getByTestId("profile-invoice")).toBeTruthy();
});

it.each([["phone", false], ["desktop", true]])("says who changes the details a dealer can't, with the way there, on the %s (#1613)", async (_name, desk) => {
  mockDesk = desk;
  await render(<ProfileRedesign />);
  expect(screen.getByText(/To change your name, mobile number or email, contact/)).toBeTruthy();
  await act(async () => { mockPending[0].resolve({ dealership: { id: "D1", name: "Ann Motors" } }); });
  await fireEvent.press(desk ? screen.getByText("Dealership") : screen.getByTestId("profile-invoice"));
  expect(screen.getByText(/To change the company name or VAT number, contact/)).toBeTruthy();
  await fireEvent.press(screen.getAllByText("TradeApp support")[0]);
  expect(mockPush).toHaveBeenCalledWith("/support");
});
