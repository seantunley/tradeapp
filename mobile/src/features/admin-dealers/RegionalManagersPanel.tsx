import React, { useEffect, useState } from "react";
import { FlatList, Pressable, ScrollView, Text, TextInput, View, useWindowDimensions } from "react-native";
import { apiFetch } from "@/src/api";
import { ActionDialog } from "@/src/features/admin-shell/ActionDialog";
import { AdminPage, Badge, Button, Card, PageHeader, Tabs, useAdminUi } from "@/src/features/admin-shell/ui";
import { Field } from "../admin-users/Field";
import { PROVINCES } from "./AdminDealersScreen";

export type Manager = { id: string; email: string; scope_version: number; active?: boolean; invitation_pending?: boolean;
  dealer_info?: { first_name?: string; last_name?: string }; labels?: Record<string, string>;
  managed_group_ids?: string[]; managed_dealership_ids?: string[]; managed_provinces?: string[] };
type Scope = { group_ids: string[]; dealership_ids: string[]; provinces: string[] };
type Item = { id: string; name: string; via?: string[]; province?: string };
type Section = keyof Scope | "preview";
type Confirmation = { title: string; message: string; run: () => Promise<void> };
const root = "/api/admin/regional-managers";
const directory = "/api/admin/dealer-directory";
const empty: Scope = { group_ids: [], dealership_ids: [], provinces: [] };
const blank = { email: "", first_name: "", last_name: "" };
const sections = { group_ids: "Groups", provinces: "Provinces", dealership_ids: "Dealerships", preview: "Access preview" } as const;

function Choices({ section, scope, labels, pick }: {
  section: Section; scope: Scope; labels: Record<string, string>; pick: (item: Item) => void;
}) {
  const { c } = useAdminUi();
  const [term, setTerm] = useState("");
  const [cursor, setCursor] = useState<string | number | null>(null);
  const [data, setData] = useState<{ rows: Item[]; next?: string | number; total?: number } | null>(null);
  const [error, setError] = useState("");
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [width, setWidth] = useState(0);
  const local = section === "provinces";
  const preview = section === "preview";
  const proposed = preview ? JSON.stringify({ ...scope, scope_version: 0 }) : "";
  useEffect(() => {
    if (local || selectedOnly) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      const params = new URLSearchParams({ limit: "40", q: term.trim() });
      if (cursor !== null) params.set(section === "group_ids" ? "offset" : "after", String(cursor));
      if (section === "dealership_ids") params.set("status", "active");
      if (preview) params.set("details", "true");
      const path = preview ? root + "/preview" : section === "group_ids" ? directory + "/hierarchy" : directory;
      try {
        const r = await apiFetch(path + "?" + params, preview ? { signal, method: "POST", body: proposed } : { signal });
        if (signal.aborted) return;
        const rows = r.groups ?? r.dealerships ?? [];
        setData(old => ({ rows: cursor == null ? rows : [...(old?.rows ?? []), ...rows],
          next: r.next_offset ?? r.next_after, total: r.dealership_count }));
      } catch (e: any) { if (!signal.aborted) setError(e.message || "Could not load choices"); }
    }, term ? 300 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [section, term, cursor, local, selectedOnly, proposed, preview]);
  const selected = preview ? [] : scope[section];
  const rows: Item[] = local ? PROVINCES.map(name => ({ name, id: name })) : selectedOnly
    ? selected.map(id => ({ id, name: labels[id] || "Unavailable assignment" })) : data?.rows ?? [];
  const count = preview ? 1 : Math.max(1, Math.min(3, Math.floor(width / 235)));
  const chosen = new Set(selected);
  return <View style={{ flex: 1, gap: 12 }} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
    {preview && data && <Text style={{ color: c.text, fontWeight: "600" }}>{data.total} active dealerships · Each appears once, with all matching assignments.</Text>}
    {!preview && !local && <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <TextInput accessibilityLabel="Search choices" placeholder="Search by name" value={term} maxLength={120}
        placeholderTextColor={c.textDisabled} editable={!selectedOnly}
        onChangeText={v => { setError(""); setData(null); setCursor(null); setTerm(v); }}
        style={{ flex: 1, borderWidth: 1, borderColor: c.border, borderRadius: 8, padding: 10, color: c.text }} />
      <Button label={selectedOnly ? "Show all" : "Selected (" + selected.length + ")"} onPress={() => {
        setError(""); setData(null); setSelectedOnly(!selectedOnly); setCursor(null);
      }} />
    </View>}
    {!!error && <Text accessibilityRole="alert" style={{ color: c.danger }}>{error}</Text>}
    <FlatList key={count} numColumns={count} data={rows} keyExtractor={item => item.id} keyboardShouldPersistTaps="handled"
      ListEmptyComponent={<Text style={{ color: c.textSecondary }}>{error ? "" : !data && !selectedOnly ? "Loading…" :
        preview ? "No active dealerships match these assignments." : "No matching entries"}</Text>}
      renderItem={({ item }) => preview ? <View style={{ borderBottomWidth: 1, borderColor: c.border, gap: 4, paddingVertical: 12 }}>
        <Text style={{ color: c.text, fontWeight: "600" }}>{item.name}</Text>
        <Text style={{ color: c.textSecondary }}>Via {item.via?.join(" · ")}</Text>
      </View> : <View style={{ width: (100 / count + "%") as `${number}%`, padding: 4 }}>
        <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: chosen.has(item.id) }} accessibilityLabel={item.name}
          onPress={() => pick(item)} style={{ flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1,
            minHeight: 54, padding: 12, flex: 1, borderRadius: 8, borderColor: chosen.has(item.id) ? c.ok : c.border,
            backgroundColor: chosen.has(item.id) ? c.okBg : c.surface }}>
          <View style={{ width: 18, height: 18, borderRadius: 4, borderWidth: 1, borderColor: chosen.has(item.id) ? c.ok : c.textDisabled, alignItems: "center", justifyContent: "center" }}>
            <Text style={{ color: c.ok, fontWeight: "700" }}>{chosen.has(item.id) ? "✓" : ""}</Text></View>
          <View style={{ flex: 1 }}><Text style={{ color: c.text }}>{item.name}</Text>
            {!!item.province && <Text style={{ color: c.textSecondary, fontSize: 12 }}>{item.province}</Text>}</View>
        </Pressable>
      </View>}
      ListFooterComponent={!selectedOnly && data?.next != null && data.next !== cursor
        ? <Button label="Load more" onPress={() => setCursor(data.next ?? null)} /> : null} />
  </View>;
}

