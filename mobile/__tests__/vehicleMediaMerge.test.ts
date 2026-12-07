/**
 * #513 and its review: a car opens light and its media follow from /media. Only the latest load's media, for this car,
 * user and acting dealership, are applied; an answer replaces the media as a whole; 401/403 clears them; a failure
 * leaves the page working and a reload tries again.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { useState } from "react";

import { useVehicleData } from "@/src/features/vehicle/hooks/useVehicleData";

type Call = { path: string; signal?: AbortSignal; resolve: (v: unknown) => void; reject: (e: unknown) => void };
let mockCalls: Call[] = [];
const mockScope = { user: "u1", acting: "DA" as string | null };

jest.mock("@/src/api", () => ({
  apiFetch: (path: string, init?: { signal?: AbortSignal }) =>
    new Promise((resolve, reject) => { mockCalls.push({ path, signal: init?.signal, resolve, reject }); }),
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: mockScope.user } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => mockScope.acting }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: jest.fn(), error: jest.fn(), warning: jest.fn() } }));

const noop = () => {};
function useHarness({ id }: { id: string }) {
  const [sub, setSub] = useState<any>(null);
  const [, setLoading] = useState(true);
  const data = useVehicleData({
    id, isAdmin: false, isCoverMode: false, sub, setSub, setLoading, kredoHistory: null, setKredoHistory: noop,
    setKredoLoading: noop, setCoverOffers: noop, setCoverOffersOpen: noop, setPriceHistoryOpen: noop, setCoverMeta: noop,
    cartrust: null, setCartrust: noop,
  } as any);
  return { sub, loadSub: data.loadSub };
}

const calls = (path: string) => mockCalls.filter((c) => c.path === path);
const last = (path: string) => calls(path)[calls(path).length - 1];
const answer = async (c: Call, v: unknown) => { await act(async () => { c.resolve(v); }); };
const refuse = async (c: Call, status: number) => { await act(async () => { c.reject(Object.assign(new Error(`HTTP ${status}`), { status })); }); };
const record = (id: string) => ({ submission: { id, reference: `TA-${id}` } });
const media = (m: object) => ({ media: m });

async function open(id = "A") {
  const hook = await renderHook(useHarness, { initialProps: { id } });
  await answer(last(`/api/submissions/${id}?light=1`), record(id));
  return hook;
}
const reload = async (hook: Awaited<ReturnType<typeof open>>, id = "A") => {
  await act(async () => { void hook.result.current.loadSub(); });
  await answer(last(`/api/submissions/${id}?light=1`), record(id));
};

beforeEach(() => {
  mockCalls = [];
  mockScope.user = "u1";
  mockScope.acting = "DA";
});

describe("car media after a light open", () => {
  it("A → B → A: only the last visit's media are applied", async () => {
    const hook = await open("A");
    const a1 = last("/api/submissions/A/media");
    await hook.rerender({ id: "B" });
    await answer(last("/api/submissions/B?light=1"), record("B"));
    const b1 = last("/api/submissions/B/media");
    await hook.rerender({ id: "A" });
    await answer(last("/api/submissions/A?light=1"), record("A"));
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
