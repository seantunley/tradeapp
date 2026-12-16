import React, { useState } from "react";
import { Text, TextInput, View } from "react-native";
import { apiFetch } from "@/src/api";
import { radius } from "@/src/theme";
import { useInsight } from "./noc/useInsight";
import { Button, useOpsStyles } from "./ui";

/** GET /api/operations/remediation: kill switches, who an incident can go to, and where the API lives on Railway. */
export type Remediation = {
  switches: { name: string; label: string; effect: string; setting: string; engaged: boolean; by?: string | null;
    at?: string | null; reason?: string | null }[];
  operators: { id: string; email: string; name?: string | null }[];
  railway: { service: string; deployments: string; settings: string; environment: string | null } | null;
  can_act: boolean;
  act_needs: "operator" | "mfa" | null;
};

export const NEEDS: Record<"operator" | "mfa", string> = {
  operator: "Operator access required: ask another admin to grant it.",
  mfa: "Sign in with your passkey or authenticator code (within 10 minutes) to act.",
};

/** Read once when a view with fixes opens; reload after each action. */
export function useRemediation() {
  return useInsight<Remediation>("/api/operations/remediation", null);
}

/** Why the server refused, in the operator's words. */
export function refusal(e: any): string {
  const d = e?.data?.detail ?? e?.data;
  if (d && typeof d === "object" && (d.step_up === "mfa" || d.detail)) return NEEDS.mfa;
  if (typeof d === "string") return d;
  return "Try again.";
}

/** POST a fix. Resolves to null when it worked, or the reason it didn't. */
export async function remediate(path: string, body: object): Promise<string | null> {
  try {
    await apiFetch(path, { method: "POST", body: JSON.stringify(body) });
    return null;
  } catch (e) {
    return refusal(e);
  }
}

/**
 * A reason for the audit record and one or more confirming buttons, each saying exactly what it does. Shows the
 * server's refusal and stays open; closes after a fix that worked.
 */
export function FixForm({
  intro,
  placeholder,
  actions,
  onDone,
  onCancel,
  testID,
}: {
  intro: string;
  placeholder: string;
  actions: { label: string; primary?: boolean; run: (reason: string) => Promise<string | null> }[];
  onDone: () => void;
  onCancel: () => void;
  testID?: string;
}) {
  const { s, c } = useOpsStyles();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <View style={{ gap: 8 }}>
      <Text style={s.meta}>{intro}</Text>
      <TextInput
        testID={testID ? testID + "-reason" : undefined}
        accessibilityLabel="Reason, for the audit record"
        value={reason}
        onChangeText={setReason}
        maxLength={400}
        placeholder={placeholder}
        placeholderTextColor={c.textDisabled}
        style={[s.body, { minHeight: 40, paddingHorizontal: 12, borderRadius: radius.sm + 2, borderWidth: 1,
          borderColor: c.borderLight, backgroundColor: c.inputBg }]}
      />
      {error ? <Text accessibilityLiveRegion="polite" style={[s.meta, { color: c.danger }]}>{error}</Text> : null}
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        {actions.map((a, i) => (
          <Button key={a.label} testID={testID ? `${testID}-go-${i}` : undefined} label={a.label} primary={a.primary}
            disabled={busy || reason.trim().length < 5}
            onPress={async () => {
              setBusy(true);
              setError(null);
              const why = await a.run(reason.trim());
              setBusy(false);
              if (why) setError(why);
              else onDone();
            }} />
        ))}
        <Button label="Cancel" onPress={onCancel} />
      </View>
    </View>
  );
}
