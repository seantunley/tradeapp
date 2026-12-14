/** Phone tab bar (styles.css `.tabs`): 72 high plus the safe area, void with a mist rule on top; Home, Submissions,
 * Give cover, History, More. A 22px icon over a 12px caption, dusk; the current tab white at 600. */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Link, usePathname } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { body } from "./fonts";
import { beginNavigation } from "@/src/utils/navigationPerformance";
import { APP_TABS, TABS, activeTab, appTab, appHidesTabBar, hidesTabBar } from "./nav";
import { NavIcon } from "./NavIcon";
import { C, LAYOUT, nativeApp } from "./tokens";

export function TabBar() {
  const insets = useSafeAreaInsets();
  const path = usePathname() || "/";
  const app = nativeApp();
  const active = app ? appTab(path) : activeTab(path);
  if (app ? appHidesTabBar(path) : hidesTabBar(path)) return null;
  return (
    <View style={[s.bar, { height: LAYOUT.tab + insets.bottom, paddingBottom: insets.bottom }]} accessibilityRole="tablist">
      {(app ? APP_TABS : TABS).map((i) => {
        const on = i.key === active;
        const color = on ? C.white : C.dusk;
        return (
          <Link key={i.key} href={i.to as never} asChild>
            {/* On the Pressable, never the Link: there it replaces the router's press and the browser reloads (#949). */}
            <Pressable onPress={e => { if (!on) beginNavigation(i.to, e); }} style={s.tab} testID={`tab-${i.key}`} accessibilityLabel={i.label} accessibilityState={{ selected: on }}>
              <NavIcon name={i.icon} size={22} color={app && on ? (i.key === "getCover" ? C.green : C.sky) : color} />
              <Text numberOfLines={app ? 1 : undefined} adjustsFontSizeToFit={app} style={[body(on ? 600 : 400), s.label, { color }]}>{i.label}</Text>
            </Pressable>
          </Link>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: "row", backgroundColor: C.void, borderTopWidth: 1, borderTopColor: C.mist },
  tab: { flex: 1, alignItems: "center", justifyContent: "center", gap: 4 },
  label: { fontSize: 12, lineHeight: 18 },
});
