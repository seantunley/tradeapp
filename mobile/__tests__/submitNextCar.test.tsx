/** #1499: one car's details never reach the next car. The app's own Submit form runs here; only the server, the router and
 *  the scan hand-over are stood in for. */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, renderHook } from "@testing-library/react-native";
import { Alert, AppState } from "react-native";

const mockApi = jest.fn<(url: string, init?: any) => Promise<any>>();
let mockFocus: (() => any) | null = null;
let mockScan: any = null;
let mockParams: Record<string, string> = {};
let mockForm: any = null; // the wizard's form, as its first step gets it
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init: unknown) => mockApi(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "dealer", role: "dealer" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ dealershipForNewRecord: () => ({}),
  SubmitDealershipPicker: () => null, submitDealershipId: () => "D1", useActingDealership: () => null }));
jest.mock("@/src/redesign/submit/StepVehicle", () => ({ StepVehicle: ({ vm }: any) => { mockForm = vm; return null; } }));
jest.mock("@/src/redesign/submit/useCatalogue", () => ({ useCatalogue: () => ({}) }));
jest.mock("@/src/redesign/submit/useScanLink", () => ({ useScanLink: () => {} }));
const mockInfo = jest.fn();
jest.mock("@/src/features/submit/useTuQuote", () => ({ useTuQuote: () => ({ state: "missing", id: null }) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { info: (...a: unknown[]) => mockInfo(...a), warning: () => {}, success: () => {}, error: () => {} } }));
jest.mock("@/src/features/submit/useReconSuggestions", () => ({ useReconSuggestions: () => null }));
jest.mock("@/src/redesign/recon/preference", () => ({ useReconPreference: () => ({}) }));
jest.mock("@/src/features/submit/useInspectionAudio", () => ({ useInspectionAudio: () => ({ blocked: false }) }));
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ feedDays: true }) }));
jest.mock("expo-router", () => ({
  useFocusEffect: (cb: any) => { mockFocus = cb; }, useRouter: () => ({}), useLocalSearchParams: () => mockParams,
  useNavigation: () => ({ setParams: () => {} }), useIsFocused: () => true, usePathname: () => "/submit", Link: "Link",
}));
jest.mock("@/src/features/scan/discScan", () => ({ takeScan: async () => { const s = mockScan; mockScan = null; return s; } }));

/* eslint-disable import/first */
import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { holdUnfinished } from "@/src/features/session/unfinished";
import { useAutoDraft } from "@/src/features/submit/hooks/useAutoDraft";
import { useSubmitVehicle } from "@/src/features/submit/useSubmitVehicle";
import * as nav from "@/src/redesign/nav";
import { SubmitRedesign } from "@/src/redesign/submit/SubmitRedesign";
import { unsavedWork } from "@/src/utils/unsavedWork";
/* eslint-enable import/first */

const photo = (n: string) => `data:image/jpeg;base64,${n.repeat(40)}`;
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const scanned = async (scan: unknown) => {
  mockScan = scan;
  await act(async () => { mockFocus!(); await new Promise((r) => setTimeout(r, 5)); });
};
const disc = (licenseNumber: string, vin: string, make = "Toyota") =>
  ({ raw: "", photo: photo("z"), parsed: { raw: "", licenseNumber, vin, make, colour: "Red", engineNo: `E${vin.slice(-4)}` } });
const VIN_A = "AHTFR22G106012345", VIN_B = "WVWZZZ1KZAW123456";
const open = () => renderHook(() => {
  const vm = useSubmitVehicle({ seekingCover: true });
  return { ...vm, status: useAutoDraft(vm, 1) };
});
/** Opens a saved draft in the form, as its link in Saved drafts does. */
const openDraft = async (view: Awaited<ReturnType<typeof open>>, id: string) => {
  mockParams = { draft: id };
  await view.rerender({});
  await wait(5);
};
const posted = (url: string) => mockApi.mock.calls.filter(([u, i]) => u === url && i?.method === "POST");
const saves = () => posted("/api/drafts/checkpoint").map(([, i]) => JSON.parse(i.body));

