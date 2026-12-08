/** #565: photos upload in the background as their own bytes, a few at once, each retried; Submit names an uploaded
 *  photo by reference and sends any other as it is. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

type Call = { body: any; headers: any; resolve: (v: unknown) => void; reject: (e: unknown) => void };
let mockCalls: Call[] = [];
jest.mock("@/src/api", () => ({
  apiFetch: (_path: string, init: any) =>
    new Promise((resolve, reject) => { mockCalls.push({ body: init.body, headers: init.headers, resolve, reject }); }),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const up = require("@/src/utils/photoUploads");
const flush = () => new Promise((r) => setTimeout(r, 0));
const photo = (n: number) => `data:image/jpeg;base64,${btoa(`photo-${n}`)}`;

beforeEach(() => {
  mockCalls = [];
  up._resetUploads();
  (global as any).fetch = async (u: string) => ({ blob: async () => ({ type: "image/jpeg", from: u }) });
});

describe("background photo uploads", () => {
  it("sends the bytes, three at a time, and Submit names the uploaded ones by reference", async () => {
    [1, 2, 3, 4].forEach((n) => up.uploadInBackground(photo(n)));
    up.uploadInBackground(photo(1)); // the same photo again: not sent twice
    await flush();
    expect(mockCalls).toHaveLength(3);
    expect(mockCalls[0].headers["Content-Type"]).toBe("image/jpeg");
    expect(mockCalls[0].body.from).toBe(photo(1)); // a Blob of the photo, not base64 JSON
    mockCalls[0].resolve({ ref: "upload:a" });
    await flush();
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
    await flush();
    expect(mockCalls).toHaveLength(1);
    expect(up.uploadStatus(photo(5))).toBe("failed");
    expect(await up.withUploadRefs({ front: photo(5) }, 100)).toEqual({ front: photo(5) });
  });
});
