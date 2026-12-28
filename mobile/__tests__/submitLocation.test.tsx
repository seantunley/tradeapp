/** #1563 (review of #1564): the real Submit form asks the device once per new car, only from a press with the notice on
 *  screen, and never for an edit. A device that fails or stays silent doesn't stop the car. */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AppState } from "react-native";

const mockApi = jest.fn<(url: string, init?: any) => Promise<any>>();
const mockRead = jest.fn<() => Promise<any>>();
let mockParams: Record<string, string> = {};
let mockDesk = false;
jest.mock("@/src/features/submit/deviceLocation", () => ({ readDeviceLocation: () => mockRead() }));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesk, nativeApp: () => !mockDesk }));
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init: unknown) => mockApi(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "dealer", role: "dealer" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ dealershipForNewRecord: () => ({}),
  SubmitDealershipPicker: () => null, submitDealershipId: () => "D1", useActingDealership: () => null }));
let mockForm: any;
jest.mock("@/src/redesign/submit/StepVehicle", () => ({ StepVehicle: ({ vm }: any) => { mockForm = vm; return null; } }));
jest.mock("@/src/redesign/submit/StepPhotos", () => ({ StepPhotos: () => null }));
jest.mock("@/src/redesign/submit/StepRecon", () => ({ StepRecon: () => null }));
jest.mock("@/src/redesign/submit/StepService", () => ({ StepService: () => null }));
jest.mock("@/src/redesign/submit/StepCondition", () => ({ StepCondition: () => null }));
jest.mock("@/src/redesign/submit/CarCard", () => ({ CarCard: () => null }));
jest.mock("@/src/redesign/submit/useCatalogue", () => ({ useCatalogue: () => ({ check: async () => null }) }));
jest.mock("@/src/redesign/submit/useScanLink", () => ({ useScanLink: () => {} }));
jest.mock("@/src/redesign/submit/vinCheck", () => ({ checkVin: async () => "ok" }));
jest.mock("@/src/features/submit/useTuQuote", () => ({ useTuQuote: () => ({ state: "missing", id: null }), forgetQuotes: () => {} }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { info: () => {}, warning: () => {}, success: () => {}, error: () => {} } }));
jest.mock("@/src/features/submit/useReconSuggestions", () => ({ useReconSuggestions: () => ({ lines: [] }) }));
jest.mock("@/src/redesign/recon/preference", () => ({ useReconPreference: () => ({}) }));
jest.mock("@/src/features/submit/useInspectionAudio", () => ({ useInspectionAudio: () => ({ blocked: false }) }));
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ feedDays: false }) }));
jest.mock("expo-router", () => ({
  useFocusEffect: () => {}, useRouter: () => ({}), useLocalSearchParams: () => mockParams,
  useNavigation: () => ({ setParams: () => {} }), useIsFocused: () => true, usePathname: () => "/submit", Link: "Link",
}));
jest.mock("@/src/features/scan/discScan", () => ({ takeScan: async () => null }));
// eslint-disable-next-line import/first
import { SubmitRedesign } from "@/src/redesign/submit/SubmitRedesign";

const HERE = { status: "ok", lat: -26.1, lng: 28.05, accuracy_m: 12, read_at: "2026-12-25T10:00:00.000Z" };
const photo = (n: string) => `data:image/jpeg;base64,${n.repeat(40)}`;
const CAR = {
  make_name: "Toyota", fuel_type: "Diesel", year_of_production: 2019, transmission: "Manual", model_name: "Hilux",
  derivative_name: "2.4", year_registered: 2019, license_number: "AAA111GP", manual_entry: true, colour: "White", vin: "AHTFR22G106012345",
  engine_number: "ENGA", mileage: "86000", body_type: "Bakkie", unseen: true,
  photos: { front_quarter: photo("a"), front: photo("b"), driver_side: photo("c"), passenger_side: photo("d"), rear: photo("e"), interior: photo("f") },
};
const wait = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const press = async (id: string) => { await act(async () => { fireEvent.press(screen.getByTestId(id)); }); await wait(); };
const posts = (path = "/api/submissions") => mockApi.mock.calls.filter(([u, i]) => u === path && i?.method === "POST")
  .map(([, i]) => JSON.parse(i.body));
