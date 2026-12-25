/** "Confirm it's you" before a sign-in settings change (the server answered 428): a code when the account has an
 *  authenticator app, a fresh passkey sign-in when it has only passkeys, otherwise the password. The renewed
 *  session is stored, then `onDone` retries the change. */
import { useMemo, useState } from "react";
import { View, Text, TextInput } from "react-native";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { apiFetch, keepSession } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import type { Palette } from "@/src/theme/ThemeContext";
import { getPasskey, passkeyCancelled, passkeysAvailable } from "@/src/utils/webauthn";
import { CodeField, makeMfaStyles } from "@/src/features/auth/mfaUi";

type Props = {
  totp: boolean; passkeys: number; userId?: string; colors: Palette; onDone: () => void; onCancel: () => void;
  /** What the check is for, when it isn't the person's own sign-in settings. */
  text?: string;
};

export default function StepUpPrompt({ totp, passkeys, userId, colors, onDone, onCancel, text }: Props) {
  const s = useMemo(() => makeMfaStyles(colors), [colors]);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const byPasskey = !totp && passkeys > 0;

  const confirm = async () => {
    setBusy(true);
    setError(null);
    const generation = authGeneration(); // the session being confirmed: every request goes out under it, or not at all
    try {
      let token: string;
      if (byPasskey) {
        const { challenge_id, options } = await apiFetch("/api/auth/passkey/options", { method: "POST", generation });
        if (generation !== authGeneration()) return;
        const credential = await getPasskey(options);
        if (generation !== authGeneration()) return; // the prompt can stay open for minutes
        const data = await apiFetch("/api/auth/passkey/verify", { method: "POST", generation, body: JSON.stringify({ challenge_id, credential }) });
        if (data.user?.id !== userId) throw new Error("That passkey belongs to another account.");
        token = data.token;
      } else {
        const body = totp ? { code: value.trim() } : { password: value };
        token = (await apiFetch("/api/auth/step-up", { method: "POST", generation, body: JSON.stringify(body) })).token;
      }
      if (generation !== authGeneration()) return;
      await keepSession(token, { samePerson: true });  // none in cookie mode: the server renewed the cookie
      if (authGeneration() === generation + 1) onDone(); // its own renewal and nothing else: the change is retried
    } catch (e: any) {
      if (generation !== authGeneration()) return;
      if (!passkeyCancelled(e)) setError(e?.message || "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={s.box} testID="step-up">
      <Text style={s.text}>{text ?? "Confirm it's you to change your sign-in settings."}</Text>
      {byPasskey && !passkeysAvailable() ? (
        <Text style={s.sub}>Use TradeApp on the web to confirm with your passkey.</Text>
      ) : byPasskey ? null : totp ? (
        <>
          <Text style={s.sub}>Enter a code from your authenticator app (or a recovery code).</Text>
          <CodeField value={value} onChange={setValue} onSubmit={confirm} colors={colors} />
        </>
      ) : (
        <TextInput
          testID="step-up-password"
          style={s.input}
          value={value}
          onChangeText={setValue}
          onSubmitEditing={confirm}
          placeholder="Your password"
          placeholderTextColor={colors.textDisabled}
          secureTextEntry
          autoCapitalize="none"
          autoComplete="current-password"
        />
      )}
      <View style={s.row}>
        {byPasskey && !passkeysAvailable() ? null : (
          <TouchableOpacity testID="step-up-confirm" style={[s.btn, { paddingHorizontal: 16 }]} onPress={confirm} disabled={busy}>
            <Text style={s.btnText}>{byPasskey ? "Confirm with passkey" : "Confirm"}</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity onPress={onCancel}>
          <Text style={s.link}>Cancel</Text>
        </TouchableOpacity>
      </View>
      {error ? <Text style={s.error}>{error}</Text> : null}
    </View>
  );
}
