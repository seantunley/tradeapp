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
import { useEffect, useRef } from "react";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";

const AT_ONCE = 3;
const KEEP = 10; // photos remembered that no open form holds (removed, replaced, an earlier form's): the oldest go first
const RETRIES = 2; // sends again after a definite refusal (#1023)
const MAX_WAIT_MS = 60_000; // a longer Retry-After: leave it to Submit's fallback instead of holding the photo

type State = {
  generation: number; status: "waiting" | "uploading" | "done" | "failed"; ref?: string; done: Promise<void>;
  stop: () => void; // Submit sent the photo itself: no later try, even after an upload still on its way (#1023 review)
  inline?: boolean; // set by stop(): this photo is never sent again here
};
// Refusals that prove nothing was stored, so the photo may be sent again (#1023 review): a rate limit, a request the
// gateway (its limiter down) or the server (no room to take it) turned away before handling it, or one apiFetch never
// sent because of an earlier Retry-After. Any other 503 (a database timeout mid-request) may have stored it.
const NOT_HANDLED = new Set(["RATE_LIMIT_UNAVAILABLE", "NOT_ADMITTED"]);
const nothingStored = (e: any) =>
  e?.notSent === true || e?.status === 429 || (e?.status === 503 && NOT_HANDLED.has(e?.data?.code));
const photos = new Map<string, State>(); // by data URL: the form's own string, so nothing is copied
const forms = new Set<{ current: string[] }>(); // the photos each open form holds now
const queue: (() => void)[] = [];
let running = 0;
const stateOf = (dataUrl: string, generation = authGeneration()) => {
  const state = photos.get(dataUrl);
  return state?.generation === generation ? state : undefined;
};

/** A form that uploads photos names the ones it holds: their uploads are remembered however many there are, so none is
 *  sent again at Submit (#1032 review). `held` must be memoised; the photos of a form that closed or was cleared go. */
export function useHeldUploads(held: string[]) {
  const form = useRef<string[]>([]);
  useEffect(() => {
    forms.add(form);
    return () => { forms.delete(form); forget(); };
  }, []);
  useEffect(() => { form.current = held; forget(); }, [held]);
}

function forget() {
  if (photos.size <= KEEP) return;
  const held = new Set([...forms].flatMap((f) => f.current));
  const loose = [...photos.keys()].filter((p) => !held.has(p));
  loose.slice(0, Math.max(0, loose.length - KEEP)).forEach((p) => photos.delete(p));
}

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
  if (!dataUrl?.startsWith("data:image/") || stateOf(dataUrl, generation)) return;
  let settle!: () => void;
  const state: State = {
    generation, status: "waiting", done: new Promise((r) => (settle = r)),
    stop: () => { state.inline = true; end(); },
  };
  function end() { if (state.status === "waiting") { state.status = "failed"; settle(); } }
  photos.delete(dataUrl); // an earlier session's: this one is the newest again
  photos.set(dataUrl, state);
  let tries = 0;
  const attempt = async () => {
    // Stopped by Submit, let go of, or another session's by now: nothing is sent.
    const live = state.status === "waiting" && authGeneration() === generation && photos.get(dataUrl) === state;
    state.status = "uploading";
    let again = 0;
    if (live) {
      try {
        state.ref = await send(dataUrl, generation);
        state.status = "done";
      } catch (e: any) {
        // A refusal that proves nothing was stored is sent again once its Retry-After has passed, a bounded number of
        // times (#1023). Anything else (a lost answer can already have created an upload reference) keeps the
        // original for Submit's fallback, never sent again here.
        const wait = Number(e?.retryAfterMs) || 0;
        if (wait > 0 && wait <= MAX_WAIT_MS && tries < RETRIES && nothingStored(e) && !state.inline) {
          tries += 1;
          again = wait;
          state.status = "waiting";
        } else state.status = "failed";
      }
    } else state.status = "failed";
    running -= 1;
    if (again) {
      setTimeout(() => {
        if (state.status !== "waiting") return; // Submit sent it itself meanwhile
        if (authGeneration() === generation && photos.get(dataUrl) === state) queue.push(attempt);
        else end(); // the session ended, or the photo was let go: no more tries
        next();
      }, again);
    } else settle();
    next();
  };
  queue.push(attempt);
  next();
}

