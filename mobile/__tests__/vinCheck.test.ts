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
  it("never holds the dealer up: no VIN, no answer, or a slow one", async () => {
    expect(await check({ vin: "TBC" })).toBe("ok");
    expect(mockFetch).not.toHaveBeenCalled();
    mockFetch.mockRejectedValueOnce(new Error("offline"));
    expect(await check()).toBe("ok");
    jest.useFakeTimers();
    try {
      mockFetch.mockReturnValueOnce(new Promise(() => {}));
      const slow = check();
      jest.advanceTimersByTime(4000);
      expect(await slow).toBe("ok");
    } finally {
      jest.useRealTimers();
    }
  });
});
