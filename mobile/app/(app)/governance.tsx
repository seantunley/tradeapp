// -----------------------------------------------------------------------------
// Data Governance (admin): the audit trail of every change, the system log of
// every warning and error, and the trash where deleted records wait to be
// restored. Backed by /api/admin/audit, /api/admin/system-logs, /api/admin/trash.
// -----------------------------------------------------------------------------
import React, { useCallback, useMemo, useState } from "react";
import { useFocusEffect } from "expo-router";
import { View, Text, StyleSheet, FlatList, TextInput, ActivityIndicator, Alert } from "react-native";
import { toast } from "@/src/components/feedback/toast";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { apiFetch } from "@/src/api";
import { spacing, fonts } from "@/src/theme";
import { useThemeColors, type Palette } from "@/src/theme/ThemeContext";
import { useAuth } from "@/src/context/AuthContext";
import ScreenBackButton from "@/src/components/ScreenBackButton";

type Tab = "audit" | "system" | "trash";
const TABS: { key: Tab; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { key: "audit", label: "Audit Log", icon: "list-outline" },
  { key: "system", label: "System Log", icon: "pulse-outline" },
  { key: "trash", label: "Trash", icon: "trash-outline" },
];
const ENDPOINT: Record<Tab, string> = { audit: "/api/admin/audit", system: "/api/admin/system-logs", trash: "/api/admin/trash" };

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString() : "");

