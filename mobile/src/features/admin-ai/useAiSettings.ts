/**
 * State and actions for the cockpit's AI page, over /api/admin/ai (backend/routes/admin_ai.py): the provider and
 * model behind the app's text AI (OpenAI, Claude or ChatGPT), the Anthropic API key, and the ChatGPT sign-in (a
 * test-only mode; production uses an API key).
 *
 * Every change is confirmed first (`ask`, answered by the page's ConfirmDialog). The server holds it to the
 * security-operator rule (a passkey or authenticator code in the last 10 minutes); its 428 is handled by the dialog,
 * which asks for one and retries. A provider/model change names the settings revision it was made from: if another
 * admin changed them meanwhile the server says so (409) and the page reloads.
 *
 * On development servers the subscription serves every user's AI requests on the connecting admin's ChatGPT plan
 * (owner's decision, 5 December 2026); production always uses the API key (the status says whose plan it is).
 *
 * The sign-in is OpenAI's device-code flow: Start returns a code, the admin enters it at OpenAI in any browser,
 * and this polls /chatgpt/complete at the pace the server sets. A failed poll is retried with backoff until the
 * code expires; only a definite refusal (4xx) stops it. Only the session that started a sign-in sees its code.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Linking } from "react-native";
import { apiFetch } from "@/src/api";

export type AiProvider = "openai_api" | "chatgpt" | "anthropic_api";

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
  inspection_api?: { configured: boolean };
  /** Claude: a key loaded here ("cockpit", only its last four characters shown) or on the server ("server"). */
  anthropic_api: {
    configured: boolean;
    source: "cockpit" | "server" | null;
    unreadable: boolean;
    last4?: string | null;
    set_at?: string | null;
    set_by?: string | null;
  };
  chatgpt: {
    state: "connected" | "renewal_due" | "disconnected" | "expired" | "unreadable";
    serves?: string | null;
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

export type ConfirmAsk = { title: string; message: string; confirmLabel: string; run: () => Promise<void> };

export const PROVIDER_LABEL: Record<AiProvider, string> = {
  openai_api: "OpenAI API key",
  chatgpt: "ChatGPT subscription (every user's requests, testing)",
  anthropic_api: "Anthropic API key (Claude)",
};

type Busy = null | "start" | "disconnect" | "save" | "cancel" | "revoke" | "key";

const message = (e: unknown) => (e instanceof Error && e.message) || "Something went wrong. Try again.";
const statusOf = (e: unknown) => (e as { status?: number })?.status;

export function useAiSettings() {
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [ask, setAsk] = useState<ConfirmAsk | null>(null);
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
        if (statusOf(e) !== 428) setError(message(e)); // 428: the dialog asks for a passkey or code, then retries
        if (statusOf(e) === 409) void load(); // changed elsewhere: show what is saved now
        throw e;
      } finally {
        setBusy(null);
      }
    },
    [load],
  );

  /** Confirm, then run `action`; the dialog shows a refusal and stays open, and handles a step-up (428). */
  const confirm = useCallback(
    (title: string, msg: string, confirmLabel: string, kind: Busy, action: () => Promise<void>) =>
      setAsk({ title, message: msg, confirmLabel, run: () => run(kind, action) }),
    [run],
  );

  const startSignIn = useCallback(
    () =>
      confirm("Sign in with ChatGPT",
        "Every user's AI requests on this development server will run on the ChatGPT plan you sign in with. Production always uses the OpenAI API key.",
        "Start", "start", async () => {
          const r = await apiFetch("/api/admin/ai/chatgpt/start", { method: "POST" });
          await load();
          // Web opens a new tab; native opens the system browser. If it is blocked, the page offers a link.
          Linking.openURL(r.verification_url).catch(() => undefined);  // silent-ok: a blocked new tab is expected; the page shows the link to open by hand
        }),
    [confirm, load],
  );

  const cancelSignIn = useCallback(
    () =>
      confirm("Cancel the sign-in?", "The code stops working.", "Cancel sign-in", "cancel", async () => {
          const r = await apiFetch("/api/admin/ai/chatgpt/cancel", { method: "POST" });
          setStatus(r.status);
          setNotice("Sign-in cancelled.");
        }),
    [confirm],
  );

  const disconnect = useCallback(
    () =>
      confirm("Disconnect ChatGPT?",
        "The sign-in is revoked at OpenAI and the AI provider goes back to the OpenAI API key.",
        "Disconnect", "disconnect", async () => {
          const r = await apiFetch("/api/admin/ai/chatgpt/disconnect", { method: "POST" });
          setStatus(r.status);
          setNotice(r.revoked
            ? "ChatGPT disconnected and its sign-in revoked."
            : "Disconnected here. OpenAI has not yet confirmed the revoke; it is retried (see the sign-in card).");
        }),
    [confirm],
  );

  const retryRevoke = useCallback(
    () =>
      confirm("Retry revoking?", "Asks OpenAI again to revoke the old sign-ins.", "Retry", "revoke", async () => {
        const r = await apiFetch("/api/admin/ai/chatgpt/retry-revoke", { method: "POST" });
        setStatus(r.status);
        setNotice(r.revoke_pending ? "OpenAI still hasn't confirmed; try again later." : "Old sign-ins revoked at OpenAI.");
      }),
    [confirm],
  );

  const save = useCallback(
    (provider: AiProvider, model: string, revision: number) =>
      confirm("Change the AI?",
        `Market analysis, tyre estimates, insights and advert copy will run on ${PROVIDER_LABEL[provider]}, model ${model}.`,
        "Save", "save", async () => {
          setStatus(await apiFetch("/api/admin/ai/settings", {
            method: "PUT",
            body: JSON.stringify({ provider, model, revision }),
          }));
          setNotice("Saved. New AI requests use this choice.");
        }),
    [confirm],
  );

  /** The key is checked with Anthropic before the server keeps it; `done` clears the field once it is saved. */
  const loadAnthropicKey = useCallback(
    (key: string, done: () => void) =>
      confirm("Load this Anthropic API key?",
        "It is checked with Anthropic, then stored encrypted. Only its last four characters are ever shown again.",
        "Load key", "key", async () => {
          setStatus(await apiFetch("/api/admin/ai/anthropic/key", { method: "PUT", body: JSON.stringify({ key }) }));
          done();
          setNotice("Anthropic API key loaded. Choose Claude as the provider below to use it.");
        }),
    [confirm],
  );

  const removeAnthropicKey = useCallback(
    () =>
      confirm("Remove the Anthropic API key?",
        "Claude stops working. If it is the provider, the AI goes back to the OpenAI API key.",
        "Remove key", "key", async () => {
          setStatus(await apiFetch("/api/admin/ai/anthropic/remove", { method: "POST" }));
          setNotice("Anthropic API key removed.");
        }),
    [confirm],
  );

  return { status, loadError, error, notice, busy, load, startSignIn, cancelSignIn, disconnect, retryRevoke, save,
    loadAnthropicKey, removeAnthropicKey, ask, closeAsk: () => setAsk(null) };
}

export async function fetchModels(provider: AiProvider): Promise<AiModel[]> {
  const r = await apiFetch(`/api/admin/ai/models?provider=${provider}`);
  return r.models as AiModel[];
}
