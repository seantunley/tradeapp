/** #1493 (PR 1494 review): a car saved with another car's licence disc is opened for editing and its own disc is scanned.
 *  What is submitted must hold nothing of the first disc, or an ownership report is ordered on the wrong plate. */
import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { useSubmitFormState } from "@/src/features/submit/hooks/useSubmitFormState";
import { rescannedPlate, useVehiclePicker } from "@/src/features/submit/hooks/useVehiclePicker";

const VIN = "WVWZZZ1KZAW000002", OTHER_VIN = "AAVZZZAWZKU063361";
const disc = (plate: string, vin: string) => `%MVL1CC05%0154%4024A02B%1%4024048F2T46%${plate}%HNL275K%Hatch back / Luikrug%VOLKSWAGEN%POLO%White / Wit%${vin}%CWV123456%2027-01-31%`;
const OTHER = disc("ML37YVGP", OTHER_VIN), OWN = disc("CA987654", VIN);

let mockCar: Record<string, unknown> = {};
let mockScan: unknown = null;
jest.mock("expo-router", () => ({ useNavigation: () => ({ setParams: jest.fn() }), useRouter: () => ({}),
  useLocalSearchParams: () => ({ resubmit_from: "car" }), useFocusEffect: jest.fn() }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "dealer", role: "dealer" } }) }));
jest.mock("@/src/components/feedback/dialog", () => ({ useDialog: () => ({}) }));
jest.mock("@/src/utils/useSafeTabBarHeight", () => ({ useBottomTabBarHeight: () => 0 }));
jest.mock("@/src/theme/ThemeContext", () => ({ useThemeColors: () => ({}) }));
jest.mock("@/src/features/submit/styles", () => ({ makeStyles: () => ({}) }));
jest.mock("@/src/utils/photoUploads", () => ({ ...jest.requireActual<object>("@/src/utils/photoUploads"), uploadInBackground: jest.fn() }));
jest.mock("@/src/api", () => ({ apiFetch: async (path: string) =>
  path === "/api/submissions/car" ? { submission: { id: "car", reference: "TA-1", ...mockCar } }
    : path.endsWith("/decode") ? mockScan : {} }));

/** Opens the car for editing, scans `scan`, and returns what the form then holds to submit. */
async function edited(car: Record<string, unknown>, scan: unknown, typed?: string) {
  mockCar = { vin: VIN, license_disk_data: OTHER, ...car };
  mockScan = scan;
  const { result } = await renderHook(() => {
    const form = useSubmitFormState();
    return { ...form, ...useVehiclePicker(form) };
  });
  await act(async () => {});
  expect(result.current.resubmitFromId).toBe("car");
  if (typed) await act(async () => result.current.setManualLicenseNumber(typed));
  await act(async () => result.current.decodeAndApplyLicenseImage("data:image/jpeg;base64,AAAA"));
  return result.current.collectDraftPayload();
}

beforeEach(() => { jest.clearAllMocks(); });

const barcode = { raw: OWN, parsed: { licenseNumber: "CA987654", registerNumber: "FGX388X", vin: VIN } };
const print = { raw: null, parsed: { licenseNumber: "CA987654", vin: VIN } };

it.each([
  ["copied from the wrong disc", { license_number: "ML37YVGP" }],
  ["copied, written differently", { license_number: "ML37 YV GP" }],
  ["empty", { license_number: null }],
  ["the wrong disc's register number", { license_number: "HNL275K" }],
])("replaces a Registration that is %s, with and without barcode text", async (_name, car) => {
  expect(await edited(car, barcode)).toMatchObject({ license_number: "CA987654", license_disk_data: OWN, vin: VIN });
  expect(await edited(car, print)).toMatchObject({ license_number: "CA987654", license_disk_data: null, vin: VIN });
});

it("empties a copied Registration when the new disc gives no plate", async () => {
  const saved = await edited({ license_number: "ML37YVGP" }, { raw: null, parsed: { vin: VIN } });
  expect(saved.license_number || null).toBeNull();
  expect(saved.license_disk_data).toBeNull();
});

it("keeps a plate the dealer typed", async () => {
  expect(await edited({ license_number: "ND55501" }, barcode)).toMatchObject({ license_number: "ND55501", license_disk_data: OWN });
  expect(await edited({}, barcode, "ND55501")).toMatchObject({ license_number: "ND55501" });
});

it("keeps the plate when the same car's disc is read again without one", () => {
  const before = { info: null, text: OWN };
  expect(rescannedPlate("CA987654", before, { vin: VIN })).toBe("CA987654");
  expect(rescannedPlate("CA987654", before, { vin: OTHER_VIN })).toBe("");
  expect(rescannedPlate("", before, {})).toBe("");
});
