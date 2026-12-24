/**
 * Cockpit > AI: which provider and model power the app's text AI (market analysis, tyre estimate, vehicle
 * insights, advert copy): OpenAI, Claude (with an Anthropic API key loaded here) or the ChatGPT subscription
 * sign-in. Backed by /api/admin/ai (see useAiSettings).
 */
import React, { useEffect, useState } from "react";
import { Linking, Pressable, Text, View } from "react-native";
import Bot from "lucide-react-native/icons/bot";
import KeyRound from "lucide-react-native/icons/key-round";
import LogIn from "lucide-react-native/icons/log-in";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Trash2 from "lucide-react-native/icons/trash-2";
import Unplug from "lucide-react-native/icons/unplug";
import X from "lucide-react-native/icons/x";
import { AdminPage, Badge, Button, Card, EmptyState, PageHeader, useAdminUi, type Tone } from "@/src/features/admin-shell/ui";
import { Field } from "@/src/features/admin-users/Field";
import { ConfirmDialog } from "./ConfirmDialog";
import { fetchModels, PROVIDER_LABEL, useAiSettings, type AiModel, type AiProvider, type AiStatus } from "./useAiSettings";
import { sastLocaleString } from "@/src/utils/sast";
import { reportCaughtWithoutDetail } from "@/src/utils/reportError";

const when = (iso?: string | null) => (iso ? sastLocaleString(iso) : "—");

// An API from before Claude (the web app can deploy before the API does) has no anthropic_api: no key.
const NO_CLAUDE: AiStatus["anthropic_api"] = { configured: false, source: null, unreadable: false };
const claudeOf = (st: AiStatus) => st.anthropic_api ?? NO_CLAUDE;

const CHATGPT_BADGE: Record<AiStatus["chatgpt"]["state"], { label: string; tone: Tone }> = {
  connected: { label: "Connected", tone: "ok" },
  renewal_due: { label: "Renews on next use", tone: "info" },
  expired: { label: "Sign-in expired", tone: "danger" },
  unreadable: { label: "Sign-in can't be read", tone: "danger" },
  disconnected: { label: "Not connected", tone: "neutral" },
};

function Line({ label, value }: { label: string; value?: string | null }) {
  const { c, s } = useAdminUi();
  return (
    <View style={{ flexDirection: "row", gap: 12, paddingVertical: 4 }}>
      <Text style={[s.label, { width: 120 }]}>{label}</Text>
      <Text style={{ color: c.text, fontSize: 14, flex: 1 }}>{value || "—"}</Text>
    </View>
  );
}

function Message({ tone, text, testID }: { tone: "danger" | "ok" | "warn"; text: string; testID?: string }) {
  const { c } = useAdminUi();
  const fg = tone === "danger" ? c.danger : tone === "ok" ? c.ok : c.warn;
  const bg = tone === "danger" ? c.dangerBg : tone === "ok" ? c.okBg : c.warnBg;
  return (
    <View testID={testID} accessibilityRole="alert" style={{ backgroundColor: bg, borderRadius: 8, padding: 12, marginBottom: 16 }}>
      <Text style={{ color: fg, fontSize: 14, fontWeight: "500" }}>{text}</Text>
    </View>
  );
}

function Choice({ label, detail, selected, disabled, onPress, testID }: {
  label: string; detail?: string; selected: boolean; disabled?: boolean; onPress: () => void; testID?: string;
}) {
  const { c } = useAdminUi();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="radio"
      accessibilityState={{ selected, disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        flexDirection: "row", alignItems: "center", gap: 10, padding: 12, borderRadius: 8, borderWidth: 1,
        borderColor: selected ? c.text : c.border, backgroundColor: selected ? c.cardElev : c.card,
        opacity: disabled ? 0.5 : 1, marginBottom: 8,
      }}
    >
      <View style={{ width: 16, height: 16, borderRadius: 8, borderWidth: 2, borderColor: selected ? c.text : c.borderLight,
        alignItems: "center", justifyContent: "center" }}>
        {selected ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.text }} /> : null}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ color: c.text, fontSize: 14, fontWeight: "600" }}>{label}</Text>
        {detail ? <Text style={{ color: c.textSecondary, fontSize: 12, marginTop: 2 }}>{detail}</Text> : null}
      </View>
    </Pressable>
  );
}