/** Opens a saved draft at one of the wizard's steps. */
async function draft(step: number) {
  mockParams = { draft: "d1" };
  mockApi.mockImplementation(async (url) => {
    if (url === "/api/drafts/d1") return { draft: { id: "d1", updated_at: "r1", data: { ...CAR, wizard_step: step } } };
    if (url === "/api/submissions") return { submission: { id: "A", reference: "TA-A" }, id: "A" };
    return { draft: { id: "d1", updated_at: "r1" } };
  });
  const page = await render(<SubmitRedesign />);
  await wait();
  return page;
}

beforeEach(() => {
  mockDesk = false;
  mockApi.mockReset();
  mockRead.mockReset().mockResolvedValue(HERE);
});

test("a draft opened on the last step shows the notice first, and is read once, at Submit", async () => {
  await draft(5);
  expect(screen.getByTestId("location-note")).toBeTruthy();
  expect(screen.queryByTestId("continue")).toBeNull();
  expect(mockRead).not.toHaveBeenCalled();
  await press("submit");
  await wait(50);
  expect(screen.queryByTestId("submit")).toBeNull(); // the confirmation is up
  expect(posts().map((b) => b.loaded_location)).toEqual([HERE]);
  expect(mockRead).toHaveBeenCalledTimes(1);
});

test("a draft opened midway is read when the dealer continues, and not again after it is sent", async () => {
  await draft(3);
  expect(screen.getByTestId("location-note")).toBeTruthy();
  expect(mockRead).not.toHaveBeenCalled();
  await press("continue");
  expect(mockRead).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("location-note")).toBeNull();
  while (screen.queryByTestId("continue")) await press("continue");
  await press("submit");
  await wait(50);
  expect(posts()).toHaveLength(1);
  expect(mockRead).toHaveBeenCalledTimes(1);
});

test("a draft opened on the last step is sent at once when the device stays silent", async () => {
  mockRead.mockReturnValue(new Promise(() => {}));
  await draft(5);
  // Any timer of a second or more never fires, so a submit that waited for the device would never post.
  const real = global.setTimeout;
  const held = jest.spyOn(global, "setTimeout").mockImplementation(((run: () => void, ms?: number) =>
    ((ms ?? 0) >= 1_000 ? 0 : real(run, ms))) as typeof setTimeout);
  try {
    await press("submit");
    await wait(300);
    expect(posts().map((b) => b.loaded_location)).toEqual([{ status: "timeout" }]);
  } finally { held.mockRestore(); }
});

test("the position is saved with the draft once it is known, and never causes a save of its own", async () => {
  let answer: (place: unknown) => void = () => {};
  mockRead.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  const saves = () => posts("/api/drafts/checkpoint");
  await draft(2);
  await press("continue"); // asks the device, and saves the new step at once
  expect(saves()).toHaveLength(1);
  expect(saves()[0]).not.toHaveProperty("loaded_location"); // the save doesn't wait for it, and leaves the draft's alone
  await act(async () => { answer(HERE); });
  await wait(1_700);
  expect(saves()).toHaveLength(1);
  await press("continue");
  expect(saves().slice(1).map((b) => b.loaded_location)).toEqual([HERE]);
  expect(saves()[1].data).not.toHaveProperty("loaded_location");
});

test("a position that comes after the last save goes out once as the form is left (#1564)", async () => {
  let answer: (place: unknown) => void = () => {};
  mockRead.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  const saves = () => posts("/api/drafts/checkpoint");
  const page = await draft(2);
  await press("continue");
  expect(saves()).toHaveLength(1);
  await act(async () => { answer(HERE); });
  await page.unmount();
  await wait();
  expect(saves().slice(1).map((b) => b.loaded_location)).toEqual([HERE]);

  // Saved with it already: leaving saves nothing more.
  mockApi.mockClear();
  mockRead.mockResolvedValue(HERE);
  const again = await draft(2);
  await press("continue");
  await press("continue");
  const before = saves().length;
  expect(saves()[before - 1].loaded_location).toEqual(HERE);
  await again.unmount();
  await wait();
  expect(saves()).toHaveLength(before);
});

test("a draft left after a failed Submit, with nothing changed, still gets the position (#1564)", async () => {
  const page = await draft(5);
  const answers = mockApi.getMockImplementation()!;
  mockApi.mockImplementation(async (url, init) => {
    if (url === "/api/submissions") throw Object.assign(new Error("no"), { status: 400 });
    return answers(url, init);
  });
  await press("submit");
  await wait(50);
  expect(posts("/api/drafts/checkpoint")).toEqual([]);
  await page.unmount();
  await wait();
  expect(posts("/api/drafts/checkpoint").map((b) => b.loaded_location)).toEqual([HERE]);
});