/** Every field of the form, filled in, as a saved draft holds it. */
const FULL = {
  make_name: "Toyota", fuel_type: "Diesel", year_of_production: 2019, transmission: "Manual", model_name: "Hilux",
  derivative_name: "2.4", year_registered: 2019, license_disk_data: "%MVL1CC05%", license_disk_info: { raw: "", vin: VIN_A },
  license_disk_photo: photo("z"), license_number: "AAA111GP", manual_entry: true, colour: "White",
  vin: VIN_A, engine_number: "ENGA", mechanical_condition: 6, cosmetic_condition: 6, interior_condition: 6, history_condition: 6,
  service_history: "Partial Service History", last_service_date: "2024-06-01", last_service_mileage: "80000", service_record: { interval_km: 15000, done: [15000] },
  photos: { front_quarter: photo("a"), front: photo("b"), driver_side: photo("c"), passenger_side: photo("d"), rear: photo("e"), interior: photo("f") },
  mileage: "86000", paint_evidence: true, paint_quality: "Fair", accident_damage: true, accident_damage_types: ["Minor"],
  recon_items: [{ category: "Tyres", amount: "2000", photos: [photo("g")], area: "Left front" }],
  factory_warranty_status: "active", maintenance_plan_status: "active", service_plan_status: "active", body_type: "Bakkie", province: "Limpopo",
  overall_condition: "Good", feed_days: "7", extras_fitted: ["Canopy"], extras_other: "Rack",
  marked_panels: [{ panel: "bonnet", state: "Dents", additional_states: [], microns: null }], panel_photos: { bonnet: photo("h") },
};

beforeEach(() => {
  mockScan = null;
  mockParams = {};
  mockInfo.mockClear();
  mockApi.mockReset().mockImplementation(async (url) => {
    if (url.startsWith("/api/vehicles/options")) return { makes: ["Toyota", "Volkswagen"], years: [2019] };
    if (url === "/api/drafts/checkpoint") return { draft: { id: "d1", updated_at: "r1" } };
    if (url === "/api/submissions") return { submission: { id: "A", reference: "TA-A" }, id: "A" };
    return {};
  });
});

describe("the form after a car is sent, Reset or saved (S1)", () => {
  const differ = (now: any, blank: any) => Object.keys(now).filter((k) => JSON.stringify(now[k]) !== JSON.stringify(blank[k]));

  test("every field goes back to blank, however the form is cleared", async () => {
    const { result } = await open();
    const blank = JSON.parse(JSON.stringify(result.current.collectDraftPayload()));
    const sending = async () => { result.current.handleSubmit(); await new Promise((r) => setTimeout(r, 30)); };
    for (const clear of [() => result.current.resetForm(), () => result.current.resetAll(), sending]) {
      await act(async () => { result.current.applyDraft(FULL); });
      await act(async () => { result.current.setUnseen(clear !== sending); });
      // A field added to the form later must be in FULL, so it is checked here too.
      expect(differ(result.current.collectDraftPayload(), blank)).toEqual(
        Object.keys(blank).filter((k) => clear !== sending || k !== "unseen"));
      await act(async () => { await clear(); });
      expect(differ(result.current.collectDraftPayload(), blank)).toEqual([]);
    }
    expect(result.current.submittedModalOpen).toBe(true);
  });

  test("a warranty or plan cleared again is saved and sent as not answered (#1613)", async () => {
    const { result } = await open();
    await act(async () => { result.current.applyDraft(FULL); });
    await act(async () => { result.current.setFactoryWarrantyStatus(null); result.current.setMaintenancePlanStatus(null); result.current.setServicePlanStatus(null); });
    const none = { factory_warranty_status: null, maintenance_plan_status: null, service_plan_status: null };
    expect(result.current.collectDraftPayload()).toMatchObject(none);
    await act(async () => { result.current.handleSubmit(); await new Promise((r) => setTimeout(r, 30)); });
    expect(JSON.parse(posted("/api/submissions")[0][1].body)).toMatchObject(none);
  });

  test("the next disc brings its own plate, and the empty form saves no draft", async () => {
    const { result } = await open();
    await scanned(disc("AAA111GP", VIN_A));
    await act(async () => { result.current.applyDraft({ ...FULL, license_number: result.current.manualLicenseNumber }); });
    await act(async () => { result.current.handleSubmit(); await new Promise((r) => setTimeout(r, 30)); });
    expect(result.current.submittedModalOpen).toBe(true);
    mockApi.mockClear();
    await act(async () => { result.current.setSubmittedModalOpen(false); });
    await wait(1700);
    expect(posted("/api/drafts/checkpoint")).toEqual([]);
    await scanned(disc("BBB222GP", VIN_B, "Volkswagen"));
    expect(result.current).toMatchObject({ manualLicenseNumber: "BBB222GP", vin: VIN_B, make: "Volkswagen", engineNo: "E3456" });
  });
});

