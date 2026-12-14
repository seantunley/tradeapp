import React, { useState } from "react";
import { Pressable, Text, TextInput, useWindowDimensions, View } from "react-native";
import Building from "lucide-react-native/icons/building-2";
import UserPlus from "lucide-react-native/icons/user-plus";
import Eye from "lucide-react-native/icons/eye";
import { AdminPage, Badge, Button, Card, PageHeader, Tabs, useAdminUi } from "../admin-shell/ui";
import { LegacyManagement } from "../admin-dealers/AdminDealersScreen";
import { RegionalManagersPanel } from "../admin-dealers/RegionalManagersPanel";
import PlatformAdmins from "./PlatformAdmins";
import { job, label, live, reasons, useRead, useSearch, type Network, type Organisation, type Person, type Site, type Team } from "./access";

const columns = [
  ["name", "User", 1.6], ["base", "Based at", 1.15], ["access", "Reporting access", 1.2], ["status", "Status", 0.75],
] as const;
const row = { flexDirection: "row", alignItems: "center", gap: 10 } as const;
const wrap = { ...row, flexWrap: "wrap" } as const;
const perPage = 40;

function Search({ value, set, hint }: { value: string; set: (v: string) => void; hint: string }) {
  const { c } = useAdminUi();
  return <TextInput accessibilityLabel={hint} placeholder={hint} placeholderTextColor={c.textSecondary}
    autoCapitalize="none" maxLength={120} value={value} onChangeText={set}
    style={{ color: c.text, backgroundColor: c.bg, padding: 11, borderRadius: 8, borderWidth: 1, borderColor: c.border, fontSize: 13 }} />;
}

function FindUser({ close, open }: { close: () => void; open: (org: Organisation, email: string) => void }) {
  const { c } = useAdminUi();
  const [term, setTerm] = useState("");
  const [offset, setOffset] = useState(0);
  const [retry, setRetry] = useState(0);
  const q = useSearch(term);
  const { data, error } = useRead<Team>("/api/admin/people?role=network&limit=" + perPage + "&offset=" + offset + "&q=" + q, retry);
  return <AdminPage scroll>
    <PageHeader title="Find any user" description="Search across all groups, dealerships and accounts without a home. Platform admins have a separate tab."
      actions={<Button label="Back to dealers" onPress={close} />} />
    <Search value={term} hint="Search all users by name or email" set={v => { setTerm(v); setOffset(0); }} />
    {error ? <View style={wrap}><Text accessibilityRole="alert" style={{ color: c.danger }}>{error}</Text>
      <Button label="Retry" onPress={() => setRetry(n => n + 1)} /></View> :
      <Text style={{ color: c.textSecondary, paddingVertical: 16 }}>{data ? label(data.total, "user") : "Searching…"}</Text>}
    {data?.people.map(p => <View key={p.id} style={[wrap, { borderTopWidth: 1, borderColor: c.border, paddingVertical: 14 }]}>
      <View style={{ flexGrow: 1, flexBasis: 220, gap: 4 }}>
        <Text style={{ color: c.text, fontWeight: "600" }}>{p.name}</Text>
        <Text selectable style={{ color: c.textSecondary }}>{p.email}</Text>
      </View>
      <View style={{ flexGrow: 1, flexBasis: 160, gap: 4 }}>
        <Text style={{ color: c.text }}>{p.base}</Text>
        <Text style={{ color: c.textSecondary }}>{p.office ? "Regional manager" : job(p.manager, p.cover)} · {p.status}</Text>
      </View>
      {p.destinations?.length ? p.destinations.map(o => <Button key={o.id} size="small" label={"Open " + o.name}
        onPress={() => open(o, p.email)} />) : <Text style={{ color: c.textSecondary }}>No home to manage</Text>}
    </View>)}
    <View style={wrap}>
      {offset > 0 && <Button label="Previous" onPress={() => setOffset(offset - perPage)} />}
      {!!data && offset + perPage < data.total && <Button label="Next" onPress={() => setOffset(offset + perPage)} />}
    </View>
  </AdminPage>;
}