function SignInCard({ ai }: { ai: ReturnType<typeof useAiSettings> }) {
  const { c, s } = useAdminUi();
  const st = ai.status!;
  const chat = st.chatgpt;
  const badge = CHATGPT_BADGE[chat.state];
  const login = chat.login;
  const blocked = !st.config.subscription_enabled
    ? "ChatGPT subscription mode is off on this server. It is for testing: OpenAI's terms don't allow one subscription to serve every dealer, so production uses the OpenAI API key."
    : !st.config.can_store_tokens
      ? "The server has no AI_TOKEN_ENCRYPTION_KEY, so it refuses to store a ChatGPT sign-in."
      : null;
  return (
    <Card title="ChatGPT subscription (testing)" description="For testing: runs every user's AI requests on the connecting admin's ChatGPT plan, on development servers only. Production always uses the OpenAI API key."
      actions={<Badge testID="ai-chatgpt-state" label={login ? "Waiting for approval" : badge.label} tone={login ? "info" : badge.tone} />}
      style={{ flex: 1, minWidth: 320 }}>
      {chat.state === "connected" || chat.state === "renewal_due" ? (
        <View testID="ai-chatgpt-account">
          <Line label="Serves" value={chat.serves ? `Every user's AI requests, on ${chat.serves}'s plan` : null} />
          <Line label="Account" value={[chat.email, chat.account].filter(Boolean).join("  ")} />
          <Line label="Plan" value={chat.plan} />
          <Line label="Connected since" value={when(chat.connected_at)} />
          <Line label="Token renews by" value={when(chat.expires_at)} />
        </View>
      ) : null}
      {chat.state === "unreadable" ? (
        <Message tone="danger" text="The stored sign-in can't be read (the encryption key changed). Disconnect, then sign in again." />
      ) : null}
      {chat.revoke_pending ? (
        <View testID="ai-revoke-pending" style={{ marginBottom: 12, gap: 8 }}>
          <Message tone="warn" text={`OpenAI hasn't yet confirmed revoking ${chat.revoke_pending} old sign-in(s). If this stays, remove the app from the ChatGPT account's security settings.`} />
          <Button size="small" label="Retry revoke" loading={ai.busy === "revoke"} onPress={ai.retryRevoke} />
        </View>
      ) : null}
      {chat.state === "expired" ? (
        <Message tone="danger" text={`The sign-in expired ${when(chat.expired_at)} and could not be renewed. AI reports "AI unavailable" until someone signs in again.`} />
      ) : null}
      {login?.mine ? (
        <View testID="ai-chatgpt-pending" style={{ gap: 8, marginBottom: 12 }}>
          <Text style={{ color: c.text, fontSize: 14 }}>1. Open the OpenAI sign-in page and sign in with the ChatGPT account.</Text>
          <Button label="Open sign-in page" size="small" onPress={() => Linking.openURL(login.verification_url!).catch(reportCaughtWithoutDetail("open the sign-in page"))} />
          <Text style={{ color: c.text, fontSize: 14 }}>2. Enter this code:</Text>
          <Text selectable testID="ai-chatgpt-code" style={{ color: c.text, fontSize: 28, fontWeight: "700", letterSpacing: 4, fontFamily: "monospace" }}>
            {login.user_code}
          </Text>
          <Text style={s.label}>This page updates by itself once you approve. The code expires {when(login.expires_at)}.</Text>
        </View>
      ) : login ? (
        <View testID="ai-chatgpt-pending-other" style={{ marginBottom: 12 }}>
          <Message tone="warn" text={`${login.started_by || "Another admin"} started a ChatGPT sign-in ${when(login.started_at)}. Only they see its code; it expires ${when(login.expires_at)}.`} />
        </View>
      ) : null}
      {blocked ? <Message tone="warn" text={blocked} /> : null}
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
        {!blocked && (chat.state !== "connected" || login) ? (
          <Button testID="ai-chatgpt-signin" variant="primary" icon={LogIn} loading={ai.busy === "start"}
            label={login ? "Start again" : "Sign in with ChatGPT"} onPress={ai.startSignIn} />
        ) : null}
        {login ? (
          <Button testID="ai-chatgpt-cancel" icon={X} label="Cancel sign-in" loading={ai.busy === "cancel"} onPress={ai.cancelSignIn} />
        ) : null}
        {chat.state !== "disconnected" ? (
          <Button testID="ai-chatgpt-disconnect" variant="danger" icon={Unplug} label="Disconnect" loading={ai.busy === "disconnect"} onPress={ai.disconnect} />
        ) : null}
      </View>
    </Card>
  );
}

