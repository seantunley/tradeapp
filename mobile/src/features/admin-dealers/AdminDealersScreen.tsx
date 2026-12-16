import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, ScrollView, useWindowDimensions, Text, TextInput, View } from "react-native";
import { sastLocaleString } from "@/src/utils/sast";
import Plus from "lucide-react-native/icons/plus";
import { useAuth } from "@/src/context/AuthContext";
import { apiFetch } from "@/src/api";
import { useDealers } from "@/src/features/dealers/useDealers";
import { DealersBody } from "@/src/features/dealers/sections/DealersBody";
import { CreateDealershipModal } from "@/src/features/dealers/sections/CreateDealershipModal";
import { DealerGroupsModal } from "@/src/features/dealers/sections/DealerGroupsModal";
import { InviteUserModal } from "@/src/features/dealers/sections/InviteUserModal";
import { AdminPage, Badge, Button, Tabs, PageHeader, useAdminUi } from "@/src/features/admin-shell/ui";
import { useFocusEffect } from "expo-router";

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
type Application = { role?: string; referral_code?: string; id: string; dealership: string; first_name: string; surname: string; email: string; mobile: string; province: string; status: string; created_at: string };
type Tab = "archivedUsers" | "applications" | "active" | "archived" | "hierarchy";
type Row = Dealership | Application | Group;
const labels: Record<Tab, string> = { applications: "Applications", active: "Active", archived: "Archived dealerships", archivedUsers: "Archived users", hierarchy: "Dealer groups" };

export function LegacyManagement({ startInvite, dealershipId, name, archived, close, backLabel }: { startInvite?: boolean; backLabel?: string; dealershipId?: string; name?: string; archived: boolean; close: () => void }) {
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [all, setAll] = useState(false);
  const enabled = !!dealershipId || all || groupsOpen;
  const view = useDealers(dealershipId, archived, enabled);
  const { setInvitingDealership } = view;
  useEffect(() => {
    if (startInvite && dealershipId && name) setInvitingDealership({ id: dealershipId, name });
  }, [startInvite, dealershipId, name, setInvitingDealership]);
  return <AdminPage><PageHeader title={dealershipId ? (name || "Dealership management") : "Dealer management tools"} description="Manage existing accounts and dealership details."
    actions={<><Button label={backLabel ?? "Back to directory"} onPress={close} /><Button label={view.showArchived ? "Hide archived" : "Show archived"} testID="dealers-toggle-archived" onPress={() => { view.setLoading(true); view.setShowArchived(v => !v); }} />
      {!dealershipId && <Button label="Dealer groups" testID="dealers-groups-btn" onPress={() => setGroupsOpen(true)} />}</>} />
    {!enabled && <Button label="Load all dealer accounts" onPress={() => setAll(true)} />}
    {enabled && <View style={{ flex: 1 }}><DealersBody view={view} /></View>}
    {!dealershipId && groupsOpen && <DealerGroupsModal visible={groupsOpen} onClose={() => setGroupsOpen(false)} dealerships={view.allDealerships} dealers={view.dealers.filter(d => !d.archived_at)} />}
  </AdminPage>;
}