test("an unchanged draft in the background after a failed Submit is saved once, for its position only (#1564)", async () => {
  const heard = new Set<(state: string) => void>();
  const own = AppState.addEventListener;
  AppState.addEventListener = ((_: string, fn: (state: string) => void) => {
    heard.add(fn);
    return { remove: () => heard.delete(fn) };
  }) as never;
  const background = async () => { await act(async () => { heard.forEach((fn) => fn("background")); }); await wait(); };
  const saves = () => posts("/api/drafts/checkpoint").map((b) => b.loaded_location);
  try {
    let answer: (place: unknown) => void = () => {};
    mockRead.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const page = await draft(5);
    const answers = mockApi.getMockImplementation()!;
    mockApi.mockImplementation(async (url, init) => {
      if (url === "/api/submissions") throw Object.assign(new Error("no"), { status: 400 });
      return answers(url, init);
    });
    await background(); // opened only: nothing to save
    await press("submit");
    await wait(200);
    await background(); // no position yet
    expect(saves()).toEqual([]);
    await act(async () => { answer(HERE); });
    await background();
    await background();
    await page.unmount();
    await wait();
    expect(saves()).toEqual([HERE]);
  } finally { AppState.addEventListener = own; }
});

test("a car with no VIN or registration typed over with another is read again (#1564)", async () => {
  await draft(1);
  await act(async () => { mockForm.setVin("TBC"); mockForm.setManualLicenseNumber(""); });
  await press("continue");
  expect(mockRead).toHaveBeenCalledTimes(1);
  await press("back");
  const there = { ...HERE, lat: -33.9, read_at: "2026-12-25T12:00:00.000Z" };
  mockRead.mockResolvedValue(there);
  await act(async () => {
    mockForm.setMake("Volkswagen"); mockForm.setModel("Golf");
    mockForm.setVin("WVWZZZ1KZAW123456"); mockForm.setManualLicenseNumber("BBB222GP");
  });
  while (screen.queryByTestId("continue")) await press("continue");
  await press("submit");
  await wait(50);
  expect(mockRead).toHaveBeenCalledTimes(2);
  expect(posts().map((b) => [b.model, b.loaded_location])).toEqual([["Golf", { ...there, another_car: true }]]);
});

test("another car typed over the first is read again and marked, in its draft and at Submit (#1564)", async () => {
  await draft(1);
  await press("continue");
  await press("back");
  const there = { ...HERE, lat: -33.9, read_at: "2026-12-25T12:00:00.000Z" };
  mockRead.mockResolvedValue(there);
  await act(async () => { mockForm.setVin("WVWZZZ1KZAW123456"); mockForm.setManualLicenseNumber("BBB222GP"); });
  while (screen.queryByTestId("continue")) await press("continue");
  expect(mockRead).toHaveBeenCalledTimes(2);
  await press("submit");
  await wait(50);
  const marked = { ...there, another_car: true };
  expect(posts("/api/drafts/checkpoint").at(-1).loaded_location).toEqual(marked);
  expect(posts().map((b) => [b.vin, b.loaded_location])).toEqual([["WVWZZZ1KZAW123456", marked]]);
});

test("a device that throws still sends the car, once", async () => {
  mockRead.mockImplementation(() => { throw new Error("blocked"); });
  await draft(5);
  await press("submit");
  await wait(50);
  expect(posts().map((b) => b.loaded_location)).toEqual([{ status: "unavailable" }]);
});

test("an edited car is never read, before or after it is saved", async () => {
  mockDesk = true;
  mockParams = { resubmit_from: "S1" };
  mockApi.mockImplementation(async (url) => (url === "/api/submissions/S1" ? { submission: { ...CAR, id: "S1", reference: "TA-1" } }
    : url.includes("/media") ? { media: { photos: CAR.photos } } : { submission: { id: "S2", reference: "TA-1-v2" }, id: "S2" }));
  await render(<SubmitRedesign />);
  await wait();
  expect(screen.getByTestId("submit-editing")).toBeTruthy();
  expect(screen.queryByTestId("location-note")).toBeNull();
  while (screen.queryByTestId("continue")) await press("continue");
  await press("submit");
  await wait(50);
  const [sent, ...more] = posts("/api/submissions/S1/resubmit");
  expect(more).toEqual([]);
  expect(sent).not.toHaveProperty("loaded_location");
  expect(mockRead).not.toHaveBeenCalled();
});
