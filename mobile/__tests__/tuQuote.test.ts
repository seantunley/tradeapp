/** #331: TransUnion is asked once per car (VIN, registration, mileage, year), and only when it can answer. */
import { describe, expect, it, jest } from "@jest/globals";
import { quoteKey } from "@/src/features/submit/useTuQuote";

jest.mock("@/src/api", () => ({ apiFetch: () => Promise.resolve({}) }));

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
