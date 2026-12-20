/** Five dealer tabs above the safe area on every phone. */
import React from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Link, usePathname, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { body } from "./fonts";
import { beginNavigation } from "@/src/utils/navigationPerformance";
import { TABS, activeTab, hidesTabBar } from "./nav";
import { tabPress } from "./phoneMotion";
import { NavIcon } from "./NavIcon";
import { C, LAYOUT } from "./tokens";

export function TabBar() {
  const insets = useSafeAreaInsets();
  const path = usePathname() || "/";
  const active = activeTab(path);
  if (hidesTabBar(path)) return null;
  // Count the home indicator towards the bar's normal spacing, keeping a 56pt tap row.
  const height = Platform.OS === "ios" ? Math.max(LAYOUT.tab, 56 + insets.bottom) : LAYOUT.tab + insets.bottom;
  return (
    <View nativeID="dealer-phone-tabs" style={[s.bar, { height, paddingBottom: insets.bottom }]} role={Platform.OS === "web" ? "navigation" : undefined} accessibilityLabel="Dealer navigation">
      {TABS.map((i) => {
        const on = i.key === active;
        const color = on ? C.white : C.dusk;
        return (
          <Link key={i.key} href={i.to as never} asChild>
            {/* On the Pressable, never the Link: there it replaces the router's press and the browser reloads (#949). */}
            <Pressable onPress={e => {
              if (!on) beginNavigation(i.to, e);
              tabPress(e?.currentTarget);
            }} style={s.tab} testID={`tab-${i.key}`} accessibilityLabel={i.label}
              {...(Platform.OS === "web" ? { accessibilityRole: "link" as const, "aria-current": on ? "page" as const : undefined } : { accessibilityState: { selected: on } })}>
              <NavIcon name={i.icon} size={22} color={on ? (i.key === "getCover" ? C.green : C.sky) : color} />
              <Text numberOfLines={1} adjustsFontSizeToFit style={[body(on ? 600 : 400), s.label, { color }]}>{i.label}</Text>
            </Pressable>
          </Link>
        );
      })}
    </View>
  );
}

const MORE = TABS.find(t => t.key === "more")!;

export type BarAction = { key: string; label: string; icon: React.ComponentProps<typeof NavIcon>["name"];
  color?: string; onPress: () => void; disabled?: boolean; testID?: string };

/** A car page's own actions in the tab bar's place and look (owner, 20 Dec 2026, #1399): Back, the page's actions, then More. */
/** `canLeave`: asked before More navigates, as the page's own Back is (a cover being placed holds the page; #1400 review). */
export function ActionBar({ actions, canLeave }: { actions: BarAction[]; canLeave?: () => boolean }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const height = Platform.OS === "ios" ? Math.max(LAYOUT.tab, 56 + insets.bottom) : LAYOUT.tab + insets.bottom;
  return (
    <View nativeID="car-actions" style={[s.bar, { height, paddingBottom: insets.bottom }]} accessibilityRole="toolbar">
      {actions.map(a => (
        <Pressable key={a.key} onPress={e => { tabPress(e?.currentTarget); a.onPress(); }} disabled={a.disabled}
          style={[s.tab, a.disabled && { opacity: 0.45 }]} testID={a.testID ?? `bar-${a.key}`}
          accessibilityRole="button" accessibilityLabel={a.label} accessibilityState={{ disabled: !!a.disabled }}>
          <NavIcon name={a.icon} size={22} color={a.color ?? C.dusk} />
          <Text numberOfLines={1} adjustsFontSizeToFit style={[body(a.color ? 600 : 400), s.label, { color: a.color ?? C.dusk }]}>{a.label}</Text>
        </Pressable>
      ))}
      {/* More stays, as on the tab bar (owner, 20 Dec 2026). */}
      <Pressable onPress={e => { if (canLeave && !canLeave()) return; beginNavigation(MORE.to, e); tabPress(e?.currentTarget); router.push(MORE.to as never); }} style={s.tab}
        testID="bar-more" accessibilityRole="link" accessibilityLabel={MORE.label}>
        <NavIcon name={MORE.icon} size={22} color={C.dusk} />
        <Text numberOfLines={1} adjustsFontSizeToFit style={[body(400), s.label, { color: C.dusk }]}>{MORE.label}</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: "row", backgroundColor: C.void, borderTopWidth: 1, borderTopColor: C.mist },
  tab: { flex: 1, alignItems: "center", justifyContent: "center", gap: 4 },
  label: { fontSize: 12, lineHeight: 18 },
});
