import React, { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { ActionDialog } from "@/src/features/admin-shell/ActionDialog";
import type { Staff } from "@/src/features/admin-users/useAdminStaff";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { radius } from "@/src/theme";
import { Segmented, useOpsStyles } from "../ui";
import { verbFor, type SecondPerson, type Target } from "../useSecurityData";

const EFFECT: Record<string, string> = {
  lock: "The account is signed out everywhere and can't be used until it is unlocked here.",
  "sign-out": "Every session ends now. They sign in again, with their second factor where required.",
  "reset-factors": "Their passkeys and authenticator app are removed and they are signed out. They set up a new one straight after their next password sign-in.",
  unlock: "The lock and any hold are lifted; they can sign in again.",
  release: "The hold is lifted now instead of lapsing by itself.",
  address: "Requests from this address are no longer refused.",
  event: "The finding is marked as looked at. Your reason goes in the audit record.",
};

/**
 * Names the target, says what will happen and needs a reason. The server also needs a passkey or authenticator-code
 * sign-in in the last 10 minutes; when it asks for one, the dialog takes it in place and sends the action once more
 * (ActionDialog; there is no password step-up). Another admin's account takes two security operators (#1611): one opens
 * this dialog and approves the action for the other, who then opens it and names them. Opened from Operations >
 * Security and from an admin's row in Platform admins.
 */
export function ConfirmAction({
  target,
  busy,
  onSubmit,
  onCancel,
}: {
  target: Target;
  busy: boolean;
  onSubmit: (t: Target, reason: string, generation: number, second?: SecondPerson) => Promise<void>;
  onCancel: () => void;
}) {
  const { s, c } = useOpsStyles();
  const { user } = useAuth();
  const [reason, setReason] = useState("");
  const [mode, setMode] = useState<SecondPerson["mode"]>("act");
  const [person, setPerson] = useState<{ id: string; name: string } | null>(null);
  const key = target.kind === "user" ? target.action : target.kind;
  const admin = target.kind === "user" && !!target.admin && target.id !== user?.id; // your own account needs no approval
  const approving = admin && mode === "approve";

  return (
    <ActionDialog
      visible
      title={`${approving ? "Approve: " : ""}${verbFor(target)} ${admin ? "admin account " : ""}${target.label}?`}
      message={EFFECT[key]}
      confirmLabel={approving ? "Approve" : verbFor(target)}
      confirmDisabled={busy || (admin && !person) || !reason.trim()}
      run={(generation) => onSubmit(target, reason.trim(), generation, admin && person ? { mode, ...person } : undefined)}
      onClose={onCancel}
      testPrefix="sec"
    >
      {admin ? (
        <TwoPeople targetId={target.id} mode={mode} onMode={(m) => { setMode(m); setPerson(null); }} person={person} onPerson={setPerson} />
      ) : null}
      <TextInput
        accessibilityLabel="Reason, for the audit record"
        placeholder="Reason, for the audit record"
        placeholderTextColor={c.textDisabled}
        value={reason}
        onChangeText={setReason}
        maxLength={500}
        style={[
          s.body,
          { minHeight: 40, paddingHorizontal: 12, borderRadius: radius.sm + 2, borderWidth: 1, borderColor: c.borderLight, backgroundColor: c.inputBg },
        ]}
      />
    </ActionDialog>
  );
}

const readStaff = (): Promise<Staff> => apiFetch("/api/admin/staff");

/** Whether you are doing it or approving it, and who the other security operator is. Read once, when the dialog opens. */
function TwoPeople({ targetId, mode, onMode, person, onPerson }: {
  targetId: string;
  mode: SecondPerson["mode"];
  onMode: (mode: SecondPerson["mode"]) => void;
  person: { id: string } | null;
  onPerson: (person: { id: string; name: string }) => void;
}) {
  const { s, c } = useOpsStyles();
  const [staff, setStaff] = useState<Staff["admins"] | null>(null);
  const loading = useLoadOnOpen(readStaff, { apply: (d) => setStaff(d.admins), fail: () => setStaff(null) });
  const stop = (text: string) => <Text accessibilityLiveRegion="polite" style={[s.meta, { color: c.danger }]}>{text}</Text>;

  if (loading) return <Text style={s.meta}>Reading who the security operators are…</Text>;
  if (!staff) return stop("The security operators couldn't be read. Close this and try again.");
  if (!staff.some((a) => a.me && a.security_operator))
    return stop("This is an admin account. Only a security operator can act on it or approve it, and you are not one.");
  const others = staff.filter((a) => a.security_operator && a.status === "active" && !a.me && a.id !== targetId);
  if (!others.length)
    return stop("This is an admin account, so a second security operator must approve this, and there is no other one to ask. "
      + "In Accounts, under Admins and platform users, make another admin a security operator first.");
  return (
    <View style={{ gap: 10 }}>
      <Text style={s.meta}>This is an admin account, so it takes two security operators: one approves it, the other does it.</Text>
      <Segmented label="Your part" value={mode} onChange={onMode}
        options={[{ value: "act", label: "I am doing it" }, { value: "approve", label: "I am approving it" }]} />
      <Text style={s.meta}>
        {mode === "act"
          ? "Who approved it? They sign in as themselves, open this same action and approve it for you. Their approval works once, for 10 minutes, while they stay signed in."
          : "Who will do it? Nothing happens to the account yet. Your approval works once, only for them, for 10 minutes and while you stay signed in."}
      </Text>
      <View accessibilityRole="radiogroup" accessibilityLabel={mode === "act" ? "Who approved it" : "Who will do it"} style={{ gap: 6 }}>
        {others.map((a) => {
          const on = person?.id === a.id;
          return (
            <Pressable key={a.id} testID={`sec-person-${a.id}`} accessibilityRole="radio" accessibilityLabel={`${a.name}, ${a.email}`}
              accessibilityState={{ checked: on }} aria-checked={on} onPress={() => onPerson({ id: a.id, name: a.name })}
              style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44, paddingHorizontal: 12, paddingVertical: 6,
                borderRadius: radius.sm + 2, borderWidth: 1, borderColor: on ? c.text : c.borderLight }}>
              <View style={{ width: 16, height: 16, borderRadius: 8, borderWidth: on ? 5 : 1.5, borderColor: on ? c.text : c.textDisabled }} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={s.body}>{a.name}</Text>
                <Text style={s.meta} numberOfLines={1}>{a.email}</Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
