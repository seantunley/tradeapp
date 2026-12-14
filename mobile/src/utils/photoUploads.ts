/**
 * #565: each vehicle photo goes up as soon as the dealer takes or picks it, in the background, as the image's own bytes
 * (not base64 inside the submission's JSON). A few go at once. Submit then names an
 * uploaded photo by its short `upload:<id>` reference, so it doesn't wait for photos; a photo still uploading (or
 * that couldn't be uploaded) is sent as before, so nothing is lost. Recon line photos too (#1029).
 *
 * Every upload belongs to the session it was started in (#570 review): the session generation (a sign-in, sign-out,
 * account switch or group manager's dealership switch moves it on, src/context/authGeneration.ts). Work queued
 * under an older one is dropped before it is sent, a request is sent with its own session or not at all
 * (apiFetch's `generation`), and only uploads made in the current session are ever named on a submit.
 */
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";

const AT_ONCE = 3;
const KEEP = 60; // photos remembered at most (a session's worth); the oldest are forgotten first

type State = { status: "waiting" | "uploading" | "done" | "failed"; ref?: string; recon?: boolean; done: Promise<string | null> };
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

async function send(dataUrl: string, generation: number): Promise<{ ref: string; recon?: boolean }> {
  const blob = await (await fetch(dataUrl)).blob();
  const r = await apiFetch("/api/photo-uploads", {
    method: "POST", body: blob, headers: { "Content-Type": blob.type || "image/jpeg" }, generation,
  });
  if (typeof r?.ref !== "string") throw new Error("upload answered without a reference");
  return r;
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
    if (authGeneration() === generation) {
      try {
        const answer = await send(dataUrl, generation);
        state.ref = answer.ref;
        state.recon = answer.recon === true;
        state.status = "done";
      } catch {
        // A lost answer can already have created an upload reference. Keep the original
        // for Submit's existing fallback without automatically repeating this POST.
        state.status = "failed";
      }
    } else state.status = "failed";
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

const RECON = "recon/";
/** The name a recon photo is submitted under, beside the car's own photos (#1029). */
export const reconSlot = (line: number, photo: number) => `${RECON}${line}/${photo}`;

/** The photos to submit under session `generation`: each one uploaded in it by its reference, every other as it is.
 *  Waits for photos still uploading as long as one finishes at least every `waitMs` (#1029): they are on their way,
 *  and sending them all again from the start takes longer. A recon photo goes by reference only if the server that took
 *  it said it can (an older one would drop it). Throws (cancelled) if the session changed meanwhile: a submit never goes
 *  on under another account or dealership (#570 review). */
export async function withUploadRefs(slots: Record<string, string>, waitMs = 0, generation = authGeneration()): Promise<Record<string, string>> {
  const uploading = () => Object.values(slots).map((v) => photos.get(keyOf(v, generation)))
    .filter((s): s is State => s?.status === "waiting" || s?.status === "uploading");
  for (let left = uploading(); waitMs > 0 && left.length && authGeneration() === generation; left = uploading()) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finished = await Promise.race([...left.map((s) => s.done.then(() => true)),
      new Promise<boolean>((r) => { timer = setTimeout(() => r(false), waitMs); })]);
    clearTimeout(timer);
    if (!finished) break;
  }
  if (authGeneration() !== generation) throw sessionChanged();
  return Object.fromEntries(Object.entries(slots).map(([k, v]) => {
    const s = photos.get(keyOf(v, generation));
    return [k, s?.ref && (s.recon || !k.startsWith(RECON)) ? s.ref : v];
  }));
}

/** Send a submission whose photos may have been uploaded already (#565), all within session `generation`, begun when
 *  the dealer tapped Submit (#570 review). `send(photos)` posts it with that same generation (apiFetch refuses it under
 *  another). An upload the server no longer has gets the photos themselves, once, if the session is still the same. */
export async function sendWithUploads<T>(slots: Record<string, string>, generation: number,
  send: (photos: Record<string, string>) => Promise<T>, waitMs = 15_000): Promise<T> {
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
