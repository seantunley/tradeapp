import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { useSubmitFormState } from "@/src/features/submit/hooks/useSubmitFormState";
import { useAutoDraft } from "@/src/features/submit/hooks/useAutoDraft";
import { holdUnfinished } from "@/src/features/session/unfinished";
import { toast } from "@/src/components/feedback/toast";
import { authGeneration, bumpAuthGeneration } from "@/src/context/authGeneration";

const mockApi = jest.fn<(url: string, init?: any) => Promise<any>>();
let mockParams: Record<string, string> = {};
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init: unknown) => mockApi(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "dealer", role: "dealer" } }) }));
jest.mock("expo-router", () => ({
  useFocusEffect: () => {}, useRouter: () => ({}), useLocalSearchParams: () => mockParams, useNavigation: () => ({}),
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
  mockParams = {};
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
  mockParams = { draft: "car" }; // opened from Saved drafts
  await view.rerender({});
  await advance(0);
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

test("after the person confirms it's them, the open form still saves, under the renewed sign-in (#1499)", async () => {
  const view = await renderHook(() => useWizard(1));
  await act(async () => { view.result.current.setManualLicenseNumber("CA123456"); });
  await advance(1600);
  await act(async () => { bumpAuthGeneration({ samePerson: true }); });   // a security setting confirmed in Profile
  await act(async () => { view.result.current.setManualLicenseNumber("CA123457"); });
  await advance(1600);
  expect(posts()[1]).toMatchObject({ id: "car", data: { license_number: "CA123457" } });
  expect(mockApi.mock.calls.at(-1)?.[1].generation).toBe(authGeneration());
  expect(view.result.current.status).toContain("Saved at");
  let kept: unknown;
  await act(async () => { kept = await view.result.current.saveAsDraft(1); });
  expect(kept).toBe(true);
  expect(view.result.current.manualLicenseNumber).toBe("");
});

test("Save draft says so when the form may no longer be saved, and keeps it (#1499)", async () => {
  const warning = jest.spyOn(toast, "warning");
  const view = await renderHook(() => useWizard(1));
  await act(async () => { view.result.current.setManualLicenseNumber("CA123456"); });
  await advance(1600);
  await act(async () => { bumpAuthGeneration(); });                       // someone may have signed in, or switched dealership
  await act(async () => { view.result.current.setManualLicenseNumber("CA123457"); });
  let kept: unknown;
  await act(async () => { kept = await view.result.current.saveAsDraft(1); });
  expect(kept).toBe(false);
  expect(posts()).toHaveLength(1);
  expect(warning).toHaveBeenCalledWith("Draft not saved", expect.stringContaining("Submit the vehicle to keep it"));
  expect(view.result.current).toMatchObject({ manualLicenseNumber: "CA123457", status: "Unsaved · Your sign-in changed" });
  warning.mockRestore();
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

/** The server's rule (backend test_draft_checkpoint.py): one draft, its revision, and the mark of its last save. */
function server() {
  let row: { id: string; revision: string; mark?: string; data: any } | null = null;
  let n = 0;
  const later = (kept?: string, sent?: string) => !!kept && !!sent && kept.split(".")[0] === sent.split(".")[0] && +kept.split(".")[1] < +sent.split(".")[1];
  const state = { lose: 0, row: () => row };
  mockApi.mockImplementation(async (url, init) => {
    const mark = init.headers?.["Idempotency-Key"], known = (revision?: string) => row!.revision === revision || later(row!.mark, mark);
    if (init.method === "DELETE") {
      if (!row) throw Object.assign(new Error("gone"), { status: 404 });
      if (!known(new URL(url, "https://x").searchParams.get("revision") ?? undefined)) throw Object.assign(new Error("changed"), { status: 409 });
      row = null;
    } else {
      const body = JSON.parse(init.body);
      if (row && !known(body.revision)) throw Object.assign(new Error("changed"), { status: 409 });
      const keep = (now: any, before: any): any => (now?.keep_photo ? before : now);
      const photos = Object.fromEntries(Object.entries(body.data.photos).map(([k, v]) => [k, keep(v, row?.data.photos[k])]));
      row = { id: "car", revision: `r${(n += 1)}`, mark, data: { ...body.data, photos, license_disk_photo: keep(body.data.license_disk_photo, row?.data.license_disk_photo) } };
    }
    if (state.lose-- > 0) throw new Error("Network request failed");
    return row ? ack(row.revision) : { status: "deleted" };
  });
  return state;
}
const PHOTO = (n: string) => "data:image/jpeg;base64," + n.repeat(100);

test("saves whose answers are lost don't block the next one, and no photo is taken from the wrong save (#1499)", async () => {
  const at = server();
  const view = await renderHook(() => useWizard(1));
  const type = async (change: () => void) => { await act(async () => { change(); }); await advance(1500); };
  await type(() => view.result.current.setLicenseDiskPhoto(PHOTO("a")));
  expect(view.result.current.status).toContain("Saved at");
  at.lose = 2;
  await type(() => view.result.current.setLicenseDiskPhoto(PHOTO("b")));
  expect(view.result.current.status).toContain("Unsaved");
  await type(() => view.result.current.setMileage("120"));
  // The first photo again: the draft on the server holds the second, so it goes whole, never as "keep".
  await type(() => view.result.current.setLicenseDiskPhoto(PHOTO("a")));
  expect(view.result.current.status).toContain("Saved at");
  expect(at.row()!.data).toMatchObject({ mileage: "120", license_disk_photo: PHOTO("a") });
  await type(() => view.result.current.setMileage("1200"));
  expect(posts().at(-1).data.license_disk_photo).toEqual({ keep_photo: true });
  expect(at.row()!.data).toMatchObject({ mileage: "1200", license_disk_photo: PHOTO("a") });
});

test.each([["known", 1], ["never answered", 0]])("signed out while saves got no answer, the same draft goes on (draft %s, #1499)", async (_name, answered) => {
  const at = server();
  const first = await renderHook(() => useWizard(1));
  const type = async (view: typeof first, change: () => void) => { await act(async () => { change(); }); await advance(1500); };
  if (answered) await type(first, () => first.result.current.setLicenseDiskPhoto(PHOTO("a")));
  at.lose = 2;
  await type(first, () => first.result.current.setLicenseDiskPhoto(PHOTO("b")));
  await type(first, () => first.result.current.setMileage("12"));
  await act(async () => { first.result.current.forgetLocation(true); }); // another car's disc; its draft still holds the last one's place
  expect(holdUnfinished()).toBe(true);
  bumpAuthGeneration();
  await act(async () => { await first.unmount(); });
  const again = await renderHook(() => useWizard(1));
  expect(again.result.current.draftLocation()).toBeNull(); // the next save still takes that off (#1563)
  // Changed back to the photo of the last answer: the draft holds another one by now, so it is sent whole.
  await type(again, () => { again.result.current.setLicenseDiskPhoto(PHOTO("a")); again.result.current.setMileage("120"); });
  expect(again.result.current.status).toContain("Saved at");
  expect(new Set(posts().map((p) => p.create_key)).size).toBe(1);
  expect(at.row()!.data).toMatchObject({ mileage: "120", license_disk_photo: PHOTO("a") });
});

test.each([["known", 1], ["never answered", 0]])("a submitted car's draft goes although its last save's answer was lost (draft %s)", async (_name, answered) => {
  const at = server();
  const view = await renderHook(() => useWizard(1));
  if (answered) { await act(async () => { view.result.current.setMileage("1"); }); await advance(1500); }
  at.lose = 1;
  await act(async () => { view.result.current.setMileage("12"); });
  await advance(1500);
  expect(at.row()!.data.mileage).toBe("12");
  await act(async () => { await view.result.current.writer.remove(); });
  expect(at.row()).toBeNull();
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
