/**
 * The side panel where an admin installs a provider's settings (#866): Postmark (#1127), the outgoing mail server
 * (SMTP) or BulkSMS. "Check connection and save" signs in to the provider without sending anything; only settings that pass are saved,
 * so a mistake leaves the working settings in place. The password or token secret is sealed on the server and never
 * comes back: left blank, the installed one is kept, but only for the same server and account.
 *
 * Every change needs a recent passkey or authenticator sign-in. When the server asks for one, the panel shows the
 * prompt where "Confirm your identity" stands, then saves again.
 */
import React, { useRef, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View, useWindowDimensions, type TextInputProps } from "react-native";
import { PopupModal } from "@/src/components/PopupModal";
import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { needsStepUp } from "@/src/features/admin-shell/ActionDialog";
import { Button, useAdminUi } from "@/src/features/admin-shell/ui";
import StepUpPrompt from "@/src/features/profile/StepUpPrompt";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { sastLocaleDateString } from "@/src/utils/sast";
import { PROVIDER_NAME, errorText, formatFrom, parseFrom, send, type Provider, type SettingsView } from "./api";
import { MONO, Note } from "./parts";

type Props = {
  provider: Provider | null;
  settings: SettingsView;
  onClose: () => void;
  onSaved: (next: SettingsView, message: string) => void;
  /** Asks to remove the installed settings (a confirmed step of its own). */
  onRemove: (provider: Provider) => void;
  /** Reads the settings again after a save was refused as made from an old copy (409). True if the read worked. */
  onStale: () => Promise<boolean>;
  /** The screen's copy of the settings is known to be out of date (a 409 and no successful read since). */
  outdated: boolean;
};

type Factors = { totp: boolean; passkeys: number };

function Input({ label, hint, mono, testID, ...input }: TextInputProps & { label: string; hint?: string; mono?: boolean }) {
  const { c } = useAdminUi();
  return (
    <View style={{ gap: 5, marginBottom: 12 }}>
      <Text style={{ color: c.textSecondary, fontSize: 12, fontWeight: "500" }}>{label}</Text>
      <TextInput testID={testID} accessibilityLabel={label} placeholderTextColor={c.textDisabled} autoCapitalize="none"
        autoCorrect={false} {...input}
        style={{ borderWidth: 1, borderColor: c.border, backgroundColor: c.bg, borderRadius: 8, paddingHorizontal: 10,
          paddingVertical: 8, minHeight: 36, color: c.text, fontSize: mono ? 12.5 : 14, fontFamily: mono ? MONO : undefined }} />
      {hint ? <Text style={{ color: c.textSecondary, fontSize: 12, lineHeight: 17 }}>{hint}</Text> : null}
    </View>
  );
}

function Choice({ label, selected, onPress, testID }: { label: string; selected: boolean; onPress: () => void; testID?: string }) {
  const { c } = useAdminUi();
  return (
    <Pressable testID={testID} accessibilityRole="radio" accessibilityState={{ selected }} onPress={onPress}
      style={{ flex: 1, minWidth: 150, borderWidth: 1, borderColor: selected ? c.text : c.border, borderRadius: 8,
        backgroundColor: selected ? c.cardElev : c.bg, paddingHorizontal: 10, paddingVertical: 8, minHeight: 36, justifyContent: "center" }}>
      <Text style={{ color: selected ? c.text : c.textSecondary, fontSize: 14, fontWeight: selected ? "600" : "400" }}>{label}</Text>
    </Pressable>
  );
}

/**
 * The panel exists only while it is open. Each opening mounts a fresh form from what is installed now (never a secret:
 * the server doesn't send one), and closing (Cancel or a save) unmounts it, so a typed secret is held only while open.
 *
 * If another admin saved first (409), the form is thrown away: the settings are read again and a fresh form shows what
 * is saved now, with the typed secret cleared and a note asking the admin to check it. The old draft is never re-sent.
 */
