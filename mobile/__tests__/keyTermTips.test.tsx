/**
 * #726: the ⓘ explanations on the key terms (TransUnion trade, TransUnion retail, Valuation, Match, Covers, Leaves feed in). Each
 * sits beside its term, opens on press, is also the button's accessibility hint, and its words match the rule it
 * explains: the dealer's chosen feed days, covers with no timer and any cover acceptable, TransUnion's trade value as
 * the valuation, and no supplier or AI wording.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

const mockApi = jest.fn<(path: string) => Promise<any>>();
let mockDesk = true;
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockApi(path) }));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn() }));
jest.mock("expo-file-system/legacy", () => ({}));
jest.mock("expo-sharing", () => ({}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "dealer" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("@/src/redesign/TopBar", () => ({ HeaderActions: () => null, Logo: () => null }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) };
});
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return {
    useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
    useLocalSearchParams: () => ({}),
    useFocusEffect: (fn: () => void | (() => void)) => { useEffect(fn, [fn]); },
  };
});
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesk }));

import { FEED_DAYS, MAX_FEED_DAYS } from "@/src/redesign/carStatus";
import { ESTIMATE_LINE } from "@/src/features/vehicle/tuAnswer";
import { COVERS_TIP, FEED_TIP, MATCH_TIP, RETAIL_TIP, TRADE_TIP, VALUATION_TIP, valueTip, type TermTip } from "@/src/redesign/keyTerms";
import { TradeFigures } from "@/src/redesign/give/AppControls";
import { ReferenceValues } from "@/src/redesign/give/CoverBox";
import { DTable } from "@/src/redesign/Table";

const { HistoryRedesign } = require("@/src/redesign/history/HistoryRedesign");
const Outcomes = require("@/app/(app)/deal-outcomes").default;
const { LiveListingsResults } = require("@/src/components/vehicle/LiveListingsResults");

/** The ⓘ is there, says its explanation as the button's hint, shows nothing until pressed, then shows the words. */
async function opensOnPress(tip: TermTip, at = 0) {
  const buttons = screen.getAllByTestId(tip.testID);
  const button = buttons[at];
  expect(button.props.accessibilityRole).toBe("button");
  expect(button.props.accessibilityLabel).toBe(tip.label);
  expect(button.props.accessibilityHint).toBe(tip.text);
  expect(screen.queryByText(tip.text)).toBeNull();
  await fireEvent.press(button);
  expect(screen.getByText(tip.text)).toBeTruthy();
  await fireEvent.press(button); // a second press shuts it
  expect(screen.queryByText(tip.text)).toBeNull();
}

beforeEach(() => {
  mockApi.mockReset();
  mockDesk = true;
});

