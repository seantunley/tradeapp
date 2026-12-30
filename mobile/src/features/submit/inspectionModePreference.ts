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
type Preference = AvaSettings & { mode: InspectionMode; savedMode: InspectionMode | null; ready: boolean; refreshing: boolean; saving: boolean; saveError: boolean; loadError: boolean };
const initial: Preference = { mode: "guided", savedMode: null, ready: false, refreshing: false, saving: false, saveError: false, loadError: false,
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

const modeKey = (id: string) => "tradeapp.inspection.mode.v1:" + encodeURIComponent(id);
async function request(generation: number, body?: string) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), body ? 8000 : 3000);
  try {
    return await apiFetch(endpoint, { generation, signal: controller.signal, ...(body ? { method: "PATCH", body } : {}) });
  } finally {
    clearTimeout(timeout);
  }
}

async function readDeviceMode(id: string): Promise<InspectionMode> {
  // An unavailable browser store must not hold up a session either.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const local = await Promise.race([
      storage.getItem<string>(modeKey(id), "guided"),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 500); }),
    ]);
    return local === "notes" ? "notes" : "guided";
  } finally {
    clearTimeout(timer);
  }
}

async function load(id: string) {
  const old = snapshot(id);
  if (old.refreshing || old.saving) return;
  const generation = authGeneration();
  let held = { ...old, refreshing: true };
  publish(id, held);
  // Recon can use the last mode on this phone while the account read is pending.
  // A selection, sign-in change or newer snapshot invalidates both outstanding reads.
  const current = () => generation === authGeneration() && choices.get(id) === held;
  const device = old.ready ? undefined : readDeviceMode(id).then(mode => {
    if (!current()) return;
    held = { ...held, ready: true, mode };
    publish(id, held);
  });
  try {
    const account = await request(generation);
    if (!account.mode) await device;
    if (!current()) return;
    const mode = held.saveError ? held.mode : account.mode ?? held.mode;
    publish(id, { ...initial, ...account, mode, savedMode: account.mode ?? null, ready: true, saveError: held.saveError });
    if (!held.saveError && account.mode && (!held.ready || account.mode !== held.mode)) void storage.setItem(modeKey(id), account.mode);
  } catch {
    await device;
    if (current()) publish(id, { ...held, refreshing: false, ready: true, loadError: true });
  }
}
async function change(id: string, patch: { mode: InspectionMode } | AvaSettings) {
  const previous = snapshot(id);
  if (!previous.ready || previous.saving) return false;
  // A device fallback still needs its first account save. Failed writes remain retryable.
  if ("mode" in patch && !previous.saveError && patch.mode === previous.savedMode) return true;
  const generation = authGeneration();
  publish(id, { ...previous, ...patch, refreshing: false, saving: true, saveError: false });
  try {
    const fields = "address" in patch && patch.address !== "nickname" ? { ...patch, nickname: undefined } : patch;
    const account = await request(generation, JSON.stringify(fields));
    if (generation !== authGeneration()) return false;
    const keepTemporary = previous.saveError && !("mode" in patch);
    const mode = keepTemporary ? previous.mode : account.mode ?? previous.mode;
    publish(id, { ...initial, ...account, mode, savedMode: account.mode ?? null, ready: true, saveError: keepTemporary });
    if ("mode" in patch) void storage.setItem(modeKey(id), mode);
    return true;
  } catch {
    if (generation === authGeneration()) {
      const fallback = { ...previous, refreshing: false, loadError: previous.loadError || previous.refreshing };
      publish(id, "mode" in patch ? { ...fallback, ...patch, saveError: true } : fallback);
    }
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
