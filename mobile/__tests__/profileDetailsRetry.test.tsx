/** Profile's dealership details after a failed load (#1499): Retry reads them again, on the phone and the desktop. */
import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

type Pending = { resolve: (v: unknown) => void; reject: (e: unknown) => void };
let mockPending: Pending[] = [];
let mockDesk = false;
const mockUser: Record<string, unknown> = { id: "u1", email: "d@example.com", role: "dealer", dealer_info: { first_name: "Dave", last_name: "N" } };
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
  return { DetailCard: ({ testID, rows, note, actions }: any) => R.createElement(R.Fragment, null, R.createElement(Text, { testID }, rows.map((r: any) => r.v).join("|")), note,
    actions?.map((a: any) => R.createElement(Text, { key: a.label, testID: `${testID}-${a.label}` }, a.label))),
    NotificationsCard: () => null, SecurityCard: () => null };
});
jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) };
});
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }), useFocusEffect: () => {} }));

const { ProfileRedesign } = require("@/src/redesign/profile/ProfileRedesign");
const { InvoiceDetailsSheet } = require("@/src/features/profile/sections/InvoiceDetailsSheet");
const { InvoiceDetailsCard } = require("@/src/features/profile/sections/InvoiceDetailsCard");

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

const DETAILS = { dealership: { id: "D1", name: "Ann Motors", address: "1 Main Rd", bank_name: "FNB" } };

it.each([[false, 0], [true, 1]])("offers Edit on the address and banking only to a manager: %s (#1613)", async (manager, n) => {
  mockUser.is_manager = manager;
  mockDesk = true;
  const desk = await render(<ProfileRedesign />);
  await fireEvent.press(screen.getByText("Dealership"));
  await act(async () => { mockPending[0].resolve(DETAILS); });
  expect(screen.getByTestId("profile-invoice-Edit")).toBeTruthy(); // the contact person, phone and website are anyone's
  expect(screen.queryAllByTestId("profile-address-Edit")).toHaveLength(n);
  expect(screen.queryAllByTestId("profile-banking-Edit")).toHaveLength(n);
  await desk.unmount();
  mockDesk = false;
  await render(<ProfileRedesign />);
  await act(async () => { mockPending[1].resolve(DETAILS); });
  for (const id of ["invoice", "address", "banking"]) await fireEvent.press(screen.getByTestId(`profile-${id}`));
  expect(screen.getByLabelText("Edit: Company invoice details")).toBeTruthy();
  expect(screen.queryAllByLabelText("Edit: Business address")).toHaveLength(n);
  expect(screen.queryAllByLabelText("Edit: Banking")).toHaveLength(n);
});

it.each([["sheet", InvoiceDetailsSheet], ["card", InvoiceDetailsCard]])("locks a manager's fields in the %s for staff (#1613)", async (_name, Form) => {
  const view = { user: { role: "dealer", is_manager: false }, styles: {}, colors: {}, invoiceForm: {
    address: "1 Main Rd", contact_email: "a@b.example", bank_account_no: "1234", invoice_notes: "30 days", contact_person: "Ann", website: "ann.example" } };
  const { rerender } = await render(<Form view={view} />);
  const open = (value: string) => screen.getByDisplayValue(value).props.editable !== false;
  expect(["1 Main Rd", "a@b.example", "1234", "30 days"].map(open)).toEqual([false, false, false, false]);
  expect(["Ann", "ann.example"].map(open)).toEqual([true, true]);
  expect(screen.getByText("Only a manager at your dealership can change the greyed-out fields.")).toBeTruthy();
  await rerender(<Form view={{ ...view, user: { role: "dealer", is_manager: true } }} />);
  expect(open("1 Main Rd")).toBe(true);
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
