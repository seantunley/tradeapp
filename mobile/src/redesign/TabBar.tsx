/** Phone tab bar (README §3, prototype #3c): Home, Submissions, Give cover, History, More. */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Link, usePathname } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { body } from "./fonts";
import { TABS, activeTab, hidesTabBar } from "./nav";
import { NavIcon } from "./NavIcon";
import { useTokens } from "./tokens";

export function TabBar() {
  const t = useTokens();
  const insets = useSafeAreaInsets();
  const path = usePathname() || "/";
  const active = activeTab(path);
  if (hidesTabBar(path)) return null;
  return (
    <View style={[s.bar, { backgroundColor: t.bg, borderTopColor: t.divider, paddingBottom: Math.max(insets.bottom, 22) }]}>
      {TABS.map((i) => {
        const color = i.key === active ? t.text : t.muted;
        return (
          <Link key={i.key} href={i.to as never} asChild>
            <Pressable style={s.tab} testID={`tab-${i.key}`} accessibilityLabel={i.label}>
              <NavIcon name={i.icon} size={20} color={color} />
              <Text style={[body(600), s.label, { color }]}>{i.label}</Text>
            </Pressable>
          </Link>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: "row", borderTopWidth: 1, paddingTop: 8 },
  tab: { flex: 1, alignItems: "center", gap: 3 },
  label: { fontSize: 11 },
});
