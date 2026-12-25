/**
 * Cockpit > Accounts (#1081): one place for dealerships, their people and the platform's admins. Replaces the separate
 * Dealers and Users & permissions screens and the old dealer management cards behind them.
 *
 * Tab one, Dealer network: groups and independent dealerships on the left; a dealership's people on the right, grouped
 * by dealership when a whole group is open. Choosing a person opens their one page with every action (PersonPage).
 * Tab two, Admins and platform users: the admins, and the signed-in admin's own sign-in.
 * Tabs three and four (owner, 17 Dec 2026, #1290): Applications (access requests) and Performance (the network's
 * valuations and outcomes). Each reads only while its tab is open.
 *
 * Reads stay bounded: the network a page at a time, people 40 at a time, a person's dealership roster only when
 * their page opens, and manager choices only while the Dealer groups editor is open.
 */
import React, { useCallback, useEffect, useState } from "react";
import { Pressable, Switch, Text, useWindowDimensions, View } from "react-native";
import Building from "lucide-react-native/icons/building-2";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Plus from "lucide-react-native/icons/plus";
import UserPlus from "lucide-react-native/icons/user-plus";
import Eye from "lucide-react-native/icons/eye";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { useDialog } from "@/src/components/feedback/dialog";
import { toast } from "@/src/components/feedback/toast";
import EditDealershipDetailsModal from "@/src/components/EditDealershipDetailsModal";
import { emptyDealershipForm, useDealers } from "@/src/features/dealers/useDealers";
import { CreateDealershipModal } from "@/src/features/dealers/sections/CreateDealershipModal";
import { InviteUserModal } from "@/src/features/dealers/sections/InviteUserModal";
import { DealerGroupsModal } from "@/src/features/dealers/sections/DealerGroupsModal";
import { AdminPage, Badge, Button, Card, PageHeader, Tabs, useAdminUi } from "../admin-shell/ui";
import { RegionalManagersPanel } from "../admin-dealers/RegionalManagersPanel";
import { RegionalAnalytics } from "../admin-dealers/RegionalAnalytics";
import PlatformAdmins from "./PlatformAdmins";
import { Applications } from "./Applications";
import { PersonPage } from "./PersonPage";
import { SearchBox } from "./SearchBox";
import { YourSignIn } from "./YourSignIn";
import { openDealershipDocuments } from "./VerificationDocuments";
import { job, label, live, reasons, useRead, useSearch, type Network, type Organisation, type Person, type Site, type Team } from "./access";

const columns = [
  ["name", "Person", 1.6], ["base", "Dealership", 1.15], ["access", "Regional reporting", 1.2], ["status", "Status", 0.75],
] as const;
const row = { flexDirection: "row", alignItems: "center", gap: 10 } as const;
const wrap = { ...row, flexWrap: "wrap" } as const;
const perPage = 40;
const STATUS_TONE = { active: "ok", invited: "info", suspended: "warn", archived: "neutral" } as const;
const capital = (s = "") => s.charAt(0).toUpperCase() + s.slice(1);
const heads = (n: number) => (n === 1 ? "1 person" : n + " people");

/** Read just the options used by the group editor. Closing it aborts both reads and discards the choices. */
function GroupChoices({ close }: { close: () => void }) {
  const sites = useRead<{ dealerships: { id: string; name: string }[] }>("/api/admin/dealerships?brief=true");
  const managers = useRead<{ dealers: { id: string; email: string }[] }>("/api/admin/dealers?group_choices=true");
  return <DealerGroupsModal visible onClose={close} choicesFailed={!!sites.error || !!managers.error}
    dealerships={sites.data?.dealerships ?? []} dealers={managers.data?.dealers ?? []} />;
}

