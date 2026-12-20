import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { useSubmitFormState } from "@/src/features/submit/hooks/useSubmitFormState";
import { useAutoDraft } from "@/src/features/submit/hooks/useAutoDraft";
import { bumpAuthGeneration } from "@/src/context/authGeneration";

const mockApi = jest.fn<(url: string, init?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init: unknown) => mockApi(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "dealer", role: "dealer" } }) }));
jest.mock("expo-router", () => ({
  useFocusEffect: () => {}, useRouter: () => ({}), useLocalSearchParams: () => ({}), useNavigation: () => ({}),
}));
jest.mock("@/src/utils/photoUploads", () => ({ uploadInBackground: jest.fn() }));

const ack = (revision: string) => ({ draft: { id: "car", updated_at: revision } });
const advance = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const posts = () => mockApi.mock.calls.filter(([url]) => url === "/api/drafts/checkpoint").map(([, init]) => JSON.parse(init.body));
function useWizard(step: number) {
  const form = useSubmitFormState();
  const status = useAutoDraft(form as any, step);
  return { ...form, status };
}
beforeEach(() => {
  jest.useFakeTimers();
  mockApi.mockReset().mockResolvedValue(ack("2026-12-19T09:00:00Z"));
});
afterEach(() => { jest.useRealTimers(); });

test("blank forms stay blank, idle edits and step changes save and resume the plate, mode, disc and inspection", async () => {
  let step = 1;
  const view = await renderHook(() => useWizard(step));
  await advance(3000);
  expect(posts()).toEqual([]);
  const disc = "data:image/jpeg;base64," + "a".repeat(100);
  await act(async () => {
    const form = view.result.current;
    form.setManualLicenseNumber("CA123456");
    form.setVin("WVWZZZ1KZAW123456");
    form.setManualEntry(true);
    form.setUnseen(true);
    form.setLicenseDiskPhoto(disc);
    form.setLicenseDiskInfo({ raw: "", licenseNumber: "CA987654" });
    form.setMechanicalRating(2);
    form.setServicePlanStatus("active");
  });
  await advance(1499);
  expect(posts()).toHaveLength(0);
  await advance(1);
  const original = posts()[0].data;
  expect(original).toMatchObject({ wizard_step: 1, license_number: "CA123456", manual_entry: true, unseen: true,
    license_disk_photo: disc, mechanical_condition: 2, service_plan_status: "active" });
  expect(view.result.current.status).toContain("Saved at");
  step = 2;
  await view.rerender({});
  await advance(1);
  expect(posts()[1]).toMatchObject({ id: "car", revision: "2026-12-19T09:00:00Z",
    data: { wizard_step: 2, license_disk_photo: { keep_photo: true } } });
  await act(async () => { await view.result.current.saveAsDraft(step); });
  expect(view.result.current).toMatchObject({ manualLicenseNumber: "", manualEntry: false, unseen: false,
    licenseDiskPhoto: null, licenseDiskInfo: null, servicePlanStatus: null });
  mockApi.mockResolvedValueOnce({ draft: { ...ack("second").draft, data: original } });
  await act(async () => { await view.result.current.openDraft("car"); });
  expect(view.result.current).toMatchObject({ manualLicenseNumber: "CA123456", manualEntry: true, unseen: true,
    licenseDiskPhoto: disc, licenseDiskInfo: { licenseNumber: "CA987654" }, mechanicalRating: 2, servicePlanStatus: "active" });
  await advance(3000);
  expect(posts()).toHaveLength(3);
});

test("legacy scans recover registration and missing fields never leak in from the last vehicle", async () => {
  const view = await renderHook(useSubmitFormState);
  await act(async () => { view.result.current.applyDraft({
    license_disk_data: "%MVL1CC%a%b%c%ABC123%CA 123-456%FGX388X%Hatch Back%Toyota%Yaris%White%WVWZZZ1KZAW123456%ENGINE%2027-01-01%",
  }); });
  expect(view.result.current.manualLicenseNumber).toBe("CA 123-456");
  await act(async () => { view.result.current.applyDraft({ vin: "WVWZZZ1KZAW123456" }); });
  expect(view.result.current).toMatchObject({ manualLicenseNumber: "", licenseDiskInfo: null, manualEntry: false, unseen: false });
});

test("an outstanding create and Save draft share one ID. A switch of session cancels a scheduled save", async () => {
  let release!: (value: any) => void;
  mockApi.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const view = await renderHook(() => useWizard(1));
  await act(async () => { view.result.current.setManualLicenseNumber("CA123456"); });
  await advance(1600);
  await act(async () => { view.result.current.setManualLicenseNumber("CA123457"); });
  await act(async () => {
    const saving = view.result.current.saveAsDraft(1);
    expect(posts()).toHaveLength(1);
    release(ack("first"));
    await saving;
  });
  expect(posts()[1]).toMatchObject({ id: "car", revision: "first", data: { license_number: "CA123457" } });
  await act(async () => { view.result.current.setManualLicenseNumber("CA123458"); });
  bumpAuthGeneration();
  await advance(2000);
  expect(posts()).toHaveLength(2);
});

test("an edit of an existing submission never checkpoints or saves a draft", async () => {
  const view = await renderHook(() => useWizard(1));
  await act(async () => {
    view.result.current.setResubmitFromId("submission");
    view.result.current.setManualLicenseNumber("CA123456");
  });
  await advance(2000);
  expect(await view.result.current.saveAsDraft(1)).toBe(false);
  expect(posts()).toEqual([]);
});

test("a deleted draft is never recreated by a following edit", async () => {
  const view = await renderHook(() => useWizard(1));
  await act(async () => { view.result.current.setManualLicenseNumber("CA987654"); });
  await advance(1500);
  mockApi.mockRejectedValue(Object.assign(new Error("Draft not found"), { status: 404 }));
  for (const mileage of ["120", "1200"]) {
    await act(async () => { view.result.current.setMileage(mileage); });
    await advance(1500);
    expect(view.result.current.status).toContain("Unsaved");
  }
  expect(posts().map(p => p.id)).toEqual([undefined, "car", "car"]);
});

test("discarding during a slow create waits for and deletes only that revision", async () => {
  let release!: (value: any) => void;
  mockApi.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const view = await renderHook(() => useWizard(1));
  await act(async () => { view.result.current.setManualLicenseNumber("CA987654"); });
  await advance(1500);
  await act(async () => {
    const pending = view.result.current.writer.remove();
    view.result.current.resetAll();
    release(ack("first"));
    await pending;
  });
  await advance(3000);
  expect(posts()).toHaveLength(1);
  expect(mockApi).toHaveBeenCalledWith("/api/drafts/car?revision=first", expect.objectContaining({ method: "DELETE" }));
});
