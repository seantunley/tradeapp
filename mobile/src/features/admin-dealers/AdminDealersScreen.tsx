import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, ScrollView, Text, TextInput, View } from "react-native";
import Plus from "lucide-react-native/icons/plus";
import { useAuth } from "@/src/context/AuthContext";
import { apiFetch } from "@/src/api";
import { useDealers } from "@/src/features/dealers/useDealers";
import { DealersBody } from "@/src/features/dealers/sections/DealersBody";
import { DealerGroupsModal } from "@/src/features/dealers/sections/DealerGroupsModal";
import { AdminPage, Badge, Button, PageHeader, useAdminUi } from "@/src/features/admin-shell/ui";
import { useFocusEffect } from "expo-router";
import { RegionalManagersPanel } from "./RegionalManagersPanel";
import { useThemeColors } from "@/src/theme/ThemeContext";
import SecuritySection from "@/src/features/profile/SecuritySection";
import { PasswordChange } from "@/src/redesign/profile/PasswordChange";
import { RegionalTeam } from "./RegionalTeam";
import { RegionalAnalytics } from "./RegionalAnalytics";
import { emptyDealershipForm } from "@/src/features/dealers/hooks/useDealersData";

export const PROVINCES = ["Eastern Cape", "Free State", "Gauteng", "KwaZulu-Natal", "Limpopo", "Mpumalanga", "Northern Cape", "North West", "Western Cape"];
export type Group = { id: string; name: string; dealership_ids: string[] };
export type Dealership = { id: string; name: string; province?: string; active?: boolean; archived_at?: string;
  users: number; active_users: number; archived_users: number; groups: { id: string; name: string }[] };
type Application = { id: string; dealership: string; first_name: string; surname: string; email: string; mobile: string; province: string; status: string; created_at: string };
type Tab = "archivedUsers" | "applications" | "active" | "archived" | "hierarchy";
type Row = Dealership | Application | Group;
const labels: Record<Tab, string> = { applications: "Applications", active: "Active", archived: "Archived dealerships", archivedUsers: "Archived users", hierarchy: "Groups & hierarchy" };

function LegacyManagement({ dealershipId, archived, close }: { dealershipId?: string; archived: boolean; close: () => void }) {
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [all, setAll] = useState(false);
  const enabled = !!dealershipId || all || groupsOpen;
  const view = useDealers(dealershipId, archived, enabled);
  const create = () => {
    view.setNewDealershipError(null);
    view.setNewDealershipForm(emptyDealershipForm());
    view.setCreatingDealership(true);
  };
  return <AdminPage><PageHeader title={dealershipId ? "Dealership management" : "Dealer management tools"} description="Manage existing accounts and dealership details."
    actions={<><Button label="Back to directory" onPress={close} /><Button label={view.showArchived ? "Hide archived" : "Show archived"} testID="dealers-toggle-archived" onPress={() => { view.setLoading(true); view.setShowArchived(v => !v); }} />
      {!dealershipId && <><Button label="Dealer groups" testID="dealers-groups-btn" onPress={() => setGroupsOpen(true)} /><Button label="New dealer" testID="dealers-new-dealership-btn" icon={Plus} variant="primary" onPress={create} /></>}</>} />
    {!enabled && <Button label="Load all dealer accounts" onPress={() => setAll(true)} />}
    {(enabled || view.creatingDealership) && <View style={{ flex: 1 }}><DealersBody view={view} /></View>}
    {!dealershipId && groupsOpen && <DealerGroupsModal visible={groupsOpen} onClose={() => setGroupsOpen(false)} dealerships={view.allDealerships} dealers={view.dealers.filter(d => !d.archived_at)} />}
  </AdminPage>;
}

