/** Admin-only account directory. Role-specific writes retain their existing confirmation checks. */
import React, { useState, useEffect } from "react";
import { ActivityIndicator, ScrollView, Switch, TextInput, Text, View, useWindowDimensions } from "react-native";
import { apiFetch } from "@/src/api";
import { ActionDialog } from "../admin-shell/ActionDialog";
import { RegionalManagersPanel, type Manager } from "../admin-dealers/RegionalManagersPanel";
import { LegacyManagement } from "../admin-dealers/AdminDealersScreen";
import UserPlus from "lucide-react-native/icons/user-plus";
import Users from "lucide-react-native/icons/users";
import {
  AdminPage, Badge, Button, Card, EmptyState, PageHeader, Tabs, Table, useAdminUi, type Column, type Sort, type Tone,
} from "@/src/features/admin-shell/ui";
import { AddAdminDialog, OperatorDialog } from "./StaffDialogs";
import { useAdminStaff, type StaffRow } from "./useAdminStaff";
import { sastLocaleDateString } from "@/src/utils/sast";

const STATUS: Record<StaffRow["status"], [string, Tone]> = {
  active: ["Active", "ok"], locked: ["Locked", "danger"], held: ["On hold", "warn"], inactive: ["Inactive", "neutral"],
};

const day = (iso?: string | null) => (iso ? sastLocaleDateString(iso, undefined, { day: "numeric", month: "short", year: "numeric" }) : "");

function twoFactor(r: StaffRow): [string, Tone] {
  const parts = [r.two_factor.totp && "Authenticator", r.two_factor.passkeys > 0 && `${r.two_factor.passkeys} passkey${r.two_factor.passkeys > 1 ? "s" : ""}`];
  const set = parts.filter(Boolean).join(" · ");
  return set ? [set, "ok"] : ["Not set up yet", "warn"];
}

type Person = {
  id: string; name: string; email: string; role: "admin" | "dealer" | "regional_manager";
  manager: boolean; cover: boolean; status: "active" | "invited" | "suspended" | "archived";
  dealership?: string; dealership_id?: string; group_name?: string; access_label: string;
};
const roles = ["All users", "Admins", "Regional managers", "Group managers", "Dealership managers", "Dealers", "Give Cover"];
const keys = ["all", "admin", "regional_manager", "group", "manager", "dealer", "cover"];
const states = ["All statuses", "Active", "Invited", "Suspended", "Archived"];
const pageSize = 40;
const roleName = (p: Person) => p.role === "admin" ? "Admin" : p.role === "regional_manager" ? "Regional manager"
  : p.group_name ? "Group manager" : p.manager ? "Dealership manager" : "Dealer";

