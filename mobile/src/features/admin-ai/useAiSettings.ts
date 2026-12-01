/**
 * State and actions for the cockpit's AI page, over /api/admin/ai (backend/routes/admin_ai.py): the provider and
 * model behind the app's text AI, and the ChatGPT sign-in (a test-only mode; production uses the API key).
 *
 * Every change asks for the admin's password first (`ask`, answered by the page's PasswordConfirm), and a
 * provider/model change names the settings revision it was made from: if another admin changed them meanwhile
 * the server says so (409) and the page reloads.
 *
 * The sign-in is OpenAI's device-code flow: Start returns a code, the admin enters it at OpenAI in any browser,
 * and this polls /chatgpt/complete at the pace the server sets. A failed poll is retried with backoff until the
 * code expires; only a definite refusal (4xx) stops it. Only the session that started a sign-in sees its code.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Linking } from "react-native";
import { apiFetch } from "@/src/api";

export type AiProvider = "openai_api" | "chatgpt";

export type AiLogin = {
  mine: boolean;
  started_by?: string | null;
  started_at?: string | null;
  expires_at: string;
  user_code?: string;
  verification_url?: string;
};

export type AiStatus = {
  provider: AiProvider;
  model: string;
  models: Record<AiProvider, string>;
  revision: number;
  openai_api: { configured: boolean };
  chatgpt: {
    state: "connected" | "disconnected" | "expired" | "unreadable";
    email?: string | null;
    plan?: string | null;
    account?: string | null;
    connected_at?: string | null;
    refreshed_at?: string | null;
    expires_at?: string | null;
    expired_at?: string | null;
    login: AiLogin | null;
    revoke_pending: number;
  };
  config: { can_store_tokens: boolean; subscription_enabled: boolean };
};

export type AiModel = { id: string; label: string; default: boolean };

export type PasswordAsk = { title: string; message: string; confirmLabel: string; run: (password: string) => Promise<void> };

export const PROVIDER_LABEL: Record<AiProvider, string> = {
  openai_api: "OpenAI API key",
  chatgpt: "ChatGPT subscription (testing)",
};

type Busy = null | "start" | "disconnect" | "save" | "cancel" | "revoke";

const message = (e: unknown) => (e instanceof Error && e.message) || "Something went wrong. Try again.";
const statusOf = (e: unknown) => (e as { status?: number })?.status;

export function useAiSettings() {
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [ask, setAsk] = useState<PasswordAsk | null>(null);
  const loads = useRef(0); // only the latest load may set the status (an older answer can arrive later)

  const load = useCallback(async () => {
    const n = ++loads.current;
    try {
      const s = await apiFetch("/api/admin/ai");
      if (n === loads.current) {
        setStatus(s);
        setLoadError(null);
      }
    } catch (e) {
      if (n === loads.current) setLoadError(message(e));
    }
  }, []);

  useEffect(() => {
    const n = ++loads.current;
    apiFetch("/api/admin/ai").then(
      (s: AiStatus) => n === loads.current && setStatus(s),
      (e: unknown) => n === loads.current && setLoadError(message(e)),
    );
  }, []);

  // Poll while this session's sign-in waits for approval at OpenAI, including one resumed after a reload.
  const login = status?.chatgpt.login;
  const code = login?.mine ? login.user_code : undefined;
  const expiresAt = login?.expires_at;
  useEffect(() => {
    if (!code) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let delay = 3000;
    const tick = async () => {
      if (expiresAt && Date.parse(expiresAt) < Date.now()) {
        setError("The sign-in code expired. Start again.");
        void load();
        return;
      }
      try {
        const r = await apiFetch("/api/admin/ai/chatgpt/complete", {
          method: "POST",
          body: JSON.stringify({ user_code: code }),
        });
        if (cancelled) return;
        delay = r.retry_after_ms || 3000;
        if (r.state === "pending") {
          timer = setTimeout(tick, delay);
          return;
        }
        setStatus(r.status);
        if (r.state === "connected") setNotice("ChatGPT connected. Choose it as the provider below to use it.");
        else if (r.state === "superseded") setNotice("A newer sign-in was started; showing that one.");
        else setError("The sign-in ended (expired, cancelled or replaced). Start again if you still need it.");
      } catch (e) {
        if (cancelled) return;
        const s = statusOf(e);
        if (s && s >= 400 && s < 500) {
          setError(message(e)); // a definite refusal: stop polling
          void load();
          return;
        }
        delay = Math.min(30000, delay * 2); // a blip: keep trying, more slowly
        timer = setTimeout(tick, delay);
      }
    };
    timer = setTimeout(tick, delay);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [code, expiresAt, load]);

  const run = useCallback(
    async (kind: Busy, fn: () => Promise<void>) => {
      setBusy(kind);
      setError(null);
      setNotice(null);
      try {
        await fn();
      } catch (e) {
        setError(message(e));
        if (statusOf(e) === 409) void load(); // changed elsewhere: show what is saved now
        throw e;
      } finally {
        setBusy(null);
      }
    },
    [load],
  );

  /** Ask for the password, then run `action` with it; the dialog shows a wrong password and stays open. */
  const confirm = useCallback(
    (title: string, msg: string, confirmLabel: string, kind: Busy, action: (password: string) => Promise<void>) =>
      setAsk({ title, message: msg, confirmLabel, run: (password) => run(kind, () => action(password)) }),
    [run],
  );

  const startSignIn = useCallback(
    () =>
      confirm("Sign in with ChatGPT", "Enter your password to start a ChatGPT sign-in for the AI.", "Start", "start",
        async (password) => {
          const r = await apiFetch("/api/admin/ai/chatgpt/start", { method: "POST", body: JSON.stringify({ password }) });
          await load();
          // Web opens a new tab; native opens the system browser. If it is blocked, the page offers a link.
          Linking.openURL(r.verification_url).catch(() => undefined);
        }),
    [confirm, load],
  );

  const cancelSignIn = useCallback(
    () =>
      confirm("Cancel the sign-in?", "The code stops working. Enter your password to cancel it.", "Cancel sign-in",
        "cancel", async (password) => {
          const r = await apiFetch("/api/admin/ai/chatgpt/cancel", { method: "POST", body: JSON.stringify({ password }) });
          setStatus(r.status);
          setNotice("Sign-in cancelled.");
        }),
    [confirm],
  );

  const disconnect = useCallback(
    () =>
      confirm("Disconnect ChatGPT?",
        "The sign-in is revoked at OpenAI and the AI provider goes back to the OpenAI API key. Enter your password.",
        "Disconnect", "disconnect", async (password) => {
          const r = await apiFetch("/api/admin/ai/chatgpt/disconnect", { method: "POST", body: JSON.stringify({ password }) });
          setStatus(r.status);
          setNotice(r.revoked
            ? "ChatGPT disconnected and its sign-in revoked."
            : "Disconnected here. OpenAI has not yet confirmed the revoke; it is retried (see the sign-in card).");
        }),
    [confirm],
  );

  const retryRevoke = useCallback(
    () =>
      run("revoke", async () => {
        const r = await apiFetch("/api/admin/ai/chatgpt/retry-revoke", { method: "POST" });
        setStatus(r.status);
        setNotice(r.revoke_pending ? "OpenAI still hasn't confirmed; try again later." : "Old sign-ins revoked at OpenAI.");
      }).catch(() => undefined),
    [run],
  );

  const save = useCallback(
    (provider: AiProvider, model: string, revision: number) =>
      confirm("Change the AI?",
        `Market analysis, tyre estimates, insights and advert copy will run on ${PROVIDER_LABEL[provider]}, model ${model}. Enter your password.`,
        "Save", "save", async (password) => {
          setStatus(await apiFetch("/api/admin/ai/settings", {
            method: "PUT",
            body: JSON.stringify({ provider, model, revision, password }),
          }));
          setNotice("Saved. New AI requests use this choice.");
        }),
    [confirm],
  );

  return { status, loadError, error, notice, busy, load, startSignIn, cancelSignIn, disconnect, retryRevoke, save,
    ask, closeAsk: () => setAsk(null) };
}

export async function fetchModels(provider: AiProvider): Promise<AiModel[]> {
  const r = await apiFetch(`/api/admin/ai/models?provider=${provider}`);
  return r.models as AiModel[];
}