export default function GovernanceScreen() {
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { user } = useAuth();
  const [tab, setTab] = useState<Tab>("audit");
  const [q, setQ] = useState("");
  const [items, setItems] = useState<any[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (before?: number | null) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: "50" });
        if (q.trim()) params.set("q", q.trim());
        if (before) params.set("before", String(before));
        const res = await apiFetch(`${ENDPOINT[tab]}?${params}`);
        setItems((prev) => (before ? [...prev, ...res.items] : res.items));
        setNext(res.next_before ?? null);
      } catch (e: any) {
        setError(e?.message || "Could not load");
      } finally {
        setLoading(false);
      }
    },
    [tab, q],
  );

  // Reload when the screen is focused or the tab changes (not on every keystroke in the search box).
  useFocusEffect(
    useCallback(() => {
      load();
    }, [tab]), // eslint-disable-line react-hooks/exhaustive-deps
  );

  const switchTab = (t: Tab) => {
    setItems([]);
    setOpen(null);
    setTab(t);
  };

  const restore = async (id: string) => {
    setBusy(true);
    try {
      await apiFetch(`/api/admin/trash/${id}/restore`, { method: "POST" });
      setItems((prev) => prev.filter((i) => i.id !== id));
      toast.success("Restored", "The record is back where it was.");
    } catch (e: any) {
      toast.error("Couldn't restore the record", e);
    } finally {
      setBusy(false);
    }
  };

  const purge = (id: string) => {
    if (reason.trim().length < 5) {
      toast.warning("Reason required", "Say why this is being deleted permanently (at least 5 characters).");
      return;
    }
    Alert.alert("Delete permanently?", "This cannot be undone. The audit trail keeps a record of what it was.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete permanently",
        style: "destructive",
        onPress: async () => {
          setBusy(true);
          try {
            await apiFetch(`/api/admin/trash/${id}/purge`, { method: "POST", body: JSON.stringify({ reason: reason.trim() }) });
            setItems((prev) => prev.filter((i) => i.id !== id));
            setReason("");
          } catch (e: any) {
            toast.error("Couldn't delete the record permanently", e);
          } finally {
            setBusy(false);
          }
        },
      },
    ]);
  };

  if (user?.role !== "admin") {
    return (
      <SafeAreaView style={styles.safe}>
        <Text style={styles.empty}>Admins only.</Text>
      </SafeAreaView>
    );
  }

  const renderItem = ({ item }: { item: any }) => {
    const key = item.id;
    const expanded = open === key;
    let title = "", sub = "", badge = "", badgeColor = colors.textSecondary;
    if (tab === "audit") {
      title = item.summary || `${item.event}${item.entity_id ? ` · ${item.entity_id}` : ""}`;
      sub = `${when(item.at)} · ${item.actor_name || item.actor_type}${item.path ? ` · ${item.method} ${item.path}` : ""}`;
      badge = item.op === "event" ? item.event : item.op;
      badgeColor = item.op === "delete" ? colors.danger : item.op === "insert" ? colors.success : colors.primary;
    } else if (tab === "system") {
      title = item.message;
      sub = `${when(item.at)} · ${item.scope} · ${item.where || ""}`;
      badge = item.level;
      badgeColor = item.level === "WARNING" ? colors.warning : colors.danger;
    } else {
      title = item.label;
      sub = `${when(item.deleted_at)} · ${item.deleted_by?.name || "system"} · ${item.reason}`;
      badge = item.collection;
    }
    return (
      <TouchableOpacity style={styles.row} onPress={() => setOpen(expanded ? null : key)} activeOpacity={0.8}>
        <View style={styles.rowHead}>
          <Text style={[styles.badge, { color: badgeColor, borderColor: badgeColor }]}>{badge}</Text>
          <Text style={styles.title} numberOfLines={expanded ? undefined : 2}>{title}</Text>
        </View>
        <Text style={styles.sub} numberOfLines={expanded ? undefined : 1}>{sub}</Text>
        {expanded ? (
          <View style={styles.detail}>
            {tab === "trash" ? (
              <>
                <Text style={styles.mono}>{JSON.stringify(item.counts)}</Text>
                <View style={styles.actions}>
                  <TouchableOpacity style={[styles.btn, { backgroundColor: colors.primary }]} disabled={busy} onPress={() => restore(item.id)}>
                    <Text style={[styles.btnText, { color: colors.onPrimary }]}>Restore</Text>
                  </TouchableOpacity>
                </View>
                <TextInput
                  style={styles.input}
                  placeholder="Reason for permanent deletion"
                  placeholderTextColor={colors.textDisabled}
                  value={reason}
                  onChangeText={setReason}
                />
                <TouchableOpacity style={[styles.btn, { backgroundColor: colors.danger }]} disabled={busy} onPress={() => purge(item.id)}>
                  <Text style={[styles.btnText, { color: colors.onDanger }]}>Delete permanently</Text>
                </TouchableOpacity>
              </>
            ) : (
              <Text style={styles.mono} selectable>
                {JSON.stringify(
                  tab === "audit"
                    ? { request_id: item.request_id, ip: item.ip, entity: `${item.collection}/${item.entity_id}`, changes: item.changes, document: item.document, details: item.details }
                    : { request_id: item.request_id, path: item.path, stack: item.stack },
                  null,
                  2,
                )}
              </Text>
            )}
          </View>
        ) : null}
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <ScreenBackButton />
        <View style={{ flex: 1 }}>
          <Text style={styles.eyebrow}>ADMIN</Text>
          <Text style={styles.h1}>Data Governance</Text>
        </View>
      </View>
      <View style={styles.tabs}>
        {TABS.map((t) => (
          <TouchableOpacity key={t.key} style={[styles.tab, tab === t.key && styles.tabOn]} onPress={() => switchTab(t.key)}>
            <Ionicons name={t.icon} size={16} color={tab === t.key ? colors.onPrimary : colors.text} />
            <Text style={[styles.tabText, tab === t.key && { color: colors.onPrimary }]}>{t.label}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <View style={styles.searchRow}>
        <TextInput
          style={[styles.input, { flex: 1, marginTop: 0 }]}
          placeholder="Search"
          placeholderTextColor={colors.textDisabled}
          value={q}
          onChangeText={setQ}
          onSubmitEditing={() => load()}
          returnKeyType="search"
        />
        <TouchableOpacity style={styles.iconBtn} onPress={() => load()} accessibilityRole="button" accessibilityLabel="Refresh">
          <Ionicons name="refresh" size={18} color={colors.text} />
        </TouchableOpacity>
      </View>
      {error ? <Text style={[styles.empty, { color: colors.danger }]}>{error}</Text> : null}
      <FlatList
        data={items}
        keyExtractor={(i) => i.id}
        renderItem={renderItem}
        contentContainerStyle={{ padding: spacing.md, gap: spacing.sm }}
        ListEmptyComponent={loading ? null : <Text style={styles.empty}>{tab === "trash" ? "The trash is empty." : "Nothing recorded yet."}</Text>}
        ListFooterComponent={
          loading ? (
            <ActivityIndicator color={colors.primary} />
          ) : next ? (
            <TouchableOpacity style={styles.more} onPress={() => load(next)}>
              <Text style={styles.tabText}>Load more</Text>
            </TouchableOpacity>
          ) : null
        }
      />
    </SafeAreaView>
  );
}

function makeStyles(colors: Palette) {
  return StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.bg },
    header: { flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.card },
    eyebrow: { color: colors.textSecondary, fontSize: 10, fontWeight: "800", letterSpacing: 1.2 },
    h1: { color: colors.text, fontSize: 20, fontWeight: "800" },
    tabs: { flexDirection: "row", gap: spacing.sm, paddingHorizontal: spacing.md, paddingTop: spacing.sm },
    tab: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
    tabOn: { backgroundColor: colors.primary, borderColor: colors.primary },
    tabText: { color: colors.text, fontSize: 13, fontWeight: "700" },
    searchRow: { flexDirection: "row", gap: spacing.sm, paddingHorizontal: spacing.md, paddingTop: spacing.sm, alignItems: "center" },
    iconBtn: { width: 40, height: 40, alignItems: "center", justifyContent: "center", borderRadius: 8, borderWidth: 1, borderColor: colors.border },
    input: { marginTop: spacing.sm, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, color: colors.text, backgroundColor: colors.inputBg },
    row: { padding: spacing.sm, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
    rowHead: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
    badge: { fontSize: 10, fontWeight: "800", borderWidth: 1, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2, overflow: "hidden" },
    title: { flex: 1, color: colors.text, fontSize: 14, fontWeight: "600" },
    sub: { color: colors.textSecondary, fontSize: 12, marginTop: 4 },
    detail: { marginTop: spacing.sm, gap: spacing.sm },
    mono: { fontFamily: fonts.mono, fontSize: 11, color: colors.text },
    actions: { flexDirection: "row", gap: spacing.sm },
    btn: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: 8, alignItems: "center" },
    btnText: { fontWeight: "800", fontSize: 13 },
    more: { alignSelf: "center", padding: spacing.sm },
    empty: { color: colors.textSecondary, textAlign: "center", padding: spacing.lg },
  });
}
