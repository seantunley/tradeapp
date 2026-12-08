/** Dealer portal redesign (#211), Rewards: the wording of points, activity, redemptions and the redeem button. */
import { describe, expect, it, jest } from "@jest/globals";
import { activityLine, attemptStore, dayMonthYear, makeRedeemer, redeemLabel, redemptionLine, referralMessage, signedPts, voucherName } from "@/src/redesign/rewards/model";
import { storage } from "@/src/utils/storage";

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
  it("labels the redeem button by step: received while pending, issued once fulfilled (#243)", () => {
    expect(redeemLabel(false, null, 1000)).toBe("Choose a voucher");
    expect(redeemLabel(true, null, 1000)).toBe("Redeem · 1 000 pts");
    expect(redeemLabel(true, "pending", 1000)).toBe("Request received");
    expect(redeemLabel(true, "fulfilled", 1000)).toBe("Voucher issued"); // issued is not delivered
    expect(redeemLabel(false, null, 1000, true)).toBe("Try again");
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
  const A = { desired_email: "a@example.com" };
  const B = { desired_email: "b@example.com" };
  const uncertain = (status?: number) => Object.assign(new Error(status ? `HTTP ${status}` : "Aborted"), status ? { status } : {});
  let n = 0;
  const store = () => attemptStore(`user${++n}|DA`); // a fresh scope per test

  it("sends one request for a double tap", async () => {
    const post = jest.fn(async () => made);
    const r = makeRedeemer(post, async () => null, store(), keys());
    const first = r.redeem(A);
    expect(r.redeem(A)).toBeNull(); // ignored synchronously while the first is in flight
    await expect(first).resolves.toBe(made);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("after a timeout finds the request it made instead of making another", async () => {
    const post = jest.fn(async () => { throw uncertain(); });
    const lookup = jest.fn(async (k: string) => (k === "k1" ? made : null));
    await expect(makeRedeemer(post, lookup, store(), keys()).redeem(A)).resolves.toBe(made);
    expect(lookup).toHaveBeenCalledWith("k1");
  });

  it("retries with the same key and body until a definite answer, then starts a new attempt; a 408 is uncertain", async () => {
    const sent: [string, string][] = [];
    let fail: any = uncertain(502);
    const post = jest.fn(async (k: string, body: any) => { sent.push([k, body.desired_email]); if (fail) throw fail; return made; });
    const r = makeRedeemer(post, async () => null, store(), keys());
    await expect(r.redeem(A)).rejects.toThrow("HTTP 502");
    fail = uncertain(408);
    await expect(r.redeem(B)).rejects.toThrow("HTTP 408"); // the email was edited meanwhile: the stored body is sent
    fail = Object.assign(new Error("Not enough points"), { status: 400 });
    await expect(r.redeem(B)).rejects.toThrow("Not enough points");
    fail = null;
    await expect(r.redeem(B)).resolves.toBe(made);
    expect(sent).toEqual([["k1", "a@example.com"], ["k1", "a@example.com"], ["k1", "a@example.com"], ["k2", "b@example.com"]]);
  });

  it("keeps an unanswered attempt across a restart and a change of session", async () => {
    const mine = store();
    const sent: [string, string][] = [];
    const post = jest.fn(async (k: string, body: any) => { sent.push([k, body.desired_email]); throw uncertain(); });
    await expect(makeRedeemer(post, async () => null, mine, keys()).redeem(A)).rejects.toThrow("Aborted");

    // Another user or dealership: nothing of it shows, and its own attempt has its own key.
    const other = makeRedeemer(async () => made, async () => null, store(), () => "other-key");
    expect((await other.resume()).pending).toBeNull();

    // The app restarts (a new redeemer over the same device storage): the attempt is still there, sent as it was.
    const after = makeRedeemer(async (k, body) => { sent.push([k, body.desired_email]); return made; }, async () => null, mine, () => "new-key");
    expect((await after.resume()).pending).toEqual({ key: "k1", body: A });
    await expect(after.redeem(B)).resolves.toBe(made);
    expect(sent).toEqual([["k1", "a@example.com"], ["k1", "a@example.com"]]);
    expect(await after.pending()).toBeNull(); // answered: cleared
  });

  it("keeps one attempt per user: after a dealership switch the same key is sent, not a new one (#230 re-review)", async () => {
    const mine = store();
    const sent: string[] = [];
    await expect(makeRedeemer(async (k) => { sent.push(k); throw uncertain(); }, async () => null, mine, keys()).redeem(A)).rejects.toThrow();
    // Same user, now acting for another dealership: the page remounts over the same user's store.
    const switched = makeRedeemer(async (k) => { sent.push(k); return made; }, async () => null, mine, () => "new-key");
    expect((await switched.resume()).pending?.key).toBe("k1");
    await expect(switched.redeem(A)).resolves.toBe(made);
    expect(sent).toEqual(["k1", "k1"]);
  });

  it("runs a resume and a redeem one after the other, and never clears a newer attempt", async () => {
    const mine = store();
    let answer!: (r: any) => void;
    const post = jest.fn(() => new Promise<any>((res) => { answer = res; }));
    const first = makeRedeemer(post, async () => null, mine, keys());
    const flight = first.redeem(A)!;
    const lookup = jest.fn(async () => null);
    const remounted = makeRedeemer(post, lookup, mine, keys());
    expect(remounted.redeem(A)).toBeNull();         // the user's redeem is already on its way
    const resumed = remounted.resume();
    await Promise.resolve();
    expect(lookup).not.toHaveBeenCalled();          // waits for the redeem
    await new Promise((r) => setTimeout(r, 0));
    answer(made);
    await expect(flight).resolves.toBe(made);
    expect(await resumed).toEqual({ made: null, pending: null });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when the attempt can't be kept on the device", async () => {
    const spy = jest.spyOn(storage, "setItem").mockResolvedValueOnce(false as never);
    const post = jest.fn(async () => made);
    await expect(makeRedeemer(post, async () => null, store(), keys()).redeem(A)).rejects.toThrow("wasn't sent");
    expect(post).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("on opening, finds a request an unanswered attempt made before the restart", async () => {
    const mine = store();
    await expect(makeRedeemer(async () => { throw uncertain(); }, async () => null, mine, keys()).redeem(A)).rejects.toThrow();
    const after = makeRedeemer(async () => made, async (k) => (k === "k1" ? made : null), mine, keys());
    expect(await after.resume()).toEqual({ made, pending: null });
    expect(await after.pending()).toBeNull();
  });
});
