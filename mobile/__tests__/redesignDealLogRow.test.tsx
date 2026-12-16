/** #1101: the desktop car page's Deal log row shows for the dealership's managers only and opens the same log, read once. */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

let mockUser: any = null;
const mockApiFetch = jest.fn(async (_path: string) => ({ entries: [], truncated: false }));
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockApiFetch(path) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/redesign/Sheet", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  return { Sheet: ({ open, children, testID }: any) => (open ? React.createElement(View, { testID }, children) : null) };
});
const { DealLogRow } = require("@/src/redesign/vehicle/DealLog");

const sub = { id: "s1", year: 2017, make_name: "Ford", model_name: "Ranger", reference: "TA-000022" };
beforeEach(() => { mockApiFetch.mockClear(); });

test("a manager sees the row, and Open reads the log once", async () => {
  mockUser = { role: "dealer", is_manager: true };
  await render(<DealLogRow sub={sub} />);
  expect(screen.getByTestId("deal-log-row")).toBeTruthy();
  expect(mockApiFetch).not.toHaveBeenCalled(); // nothing is read until it is opened
  await fireEvent.press(screen.getByTestId("deal-log-open"));
  expect(screen.getByTestId("deal-log-sheet")).toBeTruthy();
  expect(mockApiFetch).toHaveBeenCalledTimes(1);
  expect(mockApiFetch).toHaveBeenCalledWith("/api/submissions/s1/deal-log");
});

test("a dealer who is not a manager, an admin or nobody sees no row", async () => {
  for (const user of [{ role: "dealer", is_manager: false }, { role: "admin", is_manager: true }, null]) {
    mockUser = user;
    const r = await render(<DealLogRow sub={sub} />);
    expect(screen.queryByTestId("deal-log-row")).toBeNull();
    expect(screen.queryByTestId("deal-log-open")).toBeNull();
    r.unmount();
  }
  expect(mockApiFetch).not.toHaveBeenCalled();
});
