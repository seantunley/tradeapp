/**
 * Profile's sections in the Car Feed look (app.js vProfile, #485): each a Panel (an ink block on the desktop, a hairline
 * section on the phone) with its title and Edit; the details as `.kv`, Sign-in security and Notifications as `.rows`.
 */
import React, { useCallback, useEffect, useState } from "react";
import { Platform, ScrollView, StyleSheet, Text, View } from "react-native";

import { apiFetch } from "@/src/api";
import { PopupModal } from "@/src/components/PopupModal";
import SecuritySection from "@/src/features/profile/SecuritySection";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { popupBackdrop } from "@/src/theme/popup";
import { TYPE } from "../fonts";
import { C, radius } from "../tokens";
import { Btn, KV, Panel, Row, Rows, Toggle } from "../ui";
import { NOT_SET, passkeyLine, type Row as Item } from "./model";
import { DevicePush } from "./DevicePush";
import { PasswordChange } from "./PasswordChange";
import { usePrefs, type Channel, type PrefMeta } from "./usePrefs";

type Action = { label: string; onPress: () => void; disabled?: boolean };

/** A section of key and value pairs, two across; an empty value reads "Not set" in sand. */
export function DetailCard({ title, rows, actions, note, testID }: { title: string; rows: Item[]; actions?: Action[]; note?: React.ReactNode; testID?: string }) {
  return (
    <Panel title={title} testID={testID} style={s.fill}
      right={actions?.length ? (
        <View style={{ flexDirection: "row", gap: 14 }}>
          {actions.map((a) => <Btn key={a.label} kind="link" label={a.label} onPress={a.onPress} disabled={a.disabled}
            accessibilityLabel={`${a.label}: ${title}`} style={{ paddingVertical: 0 }} />)}
        </View>
      ) : undefined}>
      <View style={{ marginTop: 4, marginBottom: 8, gap: 12 }}>
        <KV items={rows.map((r) => [r.k, r.v === NOT_SET ? <Text style={[TYPE.textMd, { color: C.sand, marginTop: 2 }]}>{NOT_SET}</Text> : r.v])} />
        {note}
      </View>
    </Panel>
  );
}

/** `.rows > li`: a label (and a sand line under it) with its button on the right. */
function Line({ label, sub, action, hint, onPress, testID }: { label: string; sub?: string; action: string; hint?: string; onPress: () => void; testID?: string }) {
  return (
    <Row>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[TYPE.textMd, { color: C.white }]}>{label}</Text>
        {sub ? <Text style={[TYPE.textSm, { color: C.sand }]}>{sub}</Text> : null}
      </View>
      <Btn small label={action} onPress={onPress} accessibilityLabel={hint ?? `${action}: ${label}`} testID={testID} />
    </Row>
  );
}

/** Sign-in security: change password in the app (current password first, PasswordChange), passkeys and the
 *  authenticator app, both managed in today's security settings, opened in a pop-up. */
export function SecurityCard({ inline = false }: { inline?: boolean } = {}) {
  const colors = useThemeColors();
  const [status, setStatus] = useState<{ totp: boolean; passkeys: number } | null>(null);
  const [open, setOpen] = useState<boolean | "devices">(false);
  const [changing, setChanging] = useState(false);
  const load = useCallback(() => { apiFetch("/api/auth/mfa").then(setStatus, () => {}); }, []);
  useEffect(load, [load]);
  return (
    <Panel flat={inline} title={inline ? undefined : "Sign-in security"} testID="profile-security" style={s.fill}>
      <Rows>
        <Line label="Password" action="Change" hint="Change your password (your current password is needed)"
          onPress={() => setChanging(true)} testID="profile-password" />
        <Line label="Signed-in devices" action="Manage" onPress={() => setOpen("devices")} testID="profile-devices" />
        <Line label="Passkeys" sub={passkeyLine(status?.passkeys ?? 0)} action="Add passkey" onPress={() => setOpen(true)} testID="profile-passkeys" />
        <Line label="Authenticator app" sub={status?.totp ? "On · 6-digit code at sign-in" : "6-digit code at sign-in"}
          action={status?.totp ? "Manage" : "Set up"} onPress={() => setOpen(true)} testID="profile-totp" />
      </Rows>
      <PasswordChange visible={changing} onClose={() => setChanging(false)} />
      <PopupModal visible={!!open} transparent animationType="fade" onRequestClose={() => { setOpen(false); load(); }}>
        <View style={popupBackdrop}>
          <View style={s.pop}>
            <ScrollView contentContainerStyle={{ padding: 16 }}>
              <SecuritySection colors={colors} openDevices={open === "devices"} />
              <Btn label="Done" onPress={() => { setOpen(false); load(); }} testID="profile-security-done" />
            </ScrollView>
          </View>
        </View>
      </PopupModal>
    </Panel>
  );
}

const CHANNELS: { id: Channel; name: string }[] = [{ id: "push", name: "Push" }, { id: "email", name: "Email" }];

