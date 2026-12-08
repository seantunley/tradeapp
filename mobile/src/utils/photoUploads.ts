/**
 * #565: each vehicle photo goes up as soon as the dealer takes or picks it, in the background, as the image's own bytes
 * (not base64 inside the submission's JSON). A few go at once; each is retried on its own. Submit then names an
 * uploaded photo by its short `upload:<id>` reference, so it doesn't wait for photos; a photo still uploading (or
 * that couldn't be uploaded) is sent as before, so nothing is lost. Keyed by the photo itself (its data URL), so a
 * replaced photo simply has no reference yet.
 */
import { apiFetch } from "@/src/api";

const AT_ONCE = 3;
const TRIES = 3;
const KEEP = 60; // photos remembered at most (a session's worth); the oldest are forgotten first

type State = { status: "waiting" | "uploading" | "done" | "failed"; ref?: string; done: Promise<string | null> };
const photos = new Map<string, State>();
const queue: (() => void)[] = [];
let running = 0;

function next() {
  while (running < AT_ONCE && queue.length) {
    running += 1;
    queue.shift()!();
  }
}

async function send(dataUrl: string): Promise<string> {
  const blob = await (await fetch(dataUrl)).blob();
  const r = await apiFetch("/api/photo-uploads", { method: "POST", body: blob, headers: { "Content-Type": blob.type || "image/jpeg" } });
  if (typeof r?.ref !== "string") throw new Error("upload answered without a reference");
  return r.ref;
}

/** Start uploading a photo (a `data:image/...` URL) if it isn't already. */
export function uploadInBackground(dataUrl: string): void {
  if (!dataUrl?.startsWith("data:image/") || photos.has(dataUrl)) return;
  let settle!: (ref: string | null) => void;
  const state: State = { status: "waiting", done: new Promise((r) => (settle = r)) };
  photos.set(dataUrl, state);
  while (photos.size > KEEP) photos.delete(photos.keys().next().value as string);
  queue.push(async () => {
    state.status = "uploading";
    for (let i = 0; i < TRIES; i += 1) {
      try {
        state.ref = await send(dataUrl);
        state.status = "done";
        break;
      } catch (e: any) {
        if (e?.cancelled || (e?.status >= 400 && e?.status < 500 && e?.status !== 408 && e?.status !== 429)) break;
        if (i < TRIES - 1) await new Promise((r) => setTimeout(r, 1000 * 2 ** i)); // busy or offline: a moment, then again
      }
    }
    if (state.status !== "done") state.status = "failed";
    running -= 1;
    settle(state.ref ?? null);
    next();
  });
  next();
}

/** "waiting", "uploading", "done" or "failed" for a photo; undefined if never started. */
export function uploadStatus(dataUrl: string): State["status"] | undefined {
  return photos.get(dataUrl)?.status;
}

/** The photos to submit: each uploaded one by its reference, every other as it is. Waits up to `waitMs` for photos
 *  still uploading (a short wait beats sending megabytes again). */
export async function withUploadRefs(slots: Record<string, string>, waitMs = 0): Promise<Record<string, string>> {
  const pending = Object.values(slots).map((v) => photos.get(v)?.done).filter(Boolean) as Promise<string | null>[];
  if (waitMs > 0 && pending.length) await Promise.race([Promise.all(pending), new Promise((r) => setTimeout(r, waitMs))]);
  return Object.fromEntries(Object.entries(slots).map(([k, v]) => [k, photos.get(v)?.ref ?? v]));
}

/** For tests. */
export function _resetUploads() {
  photos.clear();
  queue.length = 0;
  running = 0;
}
