/**
 * Profile's notification switches (review of #228; per channel, #1130 part E). A tap shows at once; each switch saves
 * only its own key (the server sets just the keys sent), one save at a time per switch, and then sends the latest
 * choice if it changed meanwhile, so replies can't arrive out of order. A failed save puts the switch back to what was
 * last saved. A switch of account or dealership remounts the card, which loads the settings afresh and stops the old
 * queue.
 *
 * Each item has a main switch (`preferences`: push, or email for an email-only item) and, when it goes by both push
 * and email, its own email switch (`email`). A switch is named "main:<key>" or "email:<key>".
 */
import { useEffect, useRef, useState } from "react";

import { apiFetch } from "@/src/api";

export type Channel = "push" | "email";
export type PrefMeta = { label: string; description?: string; channels?: Channel[]; always?: Channel[]; linked?: boolean };
type Prefs = Record<string, boolean>;
const URL = "/api/notifications/preferences";

const split = (id: string) => {
  const at = id.indexOf(":");
  return { group: id.slice(0, at) === "email" ? "email" : "preferences", key: id.slice(at + 1) };
};

export function usePrefs() {
  const [catalog, setCatalog] = useState<Record<string, PrefMeta>>({});
  const [shown, setShown] = useState<Prefs>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saveErrors, setSaveErrors] = useState<Record<string, boolean>>({});
  const saved = useRef<Prefs>({});
  const wanted = useRef<Prefs>({});
  const busy = useRef(new Set<string>());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    apiFetch(URL, { signal: controller.signal }).then(
      (r: any) => {
        if (controller.signal.aborted) return;
        const all: Prefs = {};
        for (const [k, v] of Object.entries(r.preferences || {})) all[`main:${k}`] = !!v;
        for (const [k, v] of Object.entries(r.email || {})) all[`email:${k}`] = !!v;
        saved.current = { ...all };
        wanted.current = { ...all };
        setCatalog(r.catalog || {});
        setShown(all);
        setLoading(false);
      },
      () => { if (!controller.signal.aborted) { setLoadError(true); setLoading(false); } },
    );
    return () => { mounted.current = false; controller.abort(); };
  }, [attempt]);

  const save = async (id: string) => {
    busy.current.add(id);
    const { group, key } = split(id);
    try {
      // Unmounted means the account or dealership changed (ProfileRedesign is keyed by both): a choice still queued
      // belongs to the old session, so it is never sent with the new one's sign-in (re-review of #228).
      while (mounted.current && wanted.current[id] !== saved.current[id]) {
        const value = wanted.current[id];
        try {
          await apiFetch(URL, { method: "PUT", body: JSON.stringify({ [group]: { [key]: value } }) });
          saved.current[id] = value;
        } catch {
          wanted.current[id] = saved.current[id];
          if (mounted.current) {
            setShown((s) => ({ ...s, [id]: saved.current[id] }));
            setSaveErrors(errors => ({ ...errors, [key]: true }));
          }
        }
      }
    } finally {
      busy.current.delete(id);
    }
  };

  /** Flips one switch: "main:<key>" or "email:<key>". */
  const flip = (id: string) => {
    if (!(id in saved.current)) return; // not loaded yet
    const next = !wanted.current[id];
    wanted.current[id] = next;
    setSaveErrors(errors => ({ ...errors, [split(id).key]: false }));
    setShown((s) => ({ ...s, [id]: next }));
    if (!busy.current.has(id)) void save(id);
  };

  return { catalog, shown, flip, loading, loadError, saveErrors,
    retry: () => { setLoadError(false); setLoading(true); setAttempt(n => n + 1); } };
}
