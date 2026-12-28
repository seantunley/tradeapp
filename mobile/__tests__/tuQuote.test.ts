/** #331 (re-review of #340): TransUnion is asked once per car, session and dealership, for that dealership, and a
 * value is offered only with a recorded quote for it; answers are forgotten at any change of session. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockApiFetch = jest.fn<(path: string, init?: any) => Promise<unknown>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: any) => mockApiFetch(path, init) }));

const { forgetQuotes, lookUp, quoteKey } = require("@/src/features/submit/useTuQuote");
const { bumpAuthGeneration } = require("@/src/context/authGeneration");

describe("TransUnion quote key", () => {
  it("is the same for the same car however it was typed", () => {
    const a = quoteKey({ vin: " wvwzzz6rzey000001 ", plate: "CA 123-456", mileage: "120,000", year: 2020 });
    expect(a).toBe("WVWZZZ6RZEY000001|CA123-456|120000|2020");
    expect(quoteKey({ vin: "WVWZZZ6RZEY000001", plate: "ca123-456", mileage: 120000, year: 2020 })).toBe(a);
  });

  it("carries the car's M&M code when it has one, and sends it (#1120)", async () => {
    forgetQuotes();
    mockApiFetch.mockReset();
    mockApiFetch.mockResolvedValue({ trade: 1, quote_id: "q", dealership_id: "DA" });
    const car = { vin: "WVWZZZ6RZEY000001", plate: "CA1", mileage: 1, year: 2020 };
    expect(quoteKey({ ...car, mm: " 29035470 " })).toBe("WVWZZZ6RZEY000001|CA1|1|2020|29035470");
    expect(quoteKey({ ...car, mm: "Typed in" })).toBe(quoteKey(car)); // not a code: left out
    // A code is 6 to 8 digits, as the server reads it (services/tu_valuation.py mm_code_of).
    expect(quoteKey({ ...car, mm: "125250" })).toBe("WVWZZZ6RZEY000001|CA1|1|2020|125250");
    for (const mm of ["12345", "123456789", "050205600000"]) expect(quoteKey({ ...car, mm })).toBe(quoteKey(car));
    await lookUp(quoteKey({ ...car, mm: "29035470" }), "DA");
    await lookUp(quoteKey(car), "DA");
    expect(JSON.parse(mockApiFetch.mock.calls[0][1].body).mm_code).toBe("29035470");
    expect(JSON.parse(mockApiFetch.mock.calls[1][1].body)).not.toHaveProperty("mm_code");
  });

  it("is null when TransUnion can't be asked: no VIN (or TBC), registration or mileage", () => {
    for (const q of [{ plate: "P1", mileage: "1" }, { vin: "TBC", plate: "P1", mileage: "1" }, { vin: "V1", mileage: "1" },
      { vin: "V1", plate: "P1" }, { vin: "V1", plate: "P1", mileage: "0" }, { vin: "V1", plate: " ", mileage: "5" }]) {
      expect(quoteKey(q)).toBeNull();
    }
  });
});

describe("paid lookups", () => {
  const A = "V1|P1|1000|2020", B = "V1|P1|2000|2020";
  beforeEach(() => {
    forgetQuotes();
    mockApiFetch.mockReset();
  });

  it("one request per car and dealership, made for that dealership; kept for revisits; in-flight shared", async () => {
    mockApiFetch.mockResolvedValue({ trade: 100000, retail: 120000, quote_id: "q1", dealership_id: "DA" });
    const [x, y] = await Promise.all([lookUp(A, "DA"), lookUp(A, "DA")]); // StrictMode / double render
    expect(x).toEqual({ state: "ok", trade: 100000, retail: 120000, id: "q1" });
    expect(y).toEqual(x);
    expect(mockApiFetch.mock.calls[0][1].headers).toEqual({ "X-Dealership-Id": "DA" });
    await lookUp(B, "DA");
    await lookUp(A, "DA"); // back to the first car: kept, not paid again
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
    mockApiFetch.mockResolvedValue({ trade: 100000, quote_id: "q2", dealership_id: "DB" });
    expect(await lookUp(A, "DB")).toEqual({ state: "ok", trade: 100000, retail: null, id: "q2" }); // another dealership: its own
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
  });

  it("says which variant the VIN was matched to when it isn't the one picked (#1591)", async () => {
    mockApiFetch.mockResolvedValueOnce({ trade: 5, quote_id: "q1", dealership_id: "DA", guide: "2027-01", vin_vehicle: { mm_code: "1", name: "3.0 HSE (250KW)" } });
    expect(await lookUp(A, "DA")).toEqual({ state: "ok", trade: 5, retail: null, id: "q1", guide: "January 2027", other: "3.0 HSE (250KW)" });
    mockApiFetch.mockResolvedValueOnce({ trade: null, quote_id: "q2", dealership_id: "DA", vin_vehicle: { mm_code: "1", name: null } });
    expect(await lookUp(B, "DA")).toEqual({ state: "none", trade: null, id: null, other: "another variant" });
  });

  it("a change of session, or a refused submit, forgets the kept answers", async () => {
    mockApiFetch.mockResolvedValue({ trade: 5, quote_id: "q1", dealership_id: "DA" });
    await lookUp(A, "DA");
    bumpAuthGeneration();
    await lookUp(A, "DA");
    forgetQuotes();
    await lookUp(A, "DA");
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
  });

  it("never offers a value without a recorded quote, or one for another dealership", async () => {
    mockApiFetch.mockResolvedValueOnce({ trade: 5, quote_id: null, dealership_id: "DA" })
      .mockResolvedValueOnce({ trade: 5, quote_id: "qx", dealership_id: "DB" })
      .mockResolvedValueOnce({ trade: null })
      .mockRejectedValueOnce(new Error("Couldn't record the TransUnion lookup"));
    expect(await lookUp(A, "DA")).toEqual({ state: "error", trade: null, id: null });
    expect(await lookUp(B, "DA")).toEqual({ state: "error", trade: null, id: null });
    expect(await lookUp("V2|P|1|", "DA")).toEqual({ state: "none", trade: null, id: null });
    expect(await lookUp("V3|P|1|", "DA")).toEqual({ state: "error", trade: null, id: null });
  });
});
