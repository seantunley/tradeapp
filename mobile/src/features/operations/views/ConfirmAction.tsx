import React, { useState } from "react";
import { Text, TextInput } from "react-native";
import { ActionDialog } from "@/src/features/admin-shell/ActionDialog";
import { radius } from "@/src/theme";
import { useOpsStyles } from "../ui";
import { verbFor, type Target } from "../useSecurityData";

const EFFECT: Record<string, string> = {
  lock: "The account is signed out everywhere and can't be used until it is unlocked here.",
  "sign-out": "Every session ends now. They sign in again, with their second factor where required.",
  unlock: "The lock and any hold are lifted; they can sign in again.",
  release: "The hold is lifted now instead of lapsing by itself.",
  address: "Requests from this address are no longer refused.",
  event: "The finding is marked as looked at. Your reason goes in the audit record.",
};

/**
 * Names the target, says what will happen and needs a reason. The server also needs a passkey or authenticator-code
 * sign-in in the last 10 minutes; when it asks for one, the dialog takes it in place and sends the action once more
 * (ActionDialog; there is no password step-up). Another admin's account needs a second security operator's approval,
 * which this console can't collect.
 */
export function ConfirmAction({
  target,
  busy,
  onSubmit,
  onCancel,
}: {
  target: Target;
  busy: boolean;
  onSubmit: (t: Target, reason: string, generation: number) => Promise<void>;
  onCancel: () => void;
}) {
  const { s, c } = useOpsStyles();
  const [reason, setReason] = useState("");
  const key = target.kind === "user" ? target.action : target.kind;
  const admin = target.kind === "user" && !!target.admin;

  return (
    <ActionDialog
      visible
      title={`${verbFor(target)} ${admin ? "admin account " : ""}${target.label}?`}
      message={EFFECT[key]}
      confirmLabel={verbFor(target)}
      confirmDisabled={busy || admin || !reason.trim()}
      run={(generation) => onSubmit(target, reason.trim(), generation)}
      onClose={onCancel}
      testPrefix="sec"
    >
      {admin ? (
        <Text style={[s.meta, { color: c.danger }]}>
          This is an admin account. Acting on it needs a second security operator&apos;s approval, which this console
          can&apos;t collect yet.
        </Text>
      ) : null}
      <TextInput
        accessibilityLabel="Reason, for the audit record"
        placeholder="Reason, for the audit record"
        placeholderTextColor={c.textDisabled}
        value={reason}
        onChangeText={setReason}
        maxLength={500}
        editable={!admin}
        style={[
          s.body,
          { minHeight: 40, paddingHorizontal: 12, borderRadius: radius.sm + 2, borderWidth: 1, borderColor: c.borderLight, backgroundColor: c.inputBg },
        ]}
      />
    </ActionDialog>
  );
}
