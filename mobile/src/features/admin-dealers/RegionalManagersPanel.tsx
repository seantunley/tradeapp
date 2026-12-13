import React, { useEffect, useState } from "react";
import { FlatList, ScrollView, Text, TextInput, View } from "react-native";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { ActionDialog } from "@/src/features/admin-shell/ActionDialog";
import { AdminPage, Button, Card, PageHeader, useAdminUi } from "@/src/features/admin-shell/ui";
import { PROVINCES } from "./AdminDealersScreen";

type Manager = { id: string; email: string; scope_version?: number; managed_group_ids?: string[];
  managed_dealership_ids?: string[]; managed_provinces?: string[] };
type Scope = { group_ids: string[]; dealership_ids: string[]; provinces: string[] };
type Option = { id: string; name: string; manager?: Manager };
type Section = "accounts" | keyof Scope;
type Confirmation = { message: string; run: () => Promise<void> };
const empty: Scope = { group_ids: [], dealership_ids: [], provinces: [] };
const blank = { email: "", first_name: "", last_name: "" };
const root = "/api/admin/regional-managers";
const directory = "/api/admin/dealer-directory";

function Picker({ section, selected, pick }: { section: Section; selected: string[]; pick: (item: Option) => void }) {
  const { c } = useAdminUi();
  const [term, setTerm] = useState("");
  const [cursor, setCursor] = useState<string | number | null>(null);
  const [page, setPage] = useState<{ rows: Option[]; next?: string | number; error?: string } | null>(null);
  const [onlySelected, setOnlySelected] = useState(false);
  const local = section === "provinces";
  useEffect(() => {
    if (local || onlySelected) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const params = new URLSearchParams({ limit: "40" });
      params.set(section === "accounts" ? "search" : "q", term.trim());
      if (cursor !== null) params.set(section === "dealership_ids" ? "after" : "offset", String(cursor));
      if (section === "dealership_ids") params.set("status", "active");
      const path = section === "accounts" ? root : section === "group_ids" ? directory + "/hierarchy" : directory;
      try {
        const r = await apiFetch(path + "?" + params.toString(), { signal: controller.signal });
        if (controller.signal.aborted) return;
        const rows: Option[] = r.managers?.map((manager: Manager) => ({ id: manager.id, name: manager.email, manager }))
          ?? r.groups ?? r.dealerships ?? [];
        setPage(prev => ({ rows: cursor === null ? rows : [...(prev?.rows ?? []), ...rows], next: r.next_offset ?? r.next_after }));
      } catch (e: any) {
        if (!controller.signal.aborted) setPage({ rows: [], error: e?.message || "Could not load choices" });
      }
    }, term ? 300 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [section, term, cursor, local, onlySelected]);
  const rows: Option[] = local ? PROVINCES.map(name => ({ id: name, name })) : onlySelected
    ? selected.map(id => page?.rows.find(r => r.id === id) ?? { id, name: id }) : page?.rows ?? [];
  const chosen = new Set(selected);
  return <View style={{ flex: 1, gap: 8 }}>
    {!local && <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <TextInput accessibilityLabel="Search choices" placeholder={section === "accounts" ? "Search email" : "Search by name"}
        value={term} maxLength={120} placeholderTextColor={c.textDisabled} editable={!onlySelected}
        onChangeText={v => { setPage(null); setCursor(null); setTerm(v); }}
        style={{ flex: 1, borderWidth: 1, borderColor: c.border, borderRadius: 8, padding: 10, color: c.text }} />
      {section !== "accounts" && <Button label={onlySelected ? "All" : "Selected"} onPress={() => {
        setOnlySelected(!onlySelected); setCursor(null);
      }} />}
    </View>}
    <FlatList data={rows} keyExtractor={item => item.id} keyboardShouldPersistTaps="handled"
      ListEmptyComponent={<Text style={{ color: c.textSecondary }}>{page?.error || (!page && !onlySelected ? "Loading…" : "No matching entries")}</Text>}
      renderItem={({ item }) => <View style={{ paddingVertical: 4 }}>
        <Button label={item.name} variant={chosen.has(item.id) ? "primary" : "secondary"} onPress={() => pick(item)} />
      </View>}
      ListFooterComponent={!onlySelected && page?.next != null && page.next !== cursor
        ? <Button label="Load more" onPress={() => setCursor(page.next ?? null)} /> : null} />
  </View>;
}

