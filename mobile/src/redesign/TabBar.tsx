/** Five dealer tabs above the safe area on every phone. */
import React, { useEffect, useState } from "react";
import { BackHandler, Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Link, usePathname, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { body } from "./fonts";
import { isIos, isStandalone } from "@/src/pwa/pwa";
import { beginNavigation } from "@/src/utils/navigationPerformance";
import { TABS, activeTab, hidesTabBar, warmDealerRoute } from "./nav";
import { tabPress } from "./phoneMotion";
import { NavIcon } from "./NavIcon";
import { MoreMenu } from "./MoreApp";
import { phone } from "./Phone";
import { C, LAYOUT } from "./tokens";

/** The room the bar leaves for the iPhone's home bar. An installed app whose icon was added while the page ran behind the
 *  clock opens short of the screen by the clock's height (WebKit 313800, #1338). That strip already clears the home bar. */
function useBarRoom() {
  const { top, bottom } = useSafeAreaInsets();
  useWindowDimensions(); // measured again when the phone turns
  const short = Platform.OS === "web" && top > 0 && isIos() && isStandalone()
    && window.innerHeight > window.innerWidth && window.screen.height - window.innerHeight >= top - 2;
  return { short, bottom: short ? 0 : bottom };
}

export function TabBar() {
  const { short, bottom } = useBarRoom();
  const path = usePathname() || "/";
  const active = activeTab(path);
  if (hidesTabBar(path)) return null;
  // Count the home indicator towards the bar's normal spacing, keeping a 56pt tap row.
  const height = Platform.OS === "ios" ? Math.max(LAYOUT.tab, 56 + bottom) : LAYOUT.tab + bottom;
  return (
    <View nativeID="dealer-phone-tabs" {...({ dataSet: short ? { short: "" } : undefined } as object)} style={[s.bar, { height, paddingBottom: bottom }]} role={Platform.OS === "web" ? "navigation" : undefined} accessibilityLabel="Dealer navigation">
      {TABS.map((i) => {
        const on = i.key === active;
        const color = on ? C.white : C.dusk;
        return (
          <Link key={i.key} href={i.to as never} asChild>
            {/* On the Pressable, never the Link: there it replaces the router's press and the browser reloads (#949). */}
            <Pressable onPressIn={() => { if (!on) warmDealerRoute(i.to); }} onPress={e => {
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

/** Keep the vehicle mounted at its scroll position. Only the space above the bar switches to More. */
export function ActionBar({ actions, canLeave, children, dismissMore }: {
  actions: BarAction[];
  canLeave?: () => boolean;
  children?: React.ReactNode;
  dismissMore?: React.RefObject<(() => boolean) | null>;
}) {
  const router = useRouter();
  const { bottom } = useBarRoom();
  const [more, setMore] = useState(false);
  const vehicle = React.useRef<HTMLElement | null>(null);
  const vehicleRef = React.useCallback((node: View | null) => {
    // Keep keyboard focus out of the vehicle while its controls are hidden on web.
    if (Platform.OS !== "web") return;
    vehicle.current = node as unknown as HTMLElement | null;
    if (vehicle.current) vehicle.current.inert = more;
  }, [more]);
  // Native feed details are already in a Modal, which consumes hardware Back.
  React.useImperativeHandle(dismissMore, () => () => {
    if (more) setMore(false);
    return more;
  }, [more]);
  useEffect(() => {
    if (!more) return;
    if (Platform.OS === "android") {
      const back = BackHandler.addEventListener("hardwareBackPress", () => { setMore(false); return true; });
      return () => back.remove();
    }
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); setMore(false); }
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, [more]);
  const leaving = () => {
    if (canLeave && !canLeave()) return false;
    setMore(false);
    return true;
  };
  const go = (to: string) => {
    if (!leaving()) return;
    beginNavigation(to, {});
    router.push(to as never);
  };
  const height = Platform.OS === "ios" ? Math.max(LAYOUT.tab, 56 + bottom) : LAYOUT.tab + bottom;
  return (
    <>
      <View style={s.content}>
        <View style={s.content} pointerEvents={more ? "none" : "auto"} accessibilityElementsHidden={more}
          importantForAccessibility={more ? "no-hide-descendants" : "auto"}
          ref={vehicleRef}>
          {children}
        </View>
        {more ? (
          <ScrollView testID="bar-more-menu" style={[StyleSheet.absoluteFill, s.menu]} contentContainerStyle={s.menuContent}>
            <MoreMenu go={go} leaving={leaving} />
          </ScrollView>
        ) : null}
      </View>
      <View nativeID="car-actions" style={[s.bar, { height, paddingBottom: bottom }]} accessibilityRole="toolbar">
        {actions.map(a => (
          <Pressable key={a.key} onPress={e => {
            tabPress(e?.currentTarget);
            if (more) {
              // Place cover needs to focus the input before the browser's tap gesture ends.
              if (vehicle.current) vehicle.current.inert = false;
              setMore(false);
            }
            if (!more || a.key !== "back") a.onPress();
          }} disabled={a.disabled}
            style={[s.tab, a.disabled && { opacity: 0.45 }]} testID={a.testID ?? `bar-${a.key}`}
            accessibilityRole="button" accessibilityLabel={a.label} accessibilityState={{ disabled: !!a.disabled }}>
            <NavIcon name={a.icon} size={22} color={a.color ?? C.dusk} />
            <Text numberOfLines={1} adjustsFontSizeToFit style={[body(a.color ? 600 : 400), s.label, { color: a.color ?? C.dusk }]}>{a.label}</Text>
          </Pressable>
        ))}
        {/* More stays, as on the tab bar (owner, 20 Dec 2026). */}
        <Pressable onPress={e => { tabPress(e?.currentTarget); Keyboard.dismiss(); setMore(open => !open); }} style={s.tab}
          testID="bar-more" accessibilityRole="button" accessibilityLabel={MORE.label} accessibilityState={{ expanded: more }}>
          <NavIcon name={MORE.icon} size={22} color={more ? C.sky : C.dusk} />
          <Text numberOfLines={1} adjustsFontSizeToFit style={[body(more ? 600 : 400), s.label, { color: more ? C.white : C.dusk }]}>{MORE.label}</Text>
        </Pressable>
      </View>
    </>
  );
}

const s = StyleSheet.create({
  content: { flex: 1, minHeight: 0 },
  menu: { backgroundColor: C.void },
  menuContent: { ...phone.page, paddingBottom: 28 },
  bar: { flexDirection: "row", backgroundColor: C.void, borderTopWidth: 1, borderTopColor: C.mist },
  tab: { flex: 1, alignItems: "center", justifyContent: "center", gap: 4 },
  label: { fontSize: 12, lineHeight: 18 },
});
