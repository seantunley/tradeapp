import React, { useCallback, useRef, useState } from "react";
import { FlatList, Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { apiFetch } from "@/src/api";
import { AdminPage, Badge, Button, PageHeader, useAdminUi } from "@/src/features/admin-shell/ui";
import type { Dealership } from "./AdminDealersScreen";

type Member = { id: string; dealer_info?: { first_name?: string; last_name?: string; job_title?: string }; active?: boolean; archived_at?: string; dealer_group_id?: string };

export function RegionalTeam({ dealership, onClose }: { dealership: Dealership; onClose: () => void }) {
  const { c } = useAdminUi();
  const [rows, setRows] = useState<Member[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef(0);
  const pending = useRef<AbortController | null>(null);
  const load = useCallback(async (after = "") => {
    const id = ++request.current;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true); setError("");
    if (!after) { setRows([]); setNext(null); }
    try {
      const r = await apiFetch("/api/admin/dealer-directory/team?" + new URLSearchParams({ dealership_id: dealership.id, after }).toString(), { signal: controller.signal });
      if (id !== request.current) return;
      setRows(prev => {
        if (!after) return r.users ?? [];
        const seen = new Set(prev.map(m => m.id));
        return [...prev, ...(r.users ?? []).filter((m: Member) => !seen.has(m.id))];
      });
      setNext(r.next_after ?? null);
    } catch (e: any) { if (id === request.current) { setRows([]); setNext(null); setError(e?.message || "Team unavailable"); } }
    finally { if (id === request.current) setBusy(false); }
  }, [dealership.id]);
  useFocusEffect(useCallback(() => { void load(); return () => { request.current++; pending.current?.abort(); }; }, [load]));
  return <AdminPage><PageHeader title={dealership.name} description="Read-only team directory" actions={<Button label="Back to directory" onPress={onClose} />} />
    {error ? <Text accessibilityRole="alert" style={{ color: c.danger }}>{error}</Text> : null}
    <FlatList data={rows} keyExtractor={x => x.id} refreshing={busy} onRefresh={() => { void load(); }} renderItem={({ item }) =>
      <View style={{ gap: 8, paddingVertical: 14, borderBottomWidth: 1, borderColor: c.border }}>
        <Text style={{ color: c.text, fontWeight: "600" }}>{[item.dealer_info?.first_name, item.dealer_info?.last_name].filter(Boolean).join(" ") || "Dealer user"}</Text>
        <Text style={{ color: c.textSecondary }}>{item.dealer_info?.job_title || "Dealer"}</Text>
        <View style={{ flexDirection: "row", gap: 8 }}><Badge label={item.archived_at ? "Archived" : item.active === false ? "Suspended" : "Active"} tone={item.archived_at ? "neutral" : item.active === false ? "warn" : "ok"} />{item.dealer_group_id && <Badge label="Group manager" />}</View>
      </View>} ListEmptyComponent={!busy ? <Text style={{ color: c.textSecondary }}>No visible team members</Text> : null}
      ListFooterComponent={next ? <Button label="Load more" loading={busy} onPress={() => { void load(next); }} /> : null} />
  </AdminPage>;
}
