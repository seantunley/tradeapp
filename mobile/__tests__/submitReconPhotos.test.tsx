/** #1029: recon photos go up as they are added (or when a draft opens), and Submit names them by reference on their own
 * line, in their order, so the request stays small. A server that no longer has one gets the photos themselves. */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

type Post = { path: string; body: any };
let mockPosts: Post[] = [];
let mockRefuse = false;
let mockOlder = false; // a server from before recon uploads: it refuses the form for one, saving nothing (#1032 review)
let mockSaved: any[] = [];
let mockDraft: unknown = null;
jest.mock("expo-router", () => ({ useFocusEffect: () => {} }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
jest.mock("@/src/api", () => ({
  apiFetch: async (path: string, init: any) => {
    if (path === "/api/photo-uploads") return { ref: `upload:${init.body.from}` };
    if (path.startsWith("/api/drafts")) return { draft: { id: "d1", data: mockDraft } };
    mockPosts.push({ path, body: JSON.parse(init.body) });
    if (mockRefuse && mockPosts.length === 1) {
      throw Object.assign(new Error("A photo didn't finish uploading. Please add it again."), { status: 400 });
    }
    if (mockOlder && init.body.includes("upload://")) {
      throw Object.assign(new Error("[object Object]"), { status: 422, data: { detail: [
        { loc: ["body", "reconditioning_items"], msg: "Value error, reconditioning item 2 photo must be an uploaded image, not a link" }] } });
    }
    mockSaved.push({ path, key: init.headers["Idempotency-Key"], body: JSON.parse(init.body) });
    return { submission: { id: "s1", reference: "TA-000001" } };
  },
}));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ dealershipForNewRecord: () => ({}) }));

import { draftWriter } from "@/src/features/submit/draftCheckpoint";
import { useSubmitAction } from "@/src/features/submit/hooks/useSubmitAction";
import { useSubmitDrafts } from "@/src/features/submit/hooks/useSubmitDrafts";
import { _resetUploads, uploadInBackground, uploadStatus } from "@/src/utils/photoUploads";

const photo = (name: string) => `data:image/jpeg;base64,${name}`;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
/** Whatever of the form a hook reads that this test doesn't set: nothing, or a setter that does nothing. */
const form = (over: Record<string, unknown>) => new Proxy({ inspectionNotes: { get: () => null, set: () => {} }, ...over } as Record<string, unknown>, {
  get: (o, k: string) => (k in o ? o[k] : /^(set|reset|bump|collect)/.test(k) ? () => {} : undefined),
}) as any;

beforeEach(() => {
  mockPosts = [];
  mockRefuse = false;
  mockOlder = false;
  mockSaved = [];
  _resetUploads();
  (global as any).fetch = async (u: string) => ({ blob: async () => ({ type: "image/jpeg", from: u.split(",")[1] }) });
});

async function submit(reconItems: unknown[], over: Record<string, unknown> = {}) {
  const view = await renderHook(() => useSubmitAction(form({
    photos: { front: photo("front") }, reconItems, mileage: "1000", vin: "TBC", params: {}, options: {}, styles: {}, colors: {},
    markedPanels: [], panelPhotos: {}, extrasFitted: [], extrasOther: "", manualLicenseNumber: "", accidentTypes: [], validate: () => null,
    writer: draftWriter(), ...over,
  })));
  await act(async () => { await view.result.current.performSubmit(); });
}

const LINES = [
  { category: null, amount: "", photos: [photo("half-filled")] }, // not a line yet: left out, so the next ones move up
  { category: "Tyres", amount: "900", photos: [] },
  { category: "Glass", amount: "1,500", photos: [photo("crack"), photo("chip")] },
];

test("Submit names each line's uploaded photos by reference", async () => {
  [photo("front"), photo("crack"), photo("chip")].forEach(uploadInBackground);
  await flush();
  await submit(LINES);
  expect(mockPosts).toHaveLength(1);
  expect(mockPosts[0].body.photos).toEqual({ front: "upload:front" });
  expect(mockPosts[0].body.reconditioning_items.map((r: any) => [r.category, r.amount_zar, r.photos]))
    .toEqual([["Tyres", 900, []], ["Glass", 1500, ["upload://crack", "upload://chip"]]]);
  expect(JSON.stringify(mockPosts[0].body)).not.toContain("data:image");
});

test("a photo whose upload is gone is sent itself, once", async () => {
  mockRefuse = true;
  [photo("crack"), photo("chip")].forEach(uploadInBackground);
  await flush();
  await submit(LINES);
  expect(mockPosts).toHaveLength(2);
  expect(mockPosts[1].body.reconditioning_items[1].photos).toEqual([photo("crack"), photo("chip")]);
  expect(mockPosts[1].body.photos).toEqual({ front: photo("front") });
});

test.each([
  ["a new car", {}, "/api/submissions"], ["a re-submit", { resubmitFromId: "old" }, "/api/submissions/old/resubmit"],
])("%s that reaches an older server is saved once, with every photo in order", async (_name, over, path) => {
  mockOlder = true;
  [photo("front"), photo("crack"), photo("chip")].forEach(uploadInBackground);
  await flush();
  await submit(LINES, over);
  expect(mockPosts.map((p) => p.path)).toEqual([path, path]);
  expect(mockSaved).toHaveLength(1);
  expect(mockSaved[0].key).toBeTruthy();
  expect(mockSaved[0].body.reconditioning_items.map((r: any) => r.photos)).toEqual([[], [photo("crack"), photo("chip")]]);
  expect(mockSaved[0].body.photos).toEqual({ front: photo("front") });
});

test("opening a draft or a re-submit starts its recon photos uploading", async () => {
  const view = await renderHook(() => useSubmitDrafts(form({ params: {}, options: {} })));
  mockDraft = { recon_items: [
    { category: "Glass", amount: 10, photos: [photo("crack")] }, { label: "old", amount: 10, photo: photo("legacy") }] };
  await act(async () => { await view.result.current.openDraft("d1"); });
  await flush();
  expect([uploadStatus(photo("crack")), uploadStatus(photo("legacy"))]).toEqual(["done", "done"]);
});
