/** #565: photos upload in the background as their own bytes, a few at once, each retried; Submit names an uploaded
 *  photo by reference and sends any other as it is. #570 review: every upload belongs to the session it began in. */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { renderHook } from "@testing-library/react-native";
import { authGeneration, bumpAuthGeneration } from "@/src/context/authGeneration";

type Call = { body: any; headers: any; generation?: number; resolve: (v: unknown) => void; reject: (e: unknown) => void };
let mockCalls: Call[] = [];
jest.mock("@/src/api", () => ({
  // As apiFetch: a request asked for under an older session generation is never sent.
  apiFetch: (_path: string, init: any) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { authGeneration: now } = require("@/src/context/authGeneration");
    if (init.generation !== undefined && init.generation !== now()) return Promise.reject(Object.assign(new Error("changed"), { cancelled: true }));
    return new Promise((resolve, reject) => { mockCalls.push({ body: init.body, headers: init.headers, generation: init.generation, resolve, reject }); });
  },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const up = require("@/src/utils/photoUploads");
const flush = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const photo = (n: number) => `data:image/jpeg;base64,${btoa(`photo-${n}`)}`;

beforeEach(() => {
  mockCalls = [];
  up._resetUploads();
  (global as any).fetch = async (u: string) => ({ blob: async () => ({ type: "image/jpeg", from: u }) });
});
afterEach(() => {
  jest.useRealTimers();
});

describe("background photo uploads", () => {
  it("sends the bytes, three at a time, and Submit names the uploaded ones by reference", async () => {
    [1, 2, 3, 4].forEach((n) => up.uploadInBackground(photo(n)));
    up.uploadInBackground(photo(1)); // the same photo again: not sent twice
    await flush();
    expect(mockCalls).toHaveLength(3);
    expect(mockCalls[0].headers["Content-Type"]).toBe("image/jpeg");
    expect(mockCalls[0].body.from).toBe(photo(1)); // a Blob of the photo, not base64 JSON
    expect(mockCalls[0].generation).toBe(authGeneration()); // sent with its own session or not at all
    mockCalls[0].resolve({ ref: "upload:a" });
    await flush();
    expect(mockCalls).toHaveLength(4); // the fourth starts when one finishes
    const sent = await up.withUploadRefs({ front: photo(1), rear: photo(2), left: "" });
    expect(sent).toEqual({ front: "upload:a", rear: photo(2), left: "" }); // still uploading: sent as it is
    expect(up.uploadStatus(photo(2))).toBe("uploading");
  });

  it("a refused photo isn't retried; Submit sends it as it is", async () => {
    up.uploadInBackground(photo(5));
    await flush();
    mockCalls[0].reject(Object.assign(new Error("not a photo"), { status: 422 }));
    await flush();
    expect(mockCalls).toHaveLength(1);
    expect(up.uploadStatus(photo(5))).toBe("failed");
    expect(await up.withUploadRefs({ front: photo(5) }, 100)).toEqual({ front: photo(5) });
  });

  it("an account or dealership switch drops queued work, and an older session's upload is never named", async () => {
    [1, 2, 3, 4].forEach((n) => up.uploadInBackground(photo(n)));
    await flush();
    expect(mockCalls).toHaveLength(3);
    bumpAuthGeneration(); // signed in as someone else, or switched dealership
    mockCalls[0].resolve({ ref: "upload:old" }); // answered after the switch
    await flush();
    expect(mockCalls).toHaveLength(3); // the queued fourth was dropped, not sent with the new session
    expect(await up.withUploadRefs({ front: photo(1) })).toEqual({ front: photo(1) }); // not the old account's upload
    up.uploadInBackground(photo(1)); // the same photo in the new session goes up again, as the new account
    await flush();
    expect(mockCalls).toHaveLength(4);
    expect(mockCalls[3].generation).toBe(authGeneration());
  });

  it.each([0, 500])("never repeats an uncertain POST (status %s, no Retry-After)", async status => {
    jest.useFakeTimers();
    up.uploadInBackground(photo(8));
    await jest.advanceTimersByTimeAsync(0);
    mockCalls[0].reject(Object.assign(new Error("lost"), { status }));
    await jest.advanceTimersByTimeAsync(90_000);
    expect(mockCalls).toHaveLength(1);
    expect(up.uploadStatus(photo(8))).toBe("failed");
    expect(await up.withUploadRefs({ front: photo(8) }, 0)).toEqual({ front: photo(8) });
  });

  it.each([
    ["a rate limit", { status: 429 }],
    ["the server turning it away before handling it", { status: 503, data: { code: "NOT_ADMITTED" } }],
    ["the gateway's limiter being down", { status: 503, data: { code: "RATE_LIMIT_UNAVAILABLE" } }],
    ["apiFetch holding it back unsent", { status: 503, notSent: true }],
  ])("after %s, sends again once Retry-After has passed, at most twice (#1023)", async (_name, shape) => {
    jest.useFakeTimers();
    up.uploadInBackground(photo(9));
    await jest.advanceTimersByTimeAsync(0);
    const busy = () => Object.assign(new Error("busy"), shape, { retryAfterMs: 5_000 });
    mockCalls[0].reject(busy());
    await jest.advanceTimersByTimeAsync(4_000);
    expect(mockCalls).toHaveLength(1);                 // not before the server's time
    expect(up.uploadStatus(photo(9))).toBe("waiting");
    await jest.advanceTimersByTimeAsync(1_000);
    expect(mockCalls).toHaveLength(2);
    mockCalls[1].reject(busy());
    await jest.advanceTimersByTimeAsync(5_000);
    mockCalls[2].reject(busy());
    await jest.advanceTimersByTimeAsync(60_000);
    expect(mockCalls).toHaveLength(3);                 // bounded: Submit's fallback sends the photo itself
    expect(up.uploadStatus(photo(9))).toBe("failed");
  });

  it("an uncertain 503 with Retry-After (a database timeout mid-request may have stored it) isn't sent again", async () => {
    jest.useFakeTimers();
    up.uploadInBackground(photo(12));
    await jest.advanceTimersByTimeAsync(0);
    mockCalls[0].reject(Object.assign(new Error("busy"), { status: 503, retryAfterMs: 5_000, data: { detail: "busy" } }));
    await jest.advanceTimersByTimeAsync(60_000);
    expect(mockCalls).toHaveLength(1);
    expect(up.uploadStatus(photo(12))).toBe("failed");
  });

  it("Submit during a Retry-After sends the photo itself, and the waiting retry never uploads it again", async () => {
    jest.useFakeTimers();
    up.uploadInBackground(photo(13));
    await jest.advanceTimersByTimeAsync(0);
    mockCalls[0].reject(Object.assign(new Error("busy"), { status: 429, retryAfterMs: 50_000 }));
    await jest.advanceTimersByTimeAsync(0);
    const send = jest.fn(async (p: Record<string, string>) => p);
    const submitting = up.sendWithUploads({ front: photo(13) }, authGeneration(), send);
    await jest.advanceTimersByTimeAsync(15_000); // Submit's wait runs out before the server's time
    expect(await submitting).toEqual({ front: photo(13) });
    await jest.advanceTimersByTimeAsync(60_000);
    expect(mockCalls).toHaveLength(1); // no second POST of a photo already sent with the car
    expect(up.uploadStatus(photo(13))).toBe("failed");
  });

  it("an upload still on its way when Submit sends the photo itself is never sent again after a refusal", async () => {
    jest.useFakeTimers();
    up.uploadInBackground(photo(18));
    await jest.advanceTimersByTimeAsync(0);
    expect(up.uploadStatus(photo(18))).toBe("uploading");
    const send = jest.fn(async (p: Record<string, string>) => p);
    const submitting = up.sendWithUploads({ front: photo(18) }, authGeneration(), send);
    await jest.advanceTimersByTimeAsync(15_000); // Submit's wait runs out while the POST is still pending
    expect(await submitting).toEqual({ front: photo(18) });
    mockCalls[0].reject(Object.assign(new Error("busy"), { status: 503, retryAfterMs: 5_000, data: { code: "NOT_ADMITTED" } }));
    await jest.advanceTimersByTimeAsync(60_000);
    expect(mockCalls).toHaveLength(1); // the car already carries the photo: no second POST
    expect(up.uploadStatus(photo(18))).toBe("failed");
  });

  it("a photo still queued when Submit sends it itself is never sent afterwards", async () => {
    [14, 15, 16, 17].forEach((n) => up.uploadInBackground(photo(n)));
    await flush();
    expect(mockCalls).toHaveLength(3); // the fourth waits for a free slot
    expect(await up.withUploadRefs({ front: photo(17) })).toEqual({ front: photo(17) });
    mockCalls[0].resolve({ ref: "upload:a" });
    await flush();
    expect(mockCalls).toHaveLength(3);
    expect(up.uploadStatus(photo(17))).toBe("failed");
  });

  it("a retry waiting for its time is dropped when the session changes, and a long Retry-After isn't waited for", async () => {
    jest.useFakeTimers();
    up.uploadInBackground(photo(10));
    up.uploadInBackground(photo(11));
    await jest.advanceTimersByTimeAsync(0);
    mockCalls[0].reject(Object.assign(new Error("busy"), { status: 429, retryAfterMs: 5_000 }));
    mockCalls[1].reject(Object.assign(new Error("busy"), { status: 429, retryAfterMs: 120_000 }));
    await jest.advanceTimersByTimeAsync(0);
    expect(up.uploadStatus(photo(11))).toBe("failed");
    bumpAuthGeneration();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(mockCalls).toHaveLength(2);
  });

  it("a refused upload belongs only to the session that sent it", async () => {
    jest.useFakeTimers();
    up.uploadInBackground(photo(9));
    await Promise.resolve();
    await jest.advanceTimersByTimeAsync(0);
    expect(mockCalls).toHaveLength(1);
    mockCalls[0].reject(Object.assign(new Error("busy"), { status: 503 }));
    await jest.advanceTimersByTimeAsync(0);
    bumpAuthGeneration();
    await jest.advanceTimersByTimeAsync(5000);
    expect(mockCalls).toHaveLength(1);
    expect(up.uploadStatus(photo(9))).toBeUndefined(); // nothing of it in the new session
  });
});

describe("recon photos and slow connections (#1029)", () => {
  it("a recon photo's reference is written so an older server refuses it instead of dropping it", async () => {
    up.uploadInBackground(photo(30));
    await flush();
    mockCalls[0].resolve({ ref: "upload:a" });
    await flush();
    expect(await up.withUploadRefs({ front: photo(30), [up.reconSlot(0, 1)]: photo(30) }))
      .toEqual({ front: "upload:a", "recon/0/1": "upload://a" });
  });

  it("an older server's refusal gets the photos themselves; any other refusal isn't sent again", async () => {
    up.uploadInBackground(photo(31));
    await flush();
    mockCalls[0].resolve({ ref: "upload:b" });
    await flush();
    const refusal = (msg: string) => Object.assign(new Error("[object Object]"), { status: 422, data: { detail: [{ msg }] } });
    const slots = { [up.reconSlot(0, 0)]: photo(31) };
    const sent: Record<string, string>[] = [];
    await up.sendWithUploads(slots, authGeneration(), async (p: Record<string, string>) => {
      sent.push(p);
      if (sent.length === 1) throw refusal("Value error, reconditioning item 1 photo must be an uploaded image, not a link");
    });
    expect(sent).toEqual([{ "recon/0/0": "upload://b" }, slots]);
    const other = jest.fn(async () => { throw refusal("mileage must be a number"); });
    await expect(up.sendWithUploads(slots, authGeneration(), other)).rejects.toMatchObject({ status: 422 });
    const lost = jest.fn(async () => { throw Object.assign(new Error("no answer"), { status: 0 }); });
    await expect(up.sendWithUploads(slots, authGeneration(), lost)).rejects.toMatchObject({ status: 0 });
    expect([other.mock.calls.length, lost.mock.calls.length]).toEqual([1, 1]);
  });

  it("a failed upload doesn't lengthen the wait, and with none left Submit sends at once", async () => {
    jest.useFakeTimers();
    [50, 51, 52].forEach((n) => up.uploadInBackground(photo(n)));
    await jest.advanceTimersByTimeAsync(0);
    const send = jest.fn(async (p: Record<string, string>) => p);
    const slots = { a: photo(50), b: photo(51), c: photo(52) };
    const stalled = up.sendWithUploads(slots, authGeneration(), send);
    await jest.advanceTimersByTimeAsync(14_000);
    mockCalls[0].reject(Object.assign(new Error("busy"), { status: 503 }));
    await jest.advanceTimersByTimeAsync(999);
    expect(send).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await stalled).toEqual(slots);
    const again = up.sendWithUploads(slots, authGeneration(), send);
    await jest.advanceTimersByTimeAsync(100);
    mockCalls[1].reject(new Error("lost"));
    mockCalls[2].reject(new Error("lost"));
    await jest.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(2);
    expect(await again).toEqual(slots);
  });

  it("remembers every upload an open form holds, and lets go of them when it doesn't", async () => {
    const car = Array.from({ length: 75 }, (_, i) => photo(100 + i));
    const form = await renderHook(({ held }: { held: string[] }) => up.useHeldUploads(held), { initialProps: { held: car } });
    car.forEach(up.uploadInBackground);
    for (let i = 0; i < car.length; i += 1) {
      await flush();
      mockCalls[i].resolve({ ref: `upload:${i}` });
    }
    await flush();
    const slots = Object.fromEntries(car.map((p, i) => [`s${i}`, p]));
    expect(await up.withUploadRefs(slots)).toEqual(Object.fromEntries(car.map((_p, i) => [`s${i}`, `upload:${i}`])));
    await form.rerender({ held: car.slice(0, 2) }); // the others were removed, or the form was cleared
    const left = car.filter((p) => up.uploadStatus(p));
    expect(left).toHaveLength(12); // the two held and the ten newest others
    expect(left.slice(0, 2)).toEqual(car.slice(0, 2));
    await form.unmount();
    expect(car.filter((p) => up.uploadStatus(p))).toHaveLength(10);
  });

  it("Submit waits while photos keep arriving, and stops waiting once none does", async () => {
    jest.useFakeTimers();
    [40, 41, 42].forEach((n) => up.uploadInBackground(photo(n)));
    await jest.advanceTimersByTimeAsync(0);
    const send = jest.fn(async (p: Record<string, string>) => p);
    const submitting = up.sendWithUploads({ a: photo(40), b: photo(41), c: photo(42) }, authGeneration(), send, 1000);
    await jest.advanceTimersByTimeAsync(900);
    mockCalls[0].resolve({ ref: "upload:a" });
    await jest.advanceTimersByTimeAsync(900); // past the first second, but a photo arrived in it
    expect(send).not.toHaveBeenCalled();
    mockCalls[1].resolve({ ref: "upload:b" });
    await jest.advanceTimersByTimeAsync(999);
    expect(send).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(await submitting).toEqual({ a: "upload:a", b: "upload:b", c: photo(42) }); // the stuck one is sent itself
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("a submit stays in its session (#570 review)", () => {
  it("a switch while waiting for uploads sends nothing at all", async () => {
    up.uploadInBackground(photo(20));
    await flush();
    const send = jest.fn(async (_p: Record<string, string>) => "sent");
    const generation = authGeneration();
    const submitting = up.sendWithUploads({ front: photo(20) }, generation, send, 1000);
    bumpAuthGeneration(); // switched account or dealership while the photo was still uploading
    mockCalls[0].resolve({ ref: "upload:x" });
    await expect(submitting).rejects.toMatchObject({ cancelled: true });
    expect(send).not.toHaveBeenCalled();
  });

  it("the fallback with the photos themselves is sent only in the same session", async () => {
    const generation = authGeneration();
    const gone = Object.assign(new Error("A photo didn't finish uploading. Please add it again."), { status: 400 });
    const calls: Record<string, string>[] = [];
    const sendThenSwitch = async (p: Record<string, string>) => { calls.push(p); bumpAuthGeneration(); throw gone; };
    await expect(up.sendWithUploads({ front: photo(21) }, generation, sendThenSwitch, 0)).rejects.toMatchObject({ cancelled: true });
    expect(calls).toHaveLength(1); // no second post under the new session
    const again: Record<string, string>[] = [];
    const g2 = authGeneration();
    const result = await up.sendWithUploads({ front: photo(22) }, g2, async (p: Record<string, string>) => {
      again.push(p);
      if (again.length === 1) throw gone;
      return "ok";
    }, 0);
    expect(result).toBe("ok");
    expect(again).toEqual([{ front: photo(22) }, { front: photo(22) }]);
  });
});