/** Search everyone in the dealer network; a result opens that person's page. */
function FindPerson({ close, open }: { close: () => void; open: (org: Organisation, person: Person) => void }) {
  const { c } = useAdminUi();
  const [term, setTerm] = useState("");
  const [offset, setOffset] = useState(0);
  const [retry, setRetry] = useState(0);
  const q = useSearch(term);
  const { data, error } = useRead<Team>("/api/admin/people?role=network&limit=" + perPage + "&offset=" + offset + "&q=" + q, retry);
  return <AdminPage scroll testID="accounts-find">
    <View style={{ alignItems: "flex-start", marginBottom: 12 }}><Button label="←  Back to accounts" variant="ghost" onPress={close} /></View>
    <PageHeader title="Find a person" description="Search every group, dealership and group office. Admins are on the Admins and platform users tab." />
    <SearchBox value={term} hint="Search by name or email" set={v => { setTerm(v); setOffset(0); }} />
    {error ? <View style={wrap}><Text accessibilityRole="alert" style={{ color: c.danger }}>{error}</Text>
      <Button label="Retry" onPress={() => setRetry(n => n + 1)} /></View> :
      <Text style={{ color: c.textSecondary, paddingVertical: 16 }}>{data ? heads(data.total) : "Searching…"}</Text>}
    {data?.people.map(p => {
      const home = p.destinations?.[0];
      return <Pressable key={p.id} accessibilityRole="button" accessibilityLabel={"Open " + p.name} disabled={!home}
        onPress={() => home && open(home, p)}
        style={({ hovered }: { hovered?: boolean }) => [wrap, { borderTopWidth: 1, borderColor: c.border, paddingVertical: 14, paddingHorizontal: 8,
          backgroundColor: hovered && home ? c.surface : undefined }]}>
        <View style={{ flexGrow: 1, flexBasis: 220, gap: 4 }}>
          <Text style={{ color: c.text, fontWeight: "600" }}>{p.name}</Text>
          <Text selectable style={{ color: c.textSecondary }}>{p.email}</Text>
        </View>
        <View style={{ flexGrow: 1, flexBasis: 160, gap: 4 }}>
          <Text style={{ color: c.text }}>{p.base}</Text>
          <Text style={{ color: c.textSecondary }}>{p.office ? "Regional manager" : job(p.manager, p.cover)} · {capital(p.status)}</Text>
        </View>
        {home ? <ChevronRight size={18} color={c.textSecondary} /> : <Text style={{ color: c.textSecondary }}>No dealership</Text>}
      </Pressable>;
    })}
    <View style={wrap}>
      {offset > 0 && <Button label="Previous" onPress={() => setOffset(offset - perPage)} />}
      {!!data && offset + perPage < data.total && <Button label="Next" onPress={() => setOffset(offset + perPage)} />}
    </View>
  </AdminPage>;
}

type Page =
  | { kind: "find" } | { kind: "add" }
  | { kind: "person"; person: Person } | { kind: "reporting"; person: Person | "new" };

/** A person opened from their address, for instance after a refresh: read that one person, then show their page. */
function PersonByAddress({ id, found, back }: { id: string; found: (org: Organisation, person: Person) => void; back: () => void }) {
  const { c } = useAdminUi();
  const { data, error } = useRead<Team>("/api/admin/people?role=network&limit=1&person_id=" + encodeURIComponent(id));
  const person = data?.people.find(p => p.id === id);
  const home = person?.destinations?.[0];
  useEffect(() => { if (person && home) found(home, person); }, [person, home]); // eslint-disable-line react-hooks/exhaustive-deps -- once per answer
  return <AdminPage scroll testID="person-by-address">
    <View style={{ alignItems: "flex-start", marginBottom: 12 }}><Button label="←  Back to accounts" variant="ghost" onPress={back} /></View>
    <Text accessibilityRole={error ? "alert" : undefined} style={{ color: error ? c.danger : c.textSecondary }}>
      {error || (data && !home ? "This person is no longer in the dealer network." : "Loading…")}</Text>
  </AdminPage>;
}

