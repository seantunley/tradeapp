/** The mark on a car whose covers changed (#1544): on the board only, never on the phone's rows. */
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import React from "react";
import { act, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

let mockDesk = true;
let mockRefresh: ((rows: object[]) => void) | undefined;
jest.mock("expo-router", () => ({ Link: ({ children }: { children: React.ReactNode }) => children, useRouter: () => ({ push: jest.fn() }), useFocusEffect: jest.fn() }));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesk }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: jest.fn() }));
jest.mock("@/src/redesign/Page", () => ({ PageHead: () => null, PhoneHead: () => null }));
jest.mock("@/src/redesign/give/FeedDeadlinesSheet", () => ({ FeedDeadlinesSheet: () => null }));
jest.mock("@/src/redesign/ListPhoto", () => ({ ListPhoto: () => null, listPicture: () => null }));
jest.mock("@/src/redesign/trading-desk/useDeskFeed", () => {
  const { useState } = jest.requireActual<typeof import("react")>("react");
  return { useDeskFeed: (pane: string) => {
    const [rows, setRows] = useState<object[]>([{ id: "c1", open_cover_count: 1 }, { id: "c2", open_cover_count: 1 }]);
    if (pane === "receiving") mockRefresh = setRows;
    return { rows, next: null, truncated: false, at: "2026-12-10T14:42:00Z", error: false, denied: false, loading: false, refresh: jest.fn(), more: jest.fn() };
  } };
});

const { TradingDesk } = require("@/src/redesign/trading-desk/TradingDesk");
const { C } = require("@/src/redesign/tokens");
const fill = (id: string) => StyleSheet.flatten(screen.getByTestId(`desk-receiving-row-${id}`).props.style).backgroundColor;

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

it.each([["board", true], ["phone", false]])("on the %s, a refresh that changed one car", async (_layout, desk) => {
  mockDesk = desk;
  await render(<TradingDesk access={{ receiving: true, giving: false }} />);
  expect(fill("c1")).toBeUndefined();
  await act(async () => { mockRefresh!([{ id: "c1", open_cover_count: 2 }, { id: "c2", open_cover_count: 1 }]); });
  expect(fill("c1")).toBe(desk ? C.greenTint : undefined);
  expect(fill("c2")).toBeUndefined();
  await act(async () => { jest.advanceTimersByTime(8_000); });
  expect(fill("c1")).toBeUndefined();
});
