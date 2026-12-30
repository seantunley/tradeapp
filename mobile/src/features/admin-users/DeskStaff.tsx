import React, { useState } from "react";
import { ScrollView, Text, View } from "react-native";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { authGeneration } from "@/src/context/authGeneration";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import type { DeskRole } from "@/src/navigation/helpdesk";
import { ActionDialog } from "../admin-shell/ActionDialog";
import { Badge, Button, Card, useAdminUi } from "../admin-shell/ui";
import { AdminDetailsDialog, type Details } from "./AdminDetailsDialog";
import { Field } from "./Field";
import { ResetFactorsDialog } from "./ResetFactorsDialog";

const path = "/api/helpdesk/staff";
const roles: Record<DeskRole, string> = { helpdesk_agent: "Agent", helpdesk_manager: "Manager" };
type Staff = Details & { id: string; name: string; email: string; role: DeskRole; active: boolean; version: number };

function AccountDialog({ person, close, saved }: {
  person?: Staff; close: () => void; saved: () => void;
}) {
  const { c } = useAdminUi();
  const [generation] = useState(authGeneration);
  const [role, setRole] = useState<DeskRole>(person?.role ?? "helpdesk_agent");
  const [active, setActive] = useState(person?.active ?? true);
  const [reason, setReason] = useState("");
  const [email, setEmail] = useState(person?.email ?? "");
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [password, setPassword] = useState("");
  const moved = !!person && email.trim().toLowerCase() !== person.email.toLowerCase();
  const ready = !!reason.trim() && email.includes("@") && (person ? moved || person.role !== role || person.active !== active :
    !!first.trim() && !!last.trim() && password.length >= 12);
  async function submit(asked: number) {
    const changes = { role, reason: reason.trim() };
    if (person) {
      await apiFetch(path + "/" + encodeURIComponent(person.id), {
        method: "PUT", generation: asked, body: JSON.stringify({ ...changes, active, version: person.version, ...(moved && { email: email.trim() }) }),
      });
    } else {
      await apiFetch(path, { method: "POST", generation: asked, body: JSON.stringify({
        ...changes, email: email.trim(), first_name: first.trim(), last_name: last.trim(), password,
      }) });
    }
    toast.success(person ? "Helpdesk access updated" : "Helpdesk account added");
    saved();
  }
  return <ActionDialog visible testPrefix="desk-access" generation={generation} run={submit} onClose={close}
    title={person ? "Manage " + person.name : "Add helpdesk user"} confirmLabel={person ? "Save access" : "Add user"}
    confirmDisabled={!ready} note="A security operator must confirm with a recent passkey or authenticator code.">
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 10 }}>
      {person ? <>
        <Field label="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none"
          testID="desk-email" hint={moved ? "They are signed out and sign in with this address. Password links sent to the old one stop working." : "The address they sign in with."} />
        <Button label={active ? "Access enabled · Disable" : "Access disabled · Enable"}
          variant={active ? "secondary" : "danger"} onPress={() => setActive(!active)} />
      </> : <>
        <View style={{ flexDirection: "row", gap: 10 }}>
          <View style={{ flex: 1 }}><Field label="First name" accessibilityLabel="First name" value={first} onChangeText={setFirst} maxLength={80} /></View>
          <View style={{ flex: 1 }}><Field label="Last name" accessibilityLabel="Last name" value={last} onChangeText={setLast} maxLength={80} /></View>
        </View>
        <Field label="Email" accessibilityLabel="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" />
        <Field label="Initial password" accessibilityLabel="Initial password" secureTextEntry value={password} onChangeText={setPassword}
          autoComplete="new-password" hint="Use at least 12 characters. Share privately. Two-factor setup is required at sign-in." />
      </>}
      <View style={{ flexDirection: "row", gap: 8 }}>
        {(Object.keys(roles) as DeskRole[]).map(r => <Button key={r} label={roles[r]}
          variant={role === r ? "primary" : "secondary"} onPress={() => setRole(r)} />)}
      </View>
      <Text style={{ color: c.textSecondary }}>{role === "helpdesk_agent"
        ? "Agents can claim unassigned tickets and work their own queue."
        : "Managers can assign any ticket and send reviewed bug reports or feature requests to GitHub."}</Text>
      <Field label="Reason" accessibilityLabel="Reason" value={reason} onChangeText={setReason} placeholder="Recorded in the audit trail" />
    </ScrollView>
  </ActionDialog>;
}

const directory = (): Promise<{ staff: Staff[] }> => apiFetch(path);

/** Only mounted by the security operator. Do not prefetch the directory on cockpit startup. */
export function DeskStaff() {
  const [revision, setRevision] = useState(0);
  return <Directory key={revision} refresh={() => setRevision(n => n + 1)} />;
}

function Directory({ refresh }: { refresh: () => void }) {
  const { c } = useAdminUi();
  const [people, setPeople] = useState<Staff[]>([]);
  const [dialog, setDialog] = useState<{ person?: Staff }>();
  const [editing, setEditing] = useState<Staff>();
  const [factors, setFactors] = useState<Staff>();
  const [error, setError] = useState(false);
  const loading = useLoadOnOpen(directory, {
    apply: data => { setPeople(data.staff); setError(false); },
    fail: () => { setPeople([]); setError(true); },
  });
  return <Card title="Helpdesk staff" description="A separate workspace and ticket alerts. No dealer or admin access."
    actions={<Button label="Add helpdesk user" onPress={() => setDialog({})} />}>
    {loading ? <Text style={{ color: c.textSecondary }}>Loading staff…</Text> :
      error ? <Button label="Retry loading staff" onPress={refresh} /> :
        people.length === 0 ? <Text style={{ color: c.textSecondary }}>No helpdesk users yet.</Text> :
          people.map(p => <View key={p.id} style={{ paddingVertical: 12, borderTopColor: c.border, borderTopWidth: 1,
            flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
            <View style={{ flex: 1, minWidth: 160 }}>
              <Text style={{ color: c.text, fontWeight: "600" }}>{p.name}</Text>
              <Text style={{ color: c.textSecondary }}>{p.email}</Text>
            </View>
            <Text style={{ color: c.text }}>{roles[p.role]}</Text>
            <Badge label={p.active ? "Enabled" : "Disabled"} tone={p.active ? "ok" : "neutral"} />
            <Button label="Edit" accessibilityLabel={"Edit " + p.name} testID={"desk-edit-" + p.id} onPress={() => setEditing(p)} />
            <Button label="Manage" accessibilityLabel={"Manage " + p.name} onPress={() => setDialog({ person: p })} />
            <Button label="Reset two-factor" accessibilityLabel={"Reset two-factor for " + p.name} testID={"desk-factors-" + p.id} onPress={() => setFactors(p)} />
          </View>)}
    {dialog && <AccountDialog person={dialog.person} close={() => setDialog(undefined)} saved={refresh} />}
    {factors && <ResetFactorsDialog person={factors} onClose={() => setFactors(undefined)} />}
    {editing && <AdminDetailsDialog target={editing} onClose={() => setEditing(undefined)} onSaved={refresh} />}
  </Card>;
}
