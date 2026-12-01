/**
 * The AI page's confirmation: the admin re-enters their password before any change to the AI (the server checks
 * it again, under its lock). A wrong password, or any refusal, is shown here and the dialog stays open.
 */
import React, { useState } from "react";
import { Modal, Pressable, Text, TextInput, View } from "react-native";
import { Button, useAdminUi } from "@/src/features/admin-shell/ui";
import type { PasswordAsk } from "./useAiSettings";

export function PasswordConfirm({ ask, onClose }: { ask: PasswordAsk | null; onClose: () => void }) {
  const { c, s } = useAdminUi();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const close = () => {  // reset here, not in an effect: the next request opens a clean dialog
    setPassword("");
    setError(null);
    setBusy(false);
    onClose();
  };

  const submit = async () => {
    if (!ask || !password || busy) return;
    setBusy(true);
    setError(null);
    try {
      await ask.run(password);
      close();
    } catch (e) {
      setError((e instanceof Error && e.message) || "That didn't work. Try again.");
      setBusy(false);
    }
  };

  return (
    <Modal visible={!!ask} transparent animationType="fade" onRequestClose={close}>
      <Pressable onPress={close} style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.5)", alignItems: "center", justifyContent: "center", padding: 16 }}>
        <Pressable onPress={(e) => e.stopPropagation?.()} testID="ai-password-dialog" accessibilityViewIsModal
          style={{ backgroundColor: c.card, borderRadius: 12, padding: 20, width: "100%", maxWidth: 420, gap: 12 }}>
          <Text style={{ color: c.text, fontSize: 17, fontWeight: "700" }}>{ask?.title}</Text>
          <Text style={{ color: c.textSecondary, fontSize: 14 }}>{ask?.message}</Text>
          <TextInput testID="ai-password" value={password} onChangeText={setPassword} onSubmitEditing={submit}
            placeholder="Your password" placeholderTextColor={c.textSecondary} secureTextEntry autoFocus
            autoCapitalize="none" accessibilityLabel="Your password"
            style={{ borderWidth: 1, borderColor: c.border, borderRadius: 8, padding: 10, color: c.text, fontSize: 15 }} />
          {error ? <Text testID="ai-password-error" accessibilityRole="alert" style={{ color: c.danger, fontSize: 13 }}>{error}</Text> : null}
          <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
            <Button label="Back" onPress={close} disabled={busy} />
            <Button testID="ai-password-confirm" variant="primary" label={ask?.confirmLabel || "Confirm"}
              disabled={!password} loading={busy} onPress={submit} />
          </View>
          <Text style={s.label}>Your password is checked again on the server; it is never stored by this page.</Text>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
