/**
 * Users & permissions (#152): every admin, their two-factor set-up and security operator permission. A security
 * operator can add an admin; any admin can grant or remove the permission for another admin (never themselves).
 * Both need a reason and a passkey or authenticator code in the last 10 minutes (the server enforces it; the dialog
 * asks for it). Locking, unlocking or signing out another admin takes two security operators: ConfirmAction, the same
 * dialog as in Operations > Security, where one approves it and the other does it (#1611).
 */
import React, { useState } from "react";
import { Text, View } from "react-native";
import UserPlus from "lucide-react-native/icons/user-plus";
import Users from "lucide-react-native/icons/users";
import {
  Badge, Button, Card, EmptyState, PageHeader, Table, sortRows, useAdminUi, type Column, type Sort, type Tone,
} from "@/src/features/admin-shell/ui";
import { AddAdminDialog, OperatorDialog } from "./StaffDialogs";
import { AdminDetailsDialog } from "./AdminDetailsDialog";
import { DeskStaff } from "./DeskStaff";
import { ResetFactorsDialog } from "./ResetFactorsDialog";
import { useAdminStaff, type StaffRow } from "./useAdminStaff";
import { toast } from "@/src/components/feedback/toast";
import { sendAction, type SecondPerson, type Target, type UserAction } from "@/src/features/operations/useSecurityData";
import { ConfirmAction } from "@/src/features/operations/views/ConfirmAction";
import { adminDay } from "@/src/features/admin-shell/dates";

const STATUS: Record<StaffRow["status"], [string, Tone]> = {
  active: ["Active", "ok"], locked: ["Locked", "danger"], held: ["On hold", "warn"], inactive: ["Inactive", "neutral"],
};
/** What can be done to another admin in each state. The same actions as Operations > Security, so an approval given there
 *  counts here. */
const SECURITY: Record<StaffRow["status"], [UserAction, string][]> = {
  active: [["lock", "Lock"], ["sign-out", "Sign out"]], locked: [["unlock", "Unlock"]], held: [["release", "Release hold"]], inactive: [],
};

function twoFactor(r: StaffRow): [string, Tone] {
  const parts = [r.two_factor.totp && "Authenticator", r.two_factor.passkeys > 0 && `${r.two_factor.passkeys} passkey${r.two_factor.passkeys > 1 ? "s" : ""}`];
  const set = parts.filter(Boolean).join(" · ");
  return set ? [set, "ok"] : ["Not set up yet", "warn"];
}