/** Page-level directory reads are bounded; legacy write modals only mount for administrators. */
export default function AdminDealersScreen({ onExit }: { onExit?: () => void } = {}) {
  const { user, logout } = useAuth();
  const { c } = useAdminUi();
  const wide = useWindowDimensions().width >= 960;
  const admin = user?.role === "admin";
  const dedicated = user?.role === "regional_manager";
  const regional = dedicated;
  const [tab, setTab] = useState<Tab>("active");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [province, setProvince] = useState("");
  const [groupName, setGroupName] = useState("");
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
  const [manage, setManage] = useState<{ id?: string; name?: string; archived: boolean } | null>(null);
  const [reload, setReload] = useState(0);
  const request = useRef(0);
  const [only, setOnly] = useState(""); // the dealership just added, on its own: it may be pages away in the list
  const filterKey = JSON.stringify([user?.id, tab, search, province, group, status, only]);
  const [pages, setPages] = useState<{ key: string; cursors: (string | number)[] }>({ key: "", cursors: [] });
  // New dealer opens its forms over this directory (#1049). Not enabled: the older page's full account list is never read.
  const dealer = useDealers(undefined, false, false);
  const adding = dealer.creatingDealership || dealer.newDealershipSubmitting;
  const firstUserFor = dealer.invitingDealership?.id; // read again when the first user's form opens and when it closes
  const addDealer = () => {
    dealer.setNewDealershipError(null);
    dealer.setNewDealershipForm(emptyDealershipForm());
    dealer.setCreatingDealership(true);
  };
  const openTab = (to: Tab) => { setRows([]); setPages({ key: "", cursors: [] }); setTab(to); setQuery(""); setSearch(""); setGroup(""); setProvince(""); setStatus("all"); setOnly(""); };
  const createDealership = async () => {
    const created = await dealer.submitCreateDealership();
    if (created) { openTab("active"); setOnly(created.id); } // shown behind the first-user form
    return created;
  };
  const cursors = pages.key === filterKey ? pages.cursors : [];
  const cursor = cursors[cursors.length - 1] ?? null;
  const go = (history: (string | number)[]) => {
    setRows([]); setNext(null);
    setPages({ key: filterKey, cursors: history });
  };
  useEffect(() => { const timer = setTimeout(() => setSearch(query.trim()), 300); return () => clearTimeout(timer); }, [query]);
  const load = useCallback(async () => {
    if (!admin && !regional) return;
    const generation = ++request.current;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true); setError("");
    setNext(null);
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
          if (only) params.set("dealership_id", only);
        }
      }
      const res = await apiFetch(path + "?" + params.toString(), { signal: controller.signal });
      if (generation !== request.current) return;
      const page: Row[] = res.dealerships ?? res.applications ?? res.groups ?? [];
      setPages(p => p.key === filterKey ? p : { key: filterKey, cursors: [] });
      setRows(page);
      setNext(res.next_after ?? res.next_offset ?? null);
    } catch (e: any) { if (generation === request.current) setError(e?.message || "Could not load dealer directory"); }
    finally { if (generation === request.current) { setLoading(false); } }
  }, [admin, regional, tab, search, province, group, status, only, cursor, filterKey]);
  useFocusEffect(useCallback(() => {
    if (manage || team || security || analytics || adding) return;
    void load();
    return () => { request.current++; pending.current?.abort(); };
  }, [load, reload, manage, team, security, analytics, adding, firstUserFor, user?.id]));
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
  if (regional && team) return <RegionalTeam dealership={team} onClose={() => setTeam(null)} />;
  if (admin && manage) return <LegacyManagement key={manage.id || "all"} name={manage.name} dealershipId={manage.id} archived={manage.archived} close={closeManagement} />;
  const chips = (items: { id: string; name: string }[], value: string, change: (v: string) => void) =>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }}><Tabs label={items[0]?.name || "Filter"} value={value} onChange={change} options={items.map(item => ({ value: item.id, label: item.name }))} /></ScrollView>;
  const row = ({ item }: { item: Row }) => <View style={{ borderBottomWidth: 1, borderColor: c.border, paddingVertical: 14, gap: 8, alignItems: "flex-start" }}>
    {"dealership" in item ? <>
      <Text style={{ fontWeight: "600", color: c.text, fontSize: 16 }}>{item.dealership}</Text>
      <Text style={{ color: c.textSecondary }}>{item.first_name} {item.surname} · {item.province}</Text>
      <Text selectable style={{ color: c.textSecondary }}>{item.email} · {item.mobile}</Text>
      <Text style={{ color: c.textSecondary }}>{[item.created_at && sastLocaleString(item.created_at, "en-ZA"), item.role, item.referral_code && "Referral " + item.referral_code].filter(Boolean).join(" · ")}</Text>
      <Badge label={item.status === "new" ? "New application" : item.status} tone="warn" />
    </> : "dealership_ids" in item ? <>
      <Text style={{ fontWeight: "600", color: c.text, fontSize: 16 }}>{item.name}</Text>
      <Text style={{ color: c.textSecondary }}>{item.dealership_ids.length} dealerships {regional ? "in your area" : ""}</Text>
      <Button size="small" label="View dealerships" onPress={() => { setRows([]); setGroupName(item.name); setGroup(item.id); setQuery(""); setSearch(""); setTab("active"); }} />
    </> : <View style={{ width: "100%", flexDirection: wide ? "row" : "column", alignItems: wide ? "center" : "flex-start", gap: 12 }}>
      <View style={{ flex: wide ? 2 : undefined, gap: 5 }}>
        <Text style={{ color: c.text, fontSize: 16, fontWeight: "600" }}>{item.name}</Text>
        <Text style={{ color: c.textSecondary }}>{item.province || "Province not set"}</Text>
      </View>
      <View style={{ flex: wide ? 1.5 : undefined, gap: 6, flexDirection: "row", flexWrap: "wrap" }}>
        {item.groups.length ? item.groups.map(g => <Badge key={g.id} label={g.name} />) : <Badge label="Independent" />}
      </View>
      <View style={{ flex: wide ? 1.3 : undefined, gap: 4 }}>
        <Text style={{ color: c.text }}>{item.active_users} active {item.active_users === 1 ? "account" : "accounts"}</Text>
        <Text style={{ color: c.textSecondary }}>{item.users} registered · {item.archived_users} archived</Text>
      </View>
      <View style={{ width: 110 }}><Badge label={item.archived_at ? "Archived" : item.active === false ? "Suspended" : "Active"} tone={item.archived_at ? "neutral" : item.active === false ? "warn" : "ok"} /></View>
      {admin ? <Button label="Manage dealership" size="small" onPress={() => setManage({ id: item.id, name: item.name, archived: tab === "archived" || tab === "archivedUsers" })} /> : <Button label="View team" size="small" onPress={() => setTeam(item)} />}
    </View>}
  </View>;
  const visibleTabs: Tab[] = admin ? ["active", "applications", "archivedUsers", "hierarchy", "archived"] : ["active", "hierarchy"];
  return <AdminPage testID="admin-dealers"><PageHeader title={regional ? "My dealerships" : "Dealer management"} description={regional ? "View teams and performance across your assigned dealerships." : "Manage dealerships and applications. For people and access, open Users & permissions."} actions={<>
    {onExit && <Button label="Back" onPress={onExit} />}
    <Button label="Performance" onPress={() => setAnalytics(true)} />
    {dedicated && <Button label="Security" onPress={() => setSecurity(true)} />}
    {dedicated && <Button label="Sign out" onPress={() => { void logout(); }} />}
    {admin && <Button label="Management tools" onPress={() => setManage({ archived: tab === "archived" || tab === "archivedUsers" })} />}
    {admin && <Button label="New dealer" testID="dealers-new-dealership-btn" icon={Plus} variant="primary" onPress={addDealer} />}
  </>} />
    {admin && <><CreateDealershipModal view={{ ...dealer, submitCreateDealership: createDealership }} /><InviteUserModal view={dealer} /></>}
    {regional && <Badge label="Regional reporting · Read-only" tone="info" />}
    <View style={{ marginBottom: 12 }}>{chips(visibleTabs.map(t => ({ id: t, name: labels[t] })), tab, v => { if (v !== tab) openTab(v as Tab); })}</View>
    {only ? <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10, marginBottom: 12 }}>
      <Text style={{ color: c.textSecondary }}>Showing the dealership you just added.</Text>
      <Button label="Show all dealerships" size="small" testID="dealers-show-all" onPress={() => openTab("active")} />
    </View> : <View style={{ gap: 6, marginBottom: 12 }}>
      <TextInput accessibilityLabel="Search dealer directory" placeholder={tab === "hierarchy" ? "Search groups" : tab === "applications" ? "Search applications" : "Search dealership name"} placeholderTextColor={c.textDisabled}
        value={query} onChangeText={setQuery} maxLength={120} style={{ borderWidth: 1, borderColor: c.border, color: c.text, padding: 12, borderRadius: 8 }} />
      {tab !== "hierarchy" && chips([{ id: "", name: "All regions" }, ...PROVINCES.map(p => ({ id: p, name: p }))], province, setProvince)}
      {group && <Button label={"Clear group · " + groupName} size="small" onPress={() => setGroup("")} />}
      {tab === "active" && admin && chips([{ id: "all", name: "All current" }, { id: "active", name: "Active" }, { id: "suspended", name: "Suspended" }], status, v => setStatus(v as typeof status))}
    </View>}
    {tab === "applications" && <Text style={{ color: c.textSecondary, marginBottom: 8 }}>Pending applications only. Verification and activation remain separate from this directory.</Text>}
    {error ? <View style={{ gap: 8 }}><Text accessibilityRole="alert" style={{ color: c.danger }}>{error}</Text><Button label="Retry" onPress={() => { void load(); }} /></View> : null}
    {wide && tab !== "applications" && tab !== "hierarchy" && <View style={{ flexDirection: "row", backgroundColor: c.surface, paddingVertical: 12, gap: 12 }}>
      {["Dealership", "Dealer group", "Team", "Status", ""].map((label, i) =>
        <Text key={label} style={{ color: c.textSecondary, fontWeight: "600", flex: [2, 1.5, 1.3][i], width: i === 3 ? 110 : i === 4 ? (admin ? 140 : 86) : undefined }}>{label}</Text>)}
    </View>}
    <FlatList data={rows} keyExtractor={r => r.id} renderItem={row} refreshing={loading && rows.length > 0} onRefresh={() => { void load(); }}
      ListEmptyComponent={loading ? <ActivityIndicator color={c.primary} /> : <Text style={{ color: c.textSecondary, padding: 20 }}>{error ? "Directory unavailable" : "No matching records"}</Text>}
      />
    {(next !== null || cursors.length > 0) && <View style={{ flexDirection: "row", paddingVertical: 10, gap: 10, alignItems: "center" }}>
      <Button label="Previous" disabled={loading || !cursors.length} onPress={() => go(cursors.slice(0, -1))} />
      <Text style={{ color: c.textSecondary }}>Page {cursors.length + 1}</Text>
      <Button label="Next" disabled={loading || next === null} onPress={() => { if (next !== null) go([...cursors, next]); }} />
    </View>}
  </AdminPage>;
}
