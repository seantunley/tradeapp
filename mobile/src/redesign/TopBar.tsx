/**
 * Desktop top bar (desktop.css `.topbar`): 56 high, void with a mist rule under it, the logo, the menu (16px icon and
 * 14px label in dusk; white on hover; the current page white with a 2px white underline), then Help and the profile
 * button. It spans the window, in the 40px gutter.
 */
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View, type AccessibilityState, type StyleProp, type ViewStyle } from "react-native";
import { Link, usePathname } from "expo-router";

import { Wordmark } from "@/src/components/brand/Wordmark";
import { useAuth, type User } from "@/src/context/AuthContext";
import { useFeatures } from "@/src/utils/features";
import { body } from "./fonts";
import { useDealerDialog } from "./dealerDialogContext";
import { MENU, activeKey, shownWith } from "./nav";
import { NavIcon } from "./NavIcon";
import { C, LAYOUT, useDesk } from "./tokens";

/**
 * The Option 1 logo, sized as the prototype's <img>: the SVG's box is 355 units high around a 259-unit mark, so a
 * 28px image (desktop bar) draws the mark 20.4 high and a 26px one (phone bar) 19 high, with the same padding.
 * `height`: 26 for the desktop bar, 22 for the phone bar (old values, kept for callers), 40 for the sign-in photo
 * (`.brand .logo img`, 40px).
 */
export function Logo({ height }: { height: 26 | 22 | 40 }) {
  // Owner, 8 Dec 2026 (green logo): bigger. The mark's height: 36 in the 56 desktop bar, 32 in the phone bar, and on
  // the sign-in photo 84 on desktop, 64 on a phone; the name beside it, never the tagline (the headline says it).
  const desk = useDesk();
  const mark = height === 26 ? 36 : height === 40 ? (desk ? 84 : 64) : 32;
  return (
    <View style={{ paddingVertical: 4 }} accessibilityLabel="TradeApp">
      <Wordmark height={mark} tone="onDark" tagline={false} />
    </View>
  );
}

const initials = (u: User | null) => {
  const d = u?.dealer_info;
  const parts = d ? [d.first_name, d.last_name] : (u?.name || u?.email || "").split(/\s+/);
  return parts.map((p) => p?.[0] ?? "").join("").slice(0, 2).toUpperCase();
};

/** Help (`.pill`, to Support) and the profile button (`.round`): 44 on the phone, 36 on desktop. */
export function HeaderActions({ activity }: { activity?: boolean } = {}) {
  const desk = useDesk();
  const { user } = useAuth();
  const showDialog = useDealerDialog();
  const h = activity || desk ? 36 : 44;
  return (
    <View style={s.actions}>
      {activity ? (
        <HoverLink href="/since" accessibilityLabel="Recent activity" style={(hover) => [s.activity, hover && { backgroundColor: C.wash }]}>
          {() => <NavIcon name="bell" size={22} color={C.white} />}
        </HoverLink>
      ) : showDialog ? (
        <Pressable role="button" aria-haspopup="dialog" accessibilityLabel="Help and FAQs" onPress={() => showDialog("help")}
          style={({ hovered }) => [s.pill, { height: h, paddingHorizontal: 12 }, hovered && { borderColor: C.sand }]}>
          <NavIcon name="help" size={22} color={C.white} /><Text style={[body(600), s.small]}>Help</Text>
        </Pressable>
      ) : <HoverLink href="/support" accessibilityLabel="Help and FAQs"
        style={(hover) => [s.pill, { height: h, paddingHorizontal: desk ? 12 : 16 }, hover && { borderColor: C.sand }]}>
        {() => (
          <>
            <NavIcon name="help" size={22} color={C.white} />
            <Text style={[body(600), s.small]}>Help</Text>
          </>
        )}
      </HoverLink>}
      {showDialog ? (
        <Pressable role="button" aria-haspopup="dialog" accessibilityLabel="Profile" onPress={() => showDialog("profile")}
          style={({ hovered }) => [s.round, { width: h, height: h }, activity && s.activityProfile, hovered && { borderColor: C.sand }]}>
          <Text style={[body(600), s.small]}>{initials(user)}</Text>
        </Pressable>
      ) : (
        <HoverLink href="/profile" accessibilityLabel="Profile" style={(hover) => [s.round, { width: h, height: h }, activity && s.activityProfile, hover && { borderColor: C.sand }]}>
          {() => <Text style={[body(600), s.small]}>{initials(user)}</Text>}
        </HoverLink>
      )}
    </View>
  );
}

/** A router link (an <a href> on the web) whose look follows the pointer. Link asChild needs one flat style. */
function HoverLink({ href, style, children, ...rest }: {
  href: string; style: (hover: boolean) => StyleProp<ViewStyle>; children: (hover: boolean) => React.ReactNode;
  testID?: string; accessibilityLabel?: string; accessibilityState?: AccessibilityState;
}) {
  const [hover, setHover] = useState(false);
  return (
    <Link href={href as never} asChild>
      <Pressable {...rest} onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)} style={StyleSheet.flatten(style(hover))}>
        {children(hover)}
      </Pressable>
    </Link>
  );
}

export function TopBar() {
  const active = activeKey(usePathname() || "/");
  const features = useFeatures();
  return (
    <View style={s.wrap} testID="web-top-nav">
      <View style={s.bar}>
        <Logo height={26} />
        <View style={s.menu} accessibilityRole="menubar">
          {shownWith(MENU, features).map((i) => {
            const on = i.key === active;
            return (
              <HoverLink key={i.key} href={i.to} testID={`web-nav-${i.key}`} accessibilityState={{ selected: on }}
                style={() => [s.item, { borderBottomColor: on ? C.white : "transparent" }]}>
                {(hover) => {
                  const color = on || hover ? C.white : C.dusk;
                  return (
                    <>
                      <View style={{ flexShrink: 0 }}><NavIcon name={i.icon} size={16} color={color} /></View>
                      <Text style={[body(500), s.small, { color, flexShrink: 1 }]}>{i.label}</Text>
                    </>
                  );
                }}
              </HoverLink>
            );
          })}
        </View>
        <HeaderActions />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  activity: { width: 36, height: 36, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  activityProfile: { borderRadius: 8, backgroundColor: C.slate, borderColor: C.mist },
  wrap: { backgroundColor: C.void, borderBottomWidth: 1, borderBottomColor: C.mist },
  bar: {
    width: "100%", height: LAYOUT.bar - 1, flexDirection: "row", alignItems: "center", gap: 28,
    paddingHorizontal: LAYOUT.gutterDesk,
  },
  menu: { flex: 1, minWidth: 0, flexDirection: "row", gap: 2, alignSelf: "stretch", overflow: "hidden" },
  item: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 10, borderBottomWidth: 2, flexShrink: 1, minWidth: 0 },
  small: { fontSize: 14, lineHeight: 20, color: C.white },
  actions: { flexDirection: "row", alignItems: "center", gap: 8 },
  pill: { flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1.5, borderColor: C.mist, borderRadius: 999 },
  round: { borderWidth: 1.5, borderColor: C.mist, borderRadius: 999, alignItems: "center", justifyContent: "center" },
});
