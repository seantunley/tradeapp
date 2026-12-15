/**
 * Channels and providers: email through the outgoing mail server, SMS through BulkSMS. One account per channel and no
 * automatic backup (owner, 14 Dec 2026); using the Railway settings instead is a separate, confirmed step.
 */
import React from "react";
import { Text, View } from "react-native";
import { Badge, Button, Card, useAdminUi, type Tone } from "@/src/features/admin-shell/ui";
import { sastLocaleTimeString } from "@/src/utils/sast";
import { healthBadge, reasonText, type Channel, type Provider, type ProviderView, type SettingsView } from "./api";
import { KV, Note, Toggle } from "./parts";

export type ChannelActions = {
  toggleChannel: (channel: Channel, on: boolean) => void;
  edit: (provider: Provider) => void;
  test: (provider: Provider) => void;
  check: (provider: Provider) => void;
  useSource: (provider: Provider, source: "cockpit" | "environment") => void;
  setPaused: (paused: boolean) => void;
  testing: Provider | null;
  checking: Provider | null;
};

const time = (iso?: string | null) =>
  iso ? sastLocaleTimeString(iso, "en-ZA", { hour: "2-digit", minute: "2-digit", hour12: false }) : "";

function LastCheck({ p, provider }: { p: ProviderView; provider: Provider }) {
  const h = p.health;
  let label: string;
  let tone: Tone;
  if (h.state === "ok") {
    label = `${provider === "smtp" ? "TLS and sign-in OK" : "Sign-in OK"}${h.at ? ` · ${time(h.at)} SAST` : ""}`;
    tone = "ok";
  } else if (h.state === "needs_attention" || h.state === "unreachable") {
    label = `${reasonText(h.code) || "Check failed"}${h.at ? ` · ${time(h.at)} SAST` : ""}`;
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

function ProviderBox({ provider, p, actions }: { provider: Provider; p: ProviderView; actions: ChannelActions }) {
  const { c } = useAdminUi();
  const badge = healthBadge(p);
  const configured = p.state === "ok";
  const email = provider === "smtp";
  return (
    <View testID={`notifications-provider-${provider}`} style={{ borderWidth: 1, borderColor: c.border, borderRadius: 10,
      paddingHorizontal: 14, paddingVertical: 12, marginTop: 12, backgroundColor: c.cardElev }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <Text style={{ color: c.text, fontSize: 14, fontWeight: "700" }}>{email ? "Outgoing mail server" : "BulkSMS"}</Text>
        <Badge testID={`notifications-${provider}-health`} label={badge.label} tone={badge.tone} />
        <View style={{ marginLeft: "auto", flexDirection: "row", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {configured && p.health.state !== "ok" ? (
            <Button testID={`notifications-${provider}-check`} size="small" label="Check connection"
              loading={actions.checking === provider} onPress={() => actions.check(provider)} />
          ) : null}
          {configured ? (
            <Button testID={`notifications-${provider}-test`} size="small" label={email ? "Send test email" : "Test"}
              loading={actions.testing === provider} onPress={() => actions.test(provider)} />
          ) : null}
          <Button testID={`notifications-${provider}-edit`} size="small" label={configured ? (email ? "Edit settings" : "Edit") : "Set up"}
            variant={configured ? "secondary" : "primary"} onPress={() => actions.edit(provider)} />
        </View>
      </View>
      {configured ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, columnGap: 16, marginTop: 12 }}>
          {email ? (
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
            ? "The installed settings can't be read, so this channel is paused. Install them again."
            : email ? "No mail server is set up. Set one up, then send a test email before switching email on."
              : "No BulkSMS account is set up. Set it up, then send a test before switching SMS on."}
        </Text>
      )}
    </View>
  );
}

function ChannelCard({ channel, provider, settings, actions }: {
  channel: Channel; provider: Provider; settings: SettingsView; actions: ChannelActions;
}) {
  const { c } = useAdminUi();
  const p = settings.providers[provider];
  const on = !!settings.channels[channel]?.enabled;
  const usable = p.state === "ok" && p.health.state !== "needs_attention";
  const email = channel === "email";
  const onRailway = p.source === "environment" || (p.source === "none" && p.environment_available);
  const switchTo: "cockpit" | "environment" | null = onRailway ? (p.source === "environment" ? "cockpit" : null)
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
          ? "Messages go through your outgoing mail server. If it is unclear whether the server took a message, it is held for an admin and never sent again on its own."
          : "Messages go through BulkSMS. If it is unclear whether BulkSMS took a message, it is held for an admin and never sent again on its own."}
      </Text>
      <ProviderBox provider={provider} p={p} actions={actions} />
      <Note tone="dashed" style={{ marginTop: 12 }} testID={`notifications-${channel}-rule`}
        action={switchTo ? (
          <Button testID={`notifications-${provider}-use-${switchTo}`} size="small"
            label={switchTo === "environment" ? "Use the Railway settings" : "Use the cockpit settings"}
            onPress={() => actions.useSource(provider, switchTo)} />
        ) : undefined}>
        {email
          ? "One mail account, no automatic backup. If the server refuses the sign-in or the certificate, email pauses and waits here as Needs attention until the settings are fixed and checked. Using the server settings in Railway instead is a separate, confirmed step."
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
      <ChannelCard channel="email" provider="smtp" settings={settings} actions={actions} />
      <ChannelCard channel="sms" provider="bulksms" settings={settings} actions={actions} />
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

