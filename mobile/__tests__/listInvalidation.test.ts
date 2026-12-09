import { describe, expect, it, jest } from "@jest/globals";
import { SessionReadStore } from "@/src/redesign/sessionReadStore";
import { invalidateListReads, listMutation, subscribeListInvalidation, subscribeLocalListRefresh } from "@/src/redesign/listInvalidation";
import { authGeneration, bumpAuthGeneration } from "@/src/context/authGeneration";

describe("list invalidation", () => {
  it("recognizes committed car and cover mutations, not reads or unrelated writes", () => {
    expect(listMutation("/api/submissions/a/deal", "PATCH")).toBe(true);
    expect(listMutation("/api/submissions/a/covers/b/decline", "POST")).toBe(true);
    expect(listMutation("/api/cover/submissions/a/decline", "DELETE")).toBe(true);
    expect(listMutation("/api/submissions/a/covers", "GET")).toBe(false);
    expect(listMutation("/api/notifications/preferences", "PUT")).toBe(false);
    expect(listMutation("/api/submissions/a/market-analysis", "POST")).toBe(false);
  });
  it("invalidates before refreshing and ignores an old generation", () => {
    const calls: string[] = [];
    const a = subscribeListInvalidation((mode) => calls.push(mode));
    const b = subscribeLocalListRefresh(() => calls.push("refresh"));
    const old = authGeneration();
    bumpAuthGeneration();
    invalidateListReads("stale", old, true);
    expect(calls).toEqual([]);
    invalidateListReads("stale", authGeneration(), true);
    expect(calls).toEqual(["stale", "refresh"]);
    a(); b();
  });
  it("retains the snapshot but cancels pre-invalidation reads and fetches immediately", async () => {
    const store = new SessionReadStore<number>();
    await store.read("mine", async () => 1);
    let finish!: (v: number) => void;
    const old = store.read("mine", () => new Promise<number>((resolve) => { finish = resolve; }), undefined, true);
    const rejected = expect(old).rejects.toMatchObject({ cancelled: true });
    await Promise.resolve();
    store.markStale();
    expect(store.peek("mine")?.value).toBe(1);
    await rejected;
    const read = jest.fn(async () => 3);
    expect(await store.read("mine", read)).toBe(3);
    finish(2);
    await Promise.resolve();
    expect(store.peek("mine")?.value).toBe(3);
    expect(read).toHaveBeenCalledTimes(1);
    store.clear();
  });
});
