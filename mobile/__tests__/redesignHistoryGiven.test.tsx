/** History's Covers given tab (#481 with #464): main's paged list in both layouts, the timeframe across pages, opening a
 *  car, and no Export CSV of the dealer's own cars on that tab. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import React from "react";

const mockApiFetch = jest.fn<(path: string) => Promise<unknown>>();
const mockPush = jest.fn();
const mockSetParams = jest.fn();
let mockTab: string | undefined;
let mockDesk = false;
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockApiFetch(path) }));
let mockAgent = true;
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "dealer", is_cover_agent: mockAgent } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("@/src/redesign/TopBar", () => ({ HeaderActions: () => null, Logo: () => null }));
jest.mock("expo-file-system/legacy", () => ({}));
jest.mock("expo-sharing", () => ({}));
jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) };
});
const mockRouter = { push: mockPush, setParams: mockSetParams };
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return { useRouter: () => mockRouter, useLocalSearchParams: () => ({ tab: mockTab }), useFocusEffect: (fn: () => void | (() => void)) => { useEffect(fn, [fn]); } };
});
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesk }));

const { HistoryRedesign } = require("@/src/redesign/history/HistoryRedesign");

const DAY = 86_400_000;
const cover = (id: string, daysAgo: number, status = "active") => ({ id, reference: `TA-${id}`, year_of_production: 2020, make_name: "VW", model_name: "Polo",
  my_cover: { id: `cv-${id}`, price_zar: 100000, status, created_at: new Date(Date.now() - daysAgo * DAY).toISOString() } });

beforeEach(() => {
  mockAgent = true;
  mockTab = undefined;
  mockSetParams.mockClear();
  mockPush.mockClear();
  mockApiFetch.mockReset();
  mockApiFetch.mockImplementation(async (path: string) => {
    if (path === "/api/vehicle-page") return { submissions: [] }; // this month on (#556)
    if (path.endsWith("page=0&limit=50&pictures=0")) return { submissions: [cover("a", 0), cover("b", 400, "expired")], has_more: true };
    if (path.endsWith("page=1&limit=50&pictures=0")) return { submissions: [cover("c", 500, "accepted")], has_more: false };
    throw new Error(`unexpected ${path}`);
  });
});

async function openGiven() {
  await render(<HistoryRedesign />);
  await act(async () => {});
  expect(screen.getByTestId("history-export")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("history-tab-given"));
  await act(async () => {});
  expect(screen.queryByTestId("history-export")).toBeNull(); // the CSV is of the dealer's own cars: not on this tab
}

it("labels the historical highest cover separately from the reference source and sale price on a phone", async () => {
  mockAgent = false;
  mockDesk = false;
  mockApiFetch.mockResolvedValue({ submissions: [{
    id: "sold", created_at: new Date().toISOString(), status: "priced", highest_cover_zar: 220000,
    deal: { done: true, sale_price_zar: 215000 }, tu_values_trade: 200000,
  }] });
  await render(<HistoryRedesign />);
  const sold = within(await screen.findByTestId("history-row-sold"));
  expect(sold.getByText(/TransUnion/)).toBeTruthy();
  expect(sold.getByText("Highest cover")).toBeTruthy();
  expect(sold.getByLabelText("Highest cover R 220 000")).toBeTruthy();
  expect(sold.queryByText("Sold for")).toBeNull();
});

describe("History: Covers given", () => {
  it.each([false, true])("Home's My Covers tile opens this tab, every time, without holding a later choice (desktop %s)", async (desk) => {
    mockDesk = desk;
    mockTab = "given";
    const page = await render(<HistoryRedesign />);
    await act(async () => {});
    expect(screen.queryByTestId("history-export")).toBeNull();
    expect(screen.getAllByText(/TA-a/).length).toBeGreaterThan(0);
    expect(mockSetParams).toHaveBeenCalledWith({ tab: undefined });
    mockTab = undefined;
    await page.rerender(<HistoryRedesign />);
    await fireEvent.press(screen.getByTestId("history-tab-mine"));
    expect(screen.getByTestId("history-export")).toBeTruthy();
    mockTab = "given"; // the tile again, with History still open behind Home
    await page.rerender(<HistoryRedesign />);
    await act(async () => {});
    expect(screen.queryByTestId("history-export")).toBeNull();
  });

  it("ignores the link for a dealer who does not give covers", async () => {
    mockAgent = false;
    mockTab = "given";
    await render(<HistoryRedesign />);
    await act(async () => {});
    expect(screen.queryByTestId("history-tab-given")).toBeNull();
    expect(screen.getByTestId("history-export")).toBeTruthy();
  });

  it("phone: this month's covers, then all time across pages, each car opens", async () => {
    mockDesk = false;
    await openGiven();
    expect(mockApiFetch).toHaveBeenCalledWith("/api/cover/mine?all=1&page=0&limit=50&pictures=0");
    const given = within(screen.getByTestId("given-a"));
    expect(given.getByText("2020 VW")).toBeTruthy();
    expect(given.getByText("Polo")).toBeTruthy();
    expect(given.getByTestId("vehicle-list-make-logo", { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByTestId("given-b")).toBeNull(); // placed 400 days ago: not this month
    await fireEvent.press(screen.getByTestId("history-period"));
    await fireEvent.press(screen.getByTestId("history-tf-all"));
    expect(screen.queryByTestId("history-tf-this")).toBeNull();
    expect(screen.getByLabelText("Timeframe, All time")).toBeTruthy();
    expect(screen.getByTestId("given-b")).toBeTruthy();
    expect(screen.getByText("Expired")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("covers-given-more"));
    await act(async () => {});
    expect(mockApiFetch).toHaveBeenLastCalledWith("/api/cover/mine?all=1&page=1&limit=50&pictures=0");
    expect(screen.getByText("Accepted")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("given-c"));
    expect(mockPush).toHaveBeenLastCalledWith("/cover/c");
  });

  it("desktop: the same list as a table, filtered by the timeframe", async () => {
    mockDesk = true;
    await openGiven();
    expect(screen.getByTestId("history-given-row-cv-a")).toBeTruthy();
    expect(screen.queryByTestId("history-given-row-cv-b")).toBeNull();
    await fireEvent.press(screen.getByTestId("history-given-row-cv-a"));
    expect(mockPush).toHaveBeenLastCalledWith("/cover/a");
    await fireEvent.press(screen.getByTestId("history-tf-all"));
    expect(screen.getByTestId("history-given-row-cv-b")).toBeTruthy();
  });

  it("the summary names the timeframe as its chip and counts the covers given, N+ while an unloaded page may hold more (#622)", async () => {
    mockDesk = true;
    await render(<HistoryRedesign />);
    await act(async () => {});
    const summary = () => screen.getByTestId("history-summary").props.children;
    // A later page may hold an older cover changed this month (#632 review): a lower bound while one is unloaded.
    expect(summary()).toBe("This month · 0 vehicles submitted · 0 deals done · 1+ covers given");
    await fireEvent.press(screen.getByTestId("history-tf-all"));
    expect(summary()).toBe("All time · 0 vehicles submitted · 0 deals done · 2+ covers given");
    await fireEvent.press(screen.getByTestId("history-tab-given"));
    await fireEvent.press(screen.getByTestId("covers-given-more"));
    await act(async () => {});
    expect(summary()).toBe("All time · 0 vehicles submitted · 0 deals done · 3 covers given");
    expect(screen.queryByTestId("history-tf-custom")).toBeNull(); // the prototype's five timeframes only
  });

  it("an old cover changed this month, on a later page, counts once its page is in; the count was N+ until then", async () => {
    mockDesk = true;
    const base = mockApiFetch.getMockImplementation()!;
    mockApiFetch.mockImplementation(async (path: string) => (path.endsWith("page=1&limit=50&pictures=0")
      ? { submissions: [{ ...cover("c", 500), my_cover: { ...cover("c", 500).my_cover, updated_at: new Date().toISOString() } }], has_more: false }
      : base(path)));
    await render(<HistoryRedesign />);
    await act(async () => {});
    const summary = () => screen.getByTestId("history-summary").props.children;
    expect(summary()).toBe("This month · 0 vehicles submitted · 0 deals done · 1+ covers given");
    await fireEvent.press(screen.getByTestId("history-tab-given"));
    await fireEvent.press(screen.getByTestId("covers-given-more"));
    await act(async () => {});
    expect(summary()).toBe("This month · 0 vehicles submitted · 0 deals done · 2 covers given");
  });

  it("a first page that failed to load is unknown: no covers count, never 0", async () => {
    mockDesk = true;
    const base = mockApiFetch.getMockImplementation()!;
    mockApiFetch.mockImplementation(async (path: string) => {
      if (path.endsWith("page=0&limit=50&pictures=0")) throw new Error("offline");
      return base(path);
    });
    await render(<HistoryRedesign />);
    await act(async () => {});
    expect(screen.getByTestId("history-summary").props.children).toBe("This month · 0 vehicles submitted · 0 deals done");
  });

  it("a dealer who doesn't give covers: no covers in the summary, and none are read", async () => {
    mockAgent = false;
    await render(<HistoryRedesign />);
    await act(async () => {});
    expect(screen.getByTestId("history-summary").props.children).toBe("This month · 0 vehicles submitted · 0 deals done");
    expect(mockApiFetch.mock.calls.some(([p]) => String(p).startsWith("/api/cover/mine"))).toBe(false);
  });
});
