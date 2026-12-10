/**
 * Profile's sections in the Car Feed look (app.js vProfile, #485): each a Panel (an ink block on the desktop, a hairline
 * section on the phone) with its title and Edit; the details as `.kv`, Sign-in security and Notifications as `.rows`.
 */
import React, { useCallback, useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { apiFetch } from "@/src/api";
import { PopupModal } from "@/src/components/PopupModal";
import SecuritySection from "@/src/features/profile/SecuritySection";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { popupBackdrop } from "@/src/theme/popup";
import { TYPE } from "../fonts";
import { C, radius } from "../tokens";
import { Btn, KV, Panel, Row, Rows, Toggle } from "../ui";
import { NOT_SET, passkeyLine, type Row as Item } from "./model";
import { PasswordChange } from "./PasswordChange";
import { usePrefs } from "./usePrefs";

type Action = { label: string; onPress: () => void; disabled?: boolean };

/** A section of key and value pairs, two across; an empty value reads "Not set" in sand. */
export function DetailCard({ title, rows, actions, testID }: { title: string; rows: Item[]; actions?: Action[]; testID?: string }) {
  return (
    <Panel title={title} testID={testID} style={s.fill}
      right={actions?.length ? (
        <View style={{ flexDirection: "row", gap: 14 }}>
          {actions.map((a) => <Btn key={a.label} kind="link" label={a.label} onPress={a.onPress} disabled={a.disabled}
            accessibilityLabel={`${a.label}: ${title}`} style={{ paddingVertical: 0 }} />)}
        </View>
      ) : undefined}>
      <View style={{ marginTop: 4, marginBottom: 8 }}>
        <KV items={rows.map((r) => [r.k, r.v === NOT_SET ? <Text style={[TYPE.textMd, { color: C.sand, marginTop: 2 }]}>{NOT_SET}</Text> : r.v])} />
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
export function SecurityCard() {
  const colors = useThemeColors();
  const [status, setStatus] = useState<{ totp: boolean; passkeys: number } | null>(null);
  const [open, setOpen] = useState(false);
  const [changing, setChanging] = useState(false);
  const load = useCallback(() => { apiFetch("/api/auth/mfa").then(setStatus, () => {}); }, []);
  useEffect(load, [load]);
  return (
    <Panel title="Sign-in security" testID="profile-security" style={s.fill}>
      <Rows>
        <Line label="Password" action="Change" hint="Change your password (your current password is needed)"
          onPress={() => setChanging(true)} testID="profile-password" />
        <Line label="Passkeys" sub={passkeyLine(status?.passkeys ?? 0)} action="Add passkey" onPress={() => setOpen(true)} testID="profile-passkeys" />
        <Line label="Authenticator app" sub={status?.totp ? "On · 6-digit code at sign-in" : "6-digit code at sign-in"}
          action={status?.totp ? "Manage" : "Set up"} onPress={() => setOpen(true)} testID="profile-totp" />
      </Rows>
      <PasswordChange visible={changing} onClose={() => setChanging(false)} />
      <PopupModal visible={open} transparent animationType="fade" onRequestClose={() => { setOpen(false); load(); }}>
        <View style={popupBackdrop}>
          <View style={s.pop}>
            <ScrollView contentContainerStyle={{ padding: 16 }}>
              <SecuritySection colors={colors} />
              <Btn label="Done" onPress={() => { setOpen(false); load(); }} testID="profile-security-done" />
            </ScrollView>
          </View>
        </View>
      </PopupModal>
    </Panel>
  );
}

/** The notification switches, in the server's order and words (saving: usePrefs). */
export function NotificationsCard() {
  const p = usePrefs();
  return (
    <Panel title="Notifications" testID="profile-notifications" style={s.fill}>
      {p.loading ? <Text role="status" style={{ color: C.sand }}>Loading notification settings…</Text> : null}
      {p.loadError ? <View style={{ gap: 8, alignItems: "flex-start" }}>
        <Text role="alert" style={{ color: C.sand }}>Couldn’t load notification settings.</Text>
        <Btn small label="Retry" onPress={p.retry} testID="notifications-retry" />
      </View> : null}
      <Rows>
        {Object.entries(p.catalog).map(([k, c]) => (
          <Row key={k}>
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
              <Text style={[TYPE.textMd, { color: C.white }]}>{c.label}</Text>
              {p.saveErrors[k] ? <Text role="alert" style={[TYPE.textSm, { color: C.amber }]}>Couldn’t save. Your previous setting was restored.</Text> : null}
            </View>
            <Toggle label={c.label} value={!!p.shown[k]} onChange={() => p.flip(k)} testID={`notif-${k}`} />
          </Row>
        ))}
      </Rows>
    </Panel>
  );
}

const s = StyleSheet.create({
  fill: { flexGrow: 1 },
  pop: { width: "100%", maxWidth: 560, maxHeight: "90%", borderRadius: radius.block, borderWidth: 1, borderColor: C.mist, backgroundColor: C.void, overflow: "hidden" },
});