export default function AdminUsersScreen({ onExit, address }: {
  onExit?: () => void;
  /** The open person in the page's address, and how to change it. */
  address?: { person: string | null; open: (id: string | null) => void };
}) {
  const { c } = useAdminUi();
  const dlg = useDialog();
  const [tab, setTab] = useState<"network" | "admins" | "applications" | "performance">("network");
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
  const [kept, setPage] = useState<Page>();
  // With an address, it decides who is open: a kept page about someone else, or about nobody any more, isn't shown.
  // `arrived`: the person the address has named. Until it does, a page just opened (or a manager just invited) stays.
  const [arrived, setArrived] = useState<string | null>(null);
  const about = kept && "person" in kept && kept.person !== "new" ? kept.person.id : null;
  const wanted = address?.person ?? null;
  const page = address && about && about !== wanted && (wanted || arrived === about) ? undefined : kept;
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [editingSite, setEditingSite] = useState<Site>();
  const [switching, setSwitching] = useState(false);
  const [revision, refresh] = useState(0);
  const [width, setWidth] = useState(0);
  const { width: windowWidth } = useWindowDimensions();
  const narrow = (width || windowWidth) < 945;
  const stacked = (width || windowWidth) < 710;
  const changed = useCallback(() => refresh(n => n + 1), []);
  const forms = useDealers(changed); // a new dealership or person re-reads this page's lists
  // Kept on while a person, their reporting or "Add a person" is open: those pages use the dealership list, and an
  // unchanged address is not read again.
  const listing = tab === "network" && (!page || ["add", "person", "reporting"].includes(page.kind));
  const query = useSearch(networkTerm);
  const search = useSearch(term);
  const network = useRead<Network>(listing ? "/api/admin/access-network?offset=" + networkOffset + "&q=" + query : "", revision);
  const org = selected ?? network.data?.items?.[0];
  const group = org?.kind === "group";
  const target = org?.kind === "unassigned" ? "unassigned=true" : (group ? "group_id=" : "independent_id=") + encodeURIComponent(org?.id ?? "");
  const team = useRead<Team>(listing && org ? "/api/admin/people?" + target +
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
  if (wanted && wanted === about && arrived !== wanted) setArrived(wanted);
  if (!wanted && arrived) { setArrived(null); setPage(undefined); changed(); } // closed, on the page or by the browser's Back: the lists are read again
  const close = () => {
    if (address && arrived) { address.open(null); return; }
    setPage(undefined);
    changed();
  };
  const choose = (o: Organisation, site?: Site) => {
    setSelected(o); setBranch(site); setChoosing(false); setTerm(""); setView("all"); setOffset(0); setSort("grouped"); setDesc(false);
  };
  const invite = (site: Site) => forms.setInvitingDealership({ id: site.id, name: site.name });
  const createDealership = () => {
    forms.setNewDealershipError(null);
    forms.setNewDealershipForm(emptyDealershipForm());
    forms.setCreatingDealership(true);
  };
  const show = (p: Person) => setPage(p.office ? { kind: "reporting", person: p } : { kind: "person", person: p });
  const open = (p: Person) => { show(p); address?.open(p.id); };
  const switchSite = async (site: Site) => {
    const asked = authGeneration(); // the session the switch was decided under, before the confirmation
    const on = !live(site);
    if (!on && !(await dlg.confirm({ title: "Switch off " + site.name + "?", destructive: true, confirmLabel: "Switch off",
      message: "None of its people can sign in until it is switched on again. Its cars and covers stay as they are." }))) return;
    if (asked !== authGeneration()) return;
    setSwitching(true);
    try {
      await apiFetch(`/api/admin/dealerships/${site.id}`, { method: "PATCH", body: JSON.stringify({ active: on }), generation: asked });
      if (asked !== authGeneration()) return;
      toast.success(on ? site.name + " is switched on" : site.name + " is switched off",
        on ? "Its people can sign in again." : "None of its people can sign in.");
      changed();
    } catch (e: any) {
      if (asked === authGeneration()) toast.error("Couldn't change the dealership", e?.message || "Please try again.");
    } finally {
      setSwitching(false);
    }
  };

  // The forms float over every sub-page, so "New dealership" then "Add first person" is one flow.
  const modals = <>
    <CreateDealershipModal view={forms} />
    <InviteUserModal view={forms} />
    <EditDealershipDetailsModal open={!!editingSite} onClose={() => setEditingSite(undefined)}
      dealership={editingSite ? { id: editingSite.id, name: editingSite.name } : null} onSaved={changed} />
    {groupsOpen && <GroupChoices close={() => { setGroupsOpen(false); changed(); }} />}
  </>;

  if (wanted && about !== wanted) return <PersonByAddress key={wanted} id={wanted} back={() => address?.open(null)}
    found={(o, p) => { choose(o); show(p); }} />;
  if (page?.kind === "find") return <>{modals}<FindPerson close={() => setPage(undefined)} open={(o, p) => { choose(o); open(p); }} /></>;
  if (page?.kind === "person") {
    const home = sites.find(s => s.id === page.person.dealership_id);
    return <>{modals}<PersonPage key={page.person.id} person={page.person} site={home} onChanged={changed}
      back={{ label: "Back to " + (current?.name || org?.name || "accounts"), go: close }}
      onReporting={(now) => org && setPage({ kind: "reporting", person: now })} /></>;
  }
  // The saved account replaces the one this page opened with, so the person page and a second Change show what was
  // saved, with its new scope version (#1084 review).
  if (page?.kind === "reporting" && org) return <RegionalManagersPanel org={org} sites={sites} initial={page.person}
    onSaved={(saved) => { setPage({ kind: "reporting", person: saved }); if (wanted !== saved.id) address?.open(saved.id); }}
    onClose={() => page.person !== "new" && !page.person.office ? setPage({ kind: "person", person: page.person }) : close()} />;
  if (page?.kind === "add" && org) return <>{modals}<AdminPage scroll><PageHeader title="Add a person" description={"Where will this person work in " + org.name + "?"}
    actions={<Button label="Cancel" onPress={close} />} />
    <Card title="A dealership" description="Their home dealership, for day-to-day work.">
      <View style={wrap}>{sites.filter(live).map(s => <Button key={s.id} label={s.name} onPress={() => { setPage(undefined); invite(s); }} />)}</View>
    </Card>
    <Card title="The group office" description="A separate regional account with read-only reports across the group.">
      <Button label="Invite regional manager" testID="invite-regional" onPress={() => setPage({ kind: "reporting", person: "new" })} />
    </Card></AdminPage></>;

  const networkPanel = <View style={[panel, { width: narrow ? "100%" : "24%", padding: 12, gap: 10 }]}>
    <Text style={{ ...muted, fontWeight: "700", letterSpacing: 1 }}>DEALER NETWORK</Text>
    <SearchBox hint="Find a group or dealership" value={networkTerm} set={v => { setNetworkTerm(v); setNetworkOffset(0); }} />
    <View style={wrap}>
      <Button size="small" icon={Plus} label="New dealership" testID="accounts-new-dealership" onPress={createDealership} />
      <Button size="small" label="Dealer groups" testID="accounts-groups" onPress={() => setGroupsOpen(true)} />
    </View>
    {network.error ? <Text style={{ color: c.danger }}>{network.error}</Text> : !network.data ? <Text style={muted}>Loading…</Text> :
      !network.data.items?.length && <Text style={muted}>No matches</Text>}
    {network.data?.items?.map(o => {
      const active = o.id === org?.id && o.kind === org.kind;
      return <View key={o.kind + o.id}>
        <Pressable accessibilityRole="button" onPress={() => { choose(o); if (narrow && o.kind === "group" && !active) setChoosing(true); }}
          style={[row, { padding: 10, borderRadius: 8, backgroundColor: active && !branch ? c.okBg : c.surface }]}>
          <Building size={17} color={active ? c.ok : c.textSecondary} />
          <View style={{ flex: 1, gap: 4 }}><Text style={{ ...title, color: active ? c.ok : c.text }}>{o.name}</Text>
            <Text style={muted}>{o.kind === "group" ? "Group · " + label(o.size, "dealership") : o.kind === "independent" ? "Independent dealership" : "Group office accounts with no group yet"}</Text></View>
        </Pressable>
        {active && group && <View style={{ margin: 8, paddingLeft: 10, borderLeftWidth: 1, borderColor: c.border }}>
          {Array.from(new Set(sites.map(s => s.province || "No province"))).map(province => <View key={province}>
            <Text style={{ ...muted, fontWeight: "600", marginVertical: 8 }}>{province}</Text>
            {sites.filter(s => (s.province || "No province") === province).map(s =>
              <Pressable key={s.id} accessibilityRole="button" onPress={() => choose(o, s)} style={[row, { padding: 9, backgroundColor: branch?.id === s.id ? c.okBg : undefined, borderRadius: 6 }]}>
                <Text style={{ flex: 1, color: branch?.id === s.id ? c.ok : c.text, fontSize: 13 }}>{s.name}{!live(s) && " (off)"}</Text>{s.users != null && <Text style={muted}>{s.users}</Text>}
              </Pressable>)}
          </View>)}
        </View>}
      </View>;
    })}
    <View style={wrap}>{networkOffset > 0 && <Button label="Previous" onPress={() => setNetworkOffset(networkOffset - 30)} />}
      {network.data?.next_offset != null && <Button label="More" onPress={() => setNetworkOffset(network.data!.next_offset!)} />}</View>
  </View>;

  const section = (p: Person) => p.external_reader ? "Also able to view " + current?.name : p.base || "No dealership";
  const dealershipBar = current && <View style={[wrap, border, { padding: 14, gap: 12, backgroundColor: c.background }]}>
    <View style={[row, { flexGrow: 1 }]}>
      <Text style={muted}>Dealership</Text>
      <Switch accessibilityLabel={live(current) ? "Switch off " + current.name : "Switch on " + current.name} testID="accounts-site-active"
        value={live(current)} disabled={switching || !!current.archived_at} onValueChange={() => void switchSite(current)} />
      <Text style={{ ...muted, color: live(current) ? c.ok : c.warn }}>{current.archived_at ? "Archived" : live(current) ? "On, its people can sign in" : "Off, nobody can sign in"}</Text>
    </View>
    <Button size="small" label="Verification documents" testID="accounts-site-documents" onPress={() => void openDealershipDocuments(dlg, current)} />
    <Button size="small" label="Edit dealership details" testID="accounts-site-edit" onPress={() => setEditingSite(current)} />
  </View>;

  const directory = org && <View style={[panel, { flex: narrow ? undefined : 1, width: narrow ? "100%" : undefined, minWidth: 0 }]}>
    <View style={{ padding: 16, gap: 14 }}>
      <View style={wrap}>
        <View style={{ padding: 10, backgroundColor: c.okBg, borderRadius: 10 }}><Building size={22} color={c.ok} /></View>
        <View style={{ flexGrow: 1, flexBasis: 140, gap: 4 }}>
          <Text style={{ ...title, fontSize: 20 }}>{current?.name || org.name}</Text>
          <Text style={muted}>{branch ? org.name + " · " : group ? label(sites.length, "dealership") + " · " : ""}{team.data ? heads(total) : "Loading…"}</Text>
        </View>
        {org.kind !== "unassigned" && <Button label="Add person" icon={UserPlus} variant="primary" testID="accounts-add-person" disabled={!team.data || (!!current && !live(current))}
          onPress={() => current ? invite(current) : setPage({ kind: "add" })} />}
      </View>
      <View style={wrap}>
        <View style={{ flexGrow: 1, flexBasis: 185 }}><SearchBox hint="Search people by name or email" value={term} set={v => { setTerm(v); setOffset(0); }} /></View>
        {group && <View style={wrap} accessibilityRole="tablist" accessibilityLabel="Show people">
          {Object.entries({ all: "Everyone", home: "Dealership", office: "Group office", reporting: "Regional reporting" }).map(([key, name]) =>
            <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: key === view }} aria-selected={key === view}
              style={{ paddingVertical: 9, paddingHorizontal: 7, backgroundColor: key === view ? c.okBg : undefined, borderRadius: 6 }}
              onPress={() => { setView(key); setOffset(0); }}>
              <Text style={{ ...muted, color: key === view ? c.ok : c.textSecondary, fontWeight: "600" }}>{name}</Text>
            </Pressable>)}
        </View>}
      </View>
    </View>
    {dealershipBar}
    <View style={[wrap, border, { paddingHorizontal: 14, backgroundColor: c.background }]}>
      {columns.map(([key, name, flex]) => <Pressable key={key} accessibilityRole="button" accessibilityLabel={"Sort by " + name}
        style={{ paddingVertical: 12, flex: stacked ? undefined : flex }} onPress={() => {
          setOffset(0); setDesc(sort === key && !desc); setSort(key);
        }}><Text style={{ ...muted, fontWeight: "600" }}>{name}{sort === key ? desc ? " ↓" : " ↑" : ""}</Text></Pressable>)}
      {!stacked && <View style={{ width: 24 }} />}
    </View>
    {team.error ? <View style={{ padding: 16, gap: 8 }}><Text style={{ color: c.danger }}>{team.error}</Text>
      <Button label="Refresh" onPress={() => { choose(org); changed(); }} /></View> :
      !people.length && <Text style={{ ...muted, padding: 18 }}>{team.data ? "Nobody here yet. Use Add person." : "Loading people…"}</Text>}
    {people.map((p, i) => {
      const count = group && p.reporting_group_id === org.id ? sites.filter(s => reasons(s, p).length).length : 0;
      const via = current && p.external_reader ? reasons(current, p).join(" · ") : "Regional reporting";
      const access = p.group_name ? "Group manager · " + p.group_name : job(p.manager, p.cover);
      const other = !!p.reporting_group_id && p.reporting_group_id !== org.id;
      return <View key={p.id}>
        {sort === "grouped" && (!i || section(people[i-1]) !== section(p)) &&
          <Text style={[border, { backgroundColor: c.bg, color: c.textSecondary, fontWeight: "600", padding: 11, fontSize: 12 }]}>{section(p)}</Text>}
        <Pressable accessibilityRole="button" accessibilityLabel={"Open " + p.name} testID={"access-" + p.id} onPress={() => open(p)}
          style={({ hovered }: { hovered?: boolean }) => [border, { flexDirection: stacked ? "column" : "row", alignItems: stacked ? "stretch" : "center", padding: 14, gap: 10,
            backgroundColor: hovered ? c.background : undefined }]}>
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
              <Text style={muted}>{other ? "Reports in another group" : "Off"}</Text>}
          </View>
          <View style={{ flex: stacked ? undefined : 0.75, alignItems: "flex-start" }}>
            <Badge label={capital(p.status)} tone={STATUS_TONE[p.status]} />
          </View>
          {!stacked && <ChevronRight size={18} color={c.textSecondary} />}
        </Pressable>
      </View>;
    })}
    <View style={[wrap, border, { padding: 12 }]}>
      <Text style={{ ...muted, flexGrow: 1 }}>{heads(people.length)} shown</Text>
      {sort !== "grouped" && <Button size="small" label="Group by dealership" onPress={() => { setSort("grouped"); setDesc(false); setOffset(0); }} />}
      {!!offset && <Button label="Previous" onPress={() => setOffset(offset - perPage)} />}
      {offset + perPage < total && <Button label="Next" onPress={() => setOffset(offset + perPage)} />}
    </View>
  </View>;

  return <AdminPage scroll testID="admin-users">
    {modals}
    <PageHeader title="Accounts" description="Dealerships, the people in them, and the platform's admins."
      actions={<>{onExit && <Button label="Back" onPress={onExit} />}
        {tab === "network" && <Button label="Find a person" testID="accounts-find-person" onPress={() => setPage({ kind: "find" })} />}</>} />
    <View onLayout={e => setWidth(e.nativeEvent.layout.width)} style={{ marginBottom: 18 }}>
      <Tabs label="Accounts" value={tab} onChange={setTab}
        options={[{ value: "network", label: "Dealer network", testID: "accounts-tab-network" }, { value: "admins", label: "Admins and platform users", testID: "accounts-tab-admins" },
          { value: "applications", label: "Applications", testID: "accounts-tab-applications" }, { value: "performance", label: "Performance", testID: "accounts-tab-performance" }]} />
    </View>
    {tab === "admins" ? <View style={{ gap: 32 }}><PlatformAdmins /><YourSignIn /></View> :
      tab === "applications" ? <Applications /> :
      tab === "performance" ? <RegionalAnalytics /> :
      <View style={{ flexDirection: narrow ? "column" : "row", alignItems: "flex-start", gap: 18 }}>
        {narrow && <Button label={choosing ? "Close dealer network" : "Choose group or dealership"} onPress={() => setChoosing(!choosing)} />}
        {(!narrow || choosing || !org) && networkPanel}
        {directory}
      </View>}
  </AdminPage>;
}