test("another car's disc, and the draft can't be saved: the car sent says that the draft's position isn't its own (#1563)", async () => {
  const { result } = await open();
  await scanned(disc("AAA111GP", VIN_A));
  await act(async () => { result.current.applyDraft({ ...FULL, license_number: result.current.manualLicenseNumber }); });
  const other = mockApi.getMockImplementation()!;
  mockApi.mockImplementation(async (url, init) => {
    if (url === "/api/drafts/checkpoint") throw Object.assign(new Error("This draft changed."), { status: 409 });
    return other(url, init);
  });
  await scanned(disc("BBB222GP", VIN_B, "Volkswagen"));
  await wait(1700);
  expect(saves().at(-1).loaded_location).toBeNull(); // tried, and refused
  await act(async () => {
    result.current.setModel("Polo"); result.current.setDerivative("1.0"); result.current.setFuelType("Petrol"); result.current.setTransmission("Manual");
    result.current.setYearOfProduction(2019); result.current.setYearRegistered(2019); result.current.setBodyType("Hatchback"); result.current.setColour("White");
  });
  await act(async () => { result.current.askLocation(); result.current.handleSubmit(); await new Promise((r) => setTimeout(r, 200)); });
  expect(posted("/api/submissions").map(([, i]) => JSON.parse(i.body).loaded_location.another_car)).toEqual([true]);
});

