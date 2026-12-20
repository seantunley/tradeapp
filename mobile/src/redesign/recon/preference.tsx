/** Device preference scoped to the signed-in user and their selected dealership. */
import React, { useCallback, useEffect, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { storage } from "@/src/utils/storage";
import { phone as p } from "../Phone";
import { Toggle } from "../ui";
import { C } from "../tokens";

type State = { enabled: boolean; saving: boolean; error: boolean };
const off: State = { enabled: false, saving: false, error: false };
const states = new Map<string, State>();
const pending = new Set<string>();
const listeners = new Set<() => void>();
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}
function publish(key: string, value: State) {
  states.set(key, value);
  listeners.forEach(notify => notify());
}
async function read(key: string) {
  if (states.has(key) || pending.has(key)) return;
  pending.add(key);
  try {
    publish(key, { ...off, enabled: await storage.getItem<boolean>(key, false) === true });
  } finally { pending.delete(key); }
}
async function save(key: string, enabled: boolean) {
  const last = states.get(key);
  if (!last || last.saving) return;
  // Stop lookups immediately on opt-out. Only enable after a successful explicit save.
  publish(key, { ...off, saving: true });
  const saved = await storage.setItem(key, enabled);
  publish(key, { ...off, enabled: saved && enabled, error: !saved });
}

export function useReconPreference() {
  const { user } = useAuth();
  const acting = useActingDealership();
  const dealershipId = user?.role === "dealer" && acting !== "all" && user.active !== false
    ? acting || user.dealership_id || user.dealership?.id || null : null;
  const key = user?.id && dealershipId
    ? "tradeapp.recon.suggestions.v2:" + encodeURIComponent(user.id) + ":" + encodeURIComponent(dealershipId) : "";
  const get = useCallback(() => states.get(key), [key]);
  const state = useSyncExternalStore(subscribe, get, get);
  useEffect(() => { if (key) void read(key); }, [key]);
  const select = useCallback((value: boolean) => { if (key) void save(key, value); }, [key]);
  return { ...(state ?? off), ready: !!state, dealershipId, select };
}

export function ReconPreference() {
  const { enabled, ready, saving, error, dealershipId, select } = useReconPreference();
  if (!dealershipId) return null;
  return <View style={[p.edge, { gap: 5, paddingVertical: 12 }]} testID="profile-recon">
    <View style={[p.row, { minHeight: 44 }]}>
      <Text style={[p.label, p.grow]}>Suggest recon costs</Text>
      <Toggle label="Suggest recon costs" testID="recon-enabled" value={enabled}
        disabled={!ready || saving} onChange={select} />
    </View>
    <Text style={p.meta}>Automatically search for local prices using vehicle details and marked repairs. External searches exclude photos, private notes and the VIN. Only accepted costs count. Applies to this dealership on this device.</Text>
    {error ? <Text accessibilityRole="alert" style={[p.meta, { color: C.amber }]}>
      Couldn’t save this setting. Suggestions are off for this session. Check the setting when you return.
    </Text> : null}
  </View>;
}