export function ProviderSheet(props: Props) {
  const { provider, settings, outdated, onClose, onSaved, onStale } = props;
  const [round, setRound] = useState(0);
  // This opening's own refresh after a 409 worked: say the form now shows what is saved.
  const [refreshed, setRefreshed] = useState(false);
  // Bumped when the panel closes: a refresh that finishes after that belongs to an earlier opening and changes nothing
  // here (the screen still takes the settings it read).
  const opening = useRef(0);
  if (!provider || !settings.providers[provider]) return null;
  const stale = async () => {
    const mine = opening.current;
    const fresh = await onStale();
    if (fresh && mine === opening.current) {
      setRefreshed(true);
      setRound((r) => r + 1); // a fresh form from the settings just read, even if "outdated" never showed
    }
    return fresh;
  };
  const closed = () => { opening.current += 1; setRefreshed(false); };
  // While the screen's copy is known to be out of date, the form can't be edited or saved. When a read succeeds the
  // key changes, so the form is rebuilt from the settings just read.
  return (
    <ProviderForm key={`${provider}:${round}:${outdated ? "outdated" : "current"}`} {...props} provider={provider}
      notice={outdated ? STALE_UNREAD : refreshed ? STALE_NOTE : null} onStale={stale}
      onClose={() => { closed(); onClose(); }}
      onSaved={(next, message) => { closed(); onSaved(next, message); }} />
  );
}

const STALE_NOTE = "Another admin changed these settings while you were editing. This shows what is saved now. "
  + "Check it, enter the password or token secret again if needed, and save.";
const STALE_UNREAD = "Another admin changed these settings while you were editing, and the current settings couldn't "
  + "be read. Load them before saving.";