export default function AdminUsersScreen({ onExit }: { onExit?: () => void }) {
  const { c } = useAdminUi();
  const { staff, reload: reloadStaff, error: staffError, addAdmin, setOperator } = useAdminStaff();
  const [sort, setSort] = useState<Sort>({ key: "name", dir: "asc" });
  const [adding, setAdding] = useState(false);
  const [target, setTarget] = useState<StaffRow | null>(null);
  const [edit, setEdit] = useState<Manager | "new" | null>(null);
  const [dealer, setDealer] = useState<Person | null>(null);
  const [change, setChange] = useState<Person | null>(null);
  const [role, setRole] = useState("all");
  const [state, setState] = useState("all");
  const [term, setTerm] = useState("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [page, setPage] = useState<{ people: Person[]; total: number } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState("");
  const [width, setWidth] = useState(0);
  const window = useWindowDimensions();
  const narrow = (width || window.width) < 890;
  const reload = () => setRefresh(n => n + 1);
  useEffect(() => {
    const timer = setTimeout(() => { setOffset(0); setSearch(term.trim()); }, 300);
    return () => clearTimeout(timer);
  }, [term]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const params = new URLSearchParams({ role, state, q: search, sort: sort.key, descending: String(sort.dir === "desc"),
      limit: String(pageSize), offset: String(offset) });
    async function load() {
      setBusy(true); setError("");
      try {
        const data = await apiFetch("/api/admin/people?" + params, { signal });
        if (!signal.aborted) {
          if (!data.people.length && offset) setOffset(0);
          else setPage(data);
        }
      } catch (e: any) { if (!signal.aborted) setError(e.message || "Could not load users"); }
      finally { if (!signal.aborted) setBusy(false); }
    }
    void load();
    return () => controller.abort();
  }, [role, state, search, offset, sort, refresh]);

  const staffById = new Map(staff?.admins.map(a => [a.id, a]));
  const openRegional = async (person: Person) => {
    if (opening) return;
    setOpening(person.id); setError("");
    try { setEdit(await apiFetch("/api/admin/regional-managers/" + encodeURIComponent(person.id))); }
    catch (e: any) { setError(e.message || "Could not load access"); }
    finally { setOpening(""); }
  };
  if (edit) return <RegionalManagersPanel initial={edit} onClose={() => { setEdit(null); reload(); }} />;
  if (dealer) return <LegacyManagement dealershipId={dealer.dealership_id} name={dealer.dealership}
    archived={dealer.status === "archived"} close={() => { setDealer(null); reload(); }} backLabel="Back to users" />;

  const name = (p: Person) => <View style={{ flexDirection: "row", gap: 10, alignItems: "center", maxWidth: "100%" }}>
    <View style={{ width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center",
      backgroundColor: p.role === "regional_manager" ? c.infoBg : c.background, borderWidth: 1, borderColor: c.border }}>
      <Text style={{ fontWeight: "700", color: c.text }}>{(p.name || p.email).split(/[ @]/).slice(0, 2).map(v => v[0]).join("").toUpperCase()}</Text>
    </View>
    <View style={{ flexShrink: 1, gap: 3 }}>
      <Text style={{ fontWeight: "600", color: c.text }}>{staffById.get(p.id)?.name || p.name}{staffById.get(p.id)?.me ? " (you)" : ""}</Text>
      <Text selectable style={{ fontSize: 12, color: c.textSecondary }}>{p.email}</Text>
    </View>
  </View>;
  const access = (p: Person) => {
    const a = staffById.get(p.id);
    if (a) return <View style={{ gap: 3 }}>
      <Text style={{ color: c.text }} testID={"staff-operator-" + p.id}>{a.security_operator ? "Security operator" : "Standard admin"}</Text>
      {a.security_operator && a.operator_granted_by && <Text style={{ color: c.textSecondary, fontSize: 12 }}>By {a.operator_granted_by} {day(a.operator_since)}</Text>}
      <Text style={{ color: c.textSecondary, fontSize: 12 }}>{twoFactor(a)[0]}</Text></View>;
    return <View style={{ gap: 4 }}><Text style={{ color: c.text }}>{p.access_label || "No dealership"}</Text>
      {p.role === "regional_manager" && <Text style={{ color: c.textSecondary, fontSize: 12 }}>Read-only access</Text>}
      {p.role === "dealer" && <Text style={{ color: c.textSecondary, fontSize: 12 }}>{[p.manager && "Manager", p.cover && "Give Cover"].filter(Boolean).join(" · ") || "Standard dealer"}</Text>}
    </View>;
  };
  const status = (p: Person) => {
    const a = staffById.get(p.id);
    if (a) return <Badge label={STATUS[a.status][0]} tone={STATUS[a.status][1]} />;
    return <Badge label={p.status[0].toUpperCase() + p.status.slice(1)} tone={p.status === "active" ? "ok" : p.status === "invited" ? "info" : "neutral"} />;
  };
  const actions = (p: Person) => {
    const a = staffById.get(p.id);
    if (p.role === "admin") return a && !a.me ? <Button size="small" testID={"staff-toggle-" + p.id}
      label={a.security_operator ? "Remove operator" : "Make operator"} onPress={() => setTarget(a)} />
      : <Text style={{ color: c.textSecondary, fontSize: 12 }}>{a?.me ? "Another admin changes yours" : "Admin details unavailable"}</Text>;
    return <Button label="Manage access" size="small" testID={"access-" + p.id} loading={opening === p.id}
      onPress={() => { if (p.role === "regional_manager") void openRegional(p); else setChange(p); }} />;
  };
  const columns: Column<Person>[] = [
    { key: "name", label: "User", flex: 2, sortValue: p => p.name, render: name },
    { key: "role", label: "Role", flex: 1.25, sortValue: roleName, render: p => <Text style={{ color: c.text }}>{roleName(p)}</Text> },
    { key: "access", label: "Access", flex: 2, sortValue: p => p.access_label, render: access },
    { key: "status", label: "Status", width: 114, sortValue: p => p.status, render: status },
    { key: "actions", label: "", width: 160, align: "right", render: actions },
  ];
  const rowId = (p: Person) => (p.role === "admin" ? "staff-row-" : "user-row-") + p.id;
  const filters = (label: string, names: string[], values: string[], value: string, changeValue: (v: string) => void) =>
    <ScrollView horizontal style={{ flexGrow: 0 }} showsHorizontalScrollIndicator={false}>
      <Tabs label={label} options={names.map((n, i) => ({ label: n, value: values[i] }))} value={value}
        onChange={v => { changeValue(v); setOffset(0); }} />
    </ScrollView>;
  const person = change;
  return <AdminPage scroll testID="admin-users">
    <View onLayout={e => setWidth(e.nativeEvent.layout.width)}>
      <PageHeader title="Users & permissions" description="Manage accounts, roles and dealership access."
        actions={<View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, maxWidth: narrow ? Math.max(240, (width || window.width) - (width ? 0 : 64)) : undefined }}>
          {onExit && <Button label="Back" onPress={onExit} />}<Button testID="staff-add" label="Add admin" onPress={() => setAdding(true)} />
          <Button testID="invite-regional" icon={UserPlus} label="Invite regional manager" variant="primary" onPress={() => setEdit("new")} /></View>} />
      {staff && staff.usable_operators < 2 && <View testID="staff-few-operators" style={{ marginBottom: 16 }}>
        <Text style={{ color: c.warn }}>{staff.usable_operators === 0 ? "No security operator can act" : "Only one security operator"}. A second operator is needed for actions on another admin.</Text></View>}
      {filters("Role", roles, keys, role, setRole)}
      <View style={{ flexDirection: narrow ? "column" : "row", gap: 14, alignItems: narrow ? "stretch" : "center", marginBottom: 12 }}>
        <TextInput value={term} maxLength={120} onChangeText={setTerm} accessibilityLabel="Search users" placeholder="Search by name, email or dealership"
          placeholderTextColor={c.textDisabled} style={{ flex: narrow ? undefined : 1, borderWidth: 1, borderColor: c.border, borderRadius: 8, padding: 12, color: c.text, backgroundColor: c.surface }} />
        {filters("Account status", states, ["all", "active", "invited", "suspended", "archived"], state, setState)}
      </View>
      {(error || staffError) && <View style={{ gap: 8 }}><Text accessibilityRole="alert" style={{ color: c.danger }}>{error || staffError}</Text><Button label="Retry" onPress={() => { reload(); void reloadStaff(); }} /></View>}
      <View style={{ flexDirection: "row", gap: 12, alignItems: "center", marginBottom: 10 }}>
        <Text style={{ color: c.textSecondary }}>{page ? page.total + (page.total === 1 ? " user" : " users") : "Users"}</Text>
        {busy && <ActivityIndicator color={c.primary} />}
      </View>
      {page && (page.people.length === 0 ? <EmptyState icon={Users} title="No matching users" detail="Try another role, status or search." /> :
        narrow ? <View style={{ gap: 10 }}>{page.people.map(p => <Card key={p.id} testID={rowId(p)}>
          <View style={{ gap: 10 }}>{name(p)}<View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <Text style={{ color: c.text }}>{roleName(p)}</Text>{status(p)}</View>{access(p)}{actions(p)}</View>
        </Card>)}</View> :
        <Card flush><Table columns={columns} rows={page.people} rowKey={p => p.id} rowTestID={rowId} sort={sort}
          onSort={s => { setSort(s); setOffset(0); }} /></Card>)}
      {page && page.total > pageSize && <View style={{ flexDirection: "row", alignItems: "center", gap: 10, marginTop: 12 }}>
        <Button label="Previous" disabled={!offset || busy} onPress={() => setOffset(offset - pageSize)} />
        <Text style={{ color: c.text }}>{offset + 1}–{offset + page.people.length} of {page.total}</Text>
        <Button label="Next" disabled={offset + pageSize >= page.total || busy} onPress={() => setOffset(offset + pageSize)} />
      </View>}
    </View>
    <AddAdminDialog visible={adding} onClose={() => setAdding(false)} onAdd={async body => { await addAdmin(body); reload(); }} />
    <OperatorDialog target={target} onClose={() => setTarget(null)} onChange={setOperator} />
    {person && <DealerAccess person={person} close={() => setChange(null)} reload={reload} open={() => { setDealer(person); setChange(null); }} />}
  </AdminPage>;
}

