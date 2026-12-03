/** Desktop top bar (README §3, the 1180 frames): logo block, seven menu items, Help pill and avatar, in the 1280 column. */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { Wordmark } from "@/src/components/brand/Wordmark";
import { Link, usePathname } from "expo-router";

import { useAuth, type User } from "@/src/context/AuthContext";
import { body, heading } from "./fonts";
import { MENU, activeKey } from "./nav";
import { NavIcon } from "./NavIcon";
import { COLUMN, useTokens } from "./tokens";

/**
 * The logo with DEALER PORTAL centred under it: 26 high on the desktop, 22 on the phone. Drawn from the brand kit's
 * vector master; the box keeps the handoff PNG's framing (a 440×76 image with the mark 420×58 inside it).
 */
export function Logo({ height }: { height: 26 | 22 }) {
  const t = useTokens();
  const size = height === 26 ? 9.5 : 8.5;
  return (
    <View style={s.logo}>
      <View style={{ height, width: (height * 440) / 76, alignItems: "center", justifyContent: "center" }}>
        <Wordmark height={(height * 58) / 76} tone={t.mode === "dark" ? "onDark" : "onLight"} />
      </View>
      <Text style={[s.portal, { fontSize: size, lineHeight: size, letterSpacing: size * 0.22, color: t.text70 }]}>DEALER PORTAL</Text>
    </View>
  );
}

const initials = (u: User | null) => {
  const d = u?.dealer_info;
  const parts = d ? [d.first_name, d.last_name] : (u?.name || u?.email || "").split(/\s+/);
  return parts.map((p) => p?.[0] ?? "").join("").slice(0, 2).toUpperCase();
};

/** Help pill (to Support) and the avatar (to Profile). */
export function HeaderActions() {
  const t = useTokens();
  const { user } = useAuth();
  return (
    <View style={s.actions}>
      <Link href="/support" asChild>
        <Pressable style={StyleSheet.flatten([s.help, { borderColor: t.divider }])} accessibilityLabel="Help and FAQs">
          <NavIcon name="help" color={t.text} />
          <Text style={[body(600), s.helpText, { color: t.text }]}>Help</Text>
        </Pressable>
      </Link>
      <Link href="/profile" asChild>
        <Pressable style={StyleSheet.flatten([s.avatar, { borderColor: t.divider }])} accessibilityLabel="Profile">
          <Text style={[heading(600), s.avatarText, { color: t.text }]}>{initials(user)}</Text>
        </Pressable>
      </Link>
    </View>
  );
}

export function TopBar() {
  const t = useTokens();
  const active = activeKey(usePathname() || "/");
  return (
    <View style={{ backgroundColor: t.bg, borderBottomWidth: 1, borderBottomColor: t.divider }} testID="web-top-nav">
      <View style={s.bar}>
        <Logo height={26} />
        <View style={s.menu}>
          {MENU.map((i) => {
            const on = i.key === active;
            const color = on ? t.text : t.muted;
            return (
              <Link key={i.key} href={i.to as never} asChild>
                <Pressable testID={`web-nav-${i.key}`} style={StyleSheet.flatten([s.item, { borderBottomColor: on ? t.accent : "transparent" }])}>
                  <NavIcon name={i.icon} color={color} />
                  <Text style={[body(600), s.itemText, { color }]}>{i.label}</Text>
                </Pressable>
              </Link>
            );
          })}
        </View>
        <HeaderActions />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  bar: {
    width: "100%",
    maxWidth: COLUMN.maxWidth,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 22,
    paddingVertical: 14,
    paddingHorizontal: COLUMN.barPadX,
  },
  logo: { alignItems: "center", gap: 4 },
  portal: body(600),
  menu: { flex: 1, minWidth: 0, flexDirection: "row", gap: 15, marginLeft: 6 },
  item: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 6, borderBottomWidth: 2 },
  itemText: { fontSize: 11.5, letterSpacing: 0.575, textTransform: "uppercase" },
  actions: { flexDirection: "row", alignItems: "center", gap: 10 },
  help: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 6, paddingHorizontal: 11, borderWidth: 1, borderRadius: 999 },
  helpText: { fontSize: 12 },
  avatar: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  avatarText: { fontSize: 12 },
});
