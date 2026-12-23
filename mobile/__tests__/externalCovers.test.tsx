/** External covers on Covers received (#1478): adding one before the deal is done, its status, and selling to it. */
import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

type Init = { method?: string; body?: string; headers?: Record<string, string> };
const mockApi = jest.fn<(url: string, init: Init) => Promise<unknown>>();
let mockActing: string | null = null;
jest.mock("@/src/api", () => ({ apiFetch: (url: string, init: Init) => mockApi(url, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u", role: "dealer", is_manager: true } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => mockActing }));
jest.mock("@/src/components/feedback/dialog", () => ({ dialog: { confirm: jest.fn(async () => true) } }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() } }));
jest.mock("expo-router", () => ({ useLocalSearchParams: () => ({}), useRouter: () => ({}) }));
jest.mock("@/src/redesign/Page", () => ({ Page: ({ children }: React.PropsWithChildren) => children, PageHead: () => null }));
jest.mock("@/src/redesign/Sheet", () => {
  const { View, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  return { Sheet: ({ open, title, children, actions, testID }: any) => (open ? React.createElement(View, { testID }, React.createElement(Text, null, title), children, actions) : null) };
});
const { useExternalCoverSheets } = require("@/src/redesign/vehicle/ExternalCovers");
const { useExternalCovers } = require("@/src/redesign/vehicle/useExternalCovers");
const { OutcomeSheets } = require("@/src/redesign/vehicle/parts");
const { useOutcome } = require("@/src/redesign/vehicle/useOutcome");

const URL = "/api/submissions/car/external-covers";
const buyer = { id: "b1", version: "v1", name: "Bayview Auto", person: "Jamie", email: "jamie@example.com", mobile: "+27821234567", active: true };
const cover = { id: "c1", amount: 412000, dealer: buyer.name, person: buyer.person, email: buyer.email, mobile: buyer.mobile, buyer, contact: buyer,
  phase: "matched", revision: "r1", created_at: "2026-12-23T08:00:00Z", bought: false };
let answer: { items: object[]; enabled: boolean; open: boolean };
const sub = { id: "car", dealership_id: "B", deal: { done: null } };
const posts = () => mockApi.mock.calls.filter(([, init]) => init.method && init.method !== "GET");

function Covers({ x }: { x: any }) {
  const { Pressable, Text } = require("react-native");
  const sheets = useExternalCoverSheets(x);
  return <>{sheets.add}{sheets.sheets}{x.external.items.map((c: any) =>
    <Pressable key={c.id} testID={`external-cover-${c.id}`} onPress={() => sheets.show(c.id)}><Text>{c.dealer}</Text></Pressable>)}</>;
}

function Page({ manager = true, sale = false }: { manager?: boolean; sale?: boolean }) {
  const external = useExternalCovers(sub, manager, "2026-12-23T08:00:00Z");
  const outcome = useOutcome(sub, () => {}, []);
  return <>
    <Covers x={{ title: "2021 Polo", sub, external }} />
    <OutcomeSheets x={{ title: "2021 Polo", sub, external, outcome }} which={sale ? "sale" : null} onClose={() => {}} />
  </>;
}

beforeEach(() => {
  mockActing = null;
  answer = { items: [], enabled: true, open: true };
  mockApi.mockReset();
  mockApi.mockImplementation(async (_url, init) => init.method ? { ok: true, deal: { done: true } } : answer);
});

it("adds a new outside dealer's cover and asks them to confirm it", async () => {
  await render(<Page />);
  await fireEvent.press(await screen.findByTestId("add-external-cover"));
  await fireEvent.press(screen.getByTestId("external-cover-submit"));
  expect(posts()).toHaveLength(0); // nothing entered yet
  await fireEvent.changeText(screen.getByTestId("external-amount"), "412 000");
  for (const key of ["name", "person", "email", "mobile"] as const) {
    await fireEvent.changeText(screen.getByTestId("external-" + key), buyer[key]);
  }
  await fireEvent.press(screen.getByTestId("external-permission"));
  answer = { ...answer, items: [{ ...cover, phase: "queued" }] };
  await fireEvent.press(screen.getByTestId("external-cover-submit"));
  expect(posts()).toHaveLength(1);
  expect(posts()[0][0]).toBe(URL);
  expect(JSON.parse(posts()[0][1].body!)).toEqual({ amount: 412000, send: true, contact: {
    name: buyer.name, person: buyer.person, email: buyer.email, mobile: buyer.mobile, permission: true } });
  expect(await screen.findByTestId("external-cover-c1")).toBeTruthy();
  expect(screen.queryByTestId("add-external-cover-sheet")).toBeNull();
});

it("changes the amount against the version shown, for the car's own dealership", async () => {
  mockActing = "all";
  answer = { items: [{ ...cover, phase: "review", reason: "price" }], enabled: true, open: true };
  await render(<Page />);
  await fireEvent.press(await screen.findByTestId("external-cover-c1"));
  expect(screen.getByText("The dealer says the amount is wrong.")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("external-cover-amount"));
  await fireEvent.changeText(screen.getByTestId("external-amount"), "400 000");
  await fireEvent.press(screen.getByTestId("external-cover-save-amount"));
  expect(posts()[0][0]).toBe(URL + "/c1");
  expect(posts()[0][1].headers).toEqual({ "X-Dealership-Id": "B" });
  expect(JSON.parse(posts()[0][1].body!)).toEqual({ action: "amount", amount: 400000, send: true, revision: "r1", contact_version: "v1" });
});

it("offers the car's external covers as the buyer, with the dealer and amount filled in", async () => {
  answer = { items: [cover, { ...cover, id: "c2", dealer: "Archived", phase: "archived", buyer: null, contact: null }], enabled: true, open: true };
  await render(<Page sale />);
  await fireEvent.press(await screen.findByTestId("buyer-external-c1"));
  expect(screen.queryByTestId("buyer-external-c2")).toBeNull();
  expect(screen.getByTestId("agreed-price").props.value).toBe("412 000");
  await fireEvent.press(screen.getByText("Better price"));
  await fireEvent.press(screen.getByTestId("outside-review"));
  await act(async () => { fireEvent.press(screen.getByText("Save only")); });
  const [url, init] = posts()[0];
  expect(url).toBe("/api/submissions/car/deal");
  expect(JSON.parse(init.body!)).toMatchObject({ done: true, sold: true, sale_price_zar: 412000, buyer: { kind: "outside" },
    outside: { contact_id: "b1", contact_version: "v1", reason: "Better price", send: false } });
});

it("keeps an edited dealer out of the buyers and shows the new details before asking them", async () => {
  const second = { ...buyer, version: "v2", name: "Second Motors", email: "second@example.com" };
  answer = { items: [{ ...cover, phase: "dealer_changed", buyer: null, contact: second }], enabled: true, open: true };
  await render(<Page sale />);
  await fireEvent.press(await screen.findByTestId("external-cover-c1"));
  expect(screen.queryByTestId("buyer-external-c1")).toBeNull();
  expect(screen.getByText(/They are now Second Motors/)).toBeTruthy();
  await fireEvent.press(screen.getByTestId("external-cover-send"));
  expect(JSON.parse(posts()[0][1].body!)).toEqual({ action: "send", revision: "r1", contact_version: "v2" });
});

it("shows and reads nothing for someone who can't manage the car", async () => {
  await render(<Page manager={false} />);
  expect(screen.queryByTestId("add-external-cover")).toBeNull();
  expect(mockApi).not.toHaveBeenCalled();
});

it("says requests are unavailable and saves without one when sending is off", async () => {
  answer = { items: [], enabled: false, open: true };
  await render(<Page />);
  await fireEvent.press(await screen.findByTestId("add-external-cover"));
  expect(screen.queryByTestId("external-cover-save")).toBeNull();
  expect(screen.getByText(/Confirmation requests are unavailable/)).toBeTruthy();
});
