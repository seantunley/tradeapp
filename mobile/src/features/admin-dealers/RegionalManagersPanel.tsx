import React, { useState } from "react";
import { Pressable, Text, TextInput, View, useWindowDimensions } from "react-native";
import Eye from "lucide-react-native/icons/eye";
import Check from "lucide-react-native/icons/circle-check";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { ActionDialog } from "../admin-shell/ActionDialog";
import { toast } from "@/src/components/feedback/toast";
import { AdminPage, Badge, Button, Card, PageHeader, useAdminUi } from "../admin-shell/ui";
import { AdminDetailsDialog, type Details } from "../admin-users/AdminDetailsDialog";
import { Field } from "../admin-users/Field";
import { ResetFactorsDialog } from "../admin-users/ResetFactorsDialog";
import { job, label, live, reasons, useRead, useSearch, type Mode, type Organisation, type Person, type Site, type Team } from "../admin-users/access";

const root = "/api/admin/regional-managers";
const modes: Record<Mode, string> = { none: "Off", province: "By province", direct: "Specific dealerships", group: "Entire group" };
const NOT_SENT = "Email delivery failed. Check the address, then use Send the link again.";
const toggle = (ids: string[], id: string) => ids.includes(id) ? ids.filter(k => k !== id) : [...ids, id];
const row = { flexDirection: "row", alignItems: "center", gap: 10 } as const;
const wrap = { ...row, flexWrap: "wrap", gap: 8 } as const;
/** `run` gets the session the change is authorised under (ActionDialog, including a completed step-up). */
type Confirmation = { title: string; message: string; run: (generation: number) => Promise<void> };

function Choice({ name, active, disabled, pick, radio }: {
  name: string; active: boolean; disabled?: boolean; pick: () => void; radio?: boolean;
}) {
  const { c } = useAdminUi();
  return <Pressable accessibilityRole={radio ? "radio" : "checkbox"} accessibilityLabel={name}
    accessibilityState={{ checked: active, disabled }} aria-checked={active} onPress={pick} disabled={disabled}
    style={[row, { flexGrow: 1, padding: 11, borderWidth: 1, borderRadius: 8, opacity: disabled ? 0.55 : 1,
      borderColor: active ? c.ok : c.border, backgroundColor: active ? c.okBg : c.surface }]}>
    <View style={{ width: 16, height: 16, backgroundColor: active ? c.ok : c.bg, borderWidth: 1, borderColor: active ? c.ok : c.textSecondary,
      borderRadius: radio ? 9 : 3, alignItems: "center", justifyContent: "center" }}>
      {active && <Text style={{ color: c.bg, fontSize: 11, fontWeight: "700" }}>{radio ? "●" : "✓"}</Text>}
    </View><Text style={{ color: c.text, fontSize: 13, flexShrink: 1 }}>{name}</Text>
  </Pressable>;
}

/** A group-office account, or a dealer's regional reporting. A dealer's own permissions, sign-in and status are on
 *  their person page (Accounts, #1081), so they are changed in one place only. */
