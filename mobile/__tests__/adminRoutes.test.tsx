/** Which screen an admin's address opens, and that anyone else goes home (#1499). */
import { expect, jest, test } from "@jest/globals";
import { act, render, screen } from "@testing-library/react-native";
import React from "react";

let mockUser: { id: string; role: string } | null = { id: "u1", role: "admin" };
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("expo-router", () => {
  const { Text } = require("react-native");
  return { Redirect: ({ href }: { href: string }) => <Text>{`redirect ${href}`}</Text> };
});
jest.mock("@/src/components/ScreenBackButton", () => ({ __esModule: true, default: () => null }));
// The tests can't load a screen on demand: each stands in as the file it would load.
jest.mock("@/src/features/admin-shell/deferScreen", () => ({
  deferScreen: (load: unknown) => {
    const name = /components\/(\w+)/.exec(String(load))![1];
    const Stub = () => { const { Text } = require("react-native"); return <Text>{name}</Text>; };
    return Stub;
  },
}));

const open = async (Route: React.ComponentType) => {
  const view = await render(<Route />);
  await act(async () => {});
  return view;
};

test("the Partner API address opens for an admin only", async () => {
  const Route = require("../app/(app)/partner-api").default;
  const admin = await open(Route);
  expect(screen.getByText("AdminPartnerApiScreen")).toBeTruthy();
  await admin.unmount();
  mockUser = { id: "u2", role: "dealer" };
  const dealer = await open(Route);
  expect(screen.getByText("redirect /")).toBeTruthy();
  expect(screen.queryByText("Partner API")).toBeNull();
  await dealer.unmount();
  mockUser = null; // still loading after a reload
  await open(Route);
  expect(screen.queryByText(/redirect|Partner API/)).toBeNull();
});
