/** Rewards in the cockpit and on an admin's phone, for when the module is switched on (#440, #1499). */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

const mockFetch = jest.fn<(path: string, o?: any) => Promise<any>>();
const mockWarning = jest.fn();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, o?: any) => mockFetch(path, o) }));
jest.mock("@/src/components/feedback/toast", () => ({ subscribeToasts: () => () => {}, toast: { error: jest.fn(), success: jest.fn(), warning: (...a: unknown[]) => mockWarning(...a) } }));
jest.mock("@/src/components/brand/TradeAppLoading", () => ({ TradeAppLoading: () => null }));

import AdminRewardsScreen from "@/src/components/AdminRewardsScreen";

const REQUEST = { id: "r1", user_id: "u", user_name: "Ann Dealer", requested_email: "ann@dealer.example", points_cost: 10, voucher_value_zar: 500,
  voucher_provider: "Takealot", status: "pending", requested_at: "2026-12-20T10:00:00Z" };
const DEALER = { id: "u", name: "Ann Dealer", email: "ann@dealer.example", active: true, balance: 3 };
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
const server = async (path: string, o?: any) => {
  if (o?.method) return { balance: 1003 };
  if (path.startsWith("/api/admin/reward-redemptions")) return { redemptions: [REQUEST] };
  if (path === "/api/admin/rewards/users") return { users: [DEALER] };
  return { current: [], all_time: [], points_per_voucher: 10 };
};

beforeEach(() => { mockWarning.mockClear(); mockFetch.mockReset().mockImplementation(server); });

test("requests that couldn't be read are not shown as none, and Retry reads them", async () => {
  mockFetch.mockRejectedValue(new Error("offline"));
  await render(<AdminRewardsScreen />);
  await wait();
  expect(screen.queryByText(/all caught up/)).toBeNull();
  mockFetch.mockImplementation(server);
  await fireEvent.press(screen.getByTestId("rewards-retry"));
  await wait();
  expect(screen.getByTestId("redemption-r1")).toBeTruthy();
});

test("points are a plain whole number: 1,000 is refused, never granted as 1", async () => {
  await render(<AdminRewardsScreen />);
  await wait();
  await fireEvent.press(screen.getByTestId("grant-bonus-btn"));
  await wait();
  await fireEvent.press(screen.getByTestId("grant-pick-u"));
  await fireEvent.changeText(screen.getByTestId("grant-reason-input"), "goodwill");
  const granted = () => mockFetch.mock.calls.filter(([, o]) => o?.method === "POST").map(([, o]) => JSON.parse(o.body).points);
  for (const typed of ["1,000", "1 000", "10.5", "12abc", "0"]) {
    await fireEvent.changeText(screen.getByTestId("grant-points-input"), typed);
    await fireEvent.press(screen.getByTestId("grant-submit"));
  }
  expect(granted()).toEqual([]);
  expect(mockWarning).toHaveBeenCalledTimes(5);
  await fireEvent.changeText(screen.getByTestId("grant-points-input"), "1000");
  await fireEvent.press(screen.getByTestId("grant-submit"));
  await wait();
  expect(granted()).toEqual([1000]);
});
