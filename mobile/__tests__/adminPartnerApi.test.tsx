/** Partner API in the cockpit and on the admin phone (#1499). */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Alert } from "react-native";

const mockFetch = jest.fn<(path: string, o?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, o?: any) => mockFetch(path, o) }));
jest.mock("expo-router", () => ({ router: { push: jest.fn() } }));

let clients: any[];
let answer: (path: string, method: string, body?: any) => any;
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
const open = async () => {
  const Screen = require("@/src/components/AdminPartnerApiScreen").default;
  await render(<Screen />);
  await wait();
};

const sent = () => mockFetch.mock.calls.filter(([, o]) => o?.method).map(([path, o]) => [o.method, path, o.body && JSON.parse(o.body)]);

beforeEach(() => {
  jest.spyOn(Alert, "alert").mockImplementation((_title, _message, buttons) => { buttons?.[1].onPress?.(); }); // agree
  clients = [{ id: "k", name: "Kay", cost_zar_per_lookup: 10, active: true, rate_limit_per_min: 0 },
    { id: "z", name: "Zed", cost_zar_per_lookup: 5, active: true }];
  answer = () => ({});
  mockFetch.mockReset().mockImplementation(async (path, o) =>
    (path === "/api/admin/partner-clients" && !o?.method ? { clients } : answer(path, o?.method || "GET", o?.body && JSON.parse(o.body))));
});

test("a rate or limit that can't be read is never saved as 0, and R10 is ten rand", async () => {
  answer = () => ({ api_key: "fbp_once" });
  await open();
  await fireEvent.press(screen.getByTestId("partner-api-new"));
  await fireEvent.changeText(screen.getByPlaceholderText("Kredo"), "Newco");
  for (const rate of ["", "0", "12.50", "ten"]) {
    await fireEvent.changeText(screen.getByTestId("partner-rate"), rate);
    await fireEvent.press(screen.getByText("Create & Generate Key"));
  }
  await fireEvent.changeText(screen.getByTestId("partner-rate"), "R10");
  await fireEvent.changeText(screen.getByTestId("partner-rate-limit"), "");
  await fireEvent.press(screen.getByText("Create & Generate Key"));
  expect(sent()).toEqual([]);
  await fireEvent.changeText(screen.getByTestId("partner-rate-limit"), "0");
  await fireEvent.press(screen.getByText("Create & Generate Key"));
  await wait();
  expect(sent()).toEqual([["POST", "/api/admin/partner-clients", { name: "Newco", cost_zar_per_lookup: 10, rate_limit_per_min: 0, ip_allowlist: [] }]]);
});

test("Edit corrects a partner's rate, sending only what changed", async () => {
  clients = [{ ...clients[0], cost_zar_per_lookup: 0, ip_allowlist: ["203.0.113.10"], contact_email: "old@kay.example" }];
  await open();
  await fireEvent.press(screen.getByLabelText("Edit Kay"));
  await fireEvent.changeText(screen.getByTestId("partner-rate"), "12");
  await fireEvent.changeText(screen.getByDisplayValue("old@kay.example"), "");
  clients = [{ ...clients[0], cost_zar_per_lookup: 12 }];
  await fireEvent.press(screen.getByText("Save"));
  await wait();
  expect(sent()).toEqual([["PATCH", "/api/admin/partner-clients/k", { cost_zar_per_lookup: 12, contact_email: "" }]]);
  expect(screen.queryByTestId("partner-rate")).toBeNull();
  expect(screen.getByText("R12 / lookup")).toBeTruthy();
});

test("a revoked partner is offered Switch on again, not a new key", async () => {
  clients = [{ ...clients[0], active: false }];
  answer = () => { clients = [{ ...clients[0], active: true }]; return { client: clients[0] }; };
  await open();
  expect(screen.queryByText("Rotate Key")).toBeNull();
  await fireEvent.press(screen.getByText("Switch on again"));
  await wait();
  expect(sent()).toEqual([["PATCH", "/api/admin/partner-clients/k", { active: true }]]);
  expect(screen.getByText("Rotate Key")).toBeTruthy();
  expect(screen.queryByText("Switch on again")).toBeNull();
});

test("the limit on a card is the one the server applies: 0 is unlimited, none saved is 30", async () => {
  await open();
  expect(screen.getAllByText("Unlimited")).toHaveLength(1);
  expect(screen.getByText("30 req/min")).toBeTruthy();
});
