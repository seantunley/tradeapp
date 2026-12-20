/** One bounded queue per form, shared by standard and guided capture. No paid calls on mount, restored photos,
 * guide activation, submission or rerender. A new candidate stays outside the draft and upload pipeline
 * until the check completes. Confirmed non-vehicle and duplicate candidates are never staged.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { apiFetch } from "@/src/api";
import { readAppConfig } from "@/src/utils/appConfig";
import type { PhotoKey } from "../options";
import { duplicatePhoto, duplicateMessage, photoCheckResult, smallInspectionPhoto, inspectionPhotoDigest, mayStagePhoto, candidateMessage, unavailableMessage, type PhotoCheck } from "../standardPhotoChecks";

type Entry = PhotoCheck & { epoch: number; generation: number };
type Job = { key: PhotoKey; uri: string; previous: string; epoch: number; generation: number; controller: AbortController; accept: () => void };
type Checks = Partial<Record<PhotoKey, Entry>>;
type Decision = Omit<PhotoCheck, "uri">;
const REQUEST_MS = 32_000;
const NOT_VEHICLE: Decision = { status: "rejected", message: "Photo rejected: no vehicle is visible. Retake the required vehicle photograph." };
const DUPLICATE: Decision = { status: "duplicate", message: duplicateMessage };
const UNAVAILABLE: Decision = { status: "unavailable", message: unavailableMessage };

export function useStandardPhotoChecks(formEpoch: { current: number }, photos: Record<PhotoKey,string>) {
  const [checks, setChecks] = useState<Checks>({});
  const alive = useRef(true);
  const latestPhotos = useRef(photos);
  useLayoutEffect(() => { latestPhotos.current = photos; }, [photos]);
  const jobs = useRef(new Map<PhotoKey,Job>());
  const attempted = useRef(new Map<PhotoKey,Map<string,Decision>>());
  const rejected = useRef(new Set<string>());
  const scope = useRef({ epoch: formEpoch.current, generation: authGeneration() });
  const config = useRef<Promise<boolean> | null>(null);
  const running = useRef(false);
  const sameForm = (job: Job) => alive.current &&
    job.epoch === formEpoch.current && job.generation === authGeneration();
  const owns = (job: Job) => sameForm(job) &&
    jobs.current.get(job.key) === job && (latestPhotos.current[job.key] || "") === job.previous;
  const current = (job: Job) => owns(job) && !job.controller.signal.aborted;
  const clear = () => {
    for (const j of jobs.current.values()) j.controller.abort();
    jobs.current.clear(); attempted.current.clear(); rejected.current.clear(); config.current = null;
  };
  useEffect(() => {
    alive.current = true;
    const unsub = subscribeAuthGeneration(() => { clear(); setChecks({}); });
    return () => { alive.current = false; clear(); unsub(); };
  }, []);
  useEffect(() => {
    if (scope.current.epoch !== formEpoch.current || scope.current.generation !== authGeneration()) {
      clear(); scope.current = { epoch: formEpoch.current, generation: authGeneration() }; setChecks({});
    }
  }, [formEpoch.current]);

  const finish = (job: Job, decision?: Decision) => {
    if (!owns(job)) return;
    const stage = !decision || mayStagePhoto({ ...decision, uri: job.uri });
    // A rejected candidate does not replace the previous accepted image; keep the message, not the rejected bytes.
    const uri = stage ? job.uri : job.previous;
    jobs.current.delete(job.key);
    setChecks(s => {
      const next = { ...s };
      if (decision) next[job.key] = { ...decision, message: candidateMessage(decision, !!job.previous), uri, epoch: job.epoch, generation: job.generation };
      else delete next[job.key];
      return next;
    });
    if (stage) {
      latestPhotos.current = { ...latestPhotos.current, [job.key]: job.uri };
      job.accept();
    }
  };

  const pump = async () => {
    if (running.current) return;
    running.current = true;
    try {
      while (alive.current && jobs.current.size) {
        const job = jobs.current.values().next().value as Job;
        const { key, uri, controller } = job;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let digest: string | undefined;
        let seen: Map<string,Decision> | undefined;
        try {
          if (!current(job)) continue;
          // Local camera checks apply even when external checks are disabled or unavailable.
          if (duplicatePhoto(latestPhotos.current, key, uri)) { finish(job, DUPLICATE); continue; }
          config.current ??= readAppConfig().then(c => c.features?.guided_inspection === true);
          const enabled = await config.current;
          if (!current(job)) continue;
          if (!enabled) { finish(job); continue; }
          const blob = await smallInspectionPhoto(uri);
          if (!current(job)) continue;
          digest = await inspectionPhotoDigest(blob);
          if (!current(job)) continue;
          if (rejected.current.has(digest)) { finish(job, NOT_VEHICLE); continue; }
          seen = attempted.current.get(key) ?? new Map<string,Decision>();
          const previous = seen.get(digest);
          if (previous) { finish(job, previous); continue; }
          if (seen.size >= 24) { finish(job, UNAVAILABLE); continue; }
          // Only completed decisions are cached. An interrupted request must not create a usable fallback.
          attempted.current.set(key, seen);
          timer = setTimeout(() => controller.abort(), REQUEST_MS);
          const result = await apiFetch("/api/inspection/photo/" + key, { method: "POST", generation: job.generation,
            signal: controller.signal, headers: { "Content-Type": "image/jpeg" }, body: blob });
          // Keep a completed verdict even after a replacement, but never across a form or auth boundary.
          if (!sameForm(job) || attempted.current.get(key) !== seen) continue;
          const { status, message } = photoCheckResult(uri, result);
          const decision = { status, message };
          if (status === "rejected") rejected.current.add(digest);
          seen.set(digest, decision);
          finish(job, decision);
        } catch {
          // Only an actual failure for the still-current selection may fall back to manual review.
          // A superseded request has no cached decision: a later explicit selection must be checked again.
          if (owns(job)) {
            config.current = null;
            if (digest && seen && attempted.current.get(key) === seen) seen.set(digest, UNAVAILABLE);
            finish(job, UNAVAILABLE);
          }
        } finally {
          clearTimeout(timer);
          if (jobs.current.get(key) === job) jobs.current.delete(key);
        }
      }
    } finally { running.current = false; }
  };

  const capture = (key: PhotoKey, uri: string, epoch: number, generation: number, accept: () => void) => {
    if (!alive.current || epoch !== formEpoch.current || generation !== authGeneration()) return;
    if (scope.current.epoch !== epoch || scope.current.generation !== generation) {
      clear(); scope.current = { epoch, generation }; setChecks({});
    }
    const existing = jobs.current.get(key);
    if (existing?.uri === uri) return;
    existing?.controller.abort();
    const previous = latestPhotos.current[key] || "";
    const job: Job = { key, uri, previous, epoch, generation, controller: new AbortController(), accept };
    jobs.current.set(key, job);
    setChecks(s => ({ ...s, [key]: { uri: previous, status: "checking", message: "Checking vehicle photo…", epoch, generation } }));
    void pump();
  };

  // A gallery replacement must invalidate a pending camera verdict even when the bytes are identical.
  const cancelCamera = (key: PhotoKey) => {
    const pending = jobs.current.get(key);
    jobs.current.delete(key);
    pending?.controller.abort();
    setChecks(previous => {
      if (!previous[key]) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    });
  };

  const replaceUnchecked = (key: PhotoKey, uri: string) => {
    cancelCamera(key);
    latestPhotos.current = { ...latestPhotos.current, [key]: uri };
  };

  const photoCheckFor = (key: PhotoKey): PhotoCheck | undefined => {
    const uri = photos[key] || "";
    const result = checks[key];
    if (result?.uri === uri && result.epoch === formEpoch.current && result.generation === authGeneration()) return result;
    // Only the live camera queue checks for duplicates. Restored and uploaded slots need no verdict.
    return undefined;
  };
  const hasPending = () => [...jobs.current.values()].some(owns);
  return { capture, cancelCamera, replaceUnchecked, photoCheckFor, hasPending };
}
