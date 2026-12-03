/** Dealer portal redesign (#211), Submit: the condition pills, display formats, the catalogue's pick rule (#239: stale
 * answers dropped, each field checked against its own list) and the Province of the dealership the car is for. */
import { describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { useState } from "react";

const mockFetch = jest.fn<(path: string) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockFetch(path) }));
// eslint-disable-next-line import/first
import { grouped, monthYear, PILL_SCORE, pillOf, PRESET, provinceFor } from "@/src/redesign/submit/model";
// eslint-disable-next-line import/first
import { settle, useCatalogue } from "@/src/redesign/submit/useCatalogue";

const empty = { year_of_production: null, make: null, model: null, derivative: null, fuel_type: null, transmission: null };

describe("condition pills", () => {
  it("store 3/6/9 and read back as the same pill", () => {
    for (const p of ["Poor", "Fair", "Good"] as const) expect(pillOf(PILL_SCORE[p])).toBe(p);
    expect(pillOf(1)).toBe("Poor");
    expect(pillOf(10)).toBe("Good");
    expect(pillOf(null)).toBeNull();
  });
  it("every Overall word pre-sets all four areas", () => {
    for (const pills of Object.values(PRESET)) expect(pills).toHaveLength(4);
  });
});

describe("formats", () => {
  it("groups digits with spaces and reads a disc expiry", () => {
    expect(grouped("86,000")).toBe("86 000");
    expect(grouped("")).toBe("");
    expect(monthYear("2027-03-31")).toBe("03 / 2027");
    expect(monthYear(null)).toBe("");
  });
});

describe("catalogue settle", () => {
  it("fills a later field left with one answer", async () => {
    const vals = { ...empty, year_of_production: 2019, make: "Toyota", model: "Hilux", derivative: "2.8 GD-6 Raider" };
    const get = async () => ({ fuel_types: ["Diesel"], transmissions: ["Manual"] });
    expect(await settle(3, vals, get)).toEqual({ ...vals, fuel_type: "Diesel", transmission: "Manual" });
  });
  it("clears a field the pick rules out, and everything after it", async () => {
    const vals = { ...empty, year_of_production: 2019, make: "VW", model: "Hilux", derivative: "2.8", fuel_type: "Diesel" };
    const get = async () => ({ models: ["Polo"], derivatives: ["2.8"], fuel_types: ["Diesel"] });
    expect(await settle(1, vals, get)).toEqual({ ...empty, year_of_production: 2019, make: "VW" });
  });
  it("checks each field against the list filtered by every field before it", async () => {
    const vals = { ...empty, year_of_production: 2019, make: "VW", model: "Polo", derivative: "2.8 GD-6" };
    const asked: string[] = [];
    const get = async (q: string): Promise<Record<string, string[]>> => {
      asked.push(q);
      return q.includes("model=Polo") ? { derivatives: ["1.0 TSI"] } : { models: ["Polo", "Golf"], derivatives: ["2.8 GD-6"] };
    };
    expect((await settle(1, vals, get)).derivative).toBeNull(); // offered for VW, but not for the Polo
    expect(asked[1]).toBe("year_of_production=2019&make=VW&model=Polo");
  });
  it("keeps a disc's make when the year is picked after it", async () => {
    const vals = { ...empty, year_of_production: 2019, make: "Toyota" };
    expect(await settle(0, vals, async () => ({ makes: ["BMW", "Toyota"], models: ["Hilux", "Corolla"] }))).toEqual(vals);
  });
});

function useVm(start: Record<string, any>) {
  const [v, set] = useState<Record<string, any>>(start);
  const setter = (k: string) => (x: any) => set((o) => ({ ...o, [k]: x }));
  return {
    yearOfProduction: v.year_of_production, make: v.make, model: v.model, derivative: v.derivative,
    fuelType: v.fuel_type, transmission: v.transmission, manualEntry: true,
    setYearOfProduction: setter("year_of_production"), setMake: setter("make"), setModel: setter("model"),
    setDerivative: setter("derivative"), setFuelType: setter("fuel_type"), setTransmission: setter("transmission"),
  } as any;
}

describe("catalogue pick", () => {
  it("drops a slower answer to an earlier pick (rapid changes keep the latest choice)", async () => {
    let slow!: (r: any) => void;
    mockFetch.mockImplementation((path: string) => {
      if (path.includes("model=Picanto")) return Promise.resolve({ derivatives: ["1.0 Start"] });
      if (path.includes("make=Kia") && !path.includes("model=")) return new Promise((r) => { slow = r; });
      return Promise.resolve({});
    });
    const start = { ...empty, year_of_production: 2018, make: "Toyota", model: "Hilux", derivative: "2.4" };
    const { result } = await renderHook(() => useCatalogue(useVm(start)));
    let first!: Promise<void>;
    await act(async () => { first = result.current.pick(1, "Kia"); });
    expect(result.current.values.model).toBeNull(); // cleared at once, before the list loads
    await act(async () => { await result.current.pick(2, "Picanto"); });
    expect(result.current.values).toMatchObject({ make: "Kia", model: "Picanto", derivative: "1.0 Start" });
    await act(async () => { slow({ models: ["Hilux"], derivatives: ["2.4"] }); await first; });
    expect(result.current.values).toMatchObject({ make: "Kia", model: "Picanto", derivative: "1.0 Start" });
  });
});

describe("province", () => {
  const group = { id: "g", name: "North", dealerships: [{ id: "DA", name: "A", province: "Gauteng" }, { id: "DB", name: "B", province: "KwaZulu-Natal" }] };
  it("is the dealership the car is for", () => {
    const manager = { dealership: { id: "DA", name: "A", province: "Gauteng" }, dealer_group: group } as any;
    expect(provinceFor(manager, "DB", null)).toBe("KwaZulu-Natal");
    expect(provinceFor(manager, "all", "DB")).toBe("KwaZulu-Natal");
    expect(provinceFor(manager, "all", null)).toBeNull();
    expect(provinceFor({ dealership: { id: "DA", name: "A", province: "Gauteng" } } as any, null, null)).toBe("Gauteng");
  });
});
