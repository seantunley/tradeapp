/**
 * Trade-flow redesign, step 8c (Rewards 2d): the balance and lists render from /api/rewards/me, the redeem button
 * names the points (or what's still needed), and redeeming posts the delivery email. Backend mocked.
 */
import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { TradeRewards, ledgerLine, redeemLabel, redemptionLine, type Rewards } from "@/src/features/rewards/TradeRewards";

const DATA: Rewards = {
  balance: 2450, points_per_voucher: 1000, voucher_value_zar: 500, voucher_provider: "Takealot", can_redeem: true,
  points_to_next_voucher: 0, totals: { earned: 3650, spent: 1200, refunded: 0 }, referral_code: "NORTH-4471", referred_dealers: [{}, {}],
  ledger: [{ id: "l1", type: "earn", delta: 50, note: "Vehicle submitted · Toyota Hilux", at: "2026-11-28T10:00:00Z" }],
  redemptions: [{ id: "r1", points_cost: 1000, voucher_value_zar: 500, voucher_provider: "Takealot", status: "fulfilled", voucher_code: "TK-88A1", requested_at: "2026-10-03T10:00:00Z" }],
};

const mockFetch = jest.fn<(path: string, init?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (p: string, i?: any) => mockFetch(p, i) }));
jest.mock("expo-router", () => ({ useFocusEffect: () => {} }));
jest.mock("expo-linear-gradient", () => {
  const { View } = require("react-native");
  return { LinearGradient: View };
});
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { email: "dave@nm.co.za", dealership: { name: "Northcliff Motors" } } }) }));
jest.mock("@/src/utils/useSafeTabBarHeight", () => ({ useBottomTabBarHeight: () => 0 }));

beforeEach(() => { mockFetch.mockReset(); mockFetch.mockResolvedValue(DATA); });

describe("rewards model", () => {
  test("lines and the redeem label", () => {
    expect(ledgerLine(DATA.ledger[0])).toEqual({ title: "Vehicle submitted · Toyota Hilux", points: "+50" });
    expect(ledgerLine({ id: "x", type: "referral_earn", delta: 500, at: "", referral_of_reference: "TA-9" }).title).toBe("Referral · TA-9");
    expect(redemptionLine(DATA.redemptions[0]).title).toBe("Takealot R500 · TK-88A1");
    expect(redeemLabel(DATA).replace(/\s/g, " ")).toBe("Redeem · 1 000 pts");
    expect(redeemLabel({ ...DATA, can_redeem: false, points_to_next_voucher: 350 })).toBe("350 pts to go");
  });
});

describe("rewards screen (2d)", () => {
  test("shows the balance and redeems to the delivery email", async () => {
    await render(<TradeRewards />);
    expect((await screen.findByTestId("rewards-balance")).props.children.replace(/\s/g, " ")).toBe("2 450 pts");
    await fireEvent.changeText(screen.getByTestId("rewards-email"), "Dave@NM.co.za ");
    await fireEvent.press(screen.getByTestId("rewards-redeem"));
    await waitFor(() => expect(mockFetch).toHaveBeenCalledWith("/api/rewards/redeem", { method: "POST", body: JSON.stringify({ desired_email: "dave@nm.co.za" }) }));
  });
});
