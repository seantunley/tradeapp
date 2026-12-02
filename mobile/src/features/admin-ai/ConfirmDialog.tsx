/**
 * The AI page's confirmation for every change. The server holds AI changes to the security-operator rule: a
 * passkey or authenticator code used in the last 10 minutes. When it answers 428, this dialog asks for one
 * (StepUpPrompt, as in the security settings) and then retries the change. Any other refusal is shown here and
 * the dialog stays open.
 */
import React, { useState } from "react";
import { Modal, Pressable, Text, View } from "react-native";
import { PopupModal } from "@/src/components/PopupModal";
import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { Button, useAdminUi } from "@/src/features/admin-shell/ui";
import StepUpPrompt from "@/src/features/profile/StepUpPrompt";
import { useThemeColors } from "@/src/theme/ThemeContext";
import type { ConfirmAsk } from "./useAiSettings";

type Factors = { totp: boolean; passkeys: number };

export function ConfirmDialog({ ask, onClose }: { ask: ConfirmAsk | null; onClose: () => void }) {
  const { c, s } = useAdminUi();
  const colors = useThemeColors();
  const { user } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stepUp, setStepUp] = useState<Factors | null>(null);

  const close = () => {  // reset here, not in an effect: the next request opens a clean dialog
    setError(null);
    setBusy(false);
    setStepUp(null);
    onClose();
  };

  const submit = async () => {
    if (!ask || busy) return;
    setBusy(true);
    setError(null);
    try {
      await ask.run();
      close();
    } catch (e) {
      setBusy(false);
      if ((e as { status?: number })?.status === 428) {
        try {
          const f = await apiFetch("/api/auth/mfa");
          setStepUp({ totp: !!f.totp, passkeys: Number(f.passkeys) || 0 });
        } catch {
          setError("Confirm with your passkey or authenticator code (in your security settings), then try again.");
        }
        return;
      }
      setError((e instanceof Error && e.message) || "That didn't work. Try again.");
    }
  };

  return (
    <PopupModal visible={!!ask} transparent onRequestClose={close}>
      <Pressable onPress={close} style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.5)", alignItems: "center", justifyContent: "center", padding: 16 }}>
        <Pressable onPress={(e) => e.stopPropagation?.()} testID="ai-confirm-dialog" accessibilityViewIsModal
          style={{ backgroundColor: c.card, borderRadius: 12, padding: 20, width: "100%", maxWidth: 440, gap: 12 }}>
          <Text style={{ color: c.text, fontSize: 17, fontWeight: "700" }}>{ask?.title}</Text>
          {stepUp ? (
            <View testID="ai-step-up">
              <StepUpPrompt totp={stepUp.totp} passkeys={stepUp.passkeys} userId={user?.id} colors={colors}
                onCancel={close} onDone={() => { setStepUp(null); void submit(); }} />
            </View>
          ) : (
            <>
              <Text style={{ color: c.textSecondary, fontSize: 14 }}>{ask?.message}</Text>
              {error ? <Text testID="ai-confirm-error" accessibilityRole="alert" style={{ color: c.danger, fontSize: 13 }}>{error}</Text> : null}
              <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
                <Button label="Back" onPress={close} disabled={busy} />
                <Button testID="ai-confirm" variant="primary" label={ask?.confirmLabel || "Confirm"} loading={busy} onPress={submit} />
              </View>
              <Text style={s.label}>AI changes need a security operator who used a passkey or authenticator code in the last 10 minutes.</Text>
            </>
          )}
        </Pressable>
      </Pressable>
    </PopupModal>
  );
}
