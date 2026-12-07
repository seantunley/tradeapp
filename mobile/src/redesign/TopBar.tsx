/** Desktop top bar (README §3, the 1180 frames): logo block, seven menu items, Help pill and avatar, in the 1280 column. */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { Wordmark } from "@/src/components/brand/Wordmark";
import { Link, usePathname } from "expo-router";

import { useAuth, type User } from "@/src/context/AuthContext";
import { body, heading } from "./fonts";
import { MENU, activeKey, shownWith } from "./nav";
import { useFeatures } from "@/src/utils/features";
import { NavIcon } from "./NavIcon";
import { COLUMN, useTokens } from "./tokens";

/**
 * The logo with DEALER PORTAL centred under it, drawn from the brand kit's vector master. Larger than the mockup at
 * the owner's request (3 December 2026, "still too small"): the mark is 30 high on the desktop and 24 on the phone
 * (the design had about 20 and 17).
 */
export function Logo({ height }: { height: 26 | 22 }) {
  const t = useTokens();
  const desktop = height === 26;
  const size = desktop ? 11 : 9.5;
  return (
    <View style={s.logo}>
      <Wordmark height={desktop ? 30 : 24} tone={t.mode === "dark" ? "onDark" : "onLight"} />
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
  const features = useFeatures();
  return (
    <View style={{ backgroundColor: t.bg, borderBottomWidth: 1, borderBottomColor: t.divider }} testID="web-top-nav">
      <View style={s.bar}>
        <Logo height={26} />
        <View style={s.menu}>
          {shownWith(MENU, features).map((i) => {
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
  logo: { alignItems: "center", gap: 5 },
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
