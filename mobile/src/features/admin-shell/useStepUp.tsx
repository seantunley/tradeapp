/**
 * The passkey or authenticator code an admin must have used in the last 10 minutes before the most powerful changes
 * (a password reset, a new account, permissions, partner keys, permanent deletion; #1459). For screens with their own
 * form or switch; a change with a dialog of its own uses ActionDialog, which does the same.
 *
 * Render `prompt` once in the screen. Then:
 * - `send(asked, work)` runs the change under session `asked`. Only if the server asks for a fresh sign-in does the
 *   prompt open; once confirmed, the change is sent again, once, under the session the confirmation made. `work` is
 *   given the session to send under: pass it to apiFetch as `generation`. Gives work's answer, or undefined when the
 *   person cancelled (nothing was changed).
 * - `ready()` asks before a form opens, for the pop-up forms a new session would close with what was typed in them.
 *   True when the form may open now; false when the person cancelled, or the check failed (said in a toast).
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { PopupModal } from "@/src/components/PopupModal";
import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration } from "@/src/context/authGeneration";
import { needsStepUp } from "@/src/features/admin-shell/ActionDialog";
import { useAdminUi } from "@/src/features/admin-shell/ui";
import StepUpPrompt from "@/src/features/profile/StepUpPrompt";
import { useThemeColors } from "@/src/theme/ThemeContext";

type Question = { totp: boolean; passkeys: number; answer: (session: number | null) => void };

export function useStepUp() {
  const { c } = useAdminUi();
  const colors = useThemeColors();
  const { user } = useAuth();
  const [question, setQuestion] = useState<Question | null>(null);
  const open = useRef<Question | null>(null); // the prompt on screen, answered at most once

  const settle = useCallback((session: number | null) => {
    const asked = open.current;
    open.current = null;
    setQuestion(null);
    asked?.answer(session);
  }, []);
  useEffect(() => () => { open.current?.answer(null); open.current = null; }, []); // the screen has gone: cancelled

  /** The prompt. Gives the session it made, only when that is the one move from `asked`; anything else is null. */
  const confirm = useCallback((asked: number, factors: { totp?: boolean; passkeys?: number }) =>
    new Promise<number | null>((resolve) => {
      open.current?.answer(null); // one question at a time
      const next: Question = {
        totp: !!factors.totp, passkeys: Number(factors.passkeys) || 0,
        answer: (session) => resolve(session === asked + 1 ? session : null),
      };
      open.current = next;
      setQuestion(next);
    }), []);

  const ready = useCallback(async (): Promise<boolean> => {
    const asked = authGeneration();
    try {
      const factors = await apiFetch("/api/auth/mfa", { generation: asked });
      if (asked !== authGeneration()) return false;
      const session = factors.recent ? asked : await confirm(asked, factors);
      return session === authGeneration();
    } catch (e: any) {
      if (asked === authGeneration()) toast.error("Couldn't check your sign-in", e?.message || "Please try again.");
      return false;
    }
  }, [confirm]);

  const send = useCallback(async <T,>(asked: number, work: (generation: number) => Promise<T>): Promise<T | undefined> => {
    try {
      return await work(asked);
    } catch (e) {
      if (!needsStepUp(e) || asked !== authGeneration()) throw e;
      const factors = await apiFetch("/api/auth/mfa", { generation: asked });
      if (asked !== authGeneration()) return undefined;
      const session = await confirm(asked, factors);
      return session === null ? undefined : work(session);
    }
  }, [confirm]);

  // Mounted only while it asks, so it opens above a form that is already open.
  const prompt = question ? (
    <PopupModal visible transparent onRequestClose={() => settle(null)}>
      <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.5)", alignItems: "center", justifyContent: "center", padding: 16 }}>
        <View testID="admin-step-up" accessibilityViewIsModal
          style={{ backgroundColor: c.card, borderRadius: 12, padding: 20, width: "100%", maxWidth: 460, gap: 12 }}>
          <Text style={{ color: c.text, fontSize: 17, fontWeight: "700" }}>{"Confirm it's you"}</Text>
          <StepUpPrompt totp={question.totp} passkeys={question.passkeys} userId={user?.id} colors={colors}
            text="This change needs a sign-in check from the last 10 minutes."
            onCancel={() => settle(null)} onDone={() => settle(authGeneration())} />
        </View>
      </View>
    </PopupModal>
  ) : null;

  return { prompt, ready, send };
}
