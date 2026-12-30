/** Dealer-only preferences. Share one in-flight read across Profile and Recon. */
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { apiFetch } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { storage } from "@/src/utils/storage";
import type { InspectionMode } from "./guidedInspection";

export const languages = ["auto", "English", "Afrikaans", "isiZulu", "isiXhosa", "isiNdebele", "Sepedi", "Sesotho", "Setswana", "siSwati", "Tshivenda", "Xitsonga"] as const;
export type AvaSettings = {
  address: "first" | "nickname" | "none"; nickname: string; language: typeof languages[number];
  pace: "slower" | "normal" | "faster"; detail: "brief" | "detailed";
};
type Preference = AvaSettings & { mode: InspectionMode; ready: boolean; saving: boolean; saveError: boolean; loadError: boolean };
const initial: Preference = { mode: "guided", ready: false, saving: false, saveError: false, loadError: false,
  address: "first", nickname: "", language: "auto", pace: "normal", detail: "brief" };
const noAccount = { ...initial, ready: true };
const endpoint = "/api/inspection/preferences";
const choices = new Map<string, Preference>();
const listeners = new Set<() => void>();
const snapshot = (id?: string) => id ? choices.get(id) ?? initial : noAccount;
const publish = (id: string, state: Preference) => { choices.set(id, state); listeners.forEach(listener => listener()); };
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
subscribeAuthGeneration(() => choices.clear());

async function load(id: string) {
  const old = choices.get(id);
  if (old && (!old.ready || old.saving)) return;
  const generation = authGeneration();
  publish(id, { ...initial, ready: false });
  try {
    const account = await apiFetch(endpoint, { generation });
    const mode = account.mode ?? await storage.getItem<string>("tradeapp.inspection.mode.v1:" + encodeURIComponent(id), "guided");
    if (generation === authGeneration()) publish(id, { ...initial, ...account, ready: true, mode: mode === "notes" ? "notes" : "guided" });
  } catch {
    if (generation === authGeneration()) publish(id, { ...initial, ready: true, loadError: true });
  }
}
async function change(id: string, patch: { mode: InspectionMode } | AvaSettings) {
  const previous = snapshot(id);
  if (!previous.ready || previous.saving) return false;
  const generation = authGeneration();
  publish(id, { ...previous, ...patch, saving: true, saveError: false });
  try {
    const fields = "address" in patch && patch.address !== "nickname" ? { ...patch, nickname: undefined } : patch;
    const account = await apiFetch(endpoint, { method: "PATCH", generation, body: JSON.stringify(fields) });
    if (generation !== authGeneration()) return false;
    publish(id, { ...initial, ...account, mode: account.mode ?? previous.mode, ready: true });
    return true;
  } catch {
    if (generation === authGeneration())
      publish(id, "mode" in patch ? { ...previous, ...patch, saveError: true } : previous);
    return false;
  }
}
export function useInspectionMode(userId?: string) {
  const generation = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  const get = useCallback(() => snapshot(userId), [userId]);
  const value = useSyncExternalStore(subscribe, get, get);
  useEffect(() => { if (userId) void load(userId); }, [userId, generation]);
  const select = useCallback((mode: InspectionMode) => { if (userId) void change(userId, { mode }); }, [userId]);
  const save = useCallback((settings: AvaSettings) => userId ? change(userId, settings) : Promise.resolve(false), [userId]);
  return { ...value, select, save, reload: () => { if (userId) void load(userId); } };
}
