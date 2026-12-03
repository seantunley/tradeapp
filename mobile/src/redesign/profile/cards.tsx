/** Profile (#3a) cards, measured from the prototype: padding 20, radius 14, titles 19 condensed, labels 10 at 60%. */
import React, { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { PopupModal } from "@/src/components/PopupModal";
import { useAuth } from "@/src/context/AuthContext";
import SecuritySection from "@/src/features/profile/SecuritySection";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { popupBackdrop } from "@/src/theme/popup";
import { body, heading } from "../fonts";
import { useTokens } from "../tokens";
import { Btn } from "../ui";
import { NOT_SET, passkeyLine, type Row } from "./model";

export function Box({ children, style, testID }: { children: React.ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  const t = useTokens();
  return <View testID={testID} style={[s.box, { borderColor: t.divider }, style]}>{children}</View>;
}

export function Title({ children, style }: { children: React.ReactNode; style?: StyleProp<any> }) {
  const t = useTokens();
  return <Text style={[heading(600), s.title, { color: t.text }, style]}>{children}</Text>;
}

/** A card of label/value pairs, two to a row, with its Edit (and other) buttons in the header. */
export function DetailCard({ title, rows, actions, testID }: {
  title: string; rows: Row[]; actions?: { label: string; onPress: () => void; disabled?: boolean }[]; testID?: string;
}) {
  const t = useTokens();
  return (
    <Box testID={testID}>
      <View style={s.head}>
        <Title style={{ marginTop: 1.3 }}>{title}</Title>
        <View style={{ flexDirection: "row", gap: 8 }}>
          {actions?.map((a) => <Btn key={a.label} kind="ghost" label={a.label} onPress={a.onPress} disabled={a.disabled} />)}
        </View>
      </View>
      <View style={s.rows}>
        {rows.map((r) => (
          <View key={r.k} style={{ width: r.wide ? "100%" : "47%", flexGrow: 1, minWidth: 0 }}>
            <Text style={[body(600), s.key, { color: t.muted }]}>{r.k}</Text>
            <Text style={[body(400), s.val, { color: r.v === NOT_SET ? t.muted : t.text }]}>{r.v}</Text>
          </View>
        ))}
      </View>
    </Box>
  );
}

function Line({ label, sub, action, onPress, last, testID }: {
  label: string; sub?: string; action: string; onPress: () => void; last?: boolean; testID?: string;
}) {
  const t = useTokens();
  return (
    <View style={[s.line, !last && { borderBottomWidth: 1, borderBottomColor: t.divider }]}>
      <View style={{ flex: 1 }}>
        <Text style={[body(400), s.val, { color: t.text }]}>{label}</Text>
        {sub ? <Text style={[body(400), s.sub, { lineHeight: 23.25, color: t.muted }]}>{sub}</Text> : null}
      </View>
      <Btn label={action} onPress={onPress} testID={testID} />
    </View>
  );
}

/** Sign-in security: change password (by an emailed link, as Forgot password does), passkeys and the authenticator
 *  app, both managed in today's security settings, opened in a pop-up. */
export function SecurityCard() {
  const t = useTokens();
  const colors = useThemeColors();
  const { user } = useAuth();
  const [status, setStatus] = useState<{ totp: boolean; passkeys: number } | null>(null);
  const [open, setOpen] = useState(false);
  const load = useCallback(() => { apiFetch("/api/auth/mfa").then(setStatus, () => {}); }, []);
  useEffect(load, [load]);
  const changePassword = async () => {
    try {
      await apiFetch("/api/auth/forgot-password", { method: "POST", body: JSON.stringify({ email: user?.email }) });
      toast.success("Check your email", "We've sent you a link to change your password.");
    } catch (e: any) {
      toast.error("Couldn't send the link", e);
    }
  };
  return (
    <Box testID="profile-security" style={{ gap: 4 }}>
      <Title style={{ marginBottom: 6 }}>Sign-in security</Title>
      <Line label="Change password" action="Change" onPress={changePassword} testID="profile-password" />
      <Line label="Passkeys" sub={passkeyLine(status?.passkeys ?? 0)} action="Add passkey" onPress={() => setOpen(true)} testID="profile-passkeys" />
      <Line label="Authenticator app" sub={status?.totp ? "On · 6-digit code at sign-in" : "6-digit code at sign-in"}
        action={status?.totp ? "Manage" : "Set up"} onPress={() => setOpen(true)} last testID="profile-totp" />
      <PopupModal visible={open} transparent animationType="fade" onRequestClose={() => { setOpen(false); load(); }}>
        <View style={popupBackdrop}>
          <View style={[s.pop, { backgroundColor: t.bg, borderColor: t.divider }]}>
            <ScrollView contentContainerStyle={{ padding: 16 }}>
              <SecuritySection colors={colors} />
              <Btn label="Done" onPress={() => { setOpen(false); load(); }} testID="profile-security-done" />
            </ScrollView>
          </View>
        </View>
      </PopupModal>
    </Box>
  );
}

export function Toggle({ on, onPress, label, testID }: { on: boolean; onPress: () => void; label: string; testID?: string }) {
  const t = useTokens();
  return (
    <Pressable onPress={onPress} testID={testID} accessibilityRole="switch" accessibilityLabel={label} accessibilityState={{ checked: on }}
      style={[s.line, { borderBottomWidth: 1, borderBottomColor: t.divider }]}>
      <Text style={[body(400), s.val, { flex: 1, color: t.text }]}>{label}</Text>
      <View style={[s.track, { borderColor: t.divider, backgroundColor: on ? t.accent : "transparent" }]}>
        <View style={[s.knob, { left: on ? 20 : 2, backgroundColor: on ? t.onAccent : t.text }]} />
      </View>
    </Pressable>
  );
}

type Prefs = { catalog: Record<string, { label: string }>; preferences: Record<string, boolean> };

/** The four notification switches, in the server's order and words; a change is saved at once and undone if it fails. */
export function NotificationsCard() {
  const [p, setP] = useState<Prefs | null>(null);
  useEffect(() => { apiFetch("/api/notifications/preferences").then(setP, (e) => toast.error("Couldn't load notification settings", e)); }, []);
  const flip = async (key: string) => {
    if (!p) return;
    const before = p;
    const preferences = { ...p.preferences, [key]: !p.preferences[key] };
    setP({ ...p, preferences });
    try {
      await apiFetch("/api/notifications/preferences", { method: "PUT", body: JSON.stringify({ preferences }) });
    } catch (e) {
      setP(before);
      toast.error("Couldn't change the notification setting", e);
    }
  };
  return (
    <Box testID="profile-notifications">
      <Title style={{ marginBottom: 6 }}>Notifications</Title>
      {Object.entries(p?.catalog ?? {}).map(([k, c]) => (
        <Toggle key={k} label={c.label} on={!!p?.preferences[k]} onPress={() => flip(k)} testID={`notif-${k}`} />
      ))}
    </Box>
  );
}

const s = StyleSheet.create({
  box: { flexGrow: 1, padding: 20, borderWidth: 1, borderRadius: 14 },
  title: { fontSize: 19, lineHeight: 23 },
  head: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", height: 32, marginBottom: 10 },
  rows: { flexDirection: "row", flexWrap: "wrap", rowGap: 10, columnGap: 14 },
  key: { fontSize: 10, lineHeight: 12, letterSpacing: 1, textTransform: "uppercase" },
  val: { fontSize: 14, lineHeight: 21.7 },
  sub: { fontSize: 12, lineHeight: 18.6 },
  line: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10 },
  track: { width: 40, height: 22, borderRadius: 999, borderWidth: 1 },
  knob: { position: "absolute", top: 2, width: 16, height: 16, borderRadius: 8 },
  pop: { width: "100%", maxWidth: 560, maxHeight: "90%", borderRadius: 14, borderWidth: 1, overflow: "hidden" },
});
