/**
 * Channels and providers: email through Postmark or the outgoing mail server (an admin picks one), SMS through
 * BulkSMS. One provider per channel at a time and no automatic backup (owner, 14 Dec 2026); Postmark is the default
 * email provider because Railway blocks outbound SMTP below its Pro plan (owner, 15 Dec 2026, #1127). Switching
 * provider, or to the Railway settings, is a separate, confirmed step.
 */
import React from "react";
import { Text, View } from "react-native";
import { Badge, Button, Card, useAdminUi, type Tone } from "@/src/features/admin-shell/ui";
import { sastDay, sastLocaleString } from "@/src/utils/sast";
import {
  CHANNEL_PROVIDERS, PROVIDER_NAME, healthBadge, isEmail, providerFor, reasonText,
  type Channel, type Provider, type ProviderView, type SettingsView,
} from "./api";
import { KV, Note, Toggle } from "./parts";

export type ChannelActions = {
  toggleChannel: (channel: Channel, on: boolean) => void;
  edit: (provider: Provider) => void;
  test: (provider: Provider) => void;
  check: (provider: Provider) => void;
  useSource: (provider: Provider, source: "cockpit" | "environment") => void;
  /** Makes this provider the one its channel sends through. */
  useProvider: (provider: Provider) => void;
  setPaused: (paused: boolean) => void;
  testing: Provider | null;
  checking: Provider | null;
};

/** A stored time in SAST, with its date when that is not today. */
const time = (iso: string) => sastLocaleString(iso, "en-ZA", { hour: "2-digit", minute: "2-digit", hour12: false,
  ...(sastDay(iso) === sastDay(new Date().toISOString()) ? null : { day: "numeric", month: "short", year: "numeric" }) });

const CHECK_OK: Record<Provider, string> = { postmark: "Token OK", smtp: "TLS and sign-in OK", bulksms: "Sign-in OK" };

function LastCheck({ p, provider }: { p: ProviderView; provider: Provider }) {
  const h = p.health;
  // The newest of the two: a check, or a message that changed the state since.
  const last = [h.at, h.checked_at].filter((v): v is string => !!v).sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  let label: string;
  let tone: Tone;
  if (h.state === "ok") {
    label = `${CHECK_OK[provider]}${last ? ` · ${time(last)} SAST` : ""}`;
    tone = "ok";
  } else if (h.state === "needs_attention" || h.state === "unreachable") {
    label = `${reasonText(h.code) || "Check failed"}${last ? ` · ${time(last)} SAST` : ""}`;
    tone = h.state === "needs_attention" ? "danger" : "warn";
  } else {
    label = "Not checked yet";
    tone = "neutral";
  }
  return <Badge testID={`notifications-${provider}-last-check`} label={label} tone={tone} />;
}

function SourceBadge({ p, provider }: { p: ProviderView; provider: Provider }) {
  const label = p.source === "cockpit" ? "Installed in the cockpit"
    : p.source === "environment" || (p.source === "none" && p.environment_available) ? "From Railway settings" : "Not set up";
  return <Badge testID={`notifications-${provider}-source`} label={label} tone={p.source === "cockpit" ? "ok" : label === "Not set up" ? "neutral" : "info"} />;
}

const NOT_SET_UP: Record<Provider, string> = {
  postmark: "No Postmark server is set up. Set it up, then send a test email before email goes out through it.",
  smtp: "No mail server is set up. It needs Railway's Pro plan to connect. Set one up, then send a test email before using it.",
  bulksms: "No BulkSMS account is set up. Set it up, then send a test before switching SMS on.",
};

