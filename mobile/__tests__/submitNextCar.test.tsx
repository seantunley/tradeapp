/** #1499: one car's details never reach the next car. The app's own Submit form runs here; only the server, the router and
 *  the scan hand-over are stood in for. */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

const mockApi = jest.fn<(url: string, init?: any) => Promise<any>>();
let mockFocus: (() => any) | null = null;
let mockScan: any = null;
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init: unknown) => mockApi(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "dealer", role: "dealer" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ dealershipForNewRecord: () => ({}) }));
jest.mock("@/src/features/submit/useInspectionAudio", () => ({ useInspectionAudio: () => ({ blocked: false }) }));
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ feedDays: true }) }));
jest.mock("expo-router", () => ({
  useFocusEffect: (cb: any) => { mockFocus = cb; }, useRouter: () => ({}), useLocalSearchParams: () => ({}),
  useNavigation: () => ({ setParams: () => {} }),
}));
jest.mock("@/src/features/scan/discScan", () => ({ takeScan: async () => { const s = mockScan; mockScan = null; return s; } }));

/* eslint-disable import/first */
import { useAutoDraft } from "@/src/features/submit/hooks/useAutoDraft";
import { useSubmitVehicle } from "@/src/features/submit/useSubmitVehicle";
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
