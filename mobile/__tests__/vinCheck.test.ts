/** The warning when the car picked doesn't match its VIN (#1044): shown once per difference, always skippable, and never
 * in the dealer's way when the check can't answer. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockFetch = jest.fn<(path: string, init?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: any) => mockFetch(path, init) }));
// eslint-disable-next-line import/first
import { checkVin, type PickedCar } from "@/src/redesign/submit/vinCheck";

const car: PickedCar = { vin: " wvwzzz auzew 000001 ", make: "VW", model: "Golf", year: 2011, manual: false };
const YEAR = { field: "year", text: "The VIN says 2014. You picked 2011." };
const confirm = jest.fn<(o: any) => Promise<boolean>>();
const check = (over: Partial<PickedCar> = {}, seen = new Set<string>()) => checkVin({ ...car, ...over }, seen, { confirm });

beforeEach(() => { mockFetch.mockReset(); confirm.mockReset(); });

describe("checkVin", () => {
  it("says nothing when the car fits", async () => {
    mockFetch.mockResolvedValue({ problems: [] });
    expect(await check()).toBe("ok");
    expect(confirm).not.toHaveBeenCalled();
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({
      vin: "WVWZZZAUZEW000001", make: "VW", model: "Golf", year_of_production: 2011, manual_entry: false });
  });
  it("warns, and goes back or carries on as the dealer chooses", async () => {
    mockFetch.mockResolvedValue({ problems: [YEAR] });
    confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await check()).toBe("back");
    expect(await check()).toBe("skipped");
    expect(confirm.mock.calls[0][0].message).toContain(YEAR.text);
    expect(confirm.mock.calls[0][0]).toMatchObject({ confirmLabel: "Continue anyway", cancelLabel: "Go back" });
  });
  it("asks once for the same difference, and again for a new one", async () => {
    const seen = new Set<string>();
    confirm.mockResolvedValue(true);
    mockFetch.mockResolvedValue({ problems: [YEAR] });
    expect([await check({}, seen), await check({}, seen)]).toEqual(["skipped", "skipped"]);
    expect(confirm).toHaveBeenCalledTimes(1);
    mockFetch.mockResolvedValue({ problems: [YEAR, { field: "model", text: "TransUnion says this is a POLO. You picked Golf." }] });
    expect(await check({}, seen)).toBe("skipped");
    expect(confirm).toHaveBeenCalledTimes(2);
  });
  it("names the dealership the car is for and the accepted quote, and what was seen belongs to them", async () => {
    const seen = new Set<string>();
    confirm.mockResolvedValue(true);
    mockFetch.mockResolvedValue({ problems: [YEAR] });
    await check({ dealership: "D1", quoteId: "q1" }, seen);
    expect(mockFetch.mock.calls[0][1].headers).toEqual({ "X-Dealership-Id": "D1" });
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toMatchObject({ tu_quote_id: "q1" });
    await check({ dealership: "D1", quoteId: "q1" }, seen);
    expect(confirm).toHaveBeenCalledTimes(1);                          // the same branch and quote: asked once
    await check({ dealership: "D1", quoteId: "q2" }, seen);
    await check({ dealership: "D1" }, seen);
    expect(confirm).toHaveBeenCalledTimes(1);                          // a year says the same whatever the quote: not asked again at Submit
    await check({ dealership: "D2", quoteId: "q1" }, seen);
    expect(confirm).toHaveBeenCalledTimes(2);                          // another branch: a new warning
    const model = { field: "model", text: "TransUnion says this is a POLO. You picked Golf." };
    mockFetch.mockResolvedValue({ problems: [model] });
    await check({ dealership: "D1", quoteId: "q1" }, seen);
    await check({ dealership: "D1", quoteId: "q1" }, seen);
    expect(confirm).toHaveBeenCalledTimes(3);                          // a model warning: once for its quote
    await check({ dealership: "D1", quoteId: "q2" }, seen);
    await check({ dealership: "D1" }, seen);
    expect(confirm).toHaveBeenCalledTimes(5);                          // another quote, or none: a new one
    await check({}, new Set());
    expect(mockFetch.mock.calls.at(-1)![1].headers).toBeUndefined();
    expect(JSON.parse(mockFetch.mock.calls.at(-1)![1].body)).not.toHaveProperty("tu_quote_id");
  });
  it("never holds the dealer up: no VIN, no answer, or a slow one, and says when it couldn't check", async () => {
    expect(await check({ vin: "TBC" })).toBe("ok");
    expect(mockFetch).not.toHaveBeenCalled();
    mockFetch.mockRejectedValueOnce(new Error("offline"));
    expect(await check()).toBe("unchecked");
    mockFetch.mockResolvedValueOnce({ detail: "Service unavailable" }); // an answer without a list is no answer
    expect(await check()).toBe("unchecked");
    jest.useFakeTimers();
    try {
      mockFetch.mockReturnValueOnce(new Promise(() => {}));
      const slow = check();
      jest.advanceTimersByTime(4000);
      expect(await slow).toBe("unchecked");
    } finally {
      jest.useRealTimers();
    }
    expect(confirm).not.toHaveBeenCalled();
  });
  it("a failed last check keeps a warning already accepted for the same evidence, and nothing else (#1047 review)", async () => {
    const seen = new Set<string>();
    confirm.mockResolvedValue(true);
    mockFetch.mockResolvedValueOnce({ problems: [YEAR] });
    expect(await check({ dealership: "D1" }, seen)).toBe("skipped");          // step one: accepted
    mockFetch.mockRejectedValue(new Error("offline"));                     // every later check fails
    expect(await check({ dealership: "D1", quoteId: "q1" }, seen)).toBe("unchecked-skipped"); // unchanged: still accepted
    expect(await check({ dealership: "D1", year: 2014 }, seen)).toBe("unchecked");  // year edited
    expect(await check({ dealership: "D1", make: "Audi" }, seen)).toBe("unchecked"); // make edited
    expect(await check({ dealership: "D2" }, seen)).toBe("unchecked");               // another dealership
    expect(await check({ dealership: "D1", vin: "WVWZZZAUZEW000002" }, seen)).toBe("unchecked"); // another VIN
    expect(confirm).toHaveBeenCalledTimes(1);
  });
  it("a model warning accepted for one quote isn't carried to another when the last check fails", async () => {
    const seen = new Set<string>();
    confirm.mockResolvedValue(true);
    mockFetch.mockResolvedValueOnce({ problems: [{ field: "model", text: "TransUnion says this is a POLO. You picked Golf." }] });
    expect(await check({ dealership: "D1", quoteId: "q1" }, seen)).toBe("skipped");
    mockFetch.mockRejectedValue(new Error("offline"));
    expect(await check({ dealership: "D1", quoteId: "q1" }, seen)).toBe("unchecked-skipped");
    expect(await check({ dealership: "D1", quoteId: "q2" }, seen)).toBe("unchecked");
    expect(await check({ dealership: "D1", quoteId: "q1", model: "Polo" }, seen)).toBe("unchecked");
  });
});
