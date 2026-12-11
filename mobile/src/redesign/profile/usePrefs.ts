/**
 * Profile's notification switches (review of #228). A tap shows at once; each switch saves only its own key (the
 * server sets just the keys sent), one save at a time per key, and then sends the latest choice if it changed
 * meanwhile, so replies can't arrive out of order. A failed save puts the switch back to what was last saved. A
 * switch of account or dealership remounts the card, which loads the settings afresh and stops the old queue.
 */
import { useEffect, useRef, useState } from "react";

import { apiFetch } from "@/src/api";

type Prefs = Record<string, boolean>;
const URL = "/api/notifications/preferences";

export function usePrefs() {
  const [catalog, setCatalog] = useState<Record<string, { label: string }>>({});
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
        saved.current = { ...r.preferences };
        wanted.current = { ...r.preferences };
        setCatalog(r.catalog || {});
        setShown({ ...r.preferences });
        setLoading(false);
      },
      () => { if (!controller.signal.aborted) { setLoadError(true); setLoading(false); } },
    );
    return () => { mounted.current = false; controller.abort(); };
  }, [attempt]);

  const save = async (key: string) => {
    busy.current.add(key);
    try {
      // Unmounted means the account or dealership changed (ProfileRedesign is keyed by both): a choice still queued
      // belongs to the old session, so it is never sent with the new one's sign-in (re-review of #228).
      while (mounted.current && wanted.current[key] !== saved.current[key]) {
        const value = wanted.current[key];
        try {
          await apiFetch(URL, { method: "PUT", body: JSON.stringify({ preferences: { [key]: value } }) });
          saved.current[key] = value;
        } catch {
          wanted.current[key] = saved.current[key];
          if (mounted.current) {
            setShown((s) => ({ ...s, [key]: saved.current[key] }));
            setSaveErrors(errors => ({ ...errors, [key]: true }));
          }
        }
      }
    } finally {
      busy.current.delete(key);
    }
  };

  const flip = (key: string) => {
    if (!(key in saved.current)) return; // not loaded yet
    const next = !wanted.current[key];
    wanted.current[key] = next;
    setSaveErrors(errors => ({ ...errors, [key]: false }));
    setShown((s) => ({ ...s, [key]: next }));
    if (!busy.current.has(key)) void save(key);
  };

  return { catalog, shown, flip, loading, loadError, saveErrors,
    retry: () => { setLoadError(false); setLoading(true); setAttempt(n => n + 1); } };
}
