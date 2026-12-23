/** #1499: one car's details never reach the next car. The app's own Submit form runs here; only the server, the router and
 *  the scan hand-over are stood in for. */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, render, renderHook } from "@testing-library/react-native";
import { AppState } from "react-native";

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
jest.mock("@/src/features/submit/useTuQuote", () => ({ useTuQuote: () => ({ state: "missing", id: null }), forgetQuotes: () => {} }));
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
import { useAutoDraft } from "@/src/features/submit/hooks/useAutoDraft";
import { useSubmitVehicle } from "@/src/features/submit/useSubmitVehicle";
import { newCar } from "@/src/redesign/nav";
import { SubmitRedesign } from "@/src/redesign/submit/SubmitRedesign";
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
const posted = (url: string) => mockApi.mock.calls.filter(([u, i]) => u === url && i?.method === "POST");
const saves = () => posted("/api/drafts/checkpoint").map(([, i]) => JSON.parse(i.body));

/** Every field of the form, filled in, as a saved draft holds it. */
const FULL = {
  make_name: "Toyota", fuel_type: "Diesel", year_of_production: 2019, transmission: "Manual", model_name: "Hilux",
  derivative_name: "2.4", year_registered: 2019, license_disk_data: "%MVL1CC05%", license_disk_info: { raw: "", vin: VIN_A },
  license_disk_photo: photo("z"), license_number: "AAA111GP", manual_entry: true, colour: "White",
  vin: VIN_A, engine_number: "ENGA", mechanical_condition: 6, cosmetic_condition: 6, interior_condition: 6, history_condition: 6,
  service_history: "Partial Service History", last_service_date: "2024-06-01", last_service_mileage: "80000",
  photos: { front_quarter: photo("a"), front: photo("b"), driver_side: photo("c"), passenger_side: photo("d"), rear: photo("e"), interior: photo("f") },
  mileage: "86000", paint_evidence: true, paint_quality: "Fair", accident_damage: true, accident_damage_types: ["Minor"],
  recon_items: [{ category: "Tyres", amount: "2000", photos: [photo("g")], area: "Left front" }],
  factory_warranty_status: "active", maintenance_plan_status: "active", service_plan_status: "active", body_type: "Bakkie",
  overall_condition: "Good", feed_days: "7", extras_fitted: ["Canopy"], extras_other: "Rack",
  marked_panels: [{ panel: "bonnet", state: "Dents", additional_states: [], microns: null }], panel_photos: { bonnet: photo("h") },
};

beforeEach(() => {
  mockScan = null;
  mockParams = {};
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
    expect(newCar()).not.toBe(newCar());
    mockParams = at(newCar("scan"));
    const page = await render(<SubmitRedesign />);
    await scanned(disc("AAA111GP", VIN_A));
    await act(async () => { mockForm.setMileage("86,000"); });
    mockParams = at(newCar("scan"));
    await act(async () => { await page.rerender(<SubmitRedesign />); });
    await scanned(disc("BBB222GP", VIN_B, "Volkswagen"));
    expect(mockForm).toMatchObject({ manualLicenseNumber: "BBB222GP", vin: VIN_B, make: "Volkswagen", mileage: "", colour: "Red" });
    expect(saves().map((s) => [s.data.license_number, s.data.mileage])).toEqual([["AAA111GP", "86,000"]]);
    mockParams = at(newCar());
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
    const { result } = await open();
    await scanned(disc("AAA111GP", VIN_A));
    mockApi.mockImplementation(async (url) => (url === "/api/drafts/other"
      ? { draft: { id: "other", updated_at: "r9", data: { ...FULL, license_number: "CCC333GP" } } } : { draft: { id: "d1", updated_at: "r1" } }));
    await act(async () => { await result.current.openDraft("other"); });
    expect(result.current.manualLicenseNumber).toBe("CCC333GP");
    expect(saves().map((s) => s.data.license_number)).toEqual(["AAA111GP"]);
  });

  test("the same draft opened again waits for its last changes", async () => {
    mockApi.mockImplementation(async (url) => (url === "/api/drafts/d1"
      ? { draft: { id: "d1", updated_at: "r2", data: { ...FULL, mileage: "90000" } } } : { draft: { id: "d1", updated_at: "r1" } }));
    mockParams = { scan: "1" };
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