function DealerAccess({ person, close, reload, open }: { person: Person; close: () => void; reload: () => void; open: () => void }) {
  const { c } = useAdminUi();
  const [manager, setManager] = useState(person.manager);
  const [cover, setCover] = useState(person.cover);
  const archived = person.status === "archived";
  return <ActionDialog visible title={person.name} message={person.email} onClose={close} testPrefix="dealer-access"
    confirmLabel="Save permissions" confirmDisabled={archived || (manager === person.manager && cover === person.cover)}
    run={async () => {
      const changes = { ...(manager !== person.manager && { is_manager: manager }), ...(cover !== person.cover && { is_cover_agent: cover }) };
      await apiFetch("/api/admin/users/" + encodeURIComponent(person.id) + "/permissions", { method: "PATCH", body: JSON.stringify(changes) });
      reload();
    }}>
    <View style={{ gap: 14 }}>
      <Text style={{ color: c.text }}>{person.access_label || "No dealership assigned"}</Text>
      {archived ? <Text style={{ color: c.textSecondary }}>Restore this user before changing access.</Text> : <>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <Text style={{ color: c.text }}>Dealership manager</Text>
          <Switch accessibilityLabel="Dealership manager" value={manager} onValueChange={setManager} />
        </View>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <Text style={{ color: c.text }}>Give Cover</Text>
          <Switch accessibilityLabel="Give Cover" value={cover} onValueChange={setCover} />
        </View>
      </>}
      {person.dealership_id && <Button label="Open dealership accounts" onPress={open} />}
    </View>
  </ActionDialog>;
}
