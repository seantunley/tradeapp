/** Dealer portal redesign (#211), Rewards: the wording of points, activity, redemptions and the redeem button. */
import { describe, expect, it, jest } from "@jest/globals";
import { activityLine, dayMonthYear, makeRedeemer, redeemLabel, redemptionLine, referralMessage, signedPts, voucherName } from "@/src/redesign/rewards/model";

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
  it("labels the redeem button by step: received while pending, sent only once fulfilled (#243)", () => {
    expect(redeemLabel(false, null, 1000)).toBe("Choose a voucher");
    expect(redeemLabel(true, null, 1000)).toBe("Redeem · 1 000 pts");
    expect(redeemLabel(true, "pending", 1000)).toBe("Request received");
    expect(redeemLabel(true, "fulfilled", 1000)).toBe("Sent to your email");
    expect(redeemLabel(true, "rejected", 1000)).toBe("Redeem · 1 000 pts");
  });
  it("shares the configured link, else the code alone (#243)", () => {
    expect(referralMessage("AB12", "https://app.example/register?ref=AB12")).toContain("https://app.example/register?ref=AB12");
    const codeOnly = referralMessage("AB12", null);
    expect(codeOnly).toContain("AB12");
    expect(codeOnly).not.toMatch(/https?:/);
  });
});

describe("redeem (#243)", () => {
  const made: any = { id: "r1", status: "pending" };
  const keys = () => { let n = 0; return () => `k${++n}`; };

  it("sends one request for a double tap", async () => {
    const post = jest.fn(async () => made);
    const redeem = makeRedeemer(post, async () => null, keys());
    const first = redeem();
    expect(redeem()).toBeNull(); // ignored synchronously while the first is in flight
    await expect(first).resolves.toBe(made);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("after a timeout finds the request it made instead of making another", async () => {
    const post = jest.fn(async () => { throw new Error("Aborted"); }); // no status: no definite answer
    const lookup = jest.fn(async (k: string) => (k === "k1" ? made : null));
    await expect(makeRedeemer(post, lookup, keys())()).resolves.toBe(made);
    expect(lookup).toHaveBeenCalledWith("k1");
  });

  it("retries with the same key until a definite answer, then starts a new attempt", async () => {
    const sent: string[] = [];
    let fail: any = Object.assign(new Error("Bad gateway"), { status: 502 });
    const post = jest.fn(async (k: string) => { sent.push(k); if (fail) throw fail; return made; });
    const redeem = makeRedeemer(post, async () => null, keys());
    await expect(redeem()).rejects.toThrow("Bad gateway");
    fail = Object.assign(new Error("Not enough points"), { status: 400 });
    await expect(redeem()).rejects.toThrow("Not enough points");
    fail = null;
    await expect(redeem()).resolves.toBe(made);
    expect(sent).toEqual(["k1", "k1", "k2"]);
  });
});