function ProviderForm({ provider, settings, onClose, onSaved, onRemove, onStale, notice, outdated }:
  Props & { provider: Provider; notice: string | null }) {
  const { c } = useAdminUi();
  const colors = useThemeColors();
  const { user } = useAuth();
  const { width } = useWindowDimensions();
  const p = settings.providers[provider];
  const installed = p.source === "cockpit";

  const [host, setHost] = useState(installed ? p.host || "" : "");
  const [security, setSecurity] = useState<"starttls" | "tls">(installed && p.security === "tls" ? "tls" : "starttls");
  const [username, setUsername] = useState(installed ? p.username || "" : "");
  const [password, setPassword] = useState("");
  const [from, setFrom] = useState(installed ? formatFrom(p.from_name, p.from_address) : "");
  const [bounce, setBounce] = useState(installed ? p.bounce_address || "" : "");
  const [tokenId, setTokenId] = useState("");
  const [replyTo, setReplyTo] = useState(installed ? p.reply_to || "" : "");
  const [stream, setStream] = useState(installed ? p.message_stream || "outbound" : "outbound");
  const [busy, setBusy] = useState(false);
  // The credentials PUT is on its way: the panel can't be closed, so its answer always lands on the panel that sent it.
  const [sending, setSending] = useState(false);
  const dismiss = () => { if (!sending) onClose(); };
  const [error, setError] = useState<string | null>(notice);
  const [stepUp, setStepUp] = useState<Factors | null>(null);
  const email = provider === "smtp"; // the outgoing mail server's form
  const postmark = provider === "postmark";
  const channel = email || postmark ? "Email" : "SMS";
  const title = PROVIDER_NAME[provider];
  const subtitle = installed
    ? `${channel} · installed in the cockpit${p.installed_at ? ` ${sastLocaleDateString(p.installed_at, "en-ZA", { day: "numeric", month: "short", year: "numeric" })}` : ""}`
    : p.source === "environment" || (p.source === "none" && p.environment_available)
      ? `${channel} · using the Railway settings`
      : `${channel} · not set up`;
  const keep = installed && p.secret_set;
  const domain = (parseFrom(from)?.address || p.from_address || "").split("@")[1] || "your domain";

  const save = async () => {
    if (busy) return;
    setError(null);
    let body: object;
    if (email) {
      const f = parseFrom(from);
      if (!f) {
        setError("Enter the from address as an address, or as a name and <address>.");
        return;
      }
      body = {
        revision: settings.revision, host: host.trim(), port: security === "tls" ? 465 : 587, security,
        username: username.trim(), password: password || null, from_address: f.address, from_name: f.name || "TradeAPP",
        reply_to: installed ? p.reply_to || null : null, bounce_address: bounce.trim() || null,
      };
    } else if (postmark) {
      const f = parseFrom(from);
      if (!f) {
        setError("Enter the from address as an address, or as a name and <address>.");
        return;
      }
      body = {
        revision: settings.revision, server_token: password.trim() || null, from_address: f.address,
        from_name: f.name || "TradeAPP", reply_to: replyTo.trim() || null, message_stream: stream.trim() || "outbound",
      };
    } else {
      body = { revision: settings.revision, token_id: tokenId.trim(), token_secret: password || null };
    }
    setBusy(true);
    setSending(true);
    try {
      const next = (await send(`/providers/${provider}/credentials`, "PUT", body)) as SettingsView;
      setSending(false);
      onSaved(next, email ? "Mail server checked and saved." : postmark ? "Postmark checked and saved." : "BulkSMS checked and saved.");
    } catch (e) {
      setSending(false); // released before any refresh, so the panel can be closed while it reads
      if ((e as { status?: number })?.status === 409) {
        // Saved meanwhile by someone else: drop this draft and its secret, read again, and show a fresh form.
        setPassword("");
        setTokenId("");
        await onStale();
        return;
      }
      setBusy(false);
      if (needsStepUp(e)) {
        try {
          const f = await apiFetch("/api/auth/mfa");
          setStepUp({ totp: !!f.totp, passkeys: Number(f.passkeys) || 0 });
        } catch {
          setError("Confirm with your passkey or authenticator code (in your security settings), then try again.");
        }
        return;
      }
      setError(errorText(e));
    }
  };

  const narrow = width < 700;
  return (
    <PopupModal visible transparent onRequestClose={dismiss}>
      <Pressable onPress={dismiss} accessibilityLabel="Close" style={{ flex: 1, backgroundColor: c.overlay,
        flexDirection: "row", justifyContent: "flex-end" }}>
        <Pressable onPress={(e) => e.stopPropagation?.()} testID="notifications-sheet" accessibilityViewIsModal
          accessibilityLabel={title}
          style={{ width: narrow ? "100%" : 480, height: "100%", backgroundColor: c.card, borderLeftWidth: 1, borderLeftColor: c.border }}>
          <ScrollView contentContainerStyle={{ paddingHorizontal: narrow ? 18 : 24, paddingVertical: 22 }} keyboardShouldPersistTaps="handled">
            <Text accessibilityRole="header" style={{ color: c.text, fontSize: 18, fontWeight: "700", marginBottom: 4 }}>
              {title}
            </Text>
            <Text style={{ color: c.textSecondary, fontSize: 14 }}>{subtitle}</Text>
            <Note style={{ marginVertical: 12 }}>
              {email
                ? "Mail keeps going through the current settings until the new ones pass \"Check connection\". The password is encrypted and can't be shown again."
                : postmark
                  ? "Mail keeps going through the current settings until the new token passes \"Check connection\", which reads your Postmark server without sending anything. The token is encrypted and can't be shown again."
                  : "Texts keep going through the current settings until the new ones pass \"Check connection\". The token secret is encrypted and can't be shown again."}
            </Note>
            {postmark ? (
              <>
                <Input editable={!outdated} testID="notifications-postmark-token" label="Server API token" mono value={password}
                  onChangeText={setPassword} secureTextEntry
                  placeholder={keep ? "•••••••••••••••• (leave blank to keep)" : "From your Postmark server's API Tokens tab"}
                  hint={keep ? "Leave blank to keep the installed token." : "Use the server token, not the account token."} />
                <Input editable={!outdated} testID="notifications-postmark-from" label="From name and address" value={from} onChangeText={setFrom}
                  placeholder="TradeAPP <notifications@example.co.za>" />
                <Input editable={!outdated} testID="notifications-postmark-reply-to" label="Reply-to (optional)" mono value={replyTo}
                  onChangeText={setReplyTo} placeholder="support@example.co.za" />
                <Input editable={!outdated} testID="notifications-postmark-stream" label="Message stream" mono value={stream}
                  onChangeText={setStream} placeholder="outbound"
                  hint="Postmark's transactional stream is called outbound. Change it only if you made another one." />
                <Note style={{ marginBottom: 12 }}>
                  {`Verify ${domain} in Postmark (its DKIM and Return-Path records) before switching email on. The connection check proves the token; only the test email proves the from address.`}
                </Note>
              </>
            ) : email ? (
              <>
                <Input editable={!outdated} testID="notifications-smtp-host" label="Server" mono value={host} onChangeText={setHost}
                  placeholder="mail.example.co.za" />
                <View style={{ gap: 5, marginBottom: 12 }}>
                  <Text style={{ color: c.textSecondary, fontSize: 12, fontWeight: "500" }}>Port and security</Text>
                  <View accessibilityRole="radiogroup" style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                    <Choice testID="notifications-smtp-587" label="587 · STARTTLS" selected={security === "starttls"} onPress={() => !outdated && setSecurity("starttls")} />
                    <Choice testID="notifications-smtp-465" label="465 · TLS" selected={security === "tls"} onPress={() => !outdated && setSecurity("tls")} />
                  </View>
                </View>
                <Input editable={!outdated} testID="notifications-smtp-username" label="Username" mono value={username} onChangeText={setUsername}
                  placeholder="notifications@example.co.za" />
                <Input editable={!outdated} testID="notifications-smtp-password" label="Password" mono value={password} onChangeText={setPassword}
                  secureTextEntry placeholder={keep ? "•••••••••••••••• (leave blank to keep)" : "Password"}
                  hint={keep ? "Kept only while the server, port and username stay the same." : undefined} />
                <Input editable={!outdated} testID="notifications-smtp-from" label="From name and address" value={from} onChangeText={setFrom}
                  placeholder="TradeAPP <notifications@example.co.za>" />
                <Input editable={!outdated} testID="notifications-smtp-bounce" label="Bounce mailbox (optional)" mono value={bounce} onChangeText={setBounce}
                  placeholder="bounces@example.co.za"
                  hint="Must be on the from address domain and allowed by your mail server. Only the test email proves it." />
                <Note style={{ marginBottom: 12 }}>
                  {`Publish SPF, DKIM and DMARC for ${domain}, or mail may land in spam. Railway must be on the Pro plan for the server to be reachable.`}
                </Note>
              </>
            ) : (
              <>
                <Input editable={!outdated} testID="notifications-bulksms-token-id" label="Token ID" mono value={tokenId} onChangeText={setTokenId}
                  placeholder={installed && p.token_id ? `${p.token_id} (enter the full token ID to save)` : "Token ID"} />
                <Input editable={!outdated} testID="notifications-bulksms-secret" label="Token secret" mono value={password} onChangeText={setPassword}
                  secureTextEntry placeholder={keep ? "•••••••••••••••• (leave blank to keep)" : "Token secret"}
                  hint={keep ? "Kept only while the token ID stays the same." : undefined} />
              </>
            )}
            <View style={{ gap: 5, marginBottom: 12 }}>
              <Text style={{ color: c.textSecondary, fontSize: 12, fontWeight: "500" }}>Confirm your identity</Text>
              {stepUp ? (
                <View testID="notifications-sheet-step-up" style={{ borderWidth: 1, borderColor: c.border, borderRadius: 8, padding: 12 }}>
                  <StepUpPrompt totp={stepUp.totp} passkeys={stepUp.passkeys} userId={user?.id} colors={colors}
                    onCancel={() => setStepUp(null)} onDone={() => { setStepUp(null); void save(); }} />
                </View>
              ) : (
                <View style={{ borderWidth: 1, borderColor: c.border, backgroundColor: c.bg, borderRadius: 8, paddingHorizontal: 10,
                  paddingVertical: 8, minHeight: 36, justifyContent: "center" }}>
                  <Text style={{ color: c.text, fontSize: 14 }}>Use a passkey or authenticator</Text>
                </View>
              )}
            </View>
            <Note tone="warn" style={{ marginBottom: 14 }}>
              {email || postmark
                ? "Removing these settings pauses email if they are the ones sending it. Switching provider, or to the Railway settings, is a separate, confirmed step."
                : "Removing these settings pauses SMS. Switching to the Railway settings is a separate, confirmed step."}
            </Note>
            {error ? (
              <Text testID="notifications-sheet-error" accessibilityRole="alert"
                style={{ color: c.danger, fontSize: 13, marginBottom: 12 }}>{error}</Text>
            ) : null}
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              {outdated ? (
                <Button testID="notifications-sheet-reload" variant="primary" label="Load current settings" loading={busy}
                  onPress={() => { setBusy(true); void onStale().then((ok) => { if (!ok) setBusy(false); }); }} />
              ) : (
                <Button testID="notifications-sheet-save" variant="primary" label="Check connection and save" loading={busy} onPress={save} />
              )}
              <Button testID="notifications-sheet-cancel" label="Cancel" disabled={sending} onPress={dismiss} />
              <Button testID="notifications-sheet-remove" variant="danger" label="Remove settings" disabled={!installed || busy || outdated}
                onPress={() => onRemove(provider)} />
            </View>
          </ScrollView>
        </Pressable>
      </Pressable>
    </PopupModal>
  );
}