function ProviderBox({ provider, p, actions, inUse, choosable }: {
  provider: Provider; p: ProviderView; actions: ChannelActions; inUse: boolean; choosable: boolean;
}) {
  const { c } = useAdminUi();
  const badge = healthBadge(p);
  const configured = p.state === "ok";
  const email = isEmail(provider);
  return (
    <View testID={`notifications-provider-${provider}`} style={{ borderWidth: 1, borderColor: inUse && choosable ? c.text : c.border,
      borderRadius: 10, paddingHorizontal: 14, paddingVertical: 12, marginTop: 12, backgroundColor: c.cardElev }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <Text style={{ color: c.text, fontSize: 14, fontWeight: "700" }}>{PROVIDER_NAME[provider]}</Text>
        {choosable && inUse ? <Badge testID={`notifications-${provider}-in-use`} label="Sends email" tone="info" /> : null}
        <Badge testID={`notifications-${provider}-health`} label={badge.label} tone={badge.tone} />
        <View style={{ marginLeft: "auto", flexDirection: "row", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {configured ? (
            <Button testID={`notifications-${provider}-check`} size="small" label="Check connection"
              loading={actions.checking === provider} onPress={() => actions.check(provider)} />
          ) : null}
          {configured ? (
            <Button testID={`notifications-${provider}-test`} size="small" label={email ? "Send test email" : "Test"}
              loading={actions.testing === provider} onPress={() => actions.test(provider)} />
          ) : null}
          {choosable && !inUse && configured ? (
            <Button testID={`notifications-${provider}-use`} size="small" label="Use for email"
              onPress={() => actions.useProvider(provider)} />
          ) : null}
          <Button testID={`notifications-${provider}-edit`} size="small" label={configured ? (email ? "Edit settings" : "Edit") : "Set up"}
            variant={configured ? "secondary" : "primary"} onPress={() => actions.edit(provider)} />
        </View>
      </View>
      {configured ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, columnGap: 16, marginTop: 12 }}>
          {provider === "postmark" ? (
            <>
              <KV label="Server token">Server token •••• set</KV>
              <KV label="From">{p.from_name ? `${p.from_name} <${p.from_address}>` : p.from_address || "—"}</KV>
              <KV label="Last check"><LastCheck p={p} provider={provider} /></KV>
              <KV label="Source"><SourceBadge p={p} provider={provider} /></KV>
              <KV label="Message stream" mono>{p.message_stream || "outbound"}</KV>
              <KV label="Reply-to" mono>{p.reply_to || "—"}</KV>
            </>
          ) : provider === "smtp" ? (
            <>
              <KV label="Server" mono>{`${p.host}:${p.port} · ${p.security === "tls" ? "TLS" : "STARTTLS"}`}</KV>
              <KV label="Sign-in">{`${p.username} · password •••• set`}</KV>
              <KV label="From">{p.from_name ? `${p.from_name} <${p.from_address}>` : p.from_address || "—"}</KV>
              <KV label="Last check"><LastCheck p={p} provider={provider} /></KV>
              <KV label="Source"><SourceBadge p={p} provider={provider} /></KV>
              <KV label="Bounce mailbox" mono>{p.bounce_address || "—"}</KV>
            </>
          ) : (
            <>
              <KV label="Token" mono>{p.token_id || "••••"}</KV>
              <KV label="Source"><SourceBadge p={p} provider={provider} /></KV>
              <KV label="Last check"><LastCheck p={p} provider={provider} /></KV>
            </>
          )}
        </View>
      ) : (
        <Text style={{ color: c.textSecondary, fontSize: 13, marginTop: 10, lineHeight: 19 }}>
          {p.state === "unreadable"
            ? "The installed settings can't be read, so this provider is paused. Install them again."
            : NOT_SET_UP[provider]}
        </Text>
      )}
    </View>
  );
}

