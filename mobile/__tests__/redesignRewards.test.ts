/** Dealer portal redesign (#211), Rewards: the wording of points, activity, redemptions and the redeem button. */
import { describe, expect, it } from "@jest/globals";
import { activityLine, dayMonthYear, redeemLabel, redemptionLine, signedPts, voucherName } from "@/src/redesign/rewards/model";

const base: any = { voucher_provider: "Takealot", voucher_value_zar: 500 };

describe("rewards wording", () => {
  it("formats points and vouchers as drawn", () => {
    expect(signedPts(50)).toBe("+50");
    expect(signedPts(-1000)).toBe("−1 000");
    expect(voucherName("Woolworths", 1000)).toBe("Woolworths R1 000");
    expect(dayMonthYear("2026-11-28T09:00:00Z")).toBe("28 Nov 2026");
  });
  it("names activity and redemptions", () => {
    expect(activityLine({ id: "a", type: "earn", delta: 1, at: "", note: "Vehicle submitted · Toyota Hilux" })).toBe("Vehicle submitted · Toyota Hilux");
    expect(activityLine({ id: "b", type: "referral_earn", delta: 1, at: "", referral_of_reference: "TA-1" })).toBe("Referral · TA-1");
    expect(redemptionLine({ id: "r", status: "fulfilled", voucher_code: "TK-88A1", requested_at: "", points_cost: 1000 }, base)).toBe("Takealot R500 · TK-88A1");
    expect(redemptionLine({ id: "r", status: "pending", requested_at: "", points_cost: 1000 }, base)).toBe("Takealot R500 · Pending");
  });
  it("labels the redeem button by step", () => {
    expect(redeemLabel(false, false, 1000)).toBe("Choose a voucher");
    expect(redeemLabel(true, false, 1000)).toBe("Redeem · 1 000 pts");
    expect(redeemLabel(true, true, 1000)).toBe("Sent to your email");
  });
});
