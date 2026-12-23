/** Dealer portal redesign (#211), Submit: the condition pills, display formats, the catalogue's pick rule (#239: stale
 * answers dropped, each field checked against its own list) and the Province of the dealership the car is for. */
import { describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { useRef, useState } from "react";

const mockFetch = jest.fn<(path: string) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockFetch(path) }));
let mockParams: Record<string, string | undefined> = {};
jest.mock("expo-router", () => ({ useLocalSearchParams: () => mockParams }));
const mockWarn = jest.fn();
jest.mock("@/src/components/feedback/toast", () => ({ toast: { warning: (...a: unknown[]) => mockWarn(...a), error: jest.fn() } }));
// eslint-disable-next-line import/first
import { grouped, monthYear, PILL_SCORE, pillOf, PRESET, provinceFor } from "@/src/redesign/submit/model";
// eslint-disable-next-line import/first
import { settle, useCatalogue } from "@/src/redesign/submit/useCatalogue";
// eslint-disable-next-line import/first
import { useScanLink } from "@/src/redesign/submit/useScanLink";

const empty = { year_of_production: null, make: null, model: null, derivative: null, fuel_type: null, transmission: null };

describe("condition pills", () => {
  it("store 3/6/9/10 and read back as the same pill", () => {
    for (const p of ["Poor", "Fair", "Good", "Excellent"] as const) expect(pillOf(PILL_SCORE[p])).toBe(p);
    expect(pillOf(1)).toBe("Poor");
    expect(pillOf(10)).toBe("Excellent");
    expect(pillOf(9)).toBe("Good");
    expect(pillOf(null)).toBeNull();
  });
  it("every Overall word pre-sets all four areas", () => {
    for (const pills of Object.values(PRESET)) expect(pills).toHaveLength(4);
    expect(PRESET.Excellent.map(p => PILL_SCORE[p])).toEqual([10, 10, 10, 10]);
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

/** The parts of the Submit view model useCatalogue reads, with the form's epoch as useSubmitFields keeps it: `load`
 * replaces the whole form (a reset or a draft) and moves the epoch, as resetForm and applyDraft do. */
function useVm(start: Record<string, any>, manualEntry = true) {
  const [v, set] = useState<Record<string, any>>(start);
  const formEpoch = useRef(0);
  const setter = (k: string) => (x: any) => set((o) => ({ ...o, [k]: x }));
  return {
    yearOfProduction: v.year_of_production, make: v.make, model: v.model, derivative: v.derivative,
    fuelType: v.fuel_type, transmission: v.transmission, manualEntry,
    setYearOfProduction: setter("year_of_production"), setMake: setter("make"), setModel: setter("model"),
    setDerivative: setter("derivative"), setFuelType: setter("fuel_type"), setTransmission: setter("transmission"),
    formEpoch, bumpForm: () => { formEpoch.current += 1; },
    load: (x: Record<string, any>) => { formEpoch.current += 1; set({ ...empty, ...x }); },
  } as any;
}

/** A pick whose catalogue answer is held until `release`. */
let picks = 0;
async function slowPick(start: Record<string, any>) {
  let release!: (r: any) => void;
  const make = `Mazda${++picks}`; // a fresh make each time: the catalogue cache keeps answers across tests
  mockFetch.mockImplementation((path: string) => (path.includes(`make=${make}`) && !path.includes("model=") ? new Promise((r) => { release = r; }) : Promise.resolve({})));
  const hook = await renderHook(() => {
    const vm = useVm(start);
    return { vm, cat: useCatalogue(vm) };
  });
  let pending!: Promise<void>;
  await act(async () => { pending = hook.result.current.cat.pick(1, make); });
  const finish = async () => { await act(async () => { release({ models: ["Hilux"], derivatives: ["2.4"] }); await pending; }); };
  return { hook, finish };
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

describe("a settle in flight when the form changes (#239)", () => {
  const start = { ...empty, year_of_production: 2017, make: "Toyota", model: "Hilux", derivative: "2.4" };
  it("Reset: the reset form stays empty", async () => {
    const { hook, finish } = await slowPick(start);
    await act(async () => { hook.result.current.vm.load({}); });
    await finish();
    expect(hook.result.current.cat.values).toEqual(empty);
  });
  it("switching to typing it in: nothing is refilled", async () => {
    const { hook, finish } = await slowPick(start);
    await act(async () => { hook.result.current.cat.invalidate(); });
    await finish();
    expect(hook.result.current.cat.values).toMatchObject({ model: null, derivative: null });
    expect(String(hook.result.current.cat.values.make)).toMatch(/^Mazda/);
  });
  it("a draft loaded meanwhile is kept as it was saved", async () => {
    const { hook, finish } = await slowPick(start);
    const draft = { year_of_production: 2020, make: "VW", model: "Polo", derivative: "1.0 TSI" };
    await act(async () => { hook.result.current.vm.load(draft); });
    await finish();
    expect(hook.result.current.cat.values).toEqual({ ...empty, ...draft });
  });
});

describe("check before submit", () => {
  it("clears what the catalogue no longer offers and says so; typed-in vehicles aren't checked", async () => {
    mockFetch.mockImplementation((path: string) => Promise.resolve(path.includes("model=Polo")
      ? { derivatives: ["1.0 TSI"] } : { years: [2020], makes: ["VW"], models: ["Polo"], fuel_types: ["Petrol"], transmissions: ["Manual"] }));
    const start = { ...empty, year_of_production: 2020, make: "VW", model: "Polo", derivative: "2.0 GTI" };
    const picked = await renderHook(() => useCatalogue(useVm(start, false)));
    let said: string | null = null;
    await act(async () => { said = await picked.result.current.check(); });
    expect(said).toMatch(/Derivative no longer matches/);
    expect(picked.result.current.values).toMatchObject({ model: "Polo", derivative: null });
    const typed = await renderHook(() => useCatalogue(useVm(start, true)));
    await act(async () => { said = await typed.result.current.check(); });
    expect(said).toBeNull();
  });
  it("stops when it filled a field in: the car is never sent with values the dealer hasn't seen", async () => {
    // The year, make and model lists come from the cache the test above filled; the derivative's list is new.
    mockFetch.mockImplementation(() => Promise.resolve({ fuel_types: ["Diesel"], transmissions: ["Auto"] }));
    const start = { ...empty, year_of_production: 2020, make: "VW", model: "Polo", derivative: "1.0 TSI" };
    const { result } = await renderHook(() => useCatalogue(useVm(start, false)));
    let said: string | null = null;
    await act(async () => { said = await result.current.check(); });
    expect(said).toMatch(/Fuel type was filled in/);
    expect(result.current.values).toMatchObject({ fuel_type: "Diesel", transmission: "Auto" });
    await act(async () => { said = await result.current.check(); });
    expect(said).toBeNull(); // pressed again, it goes
  });
});

describe("a car the list can't complete (#1021 review)", () => {
  const car = { ...empty, year_of_production: 2023, make: "BMW", model: "I4", derivative: "i4 eDRIVE40", fuel_type: "Electric" };
  const shown = async (start: Record<string, any>, transmissions: string[], count = 1, manual = false) => {
    mockFetch.mockImplementation(() => Promise.resolve({ derivatives: [start.derivative], fuel_types: ["Electric"], transmissions, count }));
    const hook = await renderHook(() => useCatalogue(useVm(start, manual)));
    await act(async () => {});
    return hook.result.current.missing;
  };
  it("names the field the list has no value for, and only then", async () => {
    expect(await shown(car, [])).toBe("Transmission");
    expect(await shown({ ...car, derivative: "i4 M50" }, ["Automatic"])).toBeNull();
    expect(await shown({ ...car, derivative: "not in the list" }, [], 0)).toBeNull();
    expect(await shown(car, [], 1, true)).toBeNull(); // already typing it in
  });
});

describe("scan link dealership (#239 re-review)", () => {
  /** The parts of the Submit view model useScanLink reads; `sent` stands for the success screen. */
  function useLinkVm() {
    const [sent, setSent] = useState(false);
    const formEpoch = useRef(0);
    const [linked, setLinked] = useState<string | null>(null);
    const [fns] = useState(() => ({ applyLicenseDiskParsed: jest.fn(), setManualLicenseNumber: jest.fn(), setVin: jest.fn() }));
    const vm = { ...fns, formEpoch, submittedModalOpen: sent } as any;
    useScanLink(vm, setLinked);
    return { linked, setSent, formEpoch, vm };
  }
  const taken = (dealership: string) => ({ disc: { license_number: "CA1", vin: "V1" }, dealership_id: dealership });

  it("binds the car the link was for, and the next car goes where the picker says", async () => {
    mockParams = { link: "L1" };
    mockFetch.mockImplementation(() => Promise.resolve(taken("DA")));
    const { result } = await renderHook(() => useLinkVm());
    await act(async () => {}); // the take's answer
    expect(result.current.linked).toBe("DA");
    expect(result.current.vm.applyLicenseDiskParsed).toHaveBeenCalledTimes(1);
    // no barcode text on this disc: the form is told so, and drops the text of the disc before it (#1493)
    expect(result.current.vm.applyLicenseDiskParsed).toHaveBeenCalledWith(expect.objectContaining({ licenseNumber: "CA1" }), null);
    await act(async () => { result.current.setSent(true); }); // sent: the success screen
    // Submit another (or the cached tab) has no binding, so the submit hook takes the picker's dealership.
    expect(result.current.linked).toBeNull();
  });

  it("a draft opened or a car typed in from Get cover ends the binding", async () => {
    mockParams = { link: "L2" };
    mockFetch.mockImplementation(() => Promise.resolve(taken("DB")));
    const { result, rerender } = await renderHook(() => useLinkVm());
    await act(async () => {});
    expect(result.current.linked).toBe("DB");
    mockParams = { link: "L2", draft: "D1" };
    await rerender({});
    expect(result.current.linked).toBeNull();
    await act(async () => {});
    mockParams = { link: "L2", draft: "D1", reg: "GP 1" }; // bound again would need a new link; a typed car never binds
    await rerender({});
    expect(result.current.linked).toBeNull();
    expect(result.current.vm.setManualLicenseNumber).toHaveBeenCalledWith("GP 1");
  });

  it("a disc that arrives after the form was replaced is not filled in or bound", async () => {
    let answer!: (r: any) => void;
    mockParams = { link: "L3" };
    mockFetch.mockImplementation(() => new Promise((r) => { answer = r; }));
    mockWarn.mockClear();
    const { result } = await renderHook(() => useLinkVm());
    result.current.formEpoch.current += 1; // Reset or a draft while the take is on its way
    await act(async () => { answer(taken("DA")); });
    expect(result.current.vm.applyLicenseDiskParsed).not.toHaveBeenCalled();
    expect(result.current.linked).toBeNull();
    expect(mockWarn).toHaveBeenCalled();
  });

  it("a new link ends the old binding at once, before its own disc arrives", async () => {
    let answer!: (r: any) => void;
    mockParams = { link: "L4" };
    mockFetch.mockImplementation(() => Promise.resolve(taken("DA")));
    const { result, rerender } = await renderHook(() => useLinkVm());
    await act(async () => {});
    expect(result.current.linked).toBe("DA");
    mockFetch.mockImplementation(() => new Promise((r) => { answer = r; }));
    mockParams = { link: "L5" };
    await rerender({});
    expect(result.current.linked).toBeNull(); // A's binding is gone while L5's take is on its way
    await act(async () => { answer(taken("DB")); });
    expect(result.current.linked).toBe("DB");
  });

  it("a car typed in while a take is on its way voids that take", async () => {
    let answer!: (r: any) => void;
    mockParams = { link: "L6" };
    mockFetch.mockImplementation(() => new Promise((r) => { answer = r; }));
    mockWarn.mockClear();
    const { result, rerender } = await renderHook(() => useLinkVm());
    mockParams = { link: "L6", reg: "GP 2" };
    await rerender({});
    await act(async () => { answer(taken("DA")); });
    expect(result.current.vm.applyLicenseDiskParsed).not.toHaveBeenCalled();
    expect(result.current.linked).toBeNull();
    expect(mockWarn).toHaveBeenCalled();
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