export default function AdminUsersScreen({ onExit }: { onExit?: () => void }) {
  const { c } = useAdminUi();
  const [tab, setTab] = useState("dealers");
  const [selected, setSelected] = useState<Organisation>();
  const [branch, setBranch] = useState<Site>();
  const [choosing, setChoosing] = useState(false);
  const [networkTerm, setNetworkTerm] = useState("");
  const [networkOffset, setNetworkOffset] = useState(0);
  const [term, setTerm] = useState("");
  const [offset, setOffset] = useState(0);
  const [view, setView] = useState("all");
  const [sort, setSort] = useState("grouped");
  const [desc, setDesc] = useState(false);
  const [edit, setEdit] = useState<Person | "new">();
  const [finding, setFinding] = useState(false);
  const [add, setAdd] = useState(false);
  const [manage, setManage] = useState<{ site: Site; invite: boolean }>();
  const [revision, refresh] = useState(0);
  const [width, setWidth] = useState(0);
  const { width: windowWidth } = useWindowDimensions();
  const narrow = (width || windowWidth) < 945;
  const stacked = (width || windowWidth) < 710;
  const query = useSearch(networkTerm);
  const search = useSearch(term);
  const network = useRead<Network>(!finding && tab === "dealers" ? "/api/admin/access-network?offset=" + networkOffset + "&q=" + query : "", revision);
  const org = selected ?? network.data?.items[0];
  const group = org?.kind === "group";
  const target = org?.kind === "unassigned" ? "unassigned=true" : (group ? "group_id=" : "independent_id=") + encodeURIComponent(org?.id ?? "");
  const team = useRead<Team>(!finding && org && tab === "dealers" ? "/api/admin/people?" + target +
    "&branch_id=" + encodeURIComponent(branch?.id ?? "") + "&q=" + search + "&offset=" + offset +
    "&limit=" + perPage + "&view=" + view + "&sort=" + sort + "&descending=" + desc : "", revision);
  const sites = team.data?.sites ?? [];
  const current = sites.find(s => s.id === branch?.id) ?? (!group ? sites[0] : undefined);
  const people = team.data?.people ?? [];
  const total = team.data?.total ?? 0;
  const muted = { color: c.textSecondary, fontSize: 12 };
  const title = { color: c.text, fontWeight: "600", fontSize: 14 } as const;
  const border = { borderColor: c.border, borderTopWidth: 1 };
  const panel = { backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, borderRadius: 12, overflow: "hidden" } as const;
  const close = () => { setManage(undefined); setEdit(undefined); setAdd(false); refresh(n => n + 1); };
  const choose = (o: Organisation, site?: Site) => {
    setSelected(o); setBranch(site); setChoosing(false); setTerm(""); setView("all"); setOffset(0); setSort("grouped"); setDesc(false);
  };
  const openSite = (site: Site, invite = true) => setManage({ site, invite });
  if (finding) return <FindUser close={() => setFinding(false)} open={(org, email) => {
    choose(org); setTerm(email); setFinding(false);
  }} />;
  if (manage) return <LegacyManagement dealershipId={manage.site.id} name={manage.site.name} archived={!!manage.site.archived_at}
    startInvite={manage.invite} close={close} backLabel="Back to users" />;
  if (edit && org) return <RegionalManagersPanel org={org} sites={sites} initial={edit} onClose={close}
    manage={site => openSite(site, false)} />;
  if (add && org) return <AdminPage scroll><PageHeader title="Add user" description={"Where will this person be based in " + org.name + "?"}
    actions={<Button label="Cancel" onPress={close} />} />
    <Card title="Group office" description="A separate regional account with read-only reporting.">
      <Button label="Invite regional manager" testID="invite-regional" onPress={() => setEdit("new")} />
    </Card>
    <Card title="Dealership" description="Choose the user's home dealership for day-to-day access.">
      <View style={wrap}>{sites.filter(live).map(s => <Button key={s.id} label={s.name} onPress={() => openSite(s)} />)}</View>
    </Card></AdminPage>;

  const networkPanel = <View style={[panel, { width: narrow ? "100%" : "23%", padding: 12, gap: 10 }]}>
    <Text style={{ ...muted, fontWeight: "700", letterSpacing: 1 }}>DEALER NETWORK</Text>
    <Search hint="Find a group or dealership" value={networkTerm} set={v => { setNetworkTerm(v); setNetworkOffset(0); }} />
    {network.error ? <Text style={{ color: c.danger }}>{network.error}</Text> : !network.data ? <Text style={muted}>Loading…</Text> :
      !network.data.items.length && <Text style={muted}>No matches</Text>}
    {network.data?.items.map(o => {
      const active = o.id === org?.id && o.kind === org.kind;
      return <View key={o.kind + o.id}>
        <Pressable accessibilityRole="button" onPress={() => { choose(o); if (narrow && o.kind === "group" && !active) setChoosing(true); }}
          style={[row, { padding: 10, borderRadius: 8, backgroundColor: active ? c.okBg : c.surface }]}>
          <Building size={17} color={active ? c.ok : c.textSecondary} />
          <View style={{ flex: 1, gap: 4 }}><Text style={{ ...title, color: active ? c.ok : c.text }}>{o.name}</Text>
            <Text style={muted}>{o.kind === "group" ? label(o.size, "dealership") : o.kind === "independent" ? "Independent dealership" : "Choose a group to assign access"}</Text></View>
        </Pressable>
        {active && group && <View style={{ margin: 8, paddingLeft: 10, borderLeftWidth: 1, borderColor: c.border }}>
          {Array.from(new Set(sites.map(s => s.province || "No province"))).map(province => <View key={province}>
            <Text style={{ ...muted, fontWeight: "600", marginVertical: 8 }}>{province}</Text>
            {sites.filter(s => (s.province || "No province") === province).map(s =>
              <Pressable key={s.id} accessibilityRole="button" onPress={() => choose(o, s)} style={[row, { padding: 9, backgroundColor: branch?.id === s.id ? c.okBg : undefined, borderRadius: 6 }]}>
                <Text style={{ flex: 1, color: branch?.id === s.id ? c.ok : c.text, fontSize: 13 }}>{s.name}{!live(s) && " (inactive)"}</Text>{s.users != null && <Text style={muted}>{s.users}</Text>}
              </Pressable>)}
          </View>)}
        </View>}
      </View>;
    })}
    <View style={wrap}>{networkOffset > 0 && <Button label="Previous groups" onPress={() => setNetworkOffset(networkOffset - 30)} />}
      {network.data?.next_offset != null && <Button label="More groups" onPress={() => setNetworkOffset(network.data!.next_offset!)} />}</View>
  </View>;

  const section = (p: Person) => p.external_reader ? "Also able to view " + current?.name : p.base || "No dealership";
  const directory = org && <View style={[panel, { flex: narrow ? undefined : 1, width: narrow ? "100%" : undefined, minWidth: 0 }]}>
    <View style={{ padding: 16, gap: 14 }}>
      <View style={wrap}>
        <View style={{ padding: 10, backgroundColor: c.okBg, borderRadius: 10 }}><Building size={22} color={c.ok} /></View>
        <View style={{ flexGrow: 1, flexBasis: 140, gap: 4 }}>
          <Text style={{ ...title, fontSize: 20 }}>{current?.name || org.name}</Text>
          <Text style={muted}>{branch ? org.name + " · " : group ? label(sites.length, "dealership") + " · " : ""}{team.data ? label(total, "user") : "Loading…"}</Text>
        </View>
        {org.kind !== "unassigned" && <Button label="Add user" icon={UserPlus} variant="primary" disabled={!team.data || (!!current && !live(current))}
          onPress={() => current ? openSite(current) : setAdd(true)} />}
      </View>
      <View style={wrap}>
        <View style={{ flexGrow: 1, flexBasis: 185 }}><Search hint="Search users by name or email" value={term} set={v => { setTerm(v); setOffset(0); }} /></View>
        {group && <View style={wrap} accessibilityRole="tablist" accessibilityLabel="Show users">
          {Object.entries({ all: "All users", home: "Dealership", office: "Group office", reporting: "Reporting" }).map(([key, name]) =>
            <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: key === view }} aria-selected={key === view}
              style={{ paddingVertical: 9, paddingHorizontal: 7, backgroundColor: key === view ? c.okBg : undefined, borderRadius: 6 }}
              onPress={() => { setView(key); setOffset(0); }}>
              <Text style={{ ...muted, color: key === view ? c.ok : c.textSecondary, fontWeight: "600" }}>{name}</Text>
            </Pressable>)}
        </View>}
      </View>
    </View>
    <View style={[wrap, border, { paddingHorizontal: 14, backgroundColor: c.background }]}>
      {columns.map(([key, name, flex]) => <Pressable key={key} accessibilityRole="button" accessibilityLabel={"Sort by " + name}
        style={{ paddingVertical: 12, flex: stacked ? undefined : flex }} onPress={() => {
          setOffset(0); setDesc(sort === key && !desc); setSort(key);
        }}><Text style={{ ...muted, fontWeight: "600" }}>{name}{sort === key ? desc ? " ↓" : " ↑" : ""}</Text></Pressable>)}
      {!stacked && <View style={{ width: 98 }} />}
    </View>
    {team.error ? <View style={{ padding: 16, gap: 8 }}><Text style={{ color: c.danger }}>{team.error}</Text>
      <Button label="Refresh" onPress={() => { choose(org); refresh(n => n + 1); }} /></View> :
      !people.length && <Text style={{ ...muted, padding: 18 }}>{team.data ? "No matching users" : "Loading users…"}</Text>}
    {people.map((p, i) => {
      const count = group && p.reporting_group_id === org.id ? sites.filter(s => reasons(s, p).length).length : 0;
      const via = current && p.external_reader ? reasons(current, p).join(" · ") : "Regional reporting";
      const site = sites.find(s => s.id === p.dealership_id);
      const access = p.group_name ? "Group manager · " + p.group_name : job(p.manager, p.cover);
      const other = !!p.reporting_group_id && p.reporting_group_id !== org.id;
      return <View key={p.id}>
        {sort === "grouped" && (!i || section(people[i-1]) !== section(p)) &&
          <Text style={[border, { backgroundColor: c.bg, color: c.textSecondary, fontWeight: "600", padding: 11, fontSize: 12 }]}>{section(p)}</Text>}
        <View style={[border, { flexDirection: stacked ? "column" : "row", alignItems: stacked ? "stretch" : "center", padding: 14, gap: 10 }]}>
          <View style={[row, { flex: stacked ? undefined : 1.6, minWidth: 0 }]}>
            <View style={{ backgroundColor: i % 2 ? c.okBg : c.infoBg, width: 34, height: 34, alignItems: "center", justifyContent: "center", borderRadius: 17 }}>
              <Text style={{ ...title, fontSize: 12 }}>{p.name.split(" ").slice(0, 2).map(n => n[0]).join("").toUpperCase()}</Text>
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}><Text style={title}>{p.name}</Text><Text numberOfLines={1} style={muted}>{p.email}</Text></View>
          </View>
          <View style={{ flex: stacked ? undefined : 1.15, gap: 4 }}>
            <Text style={title}>{p.base}</Text><Text style={muted}>{p.office ? "Group account" : access}</Text></View>
          <View style={{ flex: stacked ? undefined : 1.2, gap: 4 }}>
            {count ? <><View style={row}><Eye size={14} color={c.textSecondary} /><Text style={{ ...title, fontSize: 13 }}>{label(count, "dealership")}</Text></View>
              <Text style={muted}>{p.status === "active" ? via : "Assigned · inactive"}</Text></> :
              <Text style={muted}>{other ? "Managed in another group" : "No regional access"}</Text>}
          </View>
          <View style={{ flex: stacked ? undefined : 0.75, alignItems: "flex-start" }}>
            <Badge label={p.status.charAt(0).toUpperCase() + p.status.slice(1)} tone={p.status === "active" ? "ok" : "warn"} />
          </View>
          <View style={{ width: stacked ? undefined : 98 }}>
            <Button size="small" label="Edit access" testID={"access-" + p.id} disabled={!p.office && !site}
              onPress={() => !p.office && site && (p.status !== "active" || other) ? openSite(site, false) : setEdit(p)} />
          </View>
        </View>
      </View>;
    })}
    <View style={[wrap, border, { padding: 12 }]}>
      <Text style={{ ...muted, flexGrow: 1 }}>{label(people.length, "user")} shown</Text>
      {sort !== "grouped" && <Button size="small" label="Group by dealership" onPress={() => { setSort("grouped"); setDesc(false); setOffset(0); }} />}
      {!!offset && <Button label="Previous" onPress={() => setOffset(offset - perPage)} />}
      {offset + perPage < total && <Button label="Next" onPress={() => setOffset(offset + perPage)} />}
    </View>
  </View>;

  return <AdminPage scroll testID="admin-users">
    <PageHeader title="Users & permissions" actions={<>{onExit && <Button label="Back" onPress={onExit} />}
      {tab === "dealers" && <Button label="Find any user" onPress={() => setFinding(true)} />}</>} />
    <View onLayout={e => setWidth(e.nativeEvent.layout.width)} style={{ marginBottom: 18 }}>
      <Tabs label="Account type" value={tab} options={[{ value: "dealers", label: "Dealers & users" }, { value: "admins", label: "Platform admins" }]} onChange={setTab} />
    </View>
    {tab === "admins" ? <PlatformAdmins /> : <View style={{ flexDirection: narrow ? "column" : "row", alignItems: "flex-start", gap: 18 }}>
      {narrow && <Button label={choosing ? "Close dealer network" : "Choose group or dealership"} onPress={() => setChoosing(!choosing)} />}
      {(!narrow || choosing || !org) && networkPanel}
      {directory}
    </View>}
  </AdminPage>;
}