function AnthropicKeyCard({ ai }: { ai: ReturnType<typeof useAiSettings> }) {
  const [key, setKey] = useState("");
  const st = ai.status!;
  const claude = claudeOf(st);
  const blocked = !st.config.can_store_tokens
    ? "The server has no AI_TOKEN_ENCRYPTION_KEY, so it refuses to store an API key."
    : null;
  return (
    <Card title="Anthropic API key (Claude)" description="Pay-per-token access to Claude. The key is checked with Anthropic before it is kept, stored encrypted, and never shown again."
      actions={<Badge testID="ai-anthropic-state" label={claude.configured ? "Key loaded" : "No key"} tone={claude.configured ? "ok" : "neutral"} />}
      style={{ flex: 1, minWidth: 320 }}>
      {claude.source === "cockpit" ? (
        <View testID="ai-anthropic-key">
          <Line label="Key" value={`ending ${claude.last4}`} />
          <Line label="Loaded by" value={claude.set_by} />
          <Line label="Loaded" value={when(claude.set_at)} />
        </View>
      ) : claude.source === "server" ? (
        <Line label="Key" value="Set on the server (ANTHROPIC_API_KEY)" />
      ) : null}
      {claude.unreadable ? (
        <Message tone="danger" text="The stored key can't be read (the encryption key changed). Load it again." />
      ) : null}
      {blocked ? <Message tone="warn" text={blocked} /> : (
        <View style={{ gap: 8, marginTop: 8 }}>
          <Field testID="ai-anthropic-input" label={claude.source === "cockpit" ? "Replace with a new key" : "API key"}
            value={key} onChangeText={setKey} placeholder="sk-ant-…" secureTextEntry autoCapitalize="none"
            autoCorrect={false} autoComplete="off" hint="From the Anthropic Console: Settings > API keys." />
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Button testID="ai-anthropic-load" variant="primary" icon={KeyRound} label="Load key" loading={ai.busy === "key"}
              disabled={!key.trim().startsWith("sk-ant-")} onPress={() => ai.loadAnthropicKey(key.trim(), () => setKey(""))} />
            {claude.source === "cockpit" || claude.unreadable ? (
              <Button testID="ai-anthropic-remove" variant="danger" icon={Trash2} label="Remove key" onPress={ai.removeAnthropicKey} />
            ) : null}
          </View>
        </View>
      )}
    </Card>
  );
}

