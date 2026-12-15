/**
 * Profile's notification switches (review of #228; per channel, #1130 part E). A tap shows at once; each switch saves
 * only its own key (the server sets just the keys sent), one save at a time per switch, and then sends the latest
 * choice if it changed meanwhile, so replies can't arrive out of order. A failed save puts the switch back to what was
 * last saved. A switch of account or dealership remounts the card, which loads the settings afresh and stops the old
 * queue.
 *
 * Each item has a main switch (`preferences`: push, or email for an email-only item) and, when it goes by both push
 * and email, its own email switch (`email`). A switch is named "main:<key>" or "email:<key>".
 *
 * An email switch the dealer has never set follows the push switch on the server (`email_follows`, PR 1140 review):
 * here it moves with the push switch, and goes back with it if that save fails. Setting it once ends the following.
 * A save's reply is a snapshot that another save may have overtaken, so only what that save decided is taken from it:
 * the following email switch's new value after a push save. A failed email save puts the switch back to following
 * push if the server still has it unset.
 */
import { useEffect, useRef, useState } from "react";

import { apiFetch } from "@/src/api";

export type Channel = "push" | "email";
export type PrefMeta = { label: string; description?: string; channels?: Channel[]; always?: Channel[]; linked?: boolean };
type Prefs = Record<string, boolean>;
type View = { preferences?: Prefs; email?: Prefs; email_follows?: Prefs };
const URL = "/api/notifications/preferences";

const split = (id: string) => {
  const at = id.indexOf(":");
  return { group: id.slice(0, at) === "email" ? "email" : "preferences", key: id.slice(at + 1) };
};

const ids = (r: View): Prefs => {
  const all: Prefs = {};
  for (const [k, v] of Object.entries(r.preferences || {})) all[`main:${k}`] = !!v;
  for (const [k, v] of Object.entries(r.email || {})) all[`email:${k}`] = !!v;
  return all;
};

export function usePrefs() {
  const [catalog, setCatalog] = useState<Record<string, PrefMeta>>({});
  const [shown, setShown] = useState<Prefs>({});
  const [following, setFollowing] = useState<Prefs>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saveErrors, setSaveErrors] = useState<Record<string, boolean>>({});
  const saved = useRef<Prefs>({});
  const wanted = useRef<Prefs>({});
  const follows = useRef<Prefs>({});      // following push here, including a change of ours on its way
  const followsSaved = useRef<Prefs>({}); // following push on the server, as last confirmed
  const busy = useRef(new Set<string>());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    apiFetch(URL, { signal: controller.signal }).then(
      (r: any) => {
        if (controller.signal.aborted) return;
        const all = ids(r || {});
        saved.current = { ...all };
        wanted.current = { ...all };
        follows.current = { ...(r?.email_follows || {}) };
        followsSaved.current = { ...follows.current };
        setCatalog(r?.catalog || {});
        setShown(all);
        setFollowing({ ...follows.current });
        setLoading(false);
      },
      () => { if (!controller.signal.aborted) { setLoadError(true); setLoading(false); } },
    );
    return () => { mounted.current = false; controller.abort(); };
  }, [attempt]);

  /** A change of ours still on its way for this switch (or, for a following email switch, for its push switch). */
  const pending = (id: string): boolean => {
    if (busy.current.has(id) || wanted.current[id] !== saved.current[id]) return true;
    const { group, key } = split(id);
    return group === "email" && !!follows.current[key] && pending(`main:${key}`);
  };

  /** Mirror a following email switch onto its push switch's value. */
  const mirror = (key: string, value: boolean, show: Prefs) => {
    const id = `email:${key}`;
    if (!follows.current[key] || !(id in saved.current)) return;
    wanted.current[id] = value;
    saved.current[id] = value;
    show[id] = value;
  };

  /** After a save of `id` succeeded. Its reply is a snapshot taken when it was answered, and another save may have
   * landed since, so only what this save decides is taken from it (PR 1140 re-review): an email save confirms that
   * switch no longer follows; a push save gives a following email switch its new value. Nothing else is read. */
  const settle = (id: string, r: unknown) => {
    if (!mounted.current) return;
    const { group, key } = split(id);
    if (group === "email") return; // the save loop has already recorded that the switch is set
    const view = (r && typeof r === "object" ? r : {}) as View;
    const email = `email:${key}`;
    const value = view.email?.[key];
    if (!follows.current[key] || typeof value !== "boolean" || pending(email) || !(email in saved.current)) return;
    saved.current[email] = value;
    wanted.current[email] = value;
    setShown((s) => ({ ...s, [email]: value }));
  };

  /** A failed email save: the switch goes back to how the server has it, following push again if it never was set. */
  const unsetEmail = (key: string, show: Prefs) => {
    if (!followsSaved.current[key]) return;
    follows.current[key] = true;
    mirror(key, !!wanted.current[`main:${key}`], show); // push may have changed while the email save was out
    setFollowing({ ...follows.current });
  };

  const save = async (id: string) => {
    busy.current.add(id);
    const { group, key } = split(id);
    try {
      // Unmounted means the account or dealership changed (ProfileRedesign is keyed by both): a choice still queued
      // belongs to the old session, so it is never sent with the new one's sign-in (re-review of #228).
      while (mounted.current && wanted.current[id] !== saved.current[id]) {
        const value = wanted.current[id];
        try {
          const reply = await apiFetch(URL, { method: "PUT", body: JSON.stringify({ [group]: { [key]: value } }) });
          saved.current[id] = value;
          // An email save that landed means the server now holds a set choice, even if a newer one is queued behind it.
          if (group === "email") followsSaved.current[key] = false;
          if (wanted.current[id] === value) {
            busy.current.delete(id);
            settle(id, reply);
          }
        } catch {
          wanted.current[id] = saved.current[id];
          if (mounted.current) {
            const show: Prefs = { [id]: saved.current[id] };
            if (group === "preferences") mirror(key, saved.current[id], show); // a following email goes back too
            else unsetEmail(key, show);
            setShown((s) => ({ ...s, ...show }));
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
    const { group, key } = split(id);
    const next = !wanted.current[id];
    wanted.current[id] = next;
    const show: Prefs = { [id]: next };
    if (group === "preferences") mirror(key, next, show);
    else if (follows.current[key]) { follows.current[key] = false; setFollowing({ ...follows.current }); }
    setSaveErrors(errors => ({ ...errors, [key]: false }));
    setShown((s) => ({ ...s, ...show }));
    if (!busy.current.has(id)) void save(id);
  };

  return { catalog, shown, following, flip, loading, loadError, saveErrors,
    retry: () => { setLoadError(false); setLoading(true); setAttempt(n => n + 1); } };
}