/** One channel's switch for an item, or the locked state the mockup shows: "Always in the app", "Not by email". */
function ChannelCell({ k, meta, channel, p, wide }: {
  k: string; meta: PrefMeta; channel: { id: Channel; name: string }; p: ReturnType<typeof usePrefs>; wide: boolean;
}) {
  const channels = meta.channels || ["push"];
  const own = channels.includes("push") && channels.includes("email") && !meta.linked;
  const id = channel.id === "email" && own ? `email:${k}` : `main:${k}`;
  const locked = meta.always?.includes(channel.id) ? "Always in the app"
    : channels.includes(channel.id) ? null : `Not by ${channel.name.toLowerCase()}`;
  const label = `${meta.label}: ${channel.name}`;
  return (
    <View style={{ width: wide ? 96 : undefined, flex: wide ? undefined : 1, alignItems: "center", gap: 6 }}>
      {wide ? null : <Text style={[TYPE.textSm, { color: C.sand }]}>{channel.name}</Text>}
      {locked ? (
        <Toggle label={`${label}, ${locked}`} value={!!meta.always?.includes(channel.id)} onChange={() => undefined} disabled
          testID={`notif-${k}-${channel.id}`} />
      ) : (
        <Toggle label={label} value={!!p.shown[id]} onChange={() => p.flip(id)} testID={`notif-${k}-${channel.id}`} />
      )}
      {locked ? <Text style={[TYPE.textSm, { color: C.sand, textAlign: "center", fontSize: 12 }]}>{locked}</Text>
        : meta.linked && channel.id === "email" ? <Text style={[TYPE.textSm, { color: C.sand, textAlign: "center", fontSize: 12 }]}>With push</Text>
          : null}
    </View>
  );
}

/** The notification choices (#1130 part E, from docs/design/notifications-mockups dealer-1440 and dealer-390): each
 *  item in the server's order and words, with a Push and an Email switch. On a wide card the switches sit in columns
 *  on the right; on a phone they sit under each item. Saving: usePrefs. SMS choices come with the first SMS alert. */
export function NotificationsCard({ inline = false }: { inline?: boolean } = {}) {
  const p = usePrefs();
  const [width, setWidth] = useState(0);
  const wide = width >= 620;
  return (
    <Panel flat={inline} title={inline ? undefined : "Notifications"} testID="profile-notifications" style={s.fill}>
      <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        <Text style={[TYPE.textSm, { color: C.sand, marginBottom: 8 }]}>
          Choose how to hear about your vehicles. Push alerts go to your signed-in devices; email goes to your account address.
        </Text>
        {Platform.OS === "web" ? <DevicePush /> : null}
        {p.loading ? <Text role="status" style={{ color: C.sand }}>Loading notification settings…</Text> : null}
        {p.loadError ? <View style={{ gap: 8, alignItems: "flex-start" }}>
          <Text role="alert" style={{ color: C.sand }}>Couldn’t load notification settings.</Text>
          <Btn small label="Retry" onPress={p.retry} testID="notifications-retry" />
        </View> : null}
        {wide && !p.loading && !p.loadError ? (
          <View style={{ flexDirection: "row", paddingVertical: 6 }}>
            <Text style={[TYPE.textSm, { color: C.sand, flex: 1, letterSpacing: 0.6 }]}>WHAT</Text>
            {CHANNELS.map((ch) => (
              <Text key={ch.id} style={[TYPE.textSm, { color: C.sand, width: 96, textAlign: "center", letterSpacing: 0.6 }]}>
                {ch.name.toUpperCase()}
              </Text>
            ))}
          </View>
        ) : null}
        <Rows>
          {Object.entries(p.catalog).map(([k, meta]) => (
            <View key={k} testID={`notif-row-${k}`}
              style={{ flexDirection: wide ? "row" : "column", alignItems: wide ? "center" : "stretch", gap: wide ? 0 : 12, paddingVertical: 14 }}>
              <View style={{ flex: wide ? 1 : undefined, minWidth: 0, gap: 4, paddingRight: wide ? 12 : 0 }}>
                <Text style={[TYPE.textMd, { color: C.white }]}>{meta.label}</Text>
                {meta.description ? <Text style={[TYPE.textSm, { color: C.sand }]}>{meta.description}</Text> : null}
                {p.saveErrors[k] ? <Text role="alert" style={[TYPE.textSm, { color: C.amber }]}>Couldn’t save. Your previous setting was restored.</Text> : null}
              </View>
              <View style={{ flexDirection: "row", alignItems: "flex-start" }}>
                {CHANNELS.map((ch) => <ChannelCell key={ch.id} k={k} meta={meta} channel={ch} p={p} wide={wide} />)}
              </View>
            </View>
          ))}
        </Rows>
      </View>
    </Panel>
  );
}

const s = StyleSheet.create({
  fill: { flexGrow: 1 },
  pop: { width: "100%", maxWidth: 560, maxHeight: "90%", borderRadius: radius.block, borderWidth: 1, borderColor: C.mist, backgroundColor: C.void, overflow: "hidden" },
});