function ChoiceCard({ ai }: { ai: ReturnType<typeof useAiSettings> }) {
  const { s } = useAdminUi();
  const st = ai.status!;
  const [provider, setProvider] = useState<AiProvider>(st.provider);
  const [model, setModel] = useState(st.models[st.provider]);
  // The list loaded for a provider; one loaded for the other provider is not shown.
  const [loaded, setLoaded] = useState<{ provider: AiProvider; models?: AiModel[]; error?: string } | null>(null);
  const models = loaded?.provider === provider ? (loaded.models ?? null) : null;
  const modelsError = loaded?.provider === provider ? (loaded.error ?? null) : null;

  useEffect(() => {
    let live = true;
    fetchModels(provider).then(
      (list) => live && setLoaded({ provider, models: list }),
      (e) => live && setLoaded({ provider, error: e?.message || "Could not load the models." }),
    );
    return () => {
      live = false;
    };
  }, [provider]);

  const pickProvider = (p: AiProvider) => {
    setProvider(p);
    setModel(st.models[p]);
  };
  const changed = provider !== st.provider || model !== st.models[provider];
  const chatgptReady = (st.chatgpt.state === "connected" || st.chatgpt.state === "renewal_due") && st.config.subscription_enabled;

  return (
    <Card title="Provider and model" description="What the app's AI runs on. Applies to every new AI request." style={{ flex: 1, minWidth: 320 }}
      actions={<Badge testID="ai-current" label={`${PROVIDER_LABEL[st.provider]} · ${st.model}`} tone="info" />}>
      <Text style={[s.label, { marginBottom: 6 }]}>Provider</Text>
      <Choice testID="ai-provider-openai_api" label={PROVIDER_LABEL.openai_api} selected={provider === "openai_api"}
        detail={st.openai_api.configured ? "Key set on the server. Billed per token." : "No OPENAI_API_KEY on the server: AI reports unavailable."}
        onPress={() => pickProvider("openai_api")} />
      <Choice testID="ai-provider-anthropic_api" label={PROVIDER_LABEL.anthropic_api} selected={provider === "anthropic_api"}
        disabled={!claudeOf(st).configured}
        detail={claudeOf(st).configured ? "Key loaded. Billed per token by Anthropic." : "Load an Anthropic API key first."}
        onPress={() => pickProvider("anthropic_api")} />
      <Choice testID="ai-provider-chatgpt" label={PROVIDER_LABEL.chatgpt} selected={provider === "chatgpt"} disabled={!chatgptReady}
        detail={chatgptReady ? `Signed in${st.chatgpt.email ? ` as ${st.chatgpt.email}` : ""}.` : "Sign in with ChatGPT first."}
        onPress={() => pickProvider("chatgpt")} />
      <Text style={[s.label, { marginTop: 10, marginBottom: 6 }]}>Model</Text>
      {modelsError ? <Message tone="danger" text={modelsError} testID="ai-models-error" /> : null}
      {models?.map((m) => (
        <Choice key={m.id} testID={`ai-model-${m.id}`} label={m.label} selected={model === m.id}
          detail={[m.id, m.id === st.models[provider] ? "current" : null, m.default ? "default" : null].filter(Boolean).join(" · ")}
          onPress={() => setModel(m.id)} />
      ))}
      <View style={{ flexDirection: "row", marginTop: 8 }}>
        <Button testID="ai-save" variant="primary" label="Save" disabled={!changed || !models} loading={ai.busy === "save"}
          onPress={() => ai.save(provider, model, st.revision)} />
      </View>
    </Card>
  );
}

export default function AdminAiScreen() {
  const ai = useAiSettings();
  return (
    <AdminPage scroll testID="admin-ai">
      <PageHeader title="AI" description="The provider and model behind market analysis, tyre estimates, vehicle insights and advert copy."
        actions={<Button icon={RefreshCw} label="Refresh" onPress={ai.load} />} />
      {ai.status && ai.loadError ? (
        <Message tone="danger" testID="ai-stale" text={`Couldn't refresh these settings, so they may be out of date. ${ai.loadError}`} />
      ) : null}
      {ai.error ? <Message tone="danger" text={ai.error} testID="ai-error" /> : null}
      {ai.notice ? <Message tone="ok" text={ai.notice} testID="ai-notice" /> : null}
      {!ai.status ? (
        ai.loadError ? (
          <EmptyState icon={Bot} title="Could not load the AI settings" detail={ai.loadError}
            action={<Button label="Try again" onPress={ai.load} />} />
        ) : (
          <EmptyState icon={Bot} title="Loading…" />
        )
      ) : (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16, alignItems: "flex-start" }}>
          <Card title="OpenAI inspection API" description="Separate Railway credential for the guided voice inspection and photo checks. The selected text AI provider is unchanged." style={{ flex: 1, minWidth: 320 }}
            actions={<Badge label={ai.status.inspection_api?.configured ? "Key present" : "Key not set"} tone={ai.status.inspection_api?.configured ? "ok" : "neutral"} />}>
            <Line label="Variable" value="OPENAI_INSPECTION_API_KEY" />
            <Line label="Storage" value="Railway backend service" />
            <Line label="Scope" value="Development inspection only; subscription selection unchanged" />
          </Card>
          <AnthropicKeyCard ai={ai} />
          <SignInCard ai={ai} />
          {/* Re-mounted when the saved choice changes, so the draft starts from what is now saved. */}
          <ChoiceCard key={`${ai.status.revision}:${ai.status.chatgpt.state}:${claudeOf(ai.status).configured}`} ai={ai} />
        </View>
      )}
      <ConfirmDialog ask={ai.ask} onClose={ai.closeAsk} />
    </AdminPage>
  );
}