describe("a submit whose answer was lost (S3)", () => {
  const sent = () => posted("/api/submissions").map(([, i]) => ({ key: i.headers["Idempotency-Key"], body: JSON.parse(i.body) }));
  /** The server's rules (test_submit_repeat.py): it keeps the car, but its first `lose` answers never arrive. A create
   *  key and the key of the draft it made are one. */
  const kept = (key: string) => (key.startsWith("draft-") ? key : `draft-of-${key}`);
  function server(lose: number) {
    const cars = new Map<string, any>();
    const other = mockApi.getMockImplementation()!;
    mockApi.mockImplementation(async (url, init) => {
      if (url === "/api/drafts/checkpoint") {
        const { id, create_key } = JSON.parse(init.body);
        return { draft: { id: id ?? `of-${create_key}`, updated_at: "r1" } };
      }
      if (url !== "/api/submissions") return other(url, init);
      const key = kept(init.headers["Idempotency-Key"]), body = JSON.parse(init.body), prior = cars.get(key);
      if (!prior) cars.set(key, { ...body, reference: `TA-${cars.size + 1}` });
      if (!prior && lose-- > 0) throw new Error("Network request failed");
      const { reference } = cars.get(key);
      if (!prior || prior.mileage === body.mileage && prior.vin === body.vin) return { submission: { id: reference, reference }, id: reference, duplicate: !!prior };
      throw Object.assign(new Error("[object Object]"), { status: 409, data: { detail: { code: "already_submitted", reference,
        other_vehicle: prior.vin !== body.vin, detail: `This vehicle was already submitted as ${reference}.` } } });
    });
    return cars;
  }
  const submit = (form: { current: any }) => act(async () => { form.current.handleSubmit("q1"); await new Promise((r) => setTimeout(r, 30)); });
  const CAR_B = { ...FULL, vin: VIN_B, license_number: "BBB222GP", license_disk_info: { raw: "", vin: VIN_B } };

  test("trying again sends the same key and shows that car's reference once", async () => {
    const cars = server(1);
    const { result } = await open();
    await act(async () => { result.current.applyDraft(FULL); });
    await submit(result);
    expect(result.current.submittedModalOpen).toBe(false);
    await wait(1700); // the draft is saved meanwhile: still this car's first key
    await submit(result);
    expect(sent()[1].key).toBe(sent()[0].key);
    expect(result.current).toMatchObject({ submittedModalOpen: true, submittedReference: "TA-1" });
    expect(cars.size).toBe(1);
    expect(mockInfo).not.toHaveBeenCalled();
  });

  test.each([
    ["Reset", (view: any) => act(async () => view.result.current.resetForm())],
    ["Save draft", (view: any) => act(async () => { await view.result.current.saveAsDraft(); })],
    ["another saved draft", (view: any) => openDraft(view, "b")],
  ])("after %s the next car has a key of its own and is saved", async (_name, replace) => {
    const cars = server(1);
    const view = await open();
    const { result } = view;
    await act(async () => { result.current.applyDraft(FULL); });
    await submit(result);
    const other = mockApi.getMockImplementation()!;
    mockApi.mockImplementation(async (url, init) => (url === "/api/drafts/b" ? { draft: { id: "b", updated_at: "r7", data: CAR_B } } : other(url, init)));
    await replace(view);
    await act(async () => { result.current.applyDraft(CAR_B); });
    await submit(result);
    expect([...cars.values()].map((c) => c.vin)).toEqual([VIN_A, VIN_B]);
    expect(result.current.submittedReference).toBe("TA-2");
  });

  test("another car's disc read into the same form is still sent, as its own car", async () => {
    const cars = server(1);
    const { result } = await open();
    await act(async () => { result.current.applyDraft(FULL); });
    await submit(result);
    await act(async () => { result.current.applyDraft(CAR_B); });
    await submit(result);
    expect([...cars.values()].map((c) => c.vin)).toEqual([VIN_A, VIN_B]);
    expect(result.current).toMatchObject({ submittedModalOpen: true, submittedReference: "TA-2" });
  });

  test("a detail corrected after the lost answer is said, never dropped", async () => {
    server(1);
    const { result } = await open();
    await act(async () => { result.current.applyDraft(FULL); });
    await submit(result);
    await act(async () => { result.current.setMileage("87,000"); });
    await submit(result);
    expect(result.current).toMatchObject({ submittedModalOpen: false, error: "This vehicle was already submitted as TA-1.", mileage: "87,000" });
  });

  test("a photo changed after the lost answer is said", async () => {
    server(1);
    const { result } = await open();
    await act(async () => { result.current.applyDraft(FULL); });
    await submit(result);
    await act(async () => { result.current.setPhotos({ ...result.current.photos, rear: photo("k") }); });
    await submit(result);
    expect(result.current.submittedModalOpen).toBe(true);
    expect(mockInfo).toHaveBeenCalledWith("Already submitted the first time", expect.stringContaining("Photos you changed"));
  });

  test("the draft opened again after the app closed sends the key it was submitted with", async () => {
    server(1);
    const first = await open();
    await act(async () => { first.result.current.applyDraft(FULL); });
    await wait(1700);
    await submit(first.result);
    const [{ key }] = sent();
    const id = first.result.current.writer.snapshot()!.id;
    await first.unmount();
    const other = mockApi.getMockImplementation()!;
    mockApi.mockImplementation(async (url, init) => (url === `/api/drafts/${id}` ? { draft: { id, updated_at: "r1", data: FULL } } : other(url, init)));
    const view = await open();
    const { result } = view;
    await openDraft(view, id);
    await submit(result);
    expect(sent()[1].key).toBe(key);
    expect(result.current).toMatchObject({ submittedModalOpen: true, submittedReference: "TA-1" });
  });

  /** The app closes; the draft it saved is opened in a new form, holding `data`. */
  async function reopened(first: Awaited<ReturnType<typeof open>>, data: unknown) {
    const id = first.result.current.writer.snapshot()!.id;
    await first.unmount();
    const other = mockApi.getMockImplementation()!;
    mockApi.mockImplementation(async (url, init) => (url === `/api/drafts/${id}` ? { draft: { id, updated_at: "r1", data } } : other(url, init)));
    const view = await open();
    await openDraft(view, id);
    return view.result;
  }

  test("a car sent before it had a draft is not loaded twice from the draft saved after it", async () => {
    const cars = server(1);
    const first = await open();
    await act(async () => { first.result.current.applyDraft(FULL); });
    await submit(first.result); // at once: no draft was ever saved
    expect(saves()).toEqual([]);
    await wait(1700);
    expect(saves()).toHaveLength(1);
    const result = await reopened(first, FULL);
    await submit(result);
    expect(sent()[1].key).not.toBe(sent()[0].key); // the draft's own: the server knows them as one
    expect(cars.size).toBe(1);
    expect(result.current).toMatchObject({ submittedModalOpen: true, submittedReference: "TA-1" });
  });

  test("nor is the second car of a form that lost both answers", async () => {
    const cars = server(2);
    const first = await open();
    await act(async () => { first.result.current.applyDraft(FULL); });
    await submit(first.result);
    await act(async () => { first.result.current.applyDraft(CAR_B); });
    await submit(first.result); // refused under the first car's key, then sent under the next: saved, and lost again
    expect([...cars.values()].map((c) => c.vin)).toEqual([VIN_A, VIN_B]);
    await wait(1700);
    const result = await reopened(first, CAR_B);
    await submit(result);
    expect(cars.size).toBe(2);
    expect(result.current).toMatchObject({ submittedModalOpen: true, submittedReference: "TA-2" });
  });

  test.each([["the car", [FULL]], ["the second car of the form", [FULL, CAR_B]]])(
    "signed out before the first save, %s is not loaded twice from the draft saved after signing in again", async (_name, list) => {
      const cars = server(list.length);
      const first = await open();
      for (const car of list) {
        await act(async () => { first.result.current.applyDraft(car); });
        await submit(first.result);
      }
      expect(holdUnfinished()).toBe(true); // the app signs the dealer out: nothing was saved yet
      bumpAuthGeneration();
      await act(async () => { await first.unmount(); });
      expect(saves()).toEqual([]);
      const again = await open();
      expect(mockInfo).toHaveBeenCalledWith("Your unfinished valuation is back", expect.anything());
      await wait(1700);
      expect(saves()).toHaveLength(1);
      const result = await reopened(again, list.at(-1));
      await submit(result);
      expect(cars.size).toBe(list.length);
      expect(result.current).toMatchObject({ submittedModalOpen: true, submittedReference: `TA-${list.length}` });
    });

  test("an empty answer sends nothing twice", async () => {
    mockApi.mockImplementation(async () => null);
    const { result } = await open();
    await act(async () => { result.current.applyDraft(FULL); });
    await submit(result);
    expect(sent()).toHaveLength(1);
  });
});