/** Page-level directory reads are bounded; legacy write modals only mount for administrators. */
export default function AdminDealersScreen({ onExit }: { onExit?: () => void } = {}) {
  const { user, logout } = useAuth();
  const { c } = useAdminUi();
  const admin = user?.role === "admin";
  const regional = user?.role === "regional_manager";
  const [tab, setTab] = useState<Tab>("active");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [province, setProvince] = useState("");
  const [group, setGroup] = useState("");
  const [status, setStatus] = useState<"all" | "active" | "suspended">("all");
  const [rows, setRows] = useState<Row[]>([]);
  const pending = useRef<AbortController | null>(null);
  const [next, setNext] = useState<string | number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [analytics, setAnalytics] = useState(false);
  const [team, setTeam] = useState<Dealership | null>(null);
  const colors = useThemeColors();
  const [security, setSecurity] = useState(false);
  const [password, setPassword] = useState(false);
  const [assignments, setAssignments] = useState(false);
  const [manage, setManage] = useState<{ id?: string; archived: boolean } | null>(null);
  const [reload, setReload] = useState(0);
  const request = useRef(0);
  const inFlight = useRef(false);
  useEffect(() => { const timer = setTimeout(() => setSearch(query.trim()), 300); return () => clearTimeout(timer); }, [query]);
  const load = useCallback(async (cursor: string | number | null = null) => {
    if (!admin && !regional) return;
    if (cursor !== null && inFlight.current) return;
    const generation = ++request.current;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    inFlight.current = true; setLoading(true); setError("");
    if (cursor === null) { setRows([]); setNext(null); }
    try {
      const params = new URLSearchParams({ limit: "50" });
      if (search) params.set("q", search);
      let path = "/api/admin/dealer-directory";
      if (tab === "hierarchy") { path += "/hierarchy"; if (cursor !== null) params.set("offset", String(cursor)); }
      else {
        if (province) params.set("province", province);
        if (cursor !== null) params.set("after", String(cursor));
        if (tab === "applications") path += "/applications";
        else {
          params.set("status", tab === "archivedUsers" ? "with_archived_users" : tab === "archived" ? "archived" : status === "all" ? "current" : status);
          if (group) params.set("group_id", group);
        }
      }
      const res = await apiFetch(path + "?" + params.toString(), { signal: controller.signal });
      if (generation !== request.current) return;
      const page: Row[] = res.dealerships ?? res.applications ?? res.groups ?? [];
      setRows(old => {
        if (cursor === null) return page;
        const seen = new Set(old.map(r => r.id));
        return [...old, ...page.filter(x => !seen.has(x.id))];
      });
      setNext(res.next_after ?? res.next_offset ?? null);
    } catch (e: any) { if (generation === request.current) setError(e?.message || "Could not load dealer directory"); }
    finally { if (generation === request.current) { inFlight.current = false; setLoading(false); } }
  }, [admin, regional, tab, search, province, group, status]);
  useFocusEffect(useCallback(() => {
    if (manage || team || assignments || security || analytics) return;
    void load();
    return () => { request.current++; pending.current?.abort(); inFlight.current = false; };
  }, [load, reload, manage, team, assignments, security, analytics, user?.id]));
  const closeManagement = () => { setManage(null); setReload(n => n + 1); };
  if (!admin && !regional) return <AdminPage><PageHeader title="Dealer management" description="Access restricted." /></AdminPage>;
  if (analytics && (admin || regional)) return <RegionalAnalytics onClose={() => setAnalytics(false)} />;
  if (regional && security) return <AdminPage>
    <PageHeader title="Account security" actions={<Button label="Back to directory" onPress={() => setSecurity(false)} />} />
    <ScrollView contentContainerStyle={{ gap: 16, paddingBottom: 32 }}>
      <Button label="Change password" onPress={() => setPassword(true)} />
      <SecuritySection colors={colors} />
      <Button label="Sign out of all sessions" variant="danger" onPress={async () => {
        try { await apiFetch("/api/auth/regional-sign-out", { method: "POST" }); await logout(); }
        catch { setError("Could not end all sessions. Please try again."); setSecurity(false); }
      }} />
    </ScrollView>
    <PasswordChange visible={password} onClose={() => setPassword(false)} />
  </AdminPage>;
  if (admin && assignments) return <RegionalManagersPanel onClose={() => { setAssignments(false); setReload(n => n + 1); }} />;
  if (regional && team) return <RegionalTeam dealership={team} onClose={() => setTeam(null)} />;
  if (admin && manage) return <LegacyManagement key={manage.id || "all"} dealershipId={manage.id} archived={manage.archived} close={closeManagement} />;
  const chips = (items: { id: string; name: string }[], value: string, change: (v: string) => void) =>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingVertical: 3 }}>{items.map(item =>
      <Button key={item.id} label={item.name} size="small" variant={value === item.id ? "primary" : "secondary"} onPress={() => change(item.id)} />)}</ScrollView>;
  const row = ({ item }: { item: Row }) => <View style={{ borderBottomWidth: 1, borderColor: c.border, paddingVertical: 14, gap: 8 }}>
    {"dealership" in item ? <>
      <Text style={{ fontWeight: "600", color: c.text, fontSize: 16 }}>{item.dealership}</Text>
      <Text style={{ color: c.textSecondary }}>{item.first_name} {item.surname} · {item.province}</Text>
      <Text selectable style={{ color: c.textSecondary }}>{item.email} · {item.mobile}</Text>
      <Badge label={item.status === "new" ? "New application" : item.status} tone="warn" />
    </> : "dealership_ids" in item ? <>
      <Text style={{ fontWeight: "600", color: c.text, fontSize: 16 }}>{item.name}</Text>
      <Text style={{ color: c.textSecondary }}>{item.dealership_ids.length} dealerships {regional ? "in your scope" : ""}</Text>
      <Button size="small" label="View dealerships" onPress={() => { setGroup(item.id); setQuery(""); setSearch(""); setTab("active"); }} />
    </> : <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Text style={{ flex: 1, color: c.text, fontSize: 16, fontWeight: "600" }}>{item.name}</Text>
        <Badge label={item.archived_at ? "Archived" : item.active === false ? "Suspended" : "Active"} tone={item.archived_at ? "neutral" : item.active === false ? "warn" : "ok"} />
      </View>
      <Text style={{ color: c.textSecondary }}>{item.province || "Region not set"} · {item.active_users} active / {item.users} users · {item.archived_users} archived</Text>
      <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>{item.groups.length ? item.groups.map(g => <Badge key={g.id} label={g.name} />) : <Badge label="Independent" />}</View>
      {admin ? <Button label="Manage dealership" size="small" onPress={() => setManage({ id: item.id, archived: tab === "archived" || tab === "archivedUsers" })} /> : <Button label="View team" size="small" onPress={() => setTeam(item)} />}
    </>}
  </View>;
  const visibleTabs: Tab[] = admin ? ["applications", "active", "archivedUsers", "archived", "hierarchy"] : ["active", "hierarchy"];
  return <AdminPage testID="admin-dealers"><PageHeader title={regional ? "Regional dealer directory" : "Dealer management"} description={regional ? "Read-only · All assigned dealerships" : "Applications, dealership accounts and network hierarchy."} actions={<>
    {onExit && <Button label="Back" onPress={onExit} />}
    <Button label="Performance" onPress={() => setAnalytics(true)} />
    {regional && <Button label="Security" onPress={() => setSecurity(true)} />}
    {regional && <Button label="Sign out" onPress={() => { void logout(); }} />}
    {admin && <Button label="Management tools" variant="primary" onPress={() => setManage({ archived: tab === "archived" || tab === "archivedUsers" })} />}
  </>} />
    {regional && <Badge label="Regional Manager · Read-only" tone="info" />}
    <View style={{ marginBottom: 12 }}>{chips(visibleTabs.map(t => ({ id: t, name: labels[t] })), tab, v => { setTab(v as Tab); setQuery(""); setSearch(""); setGroup(""); setProvince(""); setStatus("all"); })}</View>
    <View style={{ gap: 6, marginBottom: 12 }}>
      <TextInput accessibilityLabel="Search dealer directory" placeholder={tab === "hierarchy" ? "Search groups" : tab === "applications" ? "Search applications" : "Search dealership name"} placeholderTextColor={c.textDisabled}
        value={query} onChangeText={setQuery} maxLength={120} style={{ borderWidth: 1, borderColor: c.border, color: c.text, padding: 12, borderRadius: 8 }} />
      {tab !== "hierarchy" && chips([{ id: "", name: "All regions" }, ...PROVINCES.map(p => ({ id: p, name: p }))], province, setProvince)}
      {group && <Button label="Clear group filter" size="small" onPress={() => setGroup("")} />}
      {tab === "active" && admin && chips([{ id: "all", name: "All current" }, { id: "active", name: "Active" }, { id: "suspended", name: "Suspended" }], status, v => setStatus(v as typeof status))}
    </View>
    {admin && tab === "hierarchy" && <View style={{ marginBottom: 12 }}><Button label="Regional Manager assignments" onPress={() => setAssignments(true)} /></View>}
    {tab === "applications" && <Text style={{ color: c.textSecondary, marginBottom: 8 }}>Pending applications only. Verification and activation remain separate from this directory.</Text>}
    {error ? <View style={{ gap: 8 }}><Text accessibilityRole="alert" style={{ color: c.danger }}>{error}</Text><Button label="Retry" onPress={() => { void load(); }} /></View> : null}
    <FlatList data={rows} keyExtractor={r => r.id} renderItem={row} refreshing={loading && rows.length > 0} onRefresh={() => { void load(); }}
      ListEmptyComponent={loading ? <ActivityIndicator color={c.primary} /> : <Text style={{ color: c.textSecondary, padding: 20 }}>{error ? "Directory unavailable" : "No matching records"}</Text>}
      ListFooterComponent={next !== null ? <Button label="Load more" loading={loading} onPress={() => { void load(next); }} /> : null} />
  </AdminPage>;
}
