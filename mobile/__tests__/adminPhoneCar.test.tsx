/** A car on an admin's phone or narrow window: covers under the cockpit's words, and the outcome read-only (#1499). */
import { describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, within } from "@testing-library/react-native";

jest.mock("@/src/api", () => ({ apiFetch: jest.fn(async () => ({})), buildAssetUrl: (p: string) => p }));
jest.mock("@/src/components/brand/TradeAppLoading", () => ({ TradeAppLoading: () => null }));

import { CoverOffersReceivedCard } from "@/src/components/vehicle/CoverOffersReceivedCard";
import { MobileAdminTools } from "@/src/features/vehicle/mobile/MobileAdminTools";
import { MobileDealAndActions } from "@/src/features/vehicle/mobile/MobileDealAndActions";

const colors = { text: "#111", textSecondary: "#666", textDisabled: "#999", primary: "#0057b8", border: "#ddd", paper: "#fff", bg: "#fff", danger: "#c00" };
const cover = (id: string, price_zar: number, status?: string) => ({ id, price_zar, status, agent_name: `Agent ${id}`, created_at: "2026-12-15T15:12:00Z" });
const card = (coverOffers: any[], open: boolean) =>
  render(<CoverOffersReceivedCard sub={{} as any} coverOffers={coverOffers} isCoverMode={false} open={open} onToggle={() => {}} colors={colors} styles={{}} />);

describe("the covers on a car", () => {
  test("each cover reads as what it is, never Pending", async () => {
    await card([cover("a", 700000, "declined"), cover("b", 650000, "active"), cover("c", 640000, "closed"),
      cover("d", 630000, "cancelled"), cover("e", 620000, "accepted"), cover("f", 610000, "expired"), cover("g", 600000)], true);
    const label = (id: string) => within(screen.getByTestId(`cover-offer-status-${id}`));
    expect(label("a").getByText("Declined by owner")).toBeTruthy();
    expect(label("b").getByText("Open")).toBeTruthy();
    expect(label("c").getByText("Closed")).toBeTruthy();
    expect(label("d").getByText("Cancelled: car changed")).toBeTruthy();
    expect(label("e").getByText("Accepted")).toBeTruthy();
    expect(label("f").getByText("Expired (earlier rule)")).toBeTruthy();
    expect(label("g").getByText("Open")).toBeTruthy();
    expect(screen.queryByText("Pending")).toBeNull();
  });

  test("the top figure is the highest open cover, and there is none when no cover is open", async () => {
    const view = await card([cover("a", 700000, "declined"), cover("c", 640000, "active"), cover("b", 650000, "active")], false);
    expect(screen.getByTestId("trade-covers-top")).toHaveTextContent(/R 650 000 · Agent b/);
    await view.unmount();
    await card([cover("a", 700000, "declined"), cover("b", 650000, "closed")], false);
    expect(screen.getByTestId("trade-covers-top")).toHaveTextContent("No open covers");
  });
});

test.each(["pending", "declined"])("a %s car has no Cannot Offer: TradeApp doesn't price cars (#1614)", async (status) => {
  await render(<MobileAdminTools view={{ styles: {}, colors, isAdmin: true, sub: { id: "s1", status, price: null } } as any} />);
  expect(screen.getByTestId("admin-pricing-inline")).toBeTruthy();
  expect(screen.queryByTestId("decline-offer-button")).toBeNull();
});

describe("the outcome on a car", () => {
  const page = (deal: any, over: Record<string, unknown> = {}) => render(<MobileDealAndActions view={{
    styles: {}, colors, isCoverMode: false, isAdmin: true, sub: { id: "s1", status: "priced", deal, reconditioning_items: [{ label: "Tyres" }] },
    coverOffers: [{ ...cover("b", 650000, "accepted"), agent_dealership_name: "Ridgeway Auto" }],
    effectiveDealDone: deal?.done ?? null, downloadingRecon: false, handleDownloadReconditioningPdf: jest.fn(), handleFetchAdBlurb: jest.fn(),
    setAdBlurbCollapsed: jest.fn(), handleDownloadPdf: jest.fn(), ...over } as any} />);

  test("an admin reads it and is offered nothing the server refuses", async () => {
    const view = await page(null);
    expect(screen.getByTestId("deal-outcome")).toHaveTextContent("No outcome recorded yet");
    for (const id of ["deal-outcome-done", "deal-outcome-no_deal", "deal-assign-suppliers-pill"]) expect(screen.queryByTestId(id)).toBeNull();
    await view.unmount();
    const sheet = jest.fn();
    const done = await page({ done: true, sold: true, sale_price_zar: 655000, buyer: { kind: "cover", cover_id: "b" } }, { handleDownloadReconditioningPdf: sheet });
    expect(screen.getByText(/Ridgeway Auto · R\s?655\s?000/)).toBeTruthy();
    expect(screen.queryByTestId("deal-assign-suppliers-pill")).toBeNull();
    await fireEvent.press(screen.getByTestId("deal-download-recon-pdf"));
    expect(sheet).toHaveBeenCalledTimes(1);
    await done.unmount();
    await page({ done: false, no_deal_reason: "Customer kept the car" });
    expect(screen.getByText("Customer kept the car")).toBeTruthy();
    expect(screen.queryByTestId("deal-download-recon-pdf")).toBeNull();
  });
});
