/**
 * #565: each vehicle photo goes up as soon as the dealer takes or picks it, in the background, as the image's own bytes
 * (not base64 inside the submission's JSON). A few go at once; each is retried on its own. Submit then names an
 * uploaded photo by its short `upload:<id>` reference, so it doesn't wait for photos; a photo still uploading (or
 * that couldn't be uploaded) is sent as before, so nothing is lost.
 *
 * Every upload belongs to the session it was started in (#570 review): the session generation (a sign-in, sign-out,
 * account switch or group manager's dealership switch moves it on, src/context/authGeneration.ts). Work queued or
 * retrying under an older one is dropped before it is sent, a request is sent with its own session or not at all
 * (apiFetch's `generation`), and only uploads made in the current session are ever named on a submit.
 */
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";

const AT_ONCE = 3;
const TRIES = 3;
const KEEP = 60; // photos remembered at most (a session's worth); the oldest are forgotten first

type State = { status: "waiting" | "uploading" | "done" | "failed"; ref?: string; done: Promise<string | null> };
const photos = new Map<string, State>(); // by `${session generation}|${data URL}`
const queue: (() => void)[] = [];
let running = 0;
const keyOf = (dataUrl: string, generation = authGeneration()) => `${generation}|${dataUrl}`;

function next() {
  while (running < AT_ONCE && queue.length) {
    running += 1;
    queue.shift()!();
  }
}

async function send(dataUrl: string, generation: number): Promise<string> {
  const blob = await (await fetch(dataUrl)).blob();
  const r = await apiFetch("/api/photo-uploads", {
    method: "POST", body: blob, headers: { "Content-Type": blob.type || "image/jpeg" }, generation,
  });
  if (typeof r?.ref !== "string") throw new Error("upload answered without a reference");
  return r.ref;
}

/** Start uploading a photo (a `data:image/...` URL) for the current session, if it isn't already. */
export function uploadInBackground(dataUrl: string): void {
  const generation = authGeneration();
  const key = keyOf(dataUrl, generation);
  if (!dataUrl?.startsWith("data:image/") || photos.has(key)) return;
  let settle!: (ref: string | null) => void;
  const state: State = { status: "waiting", done: new Promise((r) => (settle = r)) };
  photos.set(key, state);
  while (photos.size > KEEP) photos.delete(photos.keys().next().value as string);
  queue.push(async () => {
    state.status = "uploading";
    for (let i = 0; i < TRIES && authGeneration() === generation; i += 1) {
      try {
        state.ref = await send(dataUrl, generation);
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

/** "waiting", "uploading", "done" or "failed" for a photo in this session; undefined if never started in it. */
export function uploadStatus(dataUrl: string): State["status"] | undefined {
  return photos.get(keyOf(dataUrl))?.status;
}

/** Thrown when the session changed since a submit began: nothing more is sent (quiet, like apiFetch's SessionChanged). */
const sessionChanged = () => Object.assign(new Error("The session changed, so this wasn't sent."), { cancelled: true, status: 0 });

/** The photos to submit under session `generation`: each one uploaded in it by its reference, every other as it is.
 *  Waits up to `waitMs` for photos still uploading (a short wait beats sending megabytes again). Throws (cancelled)
 *  if the session changed meanwhile: a submit never goes on under another account or dealership (#570 review). */
export async function withUploadRefs(slots: Record<string, string>, waitMs = 0, generation = authGeneration()): Promise<Record<string, string>> {
  const pending = Object.values(slots).map((v) => photos.get(keyOf(v, generation))?.done).filter(Boolean) as Promise<string | null>[];
  if (waitMs > 0 && pending.length) await Promise.race([Promise.all(pending), new Promise((r) => setTimeout(r, waitMs))]);
  if (authGeneration() !== generation) throw sessionChanged();
  return Object.fromEntries(Object.entries(slots).map(([k, v]) => [k, photos.get(keyOf(v, generation))?.ref ?? v]));
}

/** Send a submission whose photos may have been uploaded already (#565), all within session `generation`, begun when
 *  the dealer tapped Submit (#570 review). `send(photos)` posts it with that same generation (apiFetch refuses it under
 *  another). An upload the server no longer has gets the photos themselves, once, if the session is still the same. */
export async function sendWithUploads<T>(slots: Record<string, string>, generation: number,
  send: (photos: Record<string, string>) => Promise<T>, waitMs = 4000): Promise<T> {
  const refs = await withUploadRefs(slots, waitMs, generation);
  try {
    return await send(refs);
  } catch (e: any) {
    if (!(e?.status === 400 && /finish uploading/.test(e?.message || ""))) throw e;
    if (authGeneration() !== generation) throw sessionChanged();
    return send(slots);
  }
}

/** For tests. */
export function _resetUploads() {
  photos.clear();
  queue.length = 0;
  running = 0;
}
