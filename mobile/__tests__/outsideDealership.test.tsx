import { beforeEach, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";
import { BuyerStatus, DirectoryList, ExternalDealers } from "@/src/redesign/ExternalDealers";

let mockActing = "all";
const mockRead = jest.fn(async (url: string, init: RequestInit) => {
  const branch = (init.headers as Record<string, string> | undefined)?.["X-Dealership-Id"] ?? mockActing;
  if (url.startsWith("/api/external-dealers")) return { enabled: false, items: [
    { id: branch, name: "Buyer " + branch, person: "Jamie", mobile: "0825550000", email: "buyer@example.com" },
  ] };
  return { state: "unrequested", revision: "r1", sale_reason: "Location", enabled: false };
});
jest.mock("@/src/api", () => ({ apiFetch: (url: string, init: RequestInit) => mockRead(url, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "user", role: "dealer", is_manager: true } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => mockActing }));
jest.mock("@/src/components/feedback/dialog", () => ({ dialog: { confirm: async () => true } }));
jest.mock("expo-router", () => ({ useLocalSearchParams: () => ({}), useRouter: () => ({}) }));
jest.mock("@/src/redesign/Page", () => ({ Page: ({ children }: React.PropsWithChildren) => children, PageHead: () => null }));

beforeEach(() => {
  mockRead.mockClear();
  mockActing = "all";
});

it("lets a group manager correct or reopen the vehicle's sale from All dealerships", async () => {
  const choose = jest.fn();
  const reopen = jest.fn(async () => true);
  await render(<BuyerStatus id="car" vehicleDealershipId="B" choose={choose} reopen={reopen} />);
  await fireEvent.press(await screen.findByText("Add buyer"));
  expect(mockRead).toHaveBeenCalledWith("/api/submissions/car/outside-confirmation",
    expect.objectContaining({ headers: { "X-Dealership-Id": "B" } }));
  expect(choose).toHaveBeenCalledWith("r1", "Location");
  await fireEvent.press(screen.getByTestId("change-outcome"));
  expect(reopen).toHaveBeenCalledWith("r1");
});

it("keys the embedded buyer list by vehicle dealership and respects a single acting dealership", async () => {
  const pick = jest.fn();
  const list = (id: string) => <DirectoryList vehicleDealershipId={id} pick={pick} />;
  await render(list("B"));
  await screen.findByText("Buyer B");
  await screen.rerender(list("C"));
  expect(screen.queryByText("Buyer B")).toBeNull();
  await fireEvent.press(await screen.findByText("Buyer C"));
  expect(pick).toHaveBeenCalledWith(expect.objectContaining({ id: "C" }), false);
  mockActing = "A";
  await screen.rerender(list("C"));
  await screen.findByText("Buyer A");
});

it("keeps archived contacts separate and masks the phone number in the mobile directory", async () => {
  mockActing = "A";
  await render(<ExternalDealers />);
  await screen.findByText("Buyer A");
  expect(screen.getByRole("tab", { name: "Dealer list", selected: true })).toBeTruthy();
  expect(screen.getByRole("tab", { name: "Sales history" })).toBeTruthy();
  expect(screen.getByText("••• 0000")).toBeTruthy();
  expect(screen.queryByText("0825550000")).toBeNull();
  await fireEvent.press(screen.getByTestId("external-archive"));
  expect(screen.queryByTestId("add-external")).toBeNull();
  await screen.findByText("Buyer A");
  expect(mockRead).toHaveBeenLastCalledWith("/api/external-dealers?archived=true&offset=0&q=", expect.anything());
});

it("still requires one dealership in the standalone directory", async () => {
  await render(<ExternalDealers />);
  expect(screen.getByText("Select one dealership first.")).toBeTruthy();
  expect(mockRead).not.toHaveBeenCalled();
});
