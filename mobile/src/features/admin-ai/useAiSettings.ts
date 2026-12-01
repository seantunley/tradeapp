/**
 * State and actions for the cockpit's AI page, over /api/admin/ai (backend/routes/admin_ai.py): the provider and
 * model behind the app's text AI, and the ChatGPT sign-in.
 *
 * The sign-in is OpenAI's device-code flow: Start returns a code, the admin enters it at OpenAI in any browser,
 * and this polls /chatgpt/complete until it is approved. Nothing waits on the server.
 */
import { useCallback, useEffect, useState } from "react";
import { Linking } from "react-native";
import { apiFetch } from "@/src/api";
import { confirmAsync } from "@/src/utils/vehicle-detail";

export type AiProvider = "openai_api" | "chatgpt";

export type AiStatus = {
  provider: AiProvider;
  model: string;
  models: Record<AiProvider, string>;
  openai_api: { configured: boolean };
  chatgpt: {
    state: "connected" | "disconnected" | "expired";
    email?: string | null;
    plan?: string | null;
    account?: string | null;
    connected_at?: string | null;
    refreshed_at?: string | null;
    expires_at?: string | null;
    expired_at?: string | null;
    login: { user_code: string; verification_url: string; expires_at: string } | null;
  };
  config: { can_store_tokens: boolean; sign_in_configured: boolean };
};

export type AiModel = { id: string; label: string; default: boolean };

export const PROVIDER_LABEL: Record<AiProvider, string> = {
  openai_api: "OpenAI API key",
  chatgpt: "ChatGPT subscription",
};

const message = (e: unknown) => (e instanceof Error && e.message) || "Something went wrong. Try again.";

export function useAiSettings() {
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | "start" | "disconnect" | "save">(null);
  const [intervalMs, setIntervalMs] = useState(5000);

  const load = useCallback(async () => {
    try {
      setStatus(await apiFetch("/api/admin/ai"));
      setLoadError(null);
    } catch (e) {
      setLoadError(message(e));
    }
  }, []);

  useEffect(() => {
    apiFetch("/api/admin/ai").then(setStatus, (e) => setLoadError(message(e)));
  }, []);

  // Poll while a sign-in is waiting for approval at OpenAI, including one resumed after a reload.
  const code = status?.chatgpt.login?.user_code;
  useEffect(() => {
    if (!code) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const r = await apiFetch("/api/admin/ai/chatgpt/complete", {
          method: "POST",
          body: JSON.stringify({ user_code: code }),
        });
        if (cancelled) return;
        if (r.state === "pending") {
          timer = setTimeout(tick, intervalMs);
          return;
        }
        setStatus(r.status);
        if (r.state === "connected") setNotice("ChatGPT connected. Choose it as the provider below to use it.");
        else if (r.state === "superseded") setNotice("A newer sign-in was started elsewhere; showing its code.");
        else setError("The sign-in code expired. Start again.");
      } catch (e) {
        if (cancelled) return;
        setError(message(e));
        void load();
      }
    };
    timer = setTimeout(tick, intervalMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [code, intervalMs, load]);

  const run = useCallback(async (kind: "start" | "disconnect" | "save", fn: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
    }
  }, []);

  const startSignIn = useCallback(
    () =>
      run("start", async () => {
        const r = await apiFetch("/api/admin/ai/chatgpt/start", { method: "POST" });
        setIntervalMs(r.interval_ms || 5000);
        await load();
        // Web opens a new tab; native opens the system browser. If it is blocked, the page offers a link.
        Linking.openURL(r.verification_url).catch(() => undefined);
      }),
    [run, load],
  );

  const disconnect = useCallback(async () => {
    const ok = await confirmAsync(
      "Disconnect ChatGPT?",
      "The sign-in is revoked at OpenAI and the AI provider goes back to the OpenAI API key.",
      "Disconnect",
    );
    if (!ok) return;
    await run("disconnect", async () => {
      const r = await apiFetch("/api/admin/ai/chatgpt/disconnect", { method: "POST" });
      setStatus(r.status);
      setNotice(
        r.revoked
          ? "ChatGPT disconnected and its sign-in revoked."
          : "Disconnected here, but OpenAI could not be reached to revoke the sign-in. Remove it from the ChatGPT account's security settings.",
      );
    });
  }, [run]);

  const save = useCallback(
    async (provider: AiProvider, model: string) => {
      const ok = await confirmAsync(
        "Change the AI?",
        `Market analysis, tyre estimates, insights and advert copy will run on ${PROVIDER_LABEL[provider]}, model ${model}.`,
        "Save",
      );
      if (!ok) return;
      await run("save", async () => {
        setStatus(await apiFetch("/api/admin/ai/settings", { method: "PUT", body: JSON.stringify({ provider, model }) }));
        setNotice("Saved. New AI requests use this choice.");
      });
    },
    [run],
  );

  return { status, loadError, error, notice, busy, load, startSignIn, disconnect, save };
}

export async function fetchModels(provider: AiProvider): Promise<AiModel[]> {
  const r = await apiFetch(`/api/admin/ai/models?provider=${provider}`);
  return r.models as AiModel[];
}