describe("another car while one is unfinished (S2)", () => {
  const SPEC = { model: "Hilux", derivative: "2.4", fuelType: "Diesel", transmission: "Manual", yearOfProduction: 2019, yearRegistered: 2019, bodyType: "Bakkie" };
  const EMPTY = Object.fromEntries(Object.keys(SPEC).map((k) => [k, null]));

  test("the disc of another car replaces everything that names the car", async () => {
    const { result } = await open();
    await act(async () => { result.current.applyDraft(FULL); });
    expect(result.current).toMatchObject({ ...SPEC, make: "Toyota", vin: VIN_A });
    await scanned({ ...disc("BBB222GP", VIN_B, "Volkswagen"), parsed: { licenseNumber: "BBB222GP", vin: VIN_B, make: "Volkswagen" } });
    // The engine number and colour this disc doesn't give are unknown, never the last car's.
    expect(result.current).toMatchObject({ ...EMPTY, manualLicenseNumber: "BBB222GP", vin: VIN_B, make: "Volkswagen", engineNo: "TBC", colour: null });
    expect(result.current.mileage).toBe("86,000"); // what the dealer typed about the car on the floor stays to be checked
  });

  test("the same car's disc read again keeps what the dealer chose", async () => {
    const { result } = await open();
    await act(async () => { result.current.applyDraft(FULL); });
    await scanned(disc("AAA111GP", VIN_A));
    expect(result.current).toMatchObject({ ...SPEC, make: "Toyota", vin: VIN_A, colour: "White", engineNo: "E2345" }); // printed on the disc
  });

  test("a VIN typed wrong is not another car: the registration agrees", async () => {
    const { result } = await open();
    await act(async () => {
      result.current.applyDraft({ ...FULL, license_disk_data: null, license_disk_info: null, vin: "AHTFR22G106012346" });
    });
    await scanned(disc("AAA111GP", VIN_A));
    expect(result.current).toMatchObject({ ...SPEC, manualLicenseNumber: "AAA111GP" });
  });

  test("a new scan or New valuation opens a form of its own; the car left there is saved", async () => {
    const at = (href: string) => Object.fromEntries(new URL(href, "https://x").searchParams);
    expect(nav.newCar()).not.toBe(nav.newCar());
    mockParams = at(nav.newCar("scan"));
    const page = await render(<SubmitRedesign />);
    await scanned(disc("AAA111GP", VIN_A));
    await act(async () => { mockForm.setMileage("86,000"); });
    mockParams = at(nav.newCar("scan"));
    await act(async () => { await page.rerender(<SubmitRedesign />); });
    await scanned(disc("BBB222GP", VIN_B, "Volkswagen"));
    expect(mockForm).toMatchObject({ manualLicenseNumber: "BBB222GP", vin: VIN_B, make: "Volkswagen", mileage: "", colour: "Red" });
    expect(saves().map((s) => [s.data.license_number, s.data.mileage])).toEqual([["AAA111GP", "86,000"]]);
    mockParams = at(nav.newCar());
    await act(async () => { await page.rerender(<SubmitRedesign />); });
    expect(mockForm).toMatchObject({ manualLicenseNumber: "", vin: "TBC", make: null });
    expect(saves().map((s) => s.data.license_number)).toEqual(["AAA111GP", "BBB222GP"]);
    await page.unmount();
  });

  test("the car left behind keeps its last changes in its own draft", async () => {
    const first = await open();
    await scanned(disc("AAA111GP", VIN_A));
    expect(saves()).toEqual([]); // the save after a pause hasn't run yet
    await act(async () => { await first.unmount(); await new Promise((r) => setTimeout(r, 5)); }); // another car's form replaces this one
    const second = await open();
    await scanned(disc("BBB222GP", VIN_B, "Volkswagen"));
    await wait(1700);
    const [a, b, ...more] = saves();
    expect(more).toEqual([]);
    expect(a.data).toMatchObject({ license_number: "AAA111GP", vin: VIN_A });
    expect(b.data).toMatchObject({ license_number: "BBB222GP", vin: VIN_B, make_name: "Volkswagen" });
    expect(a.create_key).not.toBe(b.create_key);
    await second.unmount();
  });

  test("opening a saved draft over an unfinished car saves that car first", async () => {
    const view = await open();
    const { result } = view;
    await scanned(disc("AAA111GP", VIN_A));
    mockApi.mockImplementation(async (url) => (url === "/api/drafts/other"
      ? { draft: { id: "other", updated_at: "r9", data: { ...FULL, license_number: "CCC333GP" } } } : { draft: { id: "d1", updated_at: "r1" } }));
    await openDraft(view, "other");
    expect(result.current.manualLicenseNumber).toBe("CCC333GP");
    expect(saves().map((s) => s.data.license_number)).toEqual(["AAA111GP"]);
  });

  test.each([
    ["a form of its own", { scan: "1" }],
    ["the form of the Submit tab, which stays open", {}],
  ])("the same draft opened again from %s waits for its last changes", async (_name, at) => {
    mockApi.mockImplementation(async (url) => (url === "/api/drafts/d1"
      ? { draft: { id: "d1", updated_at: "r2", data: { ...FULL, mileage: "90000" } } } : { draft: { id: "d1", updated_at: "r1" } }));
    mockParams = at as Record<string, string>;
    const page = await render(<SubmitRedesign />);
    await scanned(disc("AAA111GP", VIN_A));
    await wait(1700);
    await act(async () => { mockForm.setMileage("90,000"); });
    let saved!: () => void;
    const usual = mockApi.getMockImplementation()!;
    mockApi.mockImplementation(async (url, init) => {
      if (url === "/api/drafts/checkpoint") await new Promise<void>((r) => { saved = r; });
      return usual(url, init);
    });
    mockParams = { draft: "d1" };
    await act(async () => { await page.rerender(<SubmitRedesign />); });
    await wait(5);
    const opened = () => mockApi.mock.calls.filter(([u]) => u === "/api/drafts/d1").length;
    expect(opened()).toBe(0);
    await act(async () => { saved(); await new Promise((r) => setTimeout(r, 5)); });
    expect(opened()).toBe(1);
    expect(mockForm.mileage).toBe("90,000");
    await page.unmount();
  });

  test("without a signal the car left behind is saved when the app is next in front", async () => {
    const listeners = new Set<(s: string) => void>();
    const original = AppState.addEventListener;
    (AppState as any).addEventListener = (_: string, cb: any) => {
      listeners.add(cb);
      return { remove: () => listeners.delete(cb) };
    };
    const { unmount } = await open();
    await scanned(disc("AAA111GP", VIN_A));
    mockApi.mockRejectedValue(new Error("Network request failed"));
    await act(async () => { await unmount(); await new Promise((r) => setTimeout(r, 5)); });
    expect(saves()).toHaveLength(1);
    expect(listeners.size).toBe(1);
    mockApi.mockResolvedValue({ draft: { id: "d1", updated_at: "r1" } });
    await act(async () => { listeners.forEach((cb) => cb("active")); await new Promise((r) => setTimeout(r, 5)); });
    expect(saves()[1].data).toMatchObject({ license_number: "AAA111GP", vin: VIN_A });
    expect(saves()[1].create_key).toBe(saves()[0].create_key); // the same draft, never a second one
    expect(listeners.size).toBe(0);
    (AppState as any).addEventListener = original;
  });

  test("Reset throws the changes away: the wiped car isn't saved again", async () => {
    const { result } = await open();
    await scanned(disc("AAA111GP", VIN_A));
    await act(async () => { result.current.resetForm(); await new Promise((r) => setTimeout(r, 5)); });
    await wait(1700);
    expect(saves()).toEqual([]);
  });
});

