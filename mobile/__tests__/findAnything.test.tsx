/** #1546: Find anything. One private read once typing rests, results in their own groups, the keyboard, and the two sides. */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";
import { Text } from "react-native";

const mockApi = jest.fn<(path: string, options: any) => Promise<any>>();
const mockPush = jest.fn();
const mockChoose = jest.fn();
let mockUser: any;
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options: any) => mockApi(path, options) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => "D1" }));
jest.mock("@/src/features/groups/useChooseDealership", () => ({ useChooseDealership: () => mockChoose }));
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ rewards: false }) }));
jest.mock("@/src/redesign/trading-desk/access", () => ({ useTradingDeskAccess: () => ({ receiving: false, giving: false }) }));
jest.mock("@/src/redesign/Sheet", () => ({ Sheet: ({ headerControl, children }: any) => <>{headerControl}{children}</> }));
let mockDesk = true;
jest.mock("@/src/redesign/tokens", () => ({ ...(jest.requireActual("@/src/redesign/tokens") as object), useDesk: () => mockDesk }));

import { FindAnything } from "@/src/redesign/find/FindAnything";
import { GivingSide } from "@/src/redesign/GivingSide";
import { sideOf, useSideColors } from "@/src/redesign/side";
import { C } from "@/src/redesign/tokens";

const none = { rows: [], more: false };
const hilux = { id: "c1", reference: "TA-1", license_number: "CA 1", year_registered: 2020, make_name: "Toyota", model_name: "Hilux", status: "pending" };
const close = jest.fn();
const show = jest.fn();
const open = () => render(<FindAnything onClose={close} show={show} />);
const type = async (text: string) => {
  await fireEvent.changeText(screen.getByTestId("find-input"), text);
  await act(async () => { jest.advanceTimersByTime(260); });
};
const press = (key: string) => fireEvent(screen.getByTestId("find-input"), "keyPress", { nativeEvent: { key }, preventDefault: jest.fn() });

describe("Find anything", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockDesk = true;
    mockUser = { role: "dealer", is_manager: true, is_cover_agent: true };
    mockApi.mockResolvedValue({ cars: { rows: [hilux], more: true }, waiting: { rows: [{ ...hilux, id: "w1", reference: "TA-2" }], more: false },
      given: none, dealers: { rows: [{ id: "x1", name: "Hilux House" }], more: false } });
  });
  afterEach(() => { jest.useRealTimers(); });

  it("lists the pages this person has before anything is typed, and asks the server nothing", async () => {
    await open();
    expect(screen.getByTestId("find-page-giveCover")).toBeTruthy();
    expect(screen.queryByTestId("find-page-rewards")).toBeNull();
    expect(screen.queryByTestId("find-page-tradingDesk")).toBeNull();
    await fireEvent.press(screen.getByTestId("find-page-help"));
    expect(show).toHaveBeenCalledWith("help");
    expect(mockApi).not.toHaveBeenCalled();
  });

  it("asks once, with the words in the body only, and opens each kind in its own place", async () => {
    await open();
    await fireEvent.changeText(screen.getByTestId("find-input"), "h");
    await fireEvent.changeText(screen.getByTestId("find-input"), "hi");
    await type("hilux");
    expect(mockApi).toHaveBeenCalledTimes(1);
    expect(mockApi.mock.calls[0][0]).toBe("/api/find");
    expect(JSON.parse(mockApi.mock.calls[0][1].body)).toEqual({ q: "hilux" });
    expect(screen.getByText(/More match/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("find-car-c1"));
    await fireEvent.press(screen.getByTestId("find-waiting-w1"));
    await fireEvent.press(screen.getByTestId("find-dealer-x1"));
    expect(mockPush.mock.calls.map(([to]) => to)).toEqual(["/vehicle/c1", "/cover/w1",
      { pathname: "/external-dealers", params: { dealer: "x1", name: "Hilux House" } }]);
    expect(close).toHaveBeenCalledTimes(3);
  });

  it("moves with the arrows, and Enter never opens a result of the words before", async () => {
    await open();
    await type("hilux");
    await press("ArrowDown");
    await press("Enter");
    expect(mockPush).toHaveBeenLastCalledWith("/cover/w1");
    await fireEvent.changeText(screen.getByTestId("find-input"), "polo");
    await press("Enter");
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it("finds a group's other dealerships", async () => {
    mockUser.dealer_group = { dealerships: [{ id: "D1", name: "City North" }, { id: "D2", name: "City South" }] };
    mockApi.mockResolvedValue({ cars: none, waiting: none, given: none, dealers: none });
    await open();
    await type("city");
    expect(screen.queryByTestId("find-dealership-D1")).toBeNull();
    await fireEvent.press(screen.getByTestId("find-dealership-D2"));
    expect(mockChoose).toHaveBeenCalledWith("D2");
  });

  it("says when nothing was found, and lets a failed search be tried again", async () => {
    mockApi.mockResolvedValueOnce({ cars: none, waiting: none, given: none, dealers: none });
    await open();
    await type("zzz");
    expect(screen.getByText("Nothing found for “zzz”.")).toBeTruthy();
    mockApi.mockRejectedValueOnce(new Error("offline"));
    await type("hilux");
    await fireEvent.press(screen.getByTestId("find-retry"));
    expect(screen.getByTestId("find-car-c1")).toBeTruthy();
  });
});

describe("green and blue sides", () => {
  it("puts each page on its side, and pages that serve both on neither", async () => {
    expect((["getCover", "submissions", "history"] as const).map(sideOf)).toEqual(["getting", "getting", "getting"]);
    expect((["giveCover", "myCovers"] as const).map(sideOf)).toEqual(["giving", "giving"]);
    expect((["home", "tradingDesk", "vinReports", ""] as const).map(sideOf)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("makes the buttons of a giving page blue on a computer only", async () => {
    const Accent = () => <Text testID="accent">{useSideColors().accent}</Text>;
    const accent = async (desk: boolean) => {
      mockDesk = desk;
      const page = await render(<GivingSide><Accent /></GivingSide>);
      const colour = page.getByTestId("accent").props.children;
      await page.unmount();
      return colour;
    };
    expect(await accent(true)).toBe(C.sky);
    expect(await accent(false)).toBe(C.green);
  });
});