describe("what each explanation says", () => {
  it("trade value is TransUnion's, accepted as the valuation: TradeApp gives none of its own", () => {
    expect(TRADE_TIP.text).toMatch(/TransUnion's trade value/);
    expect(TRADE_TIP.text).toMatch(/accepted as the valuation when the car is submitted/);
    expect(TRADE_TIP.text).toMatch(/TradeApp gives no valuation of its own/);
    expect(VALUATION_TIP.text).toMatch(/TransUnion's trade value/);
    expect(VALUATION_TIP.text).toMatch(/TradeApp gives no valuation of its own/);
  });

  it("retail value is TransUnion's reference figure beside the trade value", () => {
    expect(RETAIL_TIP.text).toMatch(/TransUnion's retail value/);
    expect(RETAIL_TIP.text).toMatch(/reference beside the trade value/);
  });

  it("an estimate keeps its own explanation, not TransUnion's", () => {
    expect(valueTip("trade", true, true).text).toBe(ESTIMATE_LINE);
    expect(valueTip("retail", true).label).toBe("About this estimate");
    expect(valueTip("trade")).toBe(TRADE_TIP);
    expect(valueTip("retail")).toBe(RETAIL_TIP);
  });

  it("match names the three views and what each includes", () => {
    expect(MATCH_TIP.text).toMatch(/Exact match: the same trim, with the fuel and gearbox stated and nothing that differs/);
    expect(MATCH_TIP.text).toMatch(/Same trim, not confirmed: adds adverts of this trim that don't state their fuel or gearbox/);
    expect(MATCH_TIP.text).toMatch(/Similar trims: adds other trims of this model with the same engine, fuel and gearbox/);
  });

  it("covers have no timer, stay open until the outcome, and any one can be accepted", () => {
    expect(COVERS_TIP.text).toMatch(/price another dealer has given/);
    expect(COVERS_TIP.text).toMatch(/no timer/);
    expect(COVERS_TIP.text).toMatch(/stays open until the owner records the outcome/);
    expect(COVERS_TIP.text).toMatch(/any one of them can be accepted, not only the highest/);
  });

  it("the feed tip gives the dealer's own days, the restart on re-submitting, and covers staying open", () => {
    expect(FEED_DAYS).toBe(14);
    expect(FEED_TIP.text).toContain(`7, ${FEED_DAYS} or 21, or any number from 1 to ${MAX_FEED_DAYS}`);
    expect(FEED_TIP.text).toMatch(/chooses how many days/);
    expect(FEED_TIP.text).toMatch(/Sending it again after an edit starts the days again/);
    expect(FEED_TIP.text).toMatch(/closes for covers and takes no new ones/);
    expect(FEED_TIP.text).toMatch(/covers already given stay open until the outcome is recorded/);
    expect(FEED_TIP.text).not.toMatch(/\b14 days\b/); // the days are the dealer's, not a fixed 14
  });

  it("uses plain wording: no AI, no supplier names, no 'TU', no 'submission'", () => {
    for (const tip of [TRADE_TIP, RETAIL_TIP, VALUATION_TIP, MATCH_TIP, COVERS_TIP, FEED_TIP, valueTip("trade", true)]) {
      expect(`${tip.label} ${tip.text}`).not.toMatch(/\bAI\b|prompt|generated|OutVIN|Kredo|CarTrust|Bimmervin|\bTU\b|submission/i);
    }
  });
});

describe("table headings (Give cover, Valuation History, Deal outcomes, My valuations)", () => {
  it("shows an ⓘ beside a heading, and opens on press", async () => {
    await render(<DTable label="Cars" rowKey={(r: { id: string }) => r.id} rows={[{ id: "a", t: 2, r: 1 }, { id: "b", t: 1, r: 2 }]}
      columns={[
        { key: "t", label: "Trade reference", tip: TRADE_TIP, sortValue: (r: any) => r.t, render: (r: any) => String(r.t) },
        { key: "r", label: "Retail", tip: RETAIL_TIP, align: "right", sortValue: (r: any) => r.r, render: (r: any) => String(r.r) },
        { key: "c", label: "Covers", tip: COVERS_TIP, render: () => "0" },
        { key: "f", label: "Cover deadline", tip: FEED_TIP, render: () => "1d" },
        { key: "v", label: "Recorded value", tip: VALUATION_TIP, render: () => "R 1" },
      ]} />);
    for (const tip of [TRADE_TIP, RETAIL_TIP, COVERS_TIP, FEED_TIP, VALUATION_TIP]) await opensOnPress(tip);
    expect(screen.getAllByTestId("tip-trade")).toHaveLength(1);
  });
});

describe("Valuation History and Deal outcomes: the Recorded value column", () => {
  it("History (desktop) explains the valuation beside Recorded value", async () => {
    mockApi.mockResolvedValue({ submissions: [{ id: "s1", created_at: new Date().toISOString(), status: "priced", price: 338000,
      make_name: "Toyota", model_name: "Hilux", reference: "TA-1", highest_cover_zar: 300000 }] });
    await render(<HistoryRedesign />);
    await act(async () => {});
    await opensOnPress(VALUATION_TIP);
  });

  it("History doesn't call an earlier offer TransUnion's (#1538 review)", async () => {
    mockApi.mockResolvedValue({ submissions: [{ id: "s1", created_at: new Date().toISOString(), status: "priced", price: 170000, tu_values_trade: 180000,
      make_name: "Toyota", model_name: "Hilux", reference: "TA-1" }] });
    await render(<HistoryRedesign />);
    await act(async () => {});
    expect(screen.getByText("R 170 000")).toBeTruthy();
    expect(screen.getByText("Recorded value")).toBeTruthy();
    expect(screen.queryByText("TransUnion trade")).toBeNull();
  });

  it("Deal outcomes (desktop) explains the recorded value in every bucket, done deals included (no profit, #833)", async () => {
    mockApi.mockResolvedValue({
      period_days: 90, counts: { pending: 1, deal_done: 1, no_deal: 0 }, percentages: { deal_done: 100, no_deal: 0 },
      pending: [{ id: "p1", reference: "TA-p1", year: 2021, make_name: "Toyota", model_name: "Hilux", mileage: 86000, price: 338000 }],
      deal_done: [{ id: "d1", reference: "TA-d1", year: 2021, make_name: "Toyota", model_name: "Hilux", mileage: 86000, price: 338000 }],
      no_deal: [],
    });
    await render(<Outcomes />);
    await act(async () => {});
    await opensOnPress(VALUATION_TIP);
    await fireEvent.press(screen.getByTestId("bucket-pill-deal_done"));
    await opensOnPress(VALUATION_TIP);
  });
});

describe("the cover card and the phone's figures", () => {
  const sub = { id: "c1", tu_values_trade: 200000, tu_values_retail: 240000 };

  it("the cover card explains TransUnion trade and TransUnion retail", async () => {
    await render(<ReferenceValues sub={sub as never} />);
    await opensOnPress(TRADE_TIP);
    await opensOnPress(RETAIL_TIP);
  });

  it("an estimated cover card says what the estimate is, not TransUnion's value", async () => {
    await render(<ReferenceValues sub={{ id: "c2", value_estimate: { trade: 150000, retail: 180000, answered: true } } as never} />);
    const estimate = valueTip("trade", true, true);
    expect(screen.getAllByTestId(estimate.testID)[0].props.accessibilityHint).toBe(estimate.text);
    expect(screen.queryByText(TRADE_TIP.text)).toBeNull();
  });

  it("the phone's car Details explain Trade and Retail; the three-figure feed card has no room and shows none", async () => {
    const car = { id: "c1", tu_values_trade: 200000, tu_values_retail: 240000, open_cover_count: 3 } as never;
    await render(<TradeFigures car={car} />);
    await opensOnPress(TRADE_TIP);
    await opensOnPress(RETAIL_TIP);
    await render(<TradeFigures car={car} count />);
    for (const tip of [TRADE_TIP, RETAIL_TIP, COVERS_TIP]) expect(screen.queryByTestId(tip.testID)).toBeNull();
  });
});

describe("opening an ⓘ in a browser", () => {
  it("a tap's focus opens it and the same tap's press leaves it open; the next press closes it", async () => {
    await render(<ReferenceValues sub={{ id: "c1", tu_values_trade: 200000, tu_values_retail: 240000 } as never} />);
    const button = screen.getByTestId(TRADE_TIP.testID);
    await fireEvent(button, "focus");
    expect(screen.getByText(TRADE_TIP.text)).toBeTruthy();
    await fireEvent.press(button); // the press of the same tap
    expect(screen.getByText(TRADE_TIP.text)).toBeTruthy();
    await fireEvent.press(button); // the next tap
    expect(screen.queryByText(TRADE_TIP.text)).toBeNull();
  });

  it("a mouse that hovers then clicks keeps it open; leaving closes it", async () => {
    await render(<ReferenceValues sub={{ id: "c1", tu_values_trade: 200000, tu_values_retail: 240000 } as never} />);
    const button = screen.getByTestId(TRADE_TIP.testID);
    await fireEvent(button, "hoverIn");
    await fireEvent.press(button);
    expect(screen.getByText(TRADE_TIP.text)).toBeTruthy();
    await fireEvent(button, "hoverOut");
    expect(screen.queryByText(TRADE_TIP.text)).toBeNull();
  });
});

describe("live listings: Match", () => {
  const listing = (variant: string, price: number, match: string | null) => ({
    year: 2019, variant, price, mileage_km: 80000, colour: "White", location: "Durban", url: `https://x/${variant}`, exact: match === "exact",
    photo: null, transmission: "Automatic", fuel: "Petrol", body: "Sedan", seller: "A Motors", note: null, trim: variant,
    trim_key: variant.toLowerCase(), generation: null, match, unconfirmed: [],
  });
  const summary = { count: 1, price: { min: 1, max: 2, avg: 1, median: 1 }, mileage_km: { min: 1, max: 2, avg: 1 }, colours: [] };

  it("explains the three match views beside the Match filter", async () => {
    mockApi.mockResolvedValue({ status: "ok", site: "Cars.co.za", search_url: "https://www.cars.co.za/x", total_on_site: 2, summary,
      derivative_summary: summary, listings: [listing("1.8 Prestige", 206900, "exact"), listing("1.6 Esteem", 150000, "wider")],
      car: { trim: "1.8 Prestige", trim_key: "1.8 prestige", generation: null } });
    await render(<LiveListingsResults site="carscoza" make="TOYOTA" model="COROLLA" derivative="1.8 Prestige" year={2019} colors={{}} />);
    expect(await screen.findByTestId("live-listings-filter-match")).toBeTruthy();
    await opensOnPress(MATCH_TIP);
    expect(screen.getByText("Exact match (1)")).toBeTruthy(); // the chips beside it are unchanged
  });
});