export function RegionalManagersPanel({ onClose }: { onClose: () => void }) {
  const { c } = useAdminUi();
  const [selected, setSelected] = useState<Manager | null>(null);
  const [scope, setScope] = useState<Scope>(empty);
  const [section, setSection] = useState<Section>("accounts");
  const [create, setCreate] = useState(false);
  const [form, setForm] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const back = () => { setSelected(null); setCreate(false); setSection("accounts"); setMessage(""); setError(""); };
  const choose = (m: Manager) => {
    setSelected(m); setCreate(false); setSection("provinces"); setMessage(""); setError("");
    setScope({ group_ids: m.managed_group_ids ?? [], dealership_ids: m.managed_dealership_ids ?? [], provinces: m.managed_provinces ?? [] });
  };
  function invite() {
    const generation = authGeneration();
    setConfirm({ message: "Send a single-use invitation to " + form.email + "? This account starts with no dealership access.",
      run: async () => {
        const r = await apiFetch(root, { method: "POST", generation, body: JSON.stringify(form) });
        setForm(blank); choose(r);
        setMessage(r.invitation_sent ? "Invitation sent. It expires in 30 minutes. The manager must set up MFA on first sign-in."
          : "Account created. Delivery failed. Ask the manager to request a password reset from the sign-in screen.");
      } });
  }
  async function review(next: Scope) {
    if (!selected || busy) return;
    setBusy(true); setError(""); setMessage("");
    const generation = authGeneration();
    const body = JSON.stringify({ ...next, scope_version: selected.scope_version ?? 0 });
    try {
      const preview = await apiFetch(root + "/preview", { method: "POST", generation, body });
      setConfirm({ message: selected.email + " will have access to " + preview.dealership_count
          + " distinct live dealerships at current membership. Saving replaces previous assignments and ends all sessions.",
        run: async () => {
          const r = await apiFetch("/api/admin/users/" + encodeURIComponent(selected.id) + "/regional-scope",
            { method: "PUT", body, generation });
          setScope(next); setSelected({ ...selected, scope_version: r.scope_version });
          setMessage("Saved. Previous sessions have ended.");
        } });
    } catch (e: any) { setError(e?.message || "Could not preview access"); }
    finally { setBusy(false); }
  }
  return <AdminPage>
    <PageHeader title={selected?.email ?? "Regional managers"} actions={<Button label="Back" disabled={busy} onPress={selected || create ? back : onClose} />} />
    {!!error && <Text accessibilityRole="alert" style={{ color: c.danger }}>{error}</Text>}
    {!!message && <Text accessibilityLiveRegion="polite" style={{ color: c.text }}>{message}</Text>}
    {create ? <ScrollView keyboardShouldPersistTaps="handled"><Card title="Invite a regional manager">
      <View style={{ gap: 12 }}>
        {(["first_name", "last_name", "email"] as const).map(k => <TextInput key={k} accessibilityLabel={k.replace("_", " ")}
          placeholder={k.replace("_", " ")} placeholderTextColor={c.textDisabled} value={form[k]} autoCapitalize="none"
          onChangeText={v => setForm(f => ({ ...f, [k]: v }))} style={{ borderWidth: 1, borderColor: c.border, borderRadius: 8, padding: 12, color: c.text }} />)}
        <Button label="Send invitation" variant="primary" onPress={invite} disabled={!form.email || !form.first_name || !form.last_name} />
      </View>
    </Card></ScrollView> : <>
      {!selected ? <Button label="New manager" onPress={() => setCreate(true)} /> :
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
          {(["provinces", "group_ids", "dealership_ids"] as const).map((k, i) =>
            <Button key={k} label={["Provinces", "Groups", "Dealerships"][i] + " · " + scope[k].length}
              size="small" disabled={busy} variant={section === k ? "primary" : "secondary"} onPress={() => setSection(k)} />)}
        </View>}
      <Picker key={section} section={section} selected={section === "accounts" ? [] : scope[section]} pick={item => {
        if (busy) return;
        if (item.manager) return choose(item.manager);
        if (section === "accounts") return;
        setMessage("");
        setScope(s => ({ ...s, [section]: s[section].includes(item.id) ? s[section].filter(id => id !== item.id) : [...s[section], item.id] }));
      }} />
      {selected && <View style={{ gap: 8 }}>
        <Button label="Review and save scope" variant="primary" loading={busy} onPress={() => void review(scope)} />
        <Button label="Clear all assignments" variant="danger" disabled={busy} onPress={() => void review(empty)} />
      </View>}
    </>}
    {confirm && <ActionDialog visible title={create ? "Confirm invitation" : "Confirm scope change"} testPrefix="regional-confirm"
      message={confirm.message} run={confirm.run} onClose={() => setConfirm(null)} />}
  </AdminPage>;
}
