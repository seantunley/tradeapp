import React, { useCallback, useEffect, useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import { apiFetch } from "@/src/api";
import { AdminPage, Badge, Button, Card, PageHeader, useAdminUi } from "@/src/features/admin-shell/ui";
import { PROVINCES, type Group, type Dealership } from "./AdminDealersScreen";

type Manager = { id: string; email: string; managed_group_ids?: string[]; managed_dealership_ids?: string[]; managed_provinces?: string[] };
type Scope = { group_ids: string[]; dealership_ids: string[]; provinces: string[] };
const empty: Scope = { group_ids: [], dealership_ids: [], provinces: [] };

export function RegionalManagersPanel({ onClose }: { onClose: () => void }) {
  const { c } = useAdminUi();
  const [managers, setManagers] = useState<Manager[]>([]);
  const [nextManager, setNextManager] = useState<number | null>(null);
  const [selected, setSelected] = useState<Manager | null>(null);
  const [scope, setScope] = useState<Scope>(empty);
  const [groups, setGroups] = useState<Group[]>([]);
  const [nextGroup, setNextGroup] = useState<number | null>(null);
  const [dealers, setDealers] = useState<Dealership[]>([]);
  const [nextDealer, setNextDealer] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [create, setCreate] = useState(false);
  const [form, setForm] = useState({ email: "", first_name: "", last_name: "", password: "" });
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const report = (e: any) => setError(e?.status === 428 ? "Sign in again with your second factor, then retry." : e?.message || "Could not complete the request");
  const loadManagers = useCallback(async (offset = 0) => {
    const r = await apiFetch("/api/admin/regional-managers?offset=" + offset);
    setManagers(prev => offset ? [...prev, ...r.managers.filter((x: Manager) => !prev.some(y => y.id === x.id))] : r.managers || []);
    setNextManager(r.next_offset ?? null);
  }, []);
  const loadGroups = useCallback(async (offset = 0) => {
    const r = await apiFetch("/api/admin/dealer-directory/hierarchy?offset=" + offset);
    setGroups(prev => offset ? [...prev, ...r.groups.filter((x: Group) => !prev.some(y => y.id === x.id))] : r.groups || []);
    setNextGroup(r.next_offset ?? null);
  }, []);
  useEffect(() => {
    let alive = true;
    void Promise.all([apiFetch("/api/admin/regional-managers?offset=0"), apiFetch("/api/admin/dealer-directory/hierarchy?offset=0")]).then(([m, g]) => {
      if (alive) { setManagers(m.managers || []); setNextManager(m.next_offset ?? null); setGroups(g.groups || []); setNextGroup(g.next_offset ?? null); }
    }).catch(e => { if (alive) report(e); });
    return () => { alive = false; };
  }, []);
  useEffect(() => { const id = setTimeout(() => { if (query.trim() !== search) { setDealers([]); setNextDealer(null); setSearch(query.trim()); } }, 300); return () => clearTimeout(id); }, [query, search]);
  useEffect(() => {
    let alive = true;
    apiFetch("/api/admin/dealer-directory?" + new URLSearchParams({ q: search, status: "active" }).toString()).then((r: any) => {
      if (alive) { setDealers(r.dealerships || []); setNextDealer(r.next_after ?? null); }
    }).catch(e => { if (alive) report(e); });
    return () => { alive = false; };
  }, [search]);
  function choose(m: Manager) {
    setSelected(m); setCreate(false); setConfirm(false); setMessage(""); setError("");
    setScope({ group_ids: m.managed_group_ids || [], dealership_ids: m.managed_dealership_ids || [], provinces: m.managed_provinces || [] });
  }
  function toggle(k: keyof Scope, id: string) {
    setConfirm(false);
    setScope(s => ({ ...s, [k]: s[k].includes(id) ? s[k].filter(x => x !== id) : [...s[k], id] }));
  }
  async function save() {
    if (!selected || busy || !confirm) return;
    setBusy(true); setError(""); setMessage("");
    try {
      await apiFetch("/api/admin/users/" + encodeURIComponent(selected.id) + "/regional-scope", { method: "PUT", body: JSON.stringify(scope) });
      await loadManagers(); setConfirm(false); setMessage("Scope saved. Previous sessions have ended.");
    } catch (e) { report(e); } finally { setBusy(false); }
  }
  async function createAccount() {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const r = await apiFetch("/api/admin/regional-managers", { method: "POST", body: JSON.stringify(form) });
      setForm({ email: "", first_name: "", last_name: "", password: "" });
      choose({ id: r.id, email: r.email });
      setMessage("Dedicated account created with no access. Assign its scope below. MFA is required on first sign-in.");
      await loadManagers();
    } catch (e) { report(e); } finally { setBusy(false); }
  }
  const fieldStyle = { borderWidth: 1, borderColor: c.border, borderRadius: 8, padding: 12, color: c.text };
  const choice = (k: keyof Scope, id: string, label: string) => <Button key={id} size="small" label={label} variant={scope[k].includes(id) ? "primary" : "secondary"} disabled={busy} onPress={() => toggle(k, id)} />;
  return <AdminPage><PageHeader title="Regional Managers" description="Manage explicit read-only assignments. Existing dealer accounts are not converted here." actions={<Button label="Back" onPress={onClose} />} />
    <ScrollView contentContainerStyle={{ gap: 14, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      {error ? <Text accessibilityRole="alert" style={{ color: c.danger }}>{error}</Text> : null}
      {message ? <Text accessibilityLiveRegion="polite" style={{ color: c.ok }}>{message}</Text> : null}
      <Card title="Dedicated accounts" actions={<Button label="New manager" onPress={() => { setCreate(true); setSelected(null); }} />}>
        {managers.map(m => <View key={m.id} style={{ paddingVertical: 7 }}><Button label={m.email} variant={selected?.id === m.id ? "primary" : "secondary"} onPress={() => choose(m)} /></View>)}
        {nextManager !== null && <Button label="More accounts" onPress={() => { void loadManagers(nextManager).catch(report); }} />}
      </Card>
      {create && <Card title="New regional account" description="Use a unique work email and strong temporary password. The account starts with no scope.">
        <View style={{ gap: 10 }}>{(["first_name", "last_name", "email", "password"] as const).map(k => <TextInput key={k} accessibilityLabel={k.replace("_", " ")} placeholder={k.replace("_", " ")} placeholderTextColor={c.textDisabled} value={form[k]} onChangeText={v => setForm(f => ({ ...f, [k]: v }))} autoCapitalize="none" secureTextEntry={k === "password"} style={fieldStyle} />)}
        <Button label="Create dedicated account" variant="primary" loading={busy} disabled={!form.email || !form.first_name || !form.last_name || form.password.length < 12} onPress={() => { void createAccount(); }} /></View>
      </Card>}
      {selected && <Card title={selected.email} description="Scope is a union of groups, provinces and individual dealerships.">
        <View style={{ gap: 12 }}>
          <Badge label="Read-only" tone="info" />
          <Text style={{ color: c.text }}>Regions</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>{PROVINCES.map(p => choice("provinces", p, p))}</View>
          <Text style={{ color: c.text }}>Dealer groups</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>{groups.map(g => choice("group_ids", g.id, g.name))}{scope.group_ids.filter(id => !groups.some(g => g.id === id)).map(id => choice("group_ids", id, "Assigned group " + id.slice(0, 8)))}</View>
          {nextGroup !== null && <Button label="More groups" onPress={() => { void loadGroups(nextGroup).catch(report); }} />}
          <Text style={{ color: c.text }}>Individual dealerships</Text>
          <TextInput accessibilityLabel="Search dealerships" placeholder="Search dealerships" placeholderTextColor={c.textDisabled} value={query} onChangeText={setQuery} style={fieldStyle} />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>{dealers.map(d => choice("dealership_ids", d.id, d.name))}{scope.dealership_ids.filter(id => !dealers.some(d => d.id === id)).map(id => choice("dealership_ids", id, "Assigned dealer " + id.slice(0, 8)))}</View>
          {nextDealer && <Button label="More dealerships" onPress={() => { void apiFetch("/api/admin/dealer-directory?" + new URLSearchParams({ q: search, status: "active", after: nextDealer }).toString()).then(r => { setDealers(old => [...old, ...r.dealerships.filter((x: Dealership) => !old.some(y => y.id === x.id))]); setNextDealer(r.next_after ?? null); }).catch(report); }} />}
          <Text style={{ color: c.textSecondary }}>{scope.provinces.length} provinces · {scope.group_ids.length} groups · {scope.dealership_ids.length} direct assignments</Text>
          {!confirm ? <><Button label="Review and save scope" variant="primary" onPress={() => setConfirm(true)} /><Button label="Clear all assignments" variant="danger" onPress={() => { setScope(empty); setConfirm(true); }} /></> :
            <><Text style={{ color: c.textSecondary }}>Saving replaces all previous assignments and signs this manager out. Empty scope grants no dealership access.</Text>
            <Button label="Confirm scope change" loading={busy} onPress={() => { void save(); }} variant="primary" /><Button label="Cancel confirmation" disabled={busy} onPress={() => setConfirm(false)} /></>}
        </View>
      </Card>}
    </ScrollView>
  </AdminPage>;
}