describe("the form keeps the page and the screens beside it (M22)", () => {
  test("the page may reload only once everything filled in is in its draft", async () => {
    expect(unsavedWork()).toBe(false);
    const { unmount } = await open();
    expect(unsavedWork()).toBe(false); // an empty form
    await scanned(disc("AAA111GP", VIN_A));
    expect(unsavedWork()).toBe(true);
    mockApi.mockResolvedValue({ draft: { id: "d1", updated_at: "r1" } });
    await wait(1700);
    expect(unsavedWork()).toBe(false); // saved
    await scanned(disc("BBB222GP", VIN_B));
    let answer: (v: unknown) => void = () => {};
    mockApi.mockImplementation(() => new Promise((r) => { answer = r; }));
    await act(async () => { await unmount(); await new Promise((r) => setTimeout(r, 5)); });
    expect(unsavedWork()).toBe(true); // the form is gone, its last changes are still on their way
    await act(async () => { answer({ draft: { id: "d1", updated_at: "r2" } }); await new Promise((r) => setTimeout(r, 5)); });
    expect(unsavedWork()).toBe(false);
  });

  test("the main screens are fetched ahead while the form is open", async () => {
    const warm = jest.spyOn(nav, "warmBesideSubmit").mockResolvedValue();
    jest.useFakeTimers();
    try {
      const page = await render(<SubmitRedesign />);
      expect(warm).not.toHaveBeenCalled(); // the form itself first
      await act(async () => { await jest.advanceTimersByTimeAsync(3100); });
      expect(warm).toHaveBeenCalledTimes(1);
      await page.unmount();
    } finally { jest.useRealTimers(); warm.mockRestore(); }
  });
});

