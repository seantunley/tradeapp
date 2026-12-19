/** Account-scoped preference on this device only; no inspection contents are persisted. */
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { storage } from "@/src/utils/storage";
import type { InspectionMode } from "./guidedInspection";

type Preference = { mode: InspectionMode; ready: boolean; saving: boolean; saveError: boolean };
const initial: Preference = { mode: "guided", ready: false, saving: false, saveError: false };
const noAccount: Preference = { ...initial, ready: true };
const choices = new Map<string, Preference>();
const loading = new Set<string>();
const listeners = new Set<() => void>();
const keyFor = (id: string) => "tradeapp.inspection.mode.v1:" + encodeURIComponent(id);
const snapshot = (id?: string) => id ? choices.get(id) ?? initial : noAccount;
const publish = (id: string, state: Preference) => { choices.set(id, state); listeners.forEach(listener => listener()); };
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
async function load(id: string) {
  if (choices.has(id) || loading.has(id)) return;
  loading.add(id);
  try {
    const value = await storage.getItem<string>(keyFor(id), "guided");
    publish(id, { ...initial, ready: true, mode: value === "notes" ? "notes" : "guided" });
  } finally { loading.delete(id); }
}
async function choose(id: string, mode: InspectionMode) {
  const previous = snapshot(id);
  if (!previous.ready || previous.saving || (previous.mode === mode && !previous.saveError)) return;
  publish(id, { mode, ready: true, saving: true, saveError: false });
  const saved = await storage.setItem(keyFor(id), mode);
  publish(id, { mode, ready: true, saving: false, saveError: !saved });
}
export function useInspectionMode(userId?: string) {
  const get = useCallback(() => snapshot(userId), [userId]);
  const value = useSyncExternalStore(subscribe, get, get);
  useEffect(() => { if (userId) void load(userId); }, [userId]);
  const select = useCallback((mode: InspectionMode) => { if (userId) void choose(userId, mode); }, [userId]);
  return { ...value, select };
}
