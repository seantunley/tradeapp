import React from "react";
import { Text } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { expect, jest, test } from "@jest/globals";
import { deferScreen } from "@/src/features/admin-shell/deferScreen";

jest.mock("@/src/theme/ThemeContext", () => ({ useThemeColors: () => ({ text: "black", primary: "blue" }) }));
jest.mock("@/src/components/brand/TradeAppLoading", () => ({ TradeAppLoading: () => null }));

jest.mock("@/src/features/admin-dashboard/useWebAdminDashboard", () => ({
  useWebAdminDashboard: () => ({ view: "home" }),
}));
jest.mock("@/src/features/admin-shell/ui", () => ({ useAdminUi: () => ({ c: {} }) }));
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ rewards: false }) }));
jest.mock("@/src/features/admin-overview/Overview", () => {
  const { Text } = require("react-native");
  return { Overview: () => <Text>Overview</Text> };
});
jest.mock("@/src/features/admin-dashboard/sections/SubmissionsQueue", () => ({ SubmissionsQueue: () => null }));
jest.mock("@/src/features/admin-users/AdminUsersScreen", () => { throw new Error("Loaded Accounts on Home"); });
jest.mock("@/src/components/AdminPartnerApiScreen", () => { throw new Error("Loaded Partner API on Home"); });
jest.mock("@/src/features/admin-dashboard/sections/car/CarPage", () => { throw new Error("Loaded car detail on Home"); });

test("admin Home opens without loading Accounts, Partner API or car detail", async () => {
  const Dashboard = require("@/src/components/WebAdminDashboard").default;
  await render(<Dashboard />);
  expect(screen.getByText("Overview")).toBeTruthy();
});

function Panel({ name }: { name: string }) {
  return <Text>{name}</Text>;
}

test("the first visit loads code once, uses current props and drops the old screen on unmount", async () => {
  let answer!: (component: typeof Panel) => void;
  const load = jest.fn(() => new Promise<typeof Panel>(resolve => { answer = resolve; }));
  const Deferred = deferScreen(load);
  expect(load).not.toHaveBeenCalled();
  const first = await render(<Deferred name="first" />);
  await first.unmount();
  const second = await render(<Deferred name="second" />);
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => { answer(Panel); });
  expect(screen.getByText("second")).toBeTruthy();
  expect(screen.queryByText("first")).toBeNull();
  await second.unmount();
  await render(<Deferred name="third" />);
  expect(screen.getByText("third")).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(1);
});

test("a failed load leaves a retry that can open the same screen", async () => {
  let tries = 0;
  const Deferred = deferScreen(async () => {
    if (!tries++) throw new Error("offline");
    return Panel;
  });
  await render(<Deferred name="online" />);
  await fireEvent.press(await screen.findByText("Try again"));
  expect(await screen.findByText("online")).toBeTruthy();
  expect(tries).toBe(2);
});