describe("spoken notes that have not filled the form (M24)", () => {
  const say = () => mockForm.inspectionNotes.set({ text: "Dealer: scratched bonnet", stage: 0, coverage: [], marks: [] });
  test("Save draft asks first, and Go to notes opens their step with nothing cleared", async () => {
    let answer = "Go to notes";
    const asked = jest.spyOn(Alert, "alert").mockImplementation((_t, _m, buttons) => { buttons!.find((b) => b.text === answer)!.onPress!(); });
    mockApi.mockResolvedValue({ draft: { id: "d1", updated_at: "r1" } });
    const page = await render(<SubmitRedesign />);
    await act(async () => { mockForm.setVin(VIN_A); });
    say();
    await fireEvent.press(page.getByTestId("save-draft"));
    expect(asked).toHaveBeenCalledWith("Your spoken notes aren’t in the form yet", "A draft doesn’t keep them.", expect.anything(), expect.anything());
    expect(mockForm.vin).toBe(VIN_A); // not saved and cleared
    expect(saves().filter((s) => s.data.wizard_step === 1)).toEqual([]); // the move to step 3 may already have saved itself
    expect(page.getByText("Step 3 of 5")).toBeTruthy();
    expect(mockForm.inspectionNotes.get()).toBeTruthy();
    answer = "Save without them";
    await fireEvent.press(page.getByTestId("save-draft"));
    expect(posted("/api/drafts/checkpoint").length).toBeGreaterThan(0);
    expect(mockForm.vin).toBe("TBC");
    expect(mockForm.inspectionNotes.get()).toBeNull(); // the next car starts without them
    await page.unmount();
    asked.mockRestore();
  });

  test("a session ended by the app keeps them with the unfinished form", async () => {
    const first = await open();
    await scanned(disc("AAA111GP", VIN_A));
    first.result.current.inspectionNotes.set({ text: "Dealer: scratched bonnet", stage: 1, coverage: [], marks: [] });
    expect(unsavedWork()).toBe(true);
    expect(holdUnfinished()).toBe(true);
    await act(async () => { await first.unmount(); });
    const again = await open();
    expect(again.result.current.inspectionNotes.get()?.text).toContain("scratched bonnet");
    await again.unmount();
  });
});

test("a recon line with only photos or an area is asked about, and an empty one is not (L2)", async () => {
  const { result, unmount } = await open();
  const line = { category: null, amount: "", photos: [] as string[], area: "" };
  const with_ = (over: object) => act(async () => { result.current.setReconItems([{ category: "Tyres", amount: "900", photos: [], area: "" }, { ...line, ...over }]); });
  const ask = "Recon line 2: please choose a category and enter an amount, or remove the line.";
  await with_({ photos: [photo("x")] });
  expect(result.current.validateStep(3)).toBe(ask);
  await with_({ area: "Cracked sump" });
  expect(result.current.validateStep(3)).toBe(ask);
  await with_({ area: "  " });
  expect(result.current.validateStep(3)).toBeNull();
  await unmount();
});
