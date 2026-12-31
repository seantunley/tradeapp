import { beforeEach, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import React from "react";
import { BuyerStatus, DirectoryList, ExternalDealers } from "@/src/redesign/ExternalDealers";

let mockActing = "all";
const answer = async (url: string, init: RequestInit) => {
  const branch = (init.headers as Record<string, string> | undefined)?.["X-Dealership-Id"] ?? mockActing;
  if (url.startsWith("/api/external-dealers")) return { enabled: false, items: [
    { id: branch, name: "Buyer " + branch, person: "Jamie", mobile: "0825550000", email: "buyer@example.com" },
  ] };
  return { state: "unrequested", revision: "r1", sale_reason: "Location", enabled: false };
};
const mockRead = jest.fn(answer);
jest.mock("@/src/api", () => ({ apiFetch: (url: string, init: RequestInit) => mockRead(url, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "user", role: "dealer", is_manager: true } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => mockActing }));
jest.mock("@/src/components/feedback/dialog", () => ({ dialog: { confirm: async () => true } }));
jest.mock("expo-router", () => ({ useLocalSearchParams: () => ({}), useRouter: () => ({}) }));
jest.mock("@/src/redesign/Page", () => ({ Page: ({ children }: React.PropsWithChildren) => children, PageHead: () => null }));

beforeEach(() => {
  mockRead.mockReset().mockImplementation(answer);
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

it("removes a linked buyer, or says what to do when a request waits or was answered (#1613)", async () => {
  const { toast } = require("@/src/components/feedback/toast");
  const info = jest.spyOn(toast, "info").mockImplementation(() => {});
  const saved = { revision: "r1", request_id: "q1", enabled: true, buyer: { name: "Bayview", email: "b@example.com", mobile: "082" } };
  const show = async (state: string) => {
    mockRead.mockImplementation(async () => ({ ...saved, state }) as never);
    const view = await render(<BuyerStatus id="car" vehicleDealershipId="B" choose={jest.fn()} reopen={async () => true} />);
    await fireEvent.press(await screen.findByTestId("remove-buyer"));
    return view;
  };
  const posts = () => mockRead.mock.calls.filter(([, init]) => init.method === "POST");
  for (const [state, title] of [["pending", "Withdraw the request first"], ["matched", "This buyer already replied"]]) {
    const view = await show(state);
    expect(info).toHaveBeenLastCalledWith(title, expect.any(String));
    await view.unmount();
  }
  expect(posts()).toHaveLength(0);
  await show("withdrawn");
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect(JSON.parse(posts()[0][1].body as string)).toEqual({ action: "remove", revision: "r1", request_id: "q1" });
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
