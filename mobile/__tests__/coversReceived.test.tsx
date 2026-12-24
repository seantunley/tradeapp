/** Covers received, phone and desktop (#1499): the dealer picks the buyer, the page never does. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import React from "react";

const cover = (id: string, price: number, extra: object = {}) => ({ id, agent_name: `Agent ${id}`, agent_dealership_name: `Dealer ${id}`,
  price_zar: price, status: "active", created_at: "2026-12-20T08:00:00Z", ...extra });
let mockCovers: any[] = [];
const mockFetch = jest.fn(async (path: string, init?: any): Promise<any> => {
  if (init?.method === "PATCH") throw Object.assign(new Error("That cover has closed. Refresh and choose again."), { status: 409 });
  return path.endsWith("/covers") ? { covers: mockCovers } : { submission: { id: "car", deal: {} } };
});
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: object) => mockFetch(path, init), setRecordDealership: () => {} }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", is_manager: true } }) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() }, subscribeToasts: () => () => {} }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn(), navigate: jest.fn() }), useFocusEffect: () => {}, useIsFocused: () => true,
  Link: ({ children }: { children: React.ReactNode }) => children }));

const { useCoversScreen } = require("@/src/redesign/covers/useCoversScreen");
const { CoversMobile } = require("@/src/redesign/covers/CoversMobile");
const { CoversDesktop } = require("@/src/redesign/covers/CoversDesktop");

let screenNow: any;
function Screen({ View, focus }: { View: React.ComponentType<any>; focus?: string }) {
  const x = useCoversScreen("car", focus);
  React.useEffect(() => { screenNow = x; });
  return x.sub ? <View x={x} /> : null;
}

describe.each([["phone", CoversMobile, /Accept · ?R 240 000/], ["desktop", CoversDesktop, /Accept cover · R 240 000/]])("Covers received, %s", (_name, View, accept) => {
  beforeEach(() => { mockCovers = [cover("high", 250000), cover("low", 240000)]; mockFetch.mockClear(); });

  it("starts with nobody picked, even from a link to one cover, and accepts only the dealer's own pick", async () => {
    await render(<Screen View={View as never} focus="high" />);
    const button = await screen.findByTestId("accept-cover");
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent(/Choose a cover/);
    expect(button).not.toHaveTextContent(/R 250 000/);
    await fireEvent.press(button);
    expect(screen.queryByTestId("confirm-cover")).toBeNull();
    await act(async () => screenNow.setPick("low"));
    expect(screen.getByTestId("accept-cover")).toBeEnabled();
    expect(screen.getByTestId("accept-cover")).toHaveTextContent(accept);
  });

  it("a picked cover that closes leaves nobody picked and shuts the confirmation", async () => {
    await render(<Screen View={View as never} />);
    await screen.findByTestId("accept-cover");
    await act(async () => screenNow.setPick("low"));
    await fireEvent.press(screen.getByTestId("accept-cover"));
    mockCovers = [cover("high", 250000), cover("low", 240000, { status: "closed" })];
    await fireEvent.press(screen.getByTestId("confirm-cover")); // refused: the list is read again
    await waitFor(() => expect(screenNow.open).toHaveLength(1));
    expect(JSON.parse(mockFetch.mock.calls.find(([, init]) => init?.method === "PATCH")![1].body).buyer).toMatchObject({ cover_id: "low" });
    expect(screenNow.pick).toBeNull();
    expect(screen.queryByTestId("confirm-cover")).toBeNull();
    expect(screen.getByTestId("accept-cover")).toBeDisabled();
    await act(async () => screenNow.setPick("high")); // picking again never reopens the old confirmation
    expect(screen.queryByTestId("confirm-cover")).toBeNull();
  });
});
