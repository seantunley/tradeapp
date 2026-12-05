/** #331 (review of #340): TransUnion is asked once per car, sign-in and dealership, and only when it can answer:
 * answers are kept (not just the last), a request in flight is shared, and a failure is asked again next time. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockApiFetch = jest.fn<(path: string, init?: unknown) => Promise<unknown>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: unknown) => mockApiFetch(path, init) }));

const { forgetQuotes, lookUp, quoteKey } = require("@/src/features/submit/useTuQuote");

describe("TransUnion quote key", () => {
  it("is the same for the same car however it was typed", () => {
    const a = quoteKey({ vin: " wvwzzz6rzey000001 ", plate: "CA 123-456", mileage: "120,000", year: 2020 });
    expect(a).toBe("WVWZZZ6RZEY000001|CA123-456|120000|2020");
    expect(quoteKey({ vin: "WVWZZZ6RZEY000001", plate: "ca123-456", mileage: 120000, year: 2020 })).toBe(a);
  });

  it("changes with the mileage, so a changed odometer is looked up again", () => {
    expect(quoteKey({ vin: "V1", plate: "P1", mileage: "1000" })).not.toBe(quoteKey({ vin: "V1", plate: "P1", mileage: "2000" }));
  });

  it("is null when TransUnion can't be asked: no VIN (or TBC), registration or mileage", () => {
    for (const q of [{ plate: "P1", mileage: "1" }, { vin: "TBC", plate: "P1", mileage: "1" }, { vin: "V1", mileage: "1" },
      { vin: "V1", plate: "P1" }, { vin: "V1", plate: "P1", mileage: "0" }, { vin: "V1", plate: " ", mileage: "5" }]) {
      expect(quoteKey(q)).toBeNull();
    }
  });
});

describe("paid lookups", () => {
  beforeEach(() => {
    forgetQuotes();
    mockApiFetch.mockReset();
  });

  it("one request per car, sign-in and dealership; answers kept for revisits; in-flight shared", async () => {
    mockApiFetch.mockResolvedValue({ trade: 100000, quote_id: "q1" });
    const a = "V1|P1|1000|2020", b = "V1|P1|2000|2020";
    const [x, y] = await Promise.all([lookUp(a, "1|DA"), lookUp(a, "1|DA")]); // StrictMode / double render
    expect(x).toEqual({ state: "ok", trade: 100000, id: "q1" });
    expect(y).toEqual(x);
    await lookUp(b, "1|DA");
    await lookUp(a, "1|DA"); // back to the first car: kept, not paid again
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
    await lookUp(a, "2|DA"); // another sign-in
    await lookUp(a, "1|DB"); // another dealership
    expect(mockApiFetch).toHaveBeenCalledTimes(4);
  });

  it("no value, or a failure: shown as such; a failure is asked again next time", async () => {
    mockApiFetch.mockResolvedValueOnce({ trade: null }).mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce({ trade: 5, quote_id: "q2" });
    expect(await lookUp("V2|P|1|", "1|")).toEqual({ state: "none", trade: null, id: null });
    expect(await lookUp("V3|P|1|", "1|")).toEqual({ state: "error", trade: null, id: null });
    expect(await lookUp("V3|P|1|", "1|")).toEqual({ state: "ok", trade: 5, id: "q2" });
  });
});
