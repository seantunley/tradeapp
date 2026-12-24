/**
 * A cockpit dialog for one protected change (AI settings, admins and their permissions). The server holds these
 * changes to the security-operator rule: a passkey or authenticator code used in the last 10 minutes. When it asks
 * for one (428, or 403 with `step_up`), this dialog shows StepUpPrompt and then retries the change. Any other
 * refusal is shown here and the dialog stays open; success closes it.
 */
import React, { useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { PopupModal } from "@/src/components/PopupModal";
import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration } from "@/src/context/authGeneration";
import { Button, useAdminUi } from "@/src/features/admin-shell/ui";
import StepUpPrompt from "@/src/features/profile/StepUpPrompt";
import { useThemeColors } from "@/src/theme/ThemeContext";

type Factors = { totp: boolean; passkeys: number };

type Props = {
  visible: boolean;
  title?: string;
  message?: string;
  children?: React.ReactNode;
  confirmLabel?: string;
  confirmDisabled?: boolean;
  /** `generation`: the session this change is authorised under. It starts as `generation` below (or the session at
   *  the first confirm) and moves on exactly once per completed step-up, to the session that step-up created; any
   *  other session change makes the retry stop. Pass it to apiFetch to fence the request (#1084 review). */
  run: (generation: number) => Promise<unknown>;
  /** The session the change was asked under, e.g. when the dialog was opened. */
  generation?: number;
  onClose: () => void;
  note?: string;
  /** testIDs: `${testPrefix}-confirm-dialog`, `-step-up`, `-confirm-error`, `-confirm`. */
  testPrefix: string;
};

/** The operations routes send `step_up` inside `detail`, the others beside it. */
export const needsStepUp = (e: unknown) => {
  const err = e as { status?: number; data?: { step_up?: string; detail?: { step_up?: string } } } | undefined;
  return err?.status === 428 || !!err?.data?.step_up || !!err?.data?.detail?.step_up;
};

export function ActionDialog({ visible, title, message, children, confirmLabel = "Confirm", confirmDisabled, run, onClose, note, testPrefix, generation }: Props) {
  const { c, s } = useAdminUi();
  const colors = useThemeColors();
  const { user } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stepUp, setStepUp] = useState<Factors | null>(null);
  const authorised = useRef<number | null>(null); // the session this change may go out under; null until first confirm
  const asking = useRef<number | null>(null); // the session a step-up prompt was opened under

  const close = () => {  // reset here, not in an effect: the next request opens a clean dialog
    setError(null);
    setBusy(false);
    setStepUp(null);
    authorised.current = null;
    asking.current = null;
    onClose();
  };

  /** StepUpPrompt calls onDone only after its own renewal moved the session on by exactly one. Accept that one move,
   *  from the session this change was authorised under, and nothing else. */
  const steppedUp = () => {
    setStepUp(null);
    const from = asking.current;
    asking.current = null;
    if (from === null || from !== authorised.current || authGeneration() !== from + 1) {
      setError("Your sign-in changed. Close this and try again.");
      return;
    }
    authorised.current = from + 1;
    void submit();
  };

  const submit = async () => {
    if (busy) return;
    if (authorised.current === null) authorised.current = generation ?? authGeneration();
    const asked = authorised.current;
    if (asked !== authGeneration()) {
      setError("Your sign-in changed. Close this and try again.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await run(asked);
      close();
    } catch (e) {
      setBusy(false);
      if (needsStepUp(e)) {
        asking.current = asked;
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
    <PopupModal visible={visible} transparent onRequestClose={close}>
      <Pressable onPress={close} style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.5)", alignItems: "center", justifyContent: "center", padding: 16 }}>
        <Pressable onPress={(e) => e.stopPropagation?.()} testID={`${testPrefix}-confirm-dialog`} accessibilityViewIsModal
          style={{ backgroundColor: c.card, borderRadius: 12, padding: 20, width: "100%", maxWidth: 460, gap: 12 }}>
          <Text style={{ color: c.text, fontSize: 17, fontWeight: "700" }}>{title}</Text>
          {stepUp ? (
            <View testID={`${testPrefix}-step-up`}>
              <StepUpPrompt totp={stepUp.totp} passkeys={stepUp.passkeys} userId={user?.id} colors={colors}
                onCancel={close} onDone={steppedUp} />
            </View>
          ) : (
            <>
              {message ? <Text style={{ color: c.textSecondary, fontSize: 14 }}>{message}</Text> : null}
              {children}
              {error ? <Text testID={`${testPrefix}-confirm-error`} accessibilityRole="alert" style={{ color: c.danger, fontSize: 13 }}>{error}</Text> : null}
              <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
                <Button label="Back" onPress={close} disabled={busy} />
                <Button testID={`${testPrefix}-confirm`} variant="primary" label={confirmLabel} loading={busy}
                  disabled={confirmDisabled} onPress={submit} />
              </View>
              {note ? <Text style={s.label}>{note}</Text> : null}
            </>
          )}
        </Pressable>
      </Pressable>
    </PopupModal>
  );
}
