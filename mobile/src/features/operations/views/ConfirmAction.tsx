import React, { useState } from "react";
import { Modal, Text, TextInput, View } from "react-native";
import { PopupModal } from "@/src/components/PopupModal";
import { radius } from "@/src/theme";
import { Button, useOpsStyles } from "../ui";
import { verbFor, type SubmitResult, type Target } from "../useSecurityData";

const EFFECT: Record<string, string> = {
  lock: "The account is signed out everywhere and can't be used until it is unlocked here.",
  "sign-out": "Every session ends now. They sign in again, with their second factor where required.",
  unlock: "The lock and any hold are lifted; they can sign in again.",
  release: "The hold is lifted now instead of lapsing by itself.",
  address: "Requests from this address are no longer refused.",
  event: "The finding is marked as looked at. Your reason goes in the audit record.",
};
export const MFA_UNAVAILABLE = "Unavailable until passkeys/MFA are live.";

/**
 * Names the target, says what will happen and needs a reason. The server also needs a passkey or authenticator-code
 * sign-in in the last 10 minutes; when it asks for one, the dialog says so and stays open (there is no password
 * step-up). Another admin's account needs a second security operator's approval, which this console can't collect.
 */
export function ConfirmAction({
  target,
  busy,
  onSubmit,
  onCancel,
}: {
  target: Target;
  busy: boolean;
  onSubmit: (t: Target, reason: string) => Promise<SubmitResult>;
  onCancel: () => void;
}) {
  const { s, c } = useOpsStyles();
  const [reason, setReason] = useState("");
  const [mfa, setMfa] = useState<string | null>(null);
  const key = target.kind === "user" ? target.action : target.kind;
  const admin = target.kind === "user" && !!target.admin;
  const confirm = async () => {
    const r = await onSubmit(target, reason.trim());
    if (r.step === "mfa") setMfa(r.message);
    else onCancel();
  };

  return (
    <PopupModal transparent onRequestClose={onCancel}>
      <View style={{ flex: 1, justifyContent: "center", padding: 16, backgroundColor: "rgba(0,0,0,0.4)" }}>
        <View accessibilityViewIsModal style={[s.card, { padding: 16, gap: 10, width: "100%", maxWidth: 460, alignSelf: "center" }]}>
          <Text accessibilityRole="header" style={s.title}>
            {`${verbFor(target)} ${admin ? "admin account " : ""}${target.label}?`}
          </Text>
          <Text style={s.hint}>{EFFECT[key]}</Text>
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
          {mfa ? (
            <Text accessibilityLiveRegion="polite" style={[s.meta, { color: c.danger }]}>
              {`${mfa}. ${MFA_UNAVAILABLE}`}
            </Text>
          ) : null}
          <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
            <Button label="Cancel" onPress={onCancel} />
            <Button
              testID="sec-confirm"
              label={verbFor(target)}
              primary
              disabled={busy || admin || !!mfa || !reason.trim()}
              onPress={() => void confirm()}
            />
          </View>
        </View>
      </View>
    </PopupModal>
  );
}
