/** Partner API in the cockpit and on the admin phone (#1499). */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import * as Clipboard from "expo-clipboard";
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

test("a failed read is not shown as no partners, and Retry reads again", async () => {
  const read = mockFetch.getMockImplementation()!;
  mockFetch.mockRejectedValue(new Error("offline"));
  await open();
  expect(screen.getByText("Couldn't load the partners.")).toBeTruthy();
  expect(screen.queryByText("No partner clients yet")).toBeNull();
  mockFetch.mockImplementation(read);
  await fireEvent.press(screen.getByTestId("partner-retry"));
  await wait();
  expect(screen.getByText("Kay")).toBeTruthy();
  expect(screen.queryByTestId("partner-failed")).toBeNull();
});

const usage = (month: string, amount: number) => ({ client: {}, month, recent_calls: [],
  stats: { successful_lookups: 1, failed_lookups: 0, served_from_cache: 0, outvin_credits_burned: 0, amount_zar: amount } });

test("Usage & Billing opens on this month, says which month the figures are for, and drops an answer for another partner", async () => {
  jest.useFakeTimers({ now: new Date("2026-11-30T22:30:00Z"), doNotFake: ["setTimeout", "setImmediate", "nextTick", "queueMicrotask"] }); // 00:30 on 1 December in South Africa
  try {
    const held: Record<string, () => void> = {};
    answer = (path) => {
      const [, id, month] = path.match(/clients\/(\w+)\/usage\?month=(.*)$/)!;
      const body = usage(month, id === "k" ? 111 : 555);
      return id === "k" && month === "2026-12" ? new Promise((r) => { held[month] = () => r(body); }) : body;
    };
    await open();
    await fireEvent.press(screen.getAllByText("Usage & Billing")[0]); // Kay's December is slow
    await fireEvent.changeText(screen.getByPlaceholderText("YYYY-MM"), "2026-10");
    await fireEvent.press(screen.getByText("Reload"));
    await wait();
    expect(screen.getByText("October 2026")).toBeTruthy();
    expect(screen.getByText("R111")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Close"));
    await fireEvent.press(screen.getAllByText("Usage & Billing")[1]); // Zed
    await wait();
    expect(screen.getByPlaceholderText("YYYY-MM").props.value).toBe("2026-12");
    await act(async () => { held["2026-12"](); });
    expect(screen.getByText("December 2026")).toBeTruthy();
    expect(screen.getByText("R555")).toBeTruthy();
    expect(screen.queryByText("R111")).toBeNull();
  } finally {
    jest.useRealTimers();
  }
});

test("Copy writes the new key to the clipboard on a phone, and says so when it can't", async () => {
  const copy = jest.spyOn(Clipboard, "setStringAsync").mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  answer = () => ({ api_key: "fbp_new" });
  await open();
  await fireEvent.press(screen.getAllByText("Rotate Key")[0]);
  await screen.findByText("fbp_new");
  await fireEvent.press(screen.getByText("Copy"));
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(screen.queryByText("Copied")).toBeNull();
  await fireEvent.press(screen.getByText("Copy"));
  expect(copy).toHaveBeenLastCalledWith("fbp_new");
  expect(screen.getByText("Copied")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a revoked partner is offered Switch on again, which shows its new key", async () => {
  clients = [{ ...clients[0], active: false }];
  answer = () => { clients = [{ ...clients[0], active: true }]; return { api_key: "fbp_back" }; };
  await open();
  expect(screen.queryByText("Rotate Key")).toBeNull();
  await fireEvent.press(screen.getByText("Switch on again"));
  await wait();
  expect(sent()).toEqual([["POST", "/api/admin/partner-clients/k/rotate-key", { restore: true }]]);
  expect(screen.getByText("fbp_back")).toBeTruthy();
  expect(screen.getByText("Rotate Key")).toBeTruthy();
  expect(screen.queryByText("Switch on again")).toBeNull();
});

test("Switch on again that is cancelled, or fails, leaves the partner revoked and shows no key", async () => {
  clients = [{ ...clients[0], active: false }];
  await open();
  jest.spyOn(Alert, "alert").mockImplementationOnce((_title, _message, buttons) => { buttons?.[0].onPress?.(); });
  await fireEvent.press(screen.getByText("Switch on again"));
  await wait();
  expect(sent()).toEqual([]);
  answer = () => { throw new Error("offline"); };
  await fireEvent.press(screen.getByText("Switch on again"));
  await wait();
  expect(sent()).toHaveLength(1);
  expect(screen.getByText("REVOKED")).toBeTruthy();
  expect(screen.queryByText("Copy")).toBeNull();
});

test("the limit on a card is the one the server applies: 0 is unlimited, none saved is 30", async () => {
  await open();
  expect(screen.getAllByText("Unlimited")).toHaveLength(1);
  expect(screen.getByText("30 req/min")).toBeTruthy();
});
