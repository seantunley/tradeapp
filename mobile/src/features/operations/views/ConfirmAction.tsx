import React, { useState } from "react";
import { Modal, Text, TextInput, View } from "react-native";
import { radius } from "@/src/theme";
import { Button, useOpsStyles } from "../ui";
import { VERB, type SubmitResult, type Target } from "../useSecurityData";

const EFFECT: Record<string, string> = {
  lock: "The account is signed out everywhere and can't be used until it is unlocked here.",
  "sign-out": "Every session ends now. They sign in again, with their second factor where required.",
  unlock: "The lock and any hold are lifted; they can sign in again.",
  release: "The hold is lifted now instead of lapsing by itself.",
  address: "Requests from this address are no longer refused.",
};

/** Names the target, says what will happen, and needs a reason (and the password, when the server asks for it). */
export function ConfirmAction({
  target,
  busy,
  onSubmit,
  onCancel,
}: {
  target: Target;
  busy: boolean;
  onSubmit: (t: Target, reason: string, password?: string) => Promise<SubmitResult>;
  onCancel: () => void;
}) {
  const { s, c } = useOpsStyles();
  const [reason, setReason] = useState("");
  const [password, setPassword] = useState("");
  const [ask, setAsk] = useState<string | null>(null);
  const key = target.kind === "user" ? target.action : "address";
  const admin = target.kind === "user" && target.admin && (key === "lock" || key === "sign-out");
  const input = [
    s.body,
    { minHeight: 40, paddingHorizontal: 12, borderRadius: radius.sm + 2, borderWidth: 1, borderColor: c.borderLight, backgroundColor: c.inputBg },
  ];
  const confirm = async () => {
    const r = await onSubmit(target, reason.trim(), ask ? password : undefined);
    if (r.step === "password") {
      setAsk(r.message);
      setPassword("");
    } else onCancel();
  };

  return (
    <Modal transparent animationType="fade" onRequestClose={onCancel}>
      <View style={{ flex: 1, justifyContent: "center", padding: 16, backgroundColor: "rgba(0,0,0,0.4)" }}>
        <View accessibilityViewIsModal style={[s.card, { padding: 16, gap: 10, width: "100%", maxWidth: 460, alignSelf: "center" }]}>
          <Text accessibilityRole="header" style={s.title}>
            {`${VERB[key]} ${admin ? "admin account " : ""}${target.label}?`}
          </Text>
          <Text style={s.hint}>{EFFECT[key]}</Text>
          {admin ? <Text style={[s.meta, { color: c.danger }]}>This is an admin account.</Text> : null}
          <TextInput
            accessibilityLabel="Reason, for the audit record"
            placeholder="Reason, for the audit record"
            placeholderTextColor={c.textDisabled}
            value={reason}
            onChangeText={setReason}
            maxLength={500}
            style={input}
          />
          {ask ? (
            <>
              <Text style={s.meta}>{ask}</Text>
              <TextInput
                accessibilityLabel="Your password"
                placeholder="Your password"
                placeholderTextColor={c.textDisabled}
                secureTextEntry
                autoComplete="current-password"
                value={password}
                onChangeText={setPassword}
                style={input}
              />
            </>
          ) : null}
          <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
            <Button label="Cancel" onPress={onCancel} />
            <Button
              testID="sec-confirm"
              label={VERB[key]}
              primary
              disabled={busy || !reason.trim() || (!!ask && !password)}
              onPress={() => void confirm()}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}