export function RegionalManagersPanel({ org, sites, initial, onClose, onSaved }: {
  org: Organisation; sites: Site[]; initial: Person | "new"; onClose: () => void;
  /** The account as invited, or as confirmed by a save (new scope version), so the page behind this one shows it
   *  (#1084 review) and the address names it (#1536). */
  onSaved?: (person: Person) => void;
}) {
  const { c } = useAdminUi();
  const [user, setUser] = useState<Person | null>(initial === "new" ? null : initial);
  const [form, setForm] = useState({ first_name: "", last_name: "", email: "" });
  const [confirm, setConfirm] = useState<Confirmation>();
  const [editing, setEditing] = useState<Details>();
  const [factors, setFactors] = useState(false);
  const [email, setEmail] = useState<string>(); // the sign-in address being typed, while its dialog is open
  const manager = !!user?.manager;
  const cover = !!user?.cover;
  const [mode, setMode] = useState<Mode>(user?.reporting_group_id ? user.mode : "none");
  const [selected, setSelected] = useState(user?.reporting_group_id ? user.provinces : []);
  const [extra, setExtra] = useState(user?.reporting_group_id ? user.direct : []);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [width, setWidth] = useState(0);
  const [find, setFind] = useState("");
  const [chosen, setChosen] = useState<{ id: string; name: string }>();
  const [start, setStart] = useState(0);
  const search = useSearch(find);
  const unassigned = org.kind === "unassigned";
  const groups = useRead<{ groups: Organisation[]; next_offset: number | null }>(unassigned && !chosen ?
    "/api/admin/dealer-directory/hierarchy?q=" + search + "&offset=" + start : "");
  const team = useRead<Team>(chosen ? "/api/admin/people?limit=1&group_id=" + encodeURIComponent(chosen.id) : "");
  const group = org.kind === "group" ? org : chosen;
  const members = chosen ? team.data?.sites ?? [] : sites;
  const home = user && !user.office ? sites.find(s => s.id === user.dealership_id) : undefined;
  const window = useWindowDimensions();
  const wide = (width || window.width) > 885;
  const suspended = user?.status === "suspended";
  const lock = busy || suspended;
  const provinces = mode === "province" ? selected : [];
  const direct = mode === "direct" || mode === "province" ? extra : [];
  const options = Array.from(new Set([...members.map(s => s.province).filter((p): p is string => !!p), ...selected]));
  const matches = members.map(s => ({ ...s, via: reasons(s, { mode, direct, provinces }) })).filter(s => s.via.length);
  const invalid = (mode === "province" && !provinces.length) || (mode === "direct" && !direct.length);
  const dirty = user && (manager !== user.manager || cover !== user.cover || mode !== user.mode || !!chosen && chosen.id !== user.reporting_group_id && user.office ||
    direct.join() !== user.direct.join() || provinces.join() !== user.provinces.join());
  const heading = { fontWeight: "700", fontSize: 16, color: c.text } as const;
  const note = { fontSize: 13, lineHeight: 19, color: c.textSecondary };
  const section = { borderColor: c.border, borderTopWidth: 1, padding: 18, gap: 12 };

  function leave(destination: () => void) {
    if (!dirty && (user || !Object.values(form).some(Boolean))) return destination();
    setConfirm({ title: "Discard changes?", message: "Your unsaved changes will be lost.", run: async () => destination() });
  }

  function invite() {
    setConfirm({ title: "Confirm invitation", message: "Invite " + form.email + " to " + org.name + " group office? Reporting starts off.",
      run: async (generation) => {
        const result = await apiFetch(root, { method: "POST", body: JSON.stringify({ ...form, group_id: org.id }), generation });
        if (generation !== authGeneration()) return; // answered under another session: shown nowhere
        const invited = { ...result, name: form.first_name + " " + form.last_name, office: true, status: "invited", mode: "none", manager: false,
          cover: false, provinces: [], direct: [], reporting_group_id: org.id, base: "Group office" };
        setUser(invited);
        onSaved?.(invited);
        setMessage(result.invitation_sent ? "Invitation sent. The link expires in 30 minutes. Choose reporting access below."
          : NOT_SENT);
      } });
  }

  async function edit(person: Person) { // the list carries only a full name, so the parts are read when they're needed
    setBusy(true); setError("");
    try {
      const { dealer_info: d } = await apiFetch(root + "/" + encodeURIComponent(person.id));
      setEditing({ first_name: d?.first_name ?? "", last_name: d?.last_name ?? "", phone: d?.phone ?? "" });
    } catch (e: any) { setError(e.message || "Couldn't open their details"); }
    finally { setBusy(false); }
  }

  async function saveEmail(person: Person, address: string, generation: number) {
    const result = await apiFetch(root + "/" + encodeURIComponent(person.id) + "/email",
      { method: "PUT", body: JSON.stringify({ email: address, scope_version: person.scope_version }), generation });
    if (generation !== authGeneration()) return; // a late answer under another session changes nothing here
    const saved = { ...person, email: result.email, scope_version: result.scope_version };
    setUser(saved);
    onSaved?.(saved);
    setMessage("Email changed. They sign in with " + result.email + " from now on." +
      (person.status === "invited" ? " The invitation link sent before no longer works: use Send the link again." : ""));
  }

  function resend(person: Person) {
    setConfirm({ title: "Send the link again?",
      message: person.email + " gets a new link to set their password. It works once, for 30 minutes. The link sent before stops working.",
      run: async (generation) => {
        let result;
        try {
          result = await apiFetch(root + "/" + encodeURIComponent(person.id) + "/invitation",
            { method: "POST", body: JSON.stringify({ scope_version: person.scope_version }), generation });
        } catch (e: any) {
          if (e?.status !== 409 || generation !== authGeneration()) throw e;
          toast.error("Nothing was sent", undefined, e.message); // changed since this page opened: closing it reads the list again
          onClose();
          return;
        }
        if (generation === authGeneration()) setMessage(result.invitation_sent ? "Invitation sent to " + person.email + ". The link expires in 30 minutes." : NOT_SENT);
      } });
  }

  function changeStatus(person: Person) {
    setConfirm({ title: suspended ? "Restore account" : "Suspend account",
      message: suspended ? "Restore sign-in and existing assignments for " + person.email + "?" :
        "Sign out " + person.email + " and cancel any pending invitation?",
      run: async () => {
        await apiFetch(root + "/" + encodeURIComponent(person.id) + "/status",
          { method: "PUT", body: JSON.stringify({ active: suspended, scope_version: person.scope_version }) });
        onClose();
      } });
  }

  async function review() {
    if (!user || lock || invalid) return;
    setBusy(true); setError(""); setMessage("");
    const request = { group_id: group?.id, mode, provinces, dealership_ids: direct, scope_version: user.scope_version };
    const update = home && (manager !== user.manager || cover !== user.cover) ? {
      dealership_id: home.id, manager, cover, previous_manager: user.manager, previous_cover: user.cover,
    } : undefined;
    try {
      const preview = await apiFetch(root + "/preview", { method: "POST", body: JSON.stringify(request) });
      if (preview.dealership_count !== matches.length) {
        setError("The group changed. Go back and reopen this user to review current dealerships.");
        return;
      }
      const changes = (update ? job(manager, cover) + " at " + home?.name + ". " : "") +
        (group ? "Read-only reporting for " + label(matches.length, "dealership") + " in " + group.name + ". " : "");
      const policy = home && mode !== "none" && user.mode === "none" && !user.manager && !user.group_name
        ? "They must set up two-factor sign-in if needed. Their idle sign-out limit drops from 60 to 30 minutes. " : "";
      setConfirm({ title: "Confirm access", message: user.email + " · " + changes + policy + "Saving replaces current permissions and signs this person out.",
        run: async (generation) => {
          const result = await apiFetch("/api/admin/users/" + encodeURIComponent(user.id) + "/regional-scope",
            { method: "PUT", body: JSON.stringify({ ...request, home: update }), generation });
          if (generation !== authGeneration()) return; // a late answer under another session changes nothing here
          const saved = { ...user, manager, cover, mode, provinces, direct, reporting_group_id: group?.id, scope_version: result.scope_version };
          setUser(saved);
          onSaved?.(saved);
          setMessage("Access saved. This user must sign in again.");
        } });
    } catch (e: any) { setError(e.message || "Could not preview access"); }
    finally { setBusy(false); }
  }

  return <AdminPage scroll testID="regional-editor">
    <View onLayout={e => setWidth(e.nativeEvent.layout.width)} style={{ alignItems: "flex-start", marginBottom: 12 }}>
      <Button label={"←  Back to " + org.name} variant="ghost" onPress={() => leave(onClose)} disabled={busy} />
    </View>
    <PageHeader title={user ? user.name || user.email : "Invite regional manager"}
      description={user ? user.email + " · " + (user.office ? "Group office" : job(user.manager, user.cover)) : org.name + " · The manager sets their own password and verifies their identity."}
      actions={user && <><Button label="Cancel" variant="ghost" disabled={busy} onPress={() => leave(onClose)} />
        <Button label="Review changes" variant="primary" loading={busy} disabled={lock || invalid || !dirty || (unassigned && !team.data)} onPress={() => void review()} /></>} />
    {!!message && <Text accessibilityLiveRegion="polite" style={{ color: c.ok, marginBottom: 12 }}>{message}</Text>}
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
    </View></Card> : <View style={{ flexDirection: wide ? "row" : "column", gap: 20 }}>
      <View style={{ flex: wide ? 1.4 : undefined, minWidth: 0 }}>
        <Card flush>
          <View style={[row, { padding: 18 }]}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ ...heading, fontSize: 20 }}>{home?.name || "Group office"}</Text>
              <Text style={note}>{home ? "Home dealership · " : ""}{group?.name || org.name}</Text>
            </View>
            <Badge label={user.status} tone={suspended ? "warn" : "ok"} />
          </View>
          {unassigned && !chosen && <View style={section}>
            <Text style={heading}>Choose a group office</Text>
            <TextInput value={find} placeholder="Find a group" accessibilityLabel="Find a group" placeholderTextColor={c.textSecondary}
              style={{ color: c.text, padding: 12, borderColor: c.border, borderWidth: 1 }} onChangeText={v => { setStart(0); setFind(v); }} />
            {groups.data?.groups.map(g => <Button key={g.id} label={g.name} onPress={() => setChosen(g)} />)}
            {!!groups.error && <Text style={note}>{groups.error}</Text>}
            {start > 0 && <Button label="Previous" onPress={() => setStart(start - 50)} />}
            {groups.data?.next_offset != null && <Button label="Next" onPress={() => setStart(start + 50)} />}
          </View>}
          {group && <View style={section}>
            <View style={wrap}><Text style={[heading, { flexGrow: 1 }]}>Regional reporting</Text><Badge label="Read-only" tone="info" /></View>
            <Text style={note}>Choose which {group.name} dealerships this person can view.</Text>
            {chosen && <Button label="Change group" disabled={!!user.reporting_group_id} onPress={() => { setChosen(undefined); setMode("none"); setExtra([]); setSelected([]); }} />}
            {!!team.error && <Text style={note}>{team.error}</Text>}
            <View style={wrap}>{(Object.keys(modes) as Mode[]).map(key =>
              <Choice radio key={key} name={modes[key]} active={mode === key} disabled={lock} pick={() => setMode(key)} />)}</View>
            {mode === "province" && <>
              <Text style={{ ...heading, fontSize: 14 }}>Provinces within {group.name}</Text>
              <View style={wrap}>{options.map(p => <Choice key={p} name={p} active={selected.includes(p)} disabled={lock}
                pick={() => setSelected(toggle(selected, p))} />)}</View>
              {!options.length && <Text style={note}>No branches have a province yet. Choose specific dealerships.</Text>}
            </>}
            {(mode === "province" || mode === "direct") && <>
              <Text style={{ ...heading, fontSize: 14 }}>{mode === "direct" ? "Select dealerships" : "Additional dealerships"}</Text>
              <View style={wrap}>
                {members.filter(s => !provinces.includes(s.province || "") || extra.includes(s.id)).map(s =>
                  <Choice key={s.id} name={s.name + (live(s) ? "" : " (inactive)")} active={extra.includes(s.id)}
                    disabled={lock || (!live(s) && !user.direct.includes(s.id))} pick={() => setExtra(toggle(extra, s.id))} />)}
              </View>
            </>}
          </View>}
          {!home && <View style={[section, wrap]}>
            <Button label="Edit details" testID="regional-edit" disabled={busy} onPress={() => void edit(user)} />
            <Button label="Change sign-in email" testID="regional-email" disabled={busy} onPress={() => setEmail(user.email)} />
            <Button label="Reset two-factor" testID="regional-factors" disabled={busy} onPress={() => setFactors(true)} />
            {user.status === "invited" && <Button label="Send the link again" testID="regional-resend" disabled={busy} onPress={() => resend(user)} />}
            <Button label={suspended ? "Restore account" : "Suspend account"} onPress={() => changeStatus(user)} />
          </View>}
        </Card>
      </View>
      <View style={{ flex: wide ? 1 : undefined, minWidth: 0 }}>
        <Card flush>
          <View style={[row, { padding: 18 }]}><Eye color={c.text} size={17} /><Text style={heading}>Access preview</Text></View>
          {home && <View style={{ padding: 18, gap: 5 }}><Text style={heading}>{home.name}</Text>
            <Text style={note}>Day-to-day access · {job(manager, cover)}</Text></View>}
          {group && <><View style={[row, { padding: 16, backgroundColor: c.okBg }]}>
            <Text style={{ ...heading, color: c.ok, fontSize: 32 }}>{suspended ? 0 : matches.length}</Text>
            <View style={{ flex: 1 }}><Text style={{ ...heading, fontSize: 14 }}>Dealerships in reports</Text>
              <Text style={note}>Read-only · {group.name}</Text></View>
          </View>
          {suspended ? <Text style={[note, { padding: 16 }]}>Suspended. Restoring this account will reinstate its reporting assignments.</Text> :
            matches.map(s => <View key={s.id} style={[row, section]}>
              <Check size={16} color={c.ok} />
              <View style={{ flex: 1, gap: 4 }}><Text style={{ ...heading, fontSize: 14 }}>{s.name}</Text><Text style={note}>{s.via.join(" · ")}</Text></View>
            </View>)}
          <Text style={[note, section]}>Only {group.name} is included. Other groups and independent dealerships stay private.</Text></>}
        </Card>
      </View>
    </View>}
    {editing && user && <AdminDetailsDialog target={{ ...editing, id: user.id, name: user.name }} onClose={() => setEditing(undefined)}
      onSaved={d => {
        const saved = { ...user, name: d.first_name.trim() + " " + d.last_name.trim() };
        setUser(saved);
        onSaved?.(saved);
      }} />}
    {email !== undefined && user && <ActionDialog visible testPrefix="regional-email" title={"Change " + user.name + "'s sign-in email"}
      message="They are signed out and sign in with the new address. Password links already sent to the old address stop working."
      note="Needs a passkey or authenticator code used in the last 10 minutes." confirmLabel="Change email"
      confirmDisabled={!email.includes("@") || email.trim().toLowerCase() === user.email.toLowerCase()}
      run={generation => saveEmail(user, email.trim(), generation)} onClose={() => setEmail(undefined)}>
      <Field label="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" testID="regional-email-field" />
    </ActionDialog>}
    {factors && user && <ResetFactorsDialog person={{ id: user.id, name: user.name || user.email }} onClose={() => setFactors(false)} />}
    {confirm && <ActionDialog visible title={confirm.title} testPrefix="regional-confirm"
      message={confirm.message} run={confirm.run} onClose={() => setConfirm(undefined)} />}
  </AdminPage>;
}
