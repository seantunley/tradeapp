/** #465 review: what an owner sees on each cover once the deal is closed, rendered on both layouts (Car Feed #479: the desktop
 *  table's dealer and result cells, and the phone CoverItem), for a sale to a cover, stock, an outside sale, no deal and a legacy cover with
 *  no status; and no cover is marked Highest once the outcome is recorded. */
import { describe, expect, it, jest } from "@jest/globals";
import { render, screen } from "@testing-library/react-native";
import React from "react";

jest.mock("@/src/api", () => ({ apiFetch: jest.fn() }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn() }) }));

const { DealerCell, StatusCell } = require("@/src/redesign/vehicle/parts");
const { CoverItem } = require("@/src/redesign/vehicle/VehicleMobile.native");
const { CoverItem: BrowserItem } = require("@/src/redesign/vehicle/VehicleMobile.tsx");
const { bestCoverId, coverResult } = require("@/src/redesign/vehicle/model");

const covers = [
  { id: "a", price_zar: 338000, status: "accepted", agent_name: "Sipho" },
  { id: "b", price_zar: 322000, status: "active", agent_name: "Kagiso" }, // stale: should have closed
  { id: "c", price_zar: 300000, agent_name: "Legacy" },                    // no status
];
const deals: [string, any, Record<string, string>][] = [
  ["sold to a cover", { done: true, sold: true, sale_price_zar: 335000, buyer: { kind: "cover", cover_id: "a" } },
    { a: "Bought for R 335 000", b: "Closed: sold to another dealer's cover", c: "Closed: sold to another dealer's cover" }],
  ["kept for stock", { done: true, buyer: { kind: "stock", cover_id: null } },
    { a: "Closed: kept for stock", b: "Closed: kept for stock", c: "Closed: kept for stock" }],
  ["sold outside", { done: true, sold: true, buyer: { kind: "outside", cover_id: null } },
    { a: "Closed: sold outside TradeAPP", b: "Closed: sold outside TradeAPP", c: "Closed: sold outside TradeAPP" }],
  ["no deal", { done: false, no_deal_reason: "Covers too low" },
    { a: "Closed, no deal", b: "Closed, no deal", c: "Closed, no deal" }],
];

const desktop = (deal: any) => render(<>{covers.map((c) => (
  <React.Fragment key={c.id}>
    <DealerCell c={c} best={c.id === bestCoverId(covers, deal)} deal={deal} now={Date.now()} />
    <StatusCell c={c} deal={deal} />
  </React.Fragment>
))}</>);
const rows = (Item: typeof CoverItem) => (deal: any) => render(<>{covers.map((c) => (
  <Item key={c.id} c={c} best={c.id === bestCoverId(covers, deal)} deal={deal} valuation={330000} now={Date.now()}
    can={deal?.done == null && coverResult(c, deal) == null} onSell={() => {}} onDecline={() => {}} />
))}</>);

describe.each([["desktop", desktop], ["phone browser", rows(BrowserItem)], ["installed app", rows(CoverItem)]])("%s cover rows on a closed deal", (_layout, show) => {
  it.each(deals)("%s: each cover says what became of it, and none is Highest", async (_name, deal, texts) => {
    await show(deal);
    for (const [id, text] of Object.entries(texts)) expect(screen.getByTestId(`cover-result-${id}`).props.children).toBe(text);
    expect(screen.queryByText("Highest")).toBeNull();
    expect(screen.queryAllByText("Bought").length).toBe(deal.buyer?.kind === "cover" ? 1 : 0);
  });

  it("an open deal marks the highest open cover and shows no result", async () => {
    await show({ done: null });
    expect(screen.getByText("Highest")).toBeTruthy();
    expect(screen.queryByTestId("cover-result-a")).toBeNull();
  });
});
