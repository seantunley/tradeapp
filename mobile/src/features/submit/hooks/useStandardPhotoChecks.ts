/** One bounded queue per form, shared by standard and guided capture. No paid calls on mount, restored photos,
 * guide activation, submission, or rerender. No automatic retries. Photo acceptance never waits for a check.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { apiFetch } from "@/src/api";
import { readAppConfig } from "@/src/utils/appConfig";
import type { PhotoKey } from "../options";
import { duplicatePhoto, duplicateMessage, photoCheckResult, smallInspectionPhoto, unavailableMessage, type PhotoCheck } from "../standardPhotoChecks";

type Entry = PhotoCheck & { epoch: number; generation: number };
type Job = { key: PhotoKey; uri: string; epoch: number; generation: number; controller: AbortController };
type Checks = Partial<Record<PhotoKey, Entry>>;
const REQUEST_MS = 32_000;

export function useStandardPhotoChecks(formEpoch: { current: number }, photos: Record<PhotoKey,string>) {
  const [checks, setChecks] = useState<Checks>({});
  const alive = useRef(true);
  const latestPhotos = useRef(photos);
  // Only committed photos are published to the asynchronous queue; never mutate a ref during render.
  useLayoutEffect(() => { latestPhotos.current = photos; }, [photos]);
  const jobs = useRef(new Map<PhotoKey,Job>());
  const attempted = useRef(new Map<PhotoKey,Set<string>>());
  const scope = useRef({ epoch: formEpoch.current, generation: authGeneration() });
  const config = useRef<Promise<boolean> | null>(null);
  const running = useRef(false);
  const current = (job: Job) => alive.current && !job.controller.signal.aborted &&
    job.epoch === formEpoch.current && job.generation === authGeneration() &&
    jobs.current.get(job.key) === job && latestPhotos.current[job.key] === job.uri;
  const clear = () => {
    for (const j of jobs.current.values()) j.controller.abort();
    jobs.current.clear(); attempted.current.clear(); config.current = null;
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
  const publish = (job: Job, result: PhotoCheck) => {
    if (current(job)) setChecks(s => ({ ...s, [job.key]: { ...result, epoch: job.epoch, generation: job.generation } }));
  };
  const pump = async () => {
    if (running.current) return;
    running.current = true;
    try {
      while (alive.current && jobs.current.size) {
        const job = jobs.current.values().next().value as Job;
        const { key, uri, controller } = job;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          if (!current(job)) continue;
          if (duplicatePhoto(latestPhotos.current, key, uri)) {
            publish(job, { uri, status: "duplicate", message: duplicateMessage }); continue;
          }
          // A shared app-config read only after a capture; absence of a flag is fail-closed.
          config.current ??= readAppConfig().then(c => c.features?.guided_inspection === true).catch(() => false); // silent-ok: Feature discovery failure disables optional semantic checks; the accepted photo is kept.
          if (!await config.current || !current(job)) {
            if (current(job)) setChecks(s => { const n = { ...s }; delete n[key]; return n; });
            continue;
          }
          const blob = await smallInspectionPhoto(uri);
          if (!current(job)) continue;
          if (duplicatePhoto(latestPhotos.current, key, uri)) {
            publish(job, { uri, status: "duplicate", message: duplicateMessage }); continue;
          }
          // Bounded per-form attempt history. Refuse further paid checks after 24 unique captures in a slot;
          // still accept photos manually. The backend has shared quotas and identical-input caching as well.
          const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())), b => b.toString(16).padStart(2, "0")).join("");
          if (!current(job)) continue;
          const seen = attempted.current.get(key) ?? new Set<string>();
          if (seen.has(digest) || seen.size >= 24) {
            publish(job, { uri, status: "unavailable", message: unavailableMessage }); continue;
          }
          seen.add(digest); attempted.current.set(key, seen);
          timer = setTimeout(() => controller.abort(), REQUEST_MS);
          const res = await apiFetch("/api/inspection/photo/" + key, { method: "POST", generation: job.generation,
            signal: controller.signal, headers: { "Content-Type": "image/jpeg" }, body: blob });
          publish(job, photoCheckResult(uri, res));
        } catch {
          // A timeout is advisory too, if the job still belongs to the visible slot.
          if (alive.current && job.epoch === formEpoch.current && job.generation === authGeneration() &&
              jobs.current.get(key) === job && latestPhotos.current[key] === uri)
            setChecks(s => ({ ...s, [key]: { uri, status: "unavailable", message: unavailableMessage, epoch: job.epoch, generation: job.generation } }));
        } finally {
          clearTimeout(timer);
          if (jobs.current.get(key) === job) jobs.current.delete(key);
        }
      }
    } finally { running.current = false; }
  };
  const capture = (key: PhotoKey, uri: string, epoch: number, generation: number) => {
    if (!alive.current || epoch !== formEpoch.current || generation !== authGeneration()) return;
    if (scope.current.epoch !== epoch || scope.current.generation !== generation) {
      clear(); scope.current = { epoch, generation }; setChecks({});
    }
    const existing = jobs.current.get(key);
    if (existing?.uri === uri || (checks[key]?.uri === uri && checks[key]?.epoch === epoch && checks[key]?.generation === generation)) return;
    existing?.controller.abort();
    // The caller has accepted this photo; React's render can happen after the queue starts.
    latestPhotos.current = { ...latestPhotos.current, [key]: uri };
    const job: Job = { key, uri, epoch, generation, controller: new AbortController() };
    jobs.current.set(key, job);
    publish(job, { uri, status: "checking", message: "Checking view…" });
    void pump();
  };
  const photoCheckFor = (key: PhotoKey): PhotoCheck | undefined => {
    const uri = photos[key];
    if (duplicatePhoto(photos, key, uri)) return { uri, status: "duplicate", message: duplicateMessage };
    const result = checks[key];
    return result?.uri === uri && result.epoch === formEpoch.current && result.generation === authGeneration() ? result : undefined;
  };
  return { capture, photoCheckFor };
}