export default function PlatformAdmins() {
  const { c } = useAdminUi();
  const { staff, loading, error, reload, addAdmin, setOperator } = useAdminStaff();
  const [sort, setSort] = useState<Sort | null>(null);
  const [adding, setAdding] = useState(false);
  const [desk, setDesk] = useState(false);
  const [target, setTarget] = useState<StaffRow | null>(null);
  const [editing, setEditing] = useState<StaffRow | null>(null);
  const [acting, setActing] = useState<Target | null>(null);
  const [factors, setFactors] = useState<StaffRow | null>(null);
  const act = async (t: Target, reason: string, generation: number, second?: SecondPerson) => {
    toast.success(await sendAction(t, reason, generation, second));
    void reload();
  };

  const columns: Column<StaffRow>[] = [
    { key: "name", label: "Admin", flex: 2, sortValue: (r) => r.name.toLowerCase(), render: (r) => (
      <View>
        <Text style={{ color: c.text, fontWeight: "600" }}>{r.name}{r.me ? "  (you)" : ""}</Text>
        <Text style={{ color: c.textSecondary, fontSize: 12 }}>{r.email}</Text>
      </View>) },
    { key: "two_factor", label: "Two-factor", flex: 1.4, render: (r) => { const [t, tone] = twoFactor(r); return <Badge label={t} tone={tone} />; } },
    { key: "operator", label: "Security operator", flex: 2, sortValue: (r) => (r.security_operator ? 0 : 1), render: (r) => (
      <View style={{ gap: 2 }}>
        <Badge label={r.security_operator ? "Yes" : "No"} tone={r.security_operator ? "info" : "neutral"} testID={`staff-operator-${r.id}`} />
        {r.security_operator && r.operator_granted_by ? (
          <Text style={{ color: c.textSecondary, fontSize: 12 }}>By {r.operator_granted_by}{r.operator_since ? `, ${adminDay(r.operator_since)}` : ""}</Text>
        ) : null}
      </View>) },
    { key: "status", label: "Status", flex: 1, sortValue: (r) => r.status, render: (r) => <Badge label={STATUS[r.status][0]} tone={STATUS[r.status][1]} /> },
    { key: "action", label: "", flex: 2, align: "right", render: (r) => (
      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: 6 }}>
        {r.me ? (
          <Text style={{ color: c.textSecondary, fontSize: 12 }}>Another admin changes your permission</Text>
        ) : (
          <Button size="small" testID={`staff-toggle-${r.id}`} label={r.security_operator ? "Remove operator" : "Make operator"}
            variant={r.security_operator ? "ghost" : "secondary"} onPress={() => setTarget(r)} />)}
        {r.me ? null : SECURITY[r.status].map(([action, label]) => (
          <Button key={action} size="small" testID={`staff-${action}-${r.id}`} label={label} accessibilityLabel={`${label}: ${r.name}`}
            onPress={() => setActing({ kind: "user", id: r.id, action, label: r.name, admin: true })} />))}
        {!r.me && r.status !== "inactive" && (r.two_factor.totp || r.two_factor.passkeys > 0) ? (
          <Button size="small" testID={`staff-factors-${r.id}`} label="Reset two-factor" accessibilityLabel={`Reset two-factor: ${r.name}`}
            onPress={() => setFactors(r)} />) : null}
        <Button size="small" testID={`staff-edit-${r.id}`} label="Edit" accessibilityLabel={`Edit ${r.name}`} onPress={() => setEditing(r)} />
      </View>) },
  ];

  const few = staff && staff.usable_operators < 2;
  return (
    <View style={{ gap: 12 }}>
      <PageHeader title="Platform admins"
        description="The admins, how they sign in, and who is a security operator (AI settings, operations thresholds, security actions)."
        actions={<Button testID="staff-add" icon={UserPlus} label="Add admin" variant="primary" onPress={() => setAdding(true)} />} />
      {few ? (
        <Card testID="staff-few-operators" title={staff.usable_operators === 0 ? "No security operator can act" : "Only one security operator"}
          description="Locking, unlocking or signing out another admin needs a second operator's approval. Add an admin, then make them a security operator." />
      ) : null}
      <Card flush>
        {error && !staff ? (
          <EmptyState icon={Users} title="Couldn't load the admins" detail={error} />
        ) : !staff ? (
          <EmptyState icon={Users} title={loading ? "Loading admins…" : "No admins"} />
        ) : (
          <Table columns={columns} rows={sortRows(staff.admins, columns, sort)} rowKey={(r) => r.id} sort={sort} onSort={setSort}
            rowTestID={(r) => `staff-row-${r.id}`} />
        )}
      </Card>
      {staff?.admins.some(a => a.me && a.security_operator && a.status === "active") &&
        <View style={{ gap: 12 }}>
          <View style={{ alignItems: "flex-start" }}>
            <Button label={desk ? "Hide helpdesk staff" : "Manage helpdesk staff"} onPress={() => setDesk(!desk)} />
          </View>
          {desk && <DeskStaff />}
        </View>}
      {acting ? <ConfirmAction target={acting} busy={false} onSubmit={act} onCancel={() => setActing(null)} /> : null}
      {factors ? <ResetFactorsDialog person={factors} onClose={() => setFactors(null)} onDone={() => void reload()} /> : null}
      <AddAdminDialog visible={adding} onClose={() => setAdding(false)} onAdd={addAdmin} />
      {editing ? <AdminDetailsDialog target={editing} onClose={() => setEditing(null)} onSaved={() => void reload()} /> : null}
      <OperatorDialog target={target} onClose={() => setTarget(null)} onChange={setOperator} />
    </View>
  );
}