export function RegionalManagersPanel({ initial, onClose }: { initial: Manager | "new"; onClose: () => void }) {
  const { c } = useAdminUi();
  const [user, setUser] = useState<Manager | null>(initial === "new" ? null : initial);
  const [form, setForm] = useState(blank);
  const [scope, setScope] = useState<Scope>({ group_ids: user?.managed_group_ids ?? [], dealership_ids: user?.managed_dealership_ids ?? [], provinces: user?.managed_provinces ?? [] });
  const [labels, setLabels] = useState(user?.labels ?? {});
  const [section, setSection] = useState<Section>("group_ids");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const window = useWindowDimensions();
  const wide = window.width >= 1050 && window.height >= 745;
  const status = user?.active === false ? "Suspended" : user?.invitation_pending ? "Invited" : "Active";
  const name = [user?.dealer_info?.first_name, user?.dealer_info?.last_name].filter(Boolean).join(" ");
  function invite() {
    setConfirm({ title: "Confirm invitation", message: "Send a one-time invitation to " + form.email + "? This account starts without dealership access.",
      run: async () => {
        const r = await apiFetch(root, { method: "POST", body: JSON.stringify(form) });
        setUser({ ...r, invitation_pending: true, active: true, dealer_info: form });
        setMessage(r.invitation_sent ? "Invitation sent. The link expires in 30 minutes. Choose which dealerships this manager can see."
          : "Email delivery failed. Ask the manager to request a password reset from the sign-in screen.");
      } });
  }
  function toggle(account: Manager) {
    const active = account.active === false;
    setConfirm({ title: active ? "Restore account" : "Suspend account",
      message: active ? "Restore sign-in and existing assignments for " + account.email + "?" :
        "End all sessions and block sign-in for " + account.email + "? Any pending invitation will be cancelled.",
      run: async () => {
        const r = await apiFetch(root + "/" + encodeURIComponent(account.id) + "/status",
          { method: "PUT", body: JSON.stringify({ active, scope_version: account.scope_version ?? 0 }) });
        setUser({ ...account, ...r });
        setMessage(active ? (account.invitation_pending ? "Restored. Ask the manager to request a password reset." : "Account restored.") : "Account suspended.");
      } });
  }
  async function review(next: Scope) {
    if (!user || busy) return;
    setBusy(true); setError(""); setMessage("");
    const body = JSON.stringify({ ...next, scope_version: user.scope_version ?? 0 });
    try {
      const preview = await apiFetch(root + "/preview", { method: "POST", body });
      setConfirm({ title: "Confirm access", message: user.email + " will be able to view " + preview.dealership_count
          + " active dealerships. Saving replaces their current assignments and signs them out.",
        run: async () => {
          const r = await apiFetch("/api/admin/users/" + encodeURIComponent(user.id) + "/regional-scope", { method: "PUT", body });
          setScope(next); setUser({ ...user, scope_version: r.scope_version }); setMessage("Access saved. Previous sessions have ended.");
        } });
    } catch (e: any) { setError(e.message || "Could not preview access"); }
    finally { setBusy(false); }
  }
  const lock = busy || user?.active === false;
  return <AdminPage scroll={!user || window.height < 620} testID="regional-editor">
    <PageHeader title={user ? name || user.email : "Invite regional manager"}
      description={user ? (name ? user.email + " · " : "") + "Regional manager · Read-only" : "The manager sets their password by email and verifies their identity at first sign-in."}
      actions={<Button label="Back to users" disabled={busy} onPress={onClose} />} />
    {!!message && <Text accessibilityLiveRegion="polite" style={{ color: c.text, marginBottom: 10 }}>{message}</Text>}
    {!!error && <Text accessibilityRole="alert" style={{ color: c.danger }}>{error}</Text>}
    {!user ? <Card title="Account details"><View style={{ gap: 16 }}>
      <View style={{ flexDirection: wide ? "row" : "column", gap: 14 }}>
        {(["first_name", "last_name", "email"] as const).map((k, i) => <View key={k} style={{ flex: wide ? 1 : undefined }}>
          <Field testID={"invite-" + k} label={["First name", "Last name", "Work email"][i]} value={form[k]}
            autoCapitalize={i === 2 ? "none" : "words"} keyboardType={i === 2 ? "email-address" : "default"}
            onChangeText={v => setForm(f => ({ ...f, [k]: v }))} /></View>)}
      </View>
      <View style={{ alignItems: "flex-start" }}><Button label="Send invitation" variant="primary" onPress={invite}
        disabled={!form.email.trim() || !form.first_name.trim() || !form.last_name.trim()} /></View>
    </View></Card> : <View style={{ flex: window.height < 620 ? undefined : 1, height: window.height < 620 ? 570 : undefined, gap: 14, flexDirection: wide ? "row" : "column" }}>
      <View style={{ flex: 1 }}>
        <ScrollView horizontal style={{ flexGrow: 0 }} showsHorizontalScrollIndicator={false}>
          <Tabs label="Assignments" options={(Object.keys(sections) as Section[]).map(k => ({ value: k, label: sections[k] + (k === "preview" ? "" : " · " + scope[k].length) }))}
            value={section} onChange={setSection} />
        </ScrollView>
        <Choices key={section} section={section} scope={scope} labels={labels} pick={item => {
          if (lock || section === "preview") return;
          setMessage(""); setLabels(l => ({ ...l, [item.id]: item.name }));
          setScope(s => ({ ...s, [section]: s[section].includes(item.id) ? s[section].filter(id => id !== item.id) : [...s[section], item.id] }));
        }} />
      </View>
      <View style={{ width: wide ? 310 : undefined, gap: 12, paddingBottom: 14 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, justifyContent: "space-between" }}>
          <Badge label={status} tone={status === "Active" ? "ok" : "neutral"} />
          <Button label={user.active === false ? "Restore account" : "Suspend account"} size="small" disabled={busy} onPress={() => toggle(user)} />
        </View>
        {wide && <Card title="Dealership access" description="A match in any category gives access. Group and province assignments follow changes in membership.">
          <View style={{ gap: 12 }}>{(["group_ids", "provinces", "dealership_ids"] as const).map(k =>
            <View key={k} style={{ gap: 4 }}>
              <Text style={{ fontWeight: "600", color: c.text }}>{sections[k]} · {scope[k].length}</Text>
              <Text style={{ color: c.textSecondary }} numberOfLines={2}>{scope[k].slice(0, 4).map(id => k === "provinces" ? id : labels[id] || "Unavailable").join(", ") || "None"}</Text>
            </View>)}</View></Card>}
        <Button label="Preview access" onPress={() => setSection("preview")} />
        <Button label="Review and save" variant="primary" disabled={lock} loading={busy} onPress={() => void review(scope)} />
        <Button label="Clear all assignments" variant="ghost" disabled={lock} onPress={() => void review(empty)} />
      </View>
    </View>}
    {confirm && <ActionDialog visible title={confirm.title} testPrefix="regional-confirm"
      message={confirm.message} run={confirm.run} onClose={() => setConfirm(null)} />}
  </AdminPage>;
}