/** "waiting", "uploading", "done" or "failed" for a photo in this session; undefined if never started in it. */
export function uploadStatus(dataUrl: string): State["status"] | undefined {
  return stateOf(dataUrl)?.status;
}

/** Thrown when the session changed since a submit began: nothing more is sent (quiet, like apiFetch's SessionChanged). */
const sessionChanged = () => Object.assign(new Error("The session changed, so this wasn't sent."), { cancelled: true, status: 0 });

const RECON = "recon/";
/** The slot a recon photo is submitted under, beside the car's own photos (#1029). Its reference is written
 *  `upload://<id>`: a server that can't take one there refuses the whole form before saving (models/submission.py),
 *  where it would drop a plain `upload:<id>` without a word (#1032 review). */
export const reconSlot = (line: number, photo: number) => `${RECON}${line}/${photo}`;

/** The photos to submit under session `generation`: each one uploaded in it by its reference, every other as it is.
 *  Waits for photos still uploading as long as one arrives at least every `waitMs` (#1029): they are on their way, and
 *  sending them all again from the start takes longer. One that fails doesn't lengthen the wait. Throws (cancelled) if
 *  the session changed meanwhile: a submit never goes on under another account or dealership (#570 review). */
export async function withUploadRefs(slots: Record<string, string>, waitMs = 0, generation = authGeneration()): Promise<Record<string, string>> {
  const states = Object.values(slots).map((v) => stateOf(v, generation)).filter((s): s is State => !!s);
  const arrived = () => states.filter((s) => s.status === "done").length;
  let before = arrived(), until = Date.now() + waitMs;
  while (authGeneration() === generation) {
    const left = states.filter((s) => s.status === "waiting" || s.status === "uploading");
    if (!left.length || Date.now() >= until) break;
    let cancelTimer = () => {};
    await Promise.race([...left.map((s) => s.done), new Promise((r) => {
      const timer = setTimeout(r, until - Date.now());
      cancelTimer = () => clearTimeout(timer);
    })]);
    cancelTimer();
    if (arrived() > before) { before = arrived(); until = Date.now() + waitMs; }
  }
  if (authGeneration() !== generation) throw sessionChanged();
  return Object.fromEntries(Object.entries(slots).map(([k, v]) => {
    const state = stateOf(v, generation);
    if (!state?.ref) state?.stop(); // sent as it is: a retry waiting for its time would only upload it again
    const ref = state?.ref;
    return [k, ref ? (k.startsWith(RECON) ? ref.replace("upload:", "upload://") : ref) : v];
  }));
}

/** Send a submission whose photos may have been uploaded already (#565), all within session `generation`, begun when
 *  the dealer tapped Submit (#570 review). `send(photos)` posts it with that same generation (apiFetch refuses it under
 *  another). A server that no longer has an upload (400), or can't take one on a recon line yet (422, an older one
 *  during a deploy or a rollback), saved nothing and gets the photos themselves, once, if the session is still the
 *  same. Any other failure may have saved the car, so it is never sent again here. */
export async function sendWithUploads<T>(slots: Record<string, string>, generation: number,
  send: (photos: Record<string, string>) => Promise<T>, waitMs = 15_000): Promise<T> {
  const refs = await withUploadRefs(slots, waitMs, generation);
  try {
    return await send(refs);
  } catch (e: any) {
    const gone = e?.status === 400 && /finish uploading/.test(e?.message || "");
    const older = e?.status === 422 && /must be an uploaded image, not a link/.test(JSON.stringify(e?.data?.detail ?? ""));
    if (!gone && !older) throw e;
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