function ChannelCard({ channel, settings, actions }: { channel: Channel; settings: SettingsView; actions: ChannelActions }) {
  const { c } = useAdminUi();
  const provider = providerFor(settings, channel);
  const choices = CHANNEL_PROVIDERS[channel].filter((name) => settings.providers[name]);
  const p = settings.providers[provider];
  const on = !!settings.channels[channel]?.enabled;
  const usable = !!p && p.state === "ok" && p.health.state !== "needs_attention";
  const email = channel === "email";
  const onRailway = !!p && (p.source === "environment" || (p.source === "none" && p.environment_available));
  const switchTo: "cockpit" | "environment" | null = !p ? null : onRailway ? (p.source === "environment" ? "cockpit" : null)
    : p.environment_available ? "environment" : null;
  return (
    <Card testID={`notifications-channel-${channel}`} style={{ flexBasis: 440, flexGrow: 1, minWidth: 0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <Text accessibilityRole="header" style={{ color: c.text, fontSize: 15, fontWeight: "700" }}>{email ? "Email" : "SMS"}</Text>
        <Toggle testID={`notifications-${channel}-switch`} label={`${email ? "Email" : "SMS"} on`} value={on}
          disabled={!on && !usable} onChange={(v) => actions.toggleChannel(channel, v)} />
        <Badge testID={`notifications-${channel}-state`} label={on ? "On" : "Off"} tone={on ? "ok" : "neutral"} />
      </View>
      <Text style={{ color: c.textSecondary, fontSize: 13, lineHeight: 19, marginTop: 2 }}>
        {email
          ? `Messages go through ${provider === "postmark" ? "Postmark" : "your outgoing mail server"}. If it is unclear whether it took a message, the message is held for an admin and never sent again on its own.`
          : "Messages go through BulkSMS. If it is unclear whether BulkSMS took a message, it is held for an admin and never sent again on its own."}
      </Text>
      {choices.map((name) => (
        <ProviderBox key={name} provider={name} p={settings.providers[name]} actions={actions}
          inUse={name === provider} choosable={choices.length > 1} />
      ))}
      <Note tone="dashed" style={{ marginTop: 12 }} testID={`notifications-${channel}-rule`}
        action={switchTo ? (
          <Button testID={`notifications-${provider}-use-${switchTo}`} size="small"
            label={switchTo === "environment" ? "Use the Railway settings" : "Use the cockpit settings"}
            onPress={() => actions.useSource(provider, switchTo)} />
        ) : undefined}>
        {email
          ? "One email provider at a time, no automatic backup. If it refuses the token, sign-in or certificate, email pauses and waits here as Needs attention until the settings are fixed and checked. Changing provider, or using the Railway settings instead, is a separate, confirmed step."
          : "One SMS account, no automatic backup. Using the BulkSMS settings in Railway instead is a separate, confirmed step."}
      </Note>
    </Card>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  const { c } = useAdminUi();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 8, paddingVertical: 10,
      borderBottomWidth: 1, borderBottomColor: c.border }}>
      <Text style={{ color: c.text, fontSize: 13, flex: 1 }}>{label}</Text>
      <View style={{ width: "40%" }}>{value}</View>
    </View>
  );
}

export function ChannelsTab({ settings, actions }: { settings: SettingsView; actions: ChannelActions }) {
  const { c } = useAdminUi();
  const paused = settings.dispatch_paused;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
      <ChannelCard channel="email" settings={settings} actions={actions} />
      <ChannelCard channel="sms" settings={settings} actions={actions} />
      <Card testID="notifications-sending" style={{ flexBasis: 440, flexGrow: 1, minWidth: 0 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <Text accessibilityRole="header" style={{ color: c.text, fontSize: 15, fontWeight: "700" }}>Sending</Text>
          <Badge testID="notifications-sending-state" label={paused ? "Paused" : "Running"} tone={paused ? "warn" : "ok"} />
        </View>
        <Text style={{ color: c.textSecondary, fontSize: 13, lineHeight: 19, marginTop: 2 }}>
          Pausing stops every email and SMS. Messages wait and go out after you resume, unless they expire first.
        </Text>
        <View style={{ flexDirection: "row", marginTop: 12 }}>
          <Button testID="notifications-pause" label={paused ? "Resume sending" : "Pause all sending"}
            variant={paused ? "primary" : "danger"} onPress={() => actions.setPaused(!paused)} />
        </View>
      </Card>
      <Card testID="notifications-later" style={{ flexBasis: 440, flexGrow: 1, minWidth: 0 }}>
        <Text accessibilityRole="header" style={{ color: c.text, fontSize: 15, fontWeight: "700" }}>Later channels</Text>
        <Text style={{ color: c.textSecondary, fontSize: 13, marginTop: 2 }}>Each channel moves to the shared service after testing.</Text>
        <View style={{ marginTop: 8 }}>
          <Row label="Push (phones and browsers)" value={<Badge label="Not moved yet" />} />
          <Row label="WhatsApp" value={<Badge label="Not moved yet" />} />
          <Row label="In-app inbox" value={<Badge label="Planned" />} />
        </View>
      </Card>
    </View>
  );
}

