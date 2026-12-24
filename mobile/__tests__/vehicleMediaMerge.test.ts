/**
 * #513 and its review: a car opens light and its media follow from /media. Only the latest load's media, for this car,
 * user and acting dealership, are applied; an answer replaces the media as a whole; 401/403 clears them; a failure
 * leaves the page working and a reload tries again.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { useEffect, useState } from "react";

import { toast } from "@/src/components/feedback/toast";
import { sameCar, useVehicleData } from "@/src/features/vehicle/hooks/useVehicleData";

type Call = { path: string; signal?: AbortSignal; resolve: (v: unknown) => void; reject: (e: unknown) => void };
let mockCalls: Call[] = [];
const mockScope = { user: "u1", acting: "DA" as string | null };

jest.mock("@/src/api", () => ({
  apiFetch: (path: string, init?: { signal?: AbortSignal }) =>
    new Promise((resolve, reject) => { mockCalls.push({ path, signal: init?.signal, resolve, reject }); }),
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: mockScope.user } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => mockScope.acting }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: jest.fn(), error: jest.fn(), warning: jest.fn(), info: jest.fn() } }));

const noop = () => {};
let rendered: any[] = []; // every record the screen committed (showed), to check nothing old shows at any point
function useHarness({ id, cover = false }: { id: string; cover?: boolean }) {
  const [sub, setSub] = useState<any>(null);
  useEffect(() => { rendered.push(sub); });
  const [, setLoading] = useState(true);
  const [cartrust, setCartrust] = useState<any>(null);
  const [offers, setCoverOffers] = useState<any[]>([]);
  const data = useVehicleData({
    id, isAdmin: false, isCoverMode: cover, sub, setSub, setLoading, kredoHistory: null, setKredoHistory: noop,
    setKredoLoading: noop, setCoverOffers, setCoverOffersOpen: noop, setPriceHistoryOpen: noop, setCoverMeta: noop,
    cartrust, setCartrust,
  } as any);
  return { sub, cartrust, offers, total: data.totalCoverOffers, activity: data.coverActivity, covers: data.openCoverCount, coversLoadedAt: data.coversLoadedAt, arriving: data.cartrustArriving, order: data.orderCartrust, loadSub: data.loadSub, loadError: data.loadError };
}

const calls = (path: string) => mockCalls.filter((c) => c.path === path);
const last = (path: string) => calls(path)[calls(path).length - 1];
const answer = async (c: Call, v: unknown) => { await act(async () => { c.resolve(v); }); };
const refuse = async (c: Call, status: number) => { await act(async () => { c.reject(Object.assign(new Error(`HTTP ${status}`), { status })); }); };
const record = (id: string) => ({ submission: { id, reference: `TA-${id}` } });
const media = (m: object) => ({ media: m });

async function open(id = "A") {
  const hook = await renderHook(useHarness, { initialProps: { id } });
  await answer(last(`/api/submissions/${id}?light=1&recon_links=1&gallery=1`), record(id));
  return hook;
}
const reload = async (hook: Awaited<ReturnType<typeof open>>, id = "A") => {
  await act(async () => { void hook.result.current.loadSub(); });
  await answer(last(`/api/submissions/${id}?light=1&recon_links=1&gallery=1`), record(id));
};

beforeEach(() => {
  mockCalls = [];
  rendered = [];
  mockScope.user = "u1";
  mockScope.acting = "DA";
});

describe("ownership on the vehicle page", () => {
  it("never says an order the supplier hasn't confirmed went through (#1499)", async () => {
    (toast.success as jest.Mock).mockClear();
    const hook = await open();
    await act(async () => { void hook.result.current.order(); });
    await answer(last("/api/kredo/cartrust/order"), { status: "ordering", ownership_unconfirmed: true,
      report: { status: "pending", ownership_unconfirmed: true } });
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith("Ownership report not confirmed yet", expect.stringContaining("don't need to order it again"));
    expect(hook.result.current.cartrust.ownership_unconfirmed).toBe(true);
  });

  it("keeps an overnight order visible and retries an early reopening read just once", async () => {
    jest.useFakeTimers({ now: Date.parse("2026-12-21T05:40:00Z") });
    try {
      const hook = await open();
      const path = "/api/kredo/cartrust/status/A";
      await act(async () => { void hook.result.current.order(); });
      await answer(last("/api/kredo/cartrust/order"), { report: { status: "pending", ownership_stage: "scheduled",
        ownership_resumes_at: "2026-12-21T06:00:00Z" } });
      await answer(last(path), { report: null });
      expect(hook.result.current.cartrust.ownership_stage).toBe("scheduled");
      expect(hook.result.current.arriving).toBe(false);
      await act(async () => { jest.advanceTimersByTime(19 * 60_000); });
      expect(calls(path)).toHaveLength(1);
      await act(async () => { jest.advanceTimersByTime(65_000); });
      expect(calls(path)).toHaveLength(2);
      await answer(last(path), { report: { status: "pending", ownership_stage: "scheduled",
        ownership_resumes_at: "2026-12-21T06:00:00Z" } });
      await act(async () => { jest.advanceTimersByTime(30_000); });
      expect(calls(path)).toHaveLength(3);
      await answer(last(path), { report: { status: "completed" }, ownership_stage: "received" });
      expect(hook.result.current.cartrust.ownership_stage).toBe("received");
      await act(async () => { jest.advanceTimersByTime(60_000); });
      expect(calls(path)).toHaveLength(3);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("covers on the vehicle page (#1444)", () => {
  const car = (id: string) => last(`/api/submissions/${id}?light=1&recon_links=1&gallery=1`);
  const covers = (id: string) => mockCalls.filter((c) => c.path.startsWith(`/api/submissions/${id}/covers`));

  it("are asked for with the car, once, whichever answers first", async () => {
    const hook = await renderHook(useHarness, { initialProps: { id: "A" } });
    expect(covers("A")).toHaveLength(1); // before the car has answered
    await answer(covers("A")[0], { covers: [], counts: { open: 2, all: 2 } });
    await answer(car("A"), record("A"));
    expect(hook.result.current.covers).toBe(2);
    expect(covers("A")).toHaveLength(1);
  });

  it("never show on another car, or on one that is refused, and a retry asks again", async () => {
    const hook = await renderHook(useHarness, { initialProps: { id: "A" } });
    const old = covers("A")[0];
    await hook.rerender({ id: "B" });
    expect(old.signal?.aborted).toBe(true);
    await answer(old, { covers: [], counts: { open: 9 } });
    expect(hook.result.current.covers).toBeUndefined();
    await answer(covers("B")[0], { covers: [], counts: { open: 3 } });
    await refuse(car("B"), 403);
    expect(hook.result.current.sub).toBeNull();
    expect(hook.result.current.coversLoadedAt).toBeUndefined();
    expect(covers("B")).toHaveLength(1);
    await act(async () => { void hook.result.current.loadSub(); });
    expect(covers("B")).toHaveLength(2);
  });

  const early = { covers: [{ id: "o1", price_zar: 200000 }], counts: { open: 1, all: 1 }, activity: { count: 1 }, change_version: "v1" };
  const nothing = { offers: [], total: null, covers: undefined, activity: null };

  it.each([403, 404, 503])("that answered before the car failed (%s) are gone, also after a retry whose covers fail", async (status) => {
    const hook = await renderHook(useHarness, { initialProps: { id: "A" } });
    await answer(covers("A")[0], early);
    await refuse(car("A"), status);
    expect(hook.result.current).toMatchObject(nothing);
    await act(async () => { void hook.result.current.loadSub(); });
    await answer(car("A"), record("A"));
    expect(hook.result.current.sub.id).toBe("A");
    expect(hook.result.current).toMatchObject(nothing); // the car is open, its new covers have not answered
    expect(hook.result.current.coversLoadedAt).toBeUndefined();
    await refuse(covers("A")[1], 503);
    expect(hook.result.current).toMatchObject(nothing);
    expect(hook.result.current.coversLoadedAt).toBeNull(); // asked, and not known
  });

  it("stay on a car already on the screen when its refresh in the background fails", async () => {
    const hook = await renderHook(useHarness, { initialProps: { id: "A" } });
    await answer(covers("A")[0], early);
    await answer(car("A"), record("A"));
    await act(async () => { void hook.result.current.loadSub(); });
    await refuse(car("A"), 503);
    expect(hook.result.current).toMatchObject({ offers: early.covers, total: 1, covers: 1 });
    expect(covers("A")).toHaveLength(1);
  });
});

describe("car media after a light open", () => {
  it("applies only gallery fields with the first record and treats an empty gallery as removal", async () => {
    const hook = await renderHook(useHarness, { initialProps: { id: "A" } });
    const path = "/api/submissions/A?light=1&recon_links=1&gallery=1";
    const photos = { front: "/api/submissions/A/photos/front?access_token=example" };
    await answer(last(path), { ...record("A"), media: { id: "B", photos, license_disk_photo: "disc" } });
    expect(hook.result.current.sub).toMatchObject({ id: "A", photos, license_disk_photo: "disc" });
    expect(rendered.filter(Boolean)[0].photos).toEqual(photos);
    await act(async () => { void hook.result.current.loadSub(); });
    await answer(last(path), { ...record("A"), media: {} });
    expect(hook.result.current.sub.photos).toBeUndefined();
    expect(hook.result.current.sub.license_disk_photo).toBeUndefined();
    expect(calls("/api/submissions/A/media")).toHaveLength(0);
    await reload(hook);
    expect(calls("/api/submissions/A/media")).toHaveLength(1);
  });

  it("never lets an older media read replace a bundled gallery, or carry it across dealerships", async () => {
    const hook = await open();
    const stale = last("/api/submissions/A/media");
    await act(async () => { void hook.result.current.loadSub(); });
    const path = "/api/submissions/A?light=1&recon_links=1&gallery=1";
    await answer(last(path), { ...record("A"), media: { photos: { front: "fresh" } } });
    await answer(stale, media({ photos: { front: "expired" } }));
    expect(hook.result.current.sub.photos.front).toBe("fresh");
    expect(calls("/api/submissions/A/media")).toHaveLength(1);
    mockScope.acting = "DB";
    await hook.rerender({ id: "A" });
    expect(hook.result.current.sub).toBeNull();
    await refuse(last(path), 403);
    expect(hook.result.current.sub).toBeNull();
  });

  it("refreshes just the cover controls and cancels them on a car switch", async () => {
    const hook = await renderHook(useHarness, { initialProps: { id: "A", cover: true } });
    await answer(last("/api/submissions/A?light=1&recon_links=1"), record("A"));
    const meta = last("/api/cover/submissions/A?meta=1");
    expect(meta.signal?.aborted).toBe(false);
    expect(calls("/api/cover/submissions/A")).toHaveLength(0);
    await hook.rerender({ id: "B", cover: true });
    expect(meta.signal?.aborted).toBe(true);
  });

  it("opens signed recon links on the API host and retains old inline images", async () => {
    const before = process.env.EXPO_PUBLIC_BACKEND_URL;
    try {
      process.env.EXPO_PUBLIC_BACKEND_URL = "https://media.example/";
      const hook = await renderHook(useHarness, { initialProps: { id: "A" } });
      const path = `/api/submissions/A/photos/${"a".repeat(40)}?access_token=fake`;
      const inline = "data:image/webp;base64,AAAA";
      const lines = [{ photo: path, photos: [path, inline] }, { photo: inline }, { photos: [] }];
      await answer(last("/api/submissions/A?light=1&recon_links=1&gallery=1"), { submission: { id: "A", reconditioning_items: lines } });
      const resolved = `https://media.example${path}`;
      expect(hook.result.current.sub.reconditioning_items).toEqual([
        { photo: resolved, photos: [resolved, inline] }, { photo: inline }, { photos: [] },
      ]);
      expect(lines[0].photo).toBe(path);
    } finally {
      if (before === undefined) delete process.env.EXPO_PUBLIC_BACKEND_URL;
      else process.env.EXPO_PUBLIC_BACKEND_URL = before;
    }
  });

  it("A → B → A: only the last visit's media are applied", async () => {
    const hook = await open("A");
    const a1 = last("/api/submissions/A/media");
    await hook.rerender({ id: "B" });
    await answer(last("/api/submissions/B?light=1&recon_links=1&gallery=1"), record("B"));
    const b1 = last("/api/submissions/B/media");
    await hook.rerender({ id: "A" });
    await answer(last("/api/submissions/A?light=1&recon_links=1&gallery=1"), record("A"));
    const a2 = last("/api/submissions/A/media");
    expect(a1).not.toBe(a2);
    expect(a1.signal?.aborted && b1.signal?.aborted).toBe(true);
    await answer(a2, media({ photos: { front: "new" } }));
    await answer(a1, media({ photos: { front: "old" } }));
    await answer(b1, media({ photos: { front: "b" } }));
    expect(hook.result.current.sub.id).toBe("A");
    expect(hook.result.current.sub.photos).toEqual({ front: "new" });
  });

  it("an overlapping refresh of the same car: the older media answer is dropped", async () => {
    const hook = await open();
    const m1 = last("/api/submissions/A/media");
    await reload(hook);
    const m2 = last("/api/submissions/A/media");
    expect(m1.signal?.aborted).toBe(true);
    await answer(m2, media({ photos: { front: "new" } }));
    await answer(m1, media({ photos: { front: "old" } }));
    expect(hook.result.current.sub.photos).toEqual({ front: "new" });
  });

  it("a change of acting dealership aborts the media in flight and fetches them for the new scope", async () => {
    const hook = await open();
    const m1 = last("/api/submissions/A/media");
    mockScope.acting = "DB";
    await hook.rerender({ id: "A" });
    await answer(last("/api/submissions/A?light=1&recon_links=1&gallery=1"), record("A"));
    const m2 = last("/api/submissions/A/media");
    expect(m1).not.toBe(m2);
    expect(m1.signal?.aborted).toBe(true);
    await answer(m1, media({ photos: { front: "other dealership" } }));
    expect(hook.result.current.sub.photos).toBeUndefined();
    await answer(m2, media({ photos: { front: "mine" } }));
    expect(hook.result.current.sub.photos).toEqual({ front: "mine" });
  });

  it("a removed image disappears: the answer replaces the media as a whole", async () => {
    const hook = await open();
    await answer(last("/api/submissions/A/media"), media({ photos: { front: "f" }, license_disk_photo: "disc" }));
    expect(hook.result.current.sub.license_disk_photo).toBe("disc");
    await reload(hook);
    expect(hook.result.current.sub.license_disk_photo).toBe("disc"); // kept while the new media load
    await answer(last("/api/submissions/A/media"), media({ photos: { front: "f" } }));
    expect(hook.result.current.sub.license_disk_photo).toBeUndefined();
    expect(hook.result.current.sub.photos).toEqual({ front: "f" });
  });

  it("403 on the media clears them", async () => {
    const hook = await open();
    await answer(last("/api/submissions/A/media"), media({ photos: { front: "f" }, submitter_profile_pic: "p" }));
    await reload(hook);
    await refuse(last("/api/submissions/A/media"), 403);
    expect(hook.result.current.sub.photos).toBeUndefined();
    expect(hook.result.current.sub.submitter_profile_pic).toBeUndefined();
    expect(hook.result.current.sub.reference).toBe("TA-A");
  });

  describe.each([
    ["pending", async () => {}],
    ["failing on the network", async () => { await act(async () => { last("/api/submissions/A/media").reject(new TypeError("Network request failed")); }); }],
    ["refused (403)", async () => { await refuse(last("/api/submissions/A/media"), 403); }],
  ])("the owner's photos, then a switch to another scope with its media %s", (_label, settleMedia) => {
    it("never shows the owner's photos again", async () => {
      const hook = await open();
      await answer(last("/api/submissions/A/media"), media({ photos: { front: "f" }, license_disk_photo: "disc" }));
      expect(hook.result.current.sub.license_disk_photo).toBe("disc");
      const before = rendered.length;
      mockScope.acting = "DB";
      await hook.rerender({ id: "A" });
      expect(hook.result.current.sub).toBeNull(); // cleared at once, before anything answers
      expect(calls("/api/submissions/A?light=1&recon_links=1&gallery=1")).toHaveLength(2); // the record is read again under the new scope
      await answer(last("/api/submissions/A?light=1&recon_links=1&gallery=1"), record("A"));
      await settleMedia();
      expect(hook.result.current.sub.reference).toBe("TA-A");
      const after = rendered.slice(before);
      expect(after.some((s) => s?.license_disk_photo !== undefined || s?.photos !== undefined)).toBe(false);
    });
  });

  it("a switch to a scope that may not read the car fails closed", async () => {
    const hook = await open();
    await answer(last("/api/submissions/A/media"), media({ photos: { front: "f" }, license_disk_photo: "disc" }));
    mockScope.user = "u2";
    await hook.rerender({ id: "A" });
    await refuse(last("/api/submissions/A?light=1&recon_links=1&gallery=1"), 403);
    expect(hook.result.current.sub).toBeNull();
    expect(hook.result.current.loadError).toBe("HTTP 403");
    expect(calls("/api/submissions/A/media")).toHaveLength(1);
  });

  it("two light refreshes answering in reverse order: only the newer is applied", async () => {
    const hook = await open();
    await act(async () => { void hook.result.current.loadSub(); });
    const r1 = last("/api/submissions/A?light=1&recon_links=1&gallery=1");
    await act(async () => { void hook.result.current.loadSub(); });
    const r2 = last("/api/submissions/A?light=1&recon_links=1&gallery=1");
    expect(r1.signal?.aborted).toBe(true);
    await answer(r2, { submission: { id: "A", reference: "new" } });
    await answer(r1, { submission: { id: "A", reference: "old" } });
    expect(hook.result.current.sub.reference).toBe("new");
    expect(calls("/api/submissions/A/media")).toHaveLength(2); // the open's and the newer refresh's, not the older's
  });

  it("a route change while a manual refresh is pending: the refresh is dropped", async () => {
    const hook = await open("A");
    await act(async () => { void hook.result.current.loadSub(); });
    const pending = last("/api/submissions/A?light=1&recon_links=1&gallery=1");
    await hook.rerender({ id: "B" });
    expect(pending.signal?.aborted).toBe(true);
    await answer(last("/api/submissions/B?light=1&recon_links=1&gallery=1"), record("B"));
    await answer(pending, record("A"));
    expect(hook.result.current.sub.id).toBe("B");
    expect(calls("/api/submissions/A/media")).toHaveLength(1);
  });

  it("a media error keeps the page working, and a reload tries again", async () => {
    const hook = await open();
    await refuse(last("/api/submissions/A/media"), 500);
    expect(hook.result.current.sub).toEqual({ id: "A", reference: "TA-A" });
    await reload(hook);
    expect(calls("/api/submissions/A/media")).toHaveLength(2);
    await answer(last("/api/submissions/A/media"), media({ photos: { front: "f" } }));
    expect(hook.result.current.sub.photos).toEqual({ front: "f" });
  });
});

describe("a record for the same car keeps its media (#546)", () => {
  it("any setSub with a record (deal, reload, licence disc) keeps the photos already shown", () => {
    const shown = { id: "A", reference: "TA-A", photos: { front: "f" }, submitter_profile_pic: "p" };
    expect(sameCar(shown, { id: "A", reference: "TA-A2" })).toEqual({ id: "A", reference: "TA-A2", photos: { front: "f" }, submitter_profile_pic: "p" });
    expect(sameCar(shown, { id: "A", photos: undefined }).photos).toBeUndefined(); // a /media snapshot clears one
    expect(sameCar(shown, { id: "B" })).toEqual({ id: "B" }); // another car never inherits them
    expect(sameCar(shown, null)).toBeNull();
    expect(sameCar(null, { id: "A" })).toEqual({ id: "A" });
  });
});
