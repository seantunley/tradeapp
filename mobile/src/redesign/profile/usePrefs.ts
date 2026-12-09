/** Optimistic low-risk preferences only: serialize each key, fence all work by session generation. */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { apiFetch } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { toast } from "@/src/components/feedback/toast";

type Prefs = Record<string, boolean>;
type Catalog = Record<string, { label: string }>;
type Session = { generation: number; controller: AbortController; saved: Prefs; wanted: Prefs; busy: Set<string> };
const URL = "/api/notifications/preferences";

export function usePrefs() {
  const generation = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  const [view, setView] = useState<{ generation: number; catalog: Catalog; shown: Prefs } | null>(null);
  const session = useRef<Session | null>(null);
  const current = (s: Session) => !s.controller.signal.aborted && s.generation === authGeneration();

  useEffect(() => {
    const s: Session = { generation, controller: new AbortController(), saved: {}, wanted: {}, busy: new Set() };
    session.current = s;
    apiFetch(URL, { generation, signal: s.controller.signal }).then(
      (r: any) => {
        if (s.controller.signal.aborted || generation !== authGeneration()) return;
        s.saved = { ...r.preferences };
        s.wanted = { ...r.preferences };
        setView({ generation, catalog: r.catalog || {}, shown: { ...r.preferences } });
      },
      (e) => {
        if (!s.controller.signal.aborted && generation === authGeneration()) toast.error("Couldn't load notification settings", e);
      },
    );
    return () => { s.controller.abort(); };
  }, [generation]);

  const save = async (s: Session, key: string) => {
    s.busy.add(key);
    try {
      while (current(s) && s.wanted[key] !== s.saved[key]) {
        const value = s.wanted[key];
        try {
          await apiFetch(URL, { generation: s.generation, signal: s.controller.signal, method: "PUT", body: JSON.stringify({ preferences: { [key]: value } }) });
          if (!current(s)) return;
          s.saved[key] = value;
        } catch (e) {
          if (!current(s)) return;
          s.wanted[key] = s.saved[key];
          setView((v) => v?.generation === s.generation ? { ...v, shown: { ...v.shown, [key]: s.saved[key] } } : v);
          toast.error("Couldn't change the notification setting", e);
        }
      }
    } finally {
      s.busy.delete(key);
    }
  };

  const flip = (key: string) => {
    const s = session.current;
    if (!s || !current(s) || !(key in s.saved)) return;
    const next = !s.wanted[key];
    s.wanted[key] = next;
    setView((v) => v?.generation === s.generation ? { ...v, shown: { ...v.shown, [key]: next } } : v);
    if (!s.busy.has(key)) void save(s, key);
  };

  return { catalog: view?.generation === generation ? view.catalog : {}, shown: view?.generation === generation ? view.shown : {}, flip };
}
