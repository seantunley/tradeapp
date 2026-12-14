import React, { createContext, useContext, useMemo, useRef, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import LogOut from "lucide-react-native/icons/log-out";
import Moon from "lucide-react-native/icons/moon";
import PanelLeftClose from "lucide-react-native/icons/panel-left-close";
import PanelLeftOpen from "lucide-react-native/icons/panel-left-open";
import Sun from "lucide-react-native/icons/sun";
import { BRAND, type Palette } from "@/src/theme";
import { useTheme } from "@/src/theme/ThemeContext";
import { useCockpitColors } from "@/src/theme/cockpit";
import { navGroupsWith, type AdminDestination, type NavItem } from "./nav";
import { useFeatures } from "@/src/utils/features";

// The brand wordmark is white; this is the same artwork inverted for light backgrounds.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const LOGO_ON_LIGHT = require("@/assets/images/logo-tradeapp-on-light.png");

export const SIDEBAR_WIDTH = 240;
export const SIDEBAR_COLLAPSED_WIDTH = 68;

const ICON = 18;
const STROKE = 1.75;

function makeStyles(c: Palette) {
  return StyleSheet.create({
    root: {
      backgroundColor: c.paper,
      borderRightWidth: 1,
      borderRightColor: c.border,
      paddingVertical: 16,
      zIndex: 10,
      overflow: "visible",
    },
    head: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      minHeight: 40,
      paddingHorizontal: 18,
    },
    logo: { width: 100, height: 36 },
    navScroll: { flex: 1, minHeight: 0 },
    navContent: { paddingHorizontal: 12, paddingTop: 20, paddingBottom: 12, gap: 20 },
    groupLabel: { color: c.textSecondary, fontSize: 12, fontWeight: "600", paddingHorizontal: 10, marginBottom: 4 },
    item: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      minHeight: 38,
      paddingHorizontal: 10,
      borderRadius: 8,
    },
    itemCollapsed: { justifyContent: "center", paddingHorizontal: 0 },
    itemHover: { backgroundColor: c.card },
    itemActive: { backgroundColor: c.cardElev },
    itemText: { flex: 1, color: c.textSecondary, fontSize: 14, fontWeight: "500" },
    itemTextActive: { color: c.text, fontWeight: "700" },
    marker: { position: "absolute", left: -12, top: 9, bottom: 9, width: 3, borderRadius: 2, backgroundColor: c.text },
    count: {
      minWidth: 22,
      height: 20,
      paddingHorizontal: 6,
      borderRadius: 10,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: c.danger,
    },
    countDot: {
      position: "absolute",
      top: 6,
      right: 14,
      width: 8,
      height: 8,
      borderRadius: 4,
      backgroundColor: c.danger,
    },
    countText: { color: c.onDanger, fontSize: 11, fontWeight: "800", fontVariant: ["tabular-nums"] },
    foot: { borderTopWidth: 1, borderTopColor: c.border, paddingTop: 12, paddingHorizontal: 12, gap: 2 },
    who: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10, paddingVertical: 8 },
    avatar: {
      width: 30,
      height: 30,
      borderRadius: 15,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: c.cardElev,
    },
    avatarText: { color: c.text, fontSize: 12, fontWeight: "700" },
    whoName: { color: c.text, fontSize: 13, fontWeight: "600" },
    whoMail: { color: c.textSecondary, fontSize: 12 },
    tooltip: {
      position: "absolute",
      left: SIDEBAR_COLLAPSED_WIDTH - 4,
      zIndex: 50,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 6,
      backgroundColor: c.text,
    },
    tooltipText: { color: c.bg, fontSize: 13, fontWeight: "600", whiteSpace: "nowrap" } as object,
    iconBtn: { width: 32, height: 32, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  });
}

type Styles = ReturnType<typeof makeStyles>;

/** A collapsed row's hover label: its text and the row's element, or null when the pointer leaves. */
type Tip = { label: string; node: unknown } | null;
const TipContext = createContext<(tip: Tip) => void>(() => undefined);
type Rect = { top: number };
const rectOf = (node: unknown): Rect | null =>
  (node as { getBoundingClientRect?: () => Rect } | null)?.getBoundingClientRect?.() || null;

function NavRow({
  item,
  active,
  collapsed,
  count,
  onPress,
  s,
  c,
  danger,
}: {
  item: Pick<NavItem, "label" | "icon" | "testID">;
  active?: boolean;
  collapsed: boolean;
  count?: number;
  onPress: () => void;
  s: Styles;
  c: Palette;
  danger?: boolean;
}) {
  const Icon = item.icon;
  const color = danger ? c.danger : active ? c.text : c.textSecondary;
  // Collapsed, the sidebar draws this row's label at its root, so the scrolling menu can't clip it.
  const showTip = useContext(TipContext);
  const ref = useRef<View>(null);
  return (
    <Pressable
      ref={ref}
      onHoverIn={() => collapsed && showTip({ label: count ? `${item.label} (${count})` : item.label, node: ref.current })}
      onHoverOut={() => showTip(null)}
      testID={item.testID}
      // The collapsed sidebar shows its own label beside the icon: no second, app-wide tooltip (WebTooltips).
      {...({ dataSet: { tooltipOff: "1" } } as object)}
      accessibilityRole="link"
      accessibilityLabel={count ? `${item.label}, ${count} waiting` : item.label}
      accessibilityState={{ selected: !!active }}
      onPress={onPress}
      style={({ hovered }: { hovered?: boolean; pressed: boolean }) => [
        s.item,
        collapsed && s.itemCollapsed,
        hovered && !active && s.itemHover,
        active && s.itemActive,
      ]}
    >
      {active && !collapsed ? <View style={s.marker} /> : null}
      <Icon size={ICON} strokeWidth={active ? 2 : STROKE} color={color} />
      {!collapsed ? (
        <Text numberOfLines={1} style={[s.itemText, active && s.itemTextActive, danger && { color: c.danger }]}>
          {item.label}
        </Text>
      ) : null}
      {count ? (
        collapsed ? (
          <View style={s.countDot} />
        ) : (
          <View style={s.count}>
            <Text style={s.countText}>{count > 99 ? "99+" : count}</Text>
          </View>
        )
      ) : null}
    </Pressable>
  );
}

/**
 * The admin cockpit's navigation: grouped sections with Lucide icons, the signed-in admin and sign-out at the foot.
 * Collapses to an icon rail; the badge on Submissions is the number waiting for a price.
 */
export function AdminSidebar({
  active,
  onNavigate,
  collapsed,
  onToggleCollapsed,
  incomingCount,
  findingsCount,
  user,
  onLogout,
}: {
  active: AdminDestination;
  onNavigate: (to: AdminDestination) => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  incomingCount: number;
  /** Open findings from the log scans (#293): shown beside "Audit and logs" so a problem is seen from any screen. */
  findingsCount?: number;
  user: { name?: string | null; email?: string | null; initials: string };
  onLogout: () => void;
}) {
  const c = useCockpitColors();
  const { mode, toggle } = useTheme();
  const s = useMemo(() => makeStyles(c), [c]);
  const Toggle = collapsed ? PanelLeftOpen : PanelLeftClose;
  const groups = navGroupsWith(useFeatures()); // no Rewards while the module is off (#440)
  // Collapsed to icons, the hovered row's label is drawn here, beside the rail, outside the scrolling menu.
  const rootRef = useRef<View>(null);
  const [tip, setTip] = useState<{ label: string; top: number } | null>(null);
  const showTip = (t: Tip) => {
    const row = t ? rectOf(t.node) : null;
    const root = rectOf(rootRef.current);
    setTip(t && row && root ? { label: t.label, top: row.top - root.top + 5 } : null);
  };
  const menu = groups.map((group) => (
    <View key={group.label} style={{ gap: 2 }}>
      {!collapsed ? (
        <Text style={s.groupLabel}>{group.label}</Text>
      ) : (
        <View style={{ height: 1, marginHorizontal: 10, marginBottom: 6, backgroundColor: c.border }} />
      )}
      {group.items.map((item) => (
        <NavRow
          key={item.key}
          item={item}
          active={item.key === active}
          collapsed={collapsed}
          count={item.key === "submissions" ? incomingCount : item.key === "governance" ? findingsCount || undefined : undefined}
          onPress={() => onNavigate(item.key)}
          s={s}
          c={c}
        />
      ))}
    </View>
  ));
  return (
    <TipContext.Provider value={showTip}>
    <View
      ref={rootRef}
      testID="admin-sidebar"
      role="navigation"
      style={[s.root, { width: collapsed ? SIDEBAR_COLLAPSED_WIDTH : SIDEBAR_WIDTH }]}
    >
      <View style={[s.head, collapsed && { justifyContent: "center", paddingHorizontal: 0 }]}>
        {!collapsed ? (
          <Image
            source={mode === "light" ? LOGO_ON_LIGHT : BRAND.logo}
            style={s.logo}
            resizeMode="contain"
            accessibilityLabel="TradeAPP admin"
          />
        ) : null}
        <Pressable
          testID="admin-sidebar-toggle"
          accessibilityRole="button"
          accessibilityLabel={collapsed ? "Expand menu" : "Collapse menu"}
          onPress={() => {
            setTip(null);
            onToggleCollapsed();
          }}
          style={({ hovered }: { hovered?: boolean; pressed: boolean }) => [s.iconBtn, hovered && s.itemHover]}
        >
          <Toggle size={ICON} strokeWidth={STROKE} color={c.textSecondary} />
        </Pressable>
      </View>

      {/* The menu scrolls when the window is too short for it (1280x720 hid the last items under the footer), expanded
          or collapsed. The collapsed rail's hover labels are drawn at the sidebar's root, so the scroll area can't clip them. */}
      <ScrollView
        testID="admin-sidebar-scroll"
        style={s.navScroll}
        contentContainerStyle={s.navContent}
        onScroll={() => setTip(null)}
        scrollEventThrottle={100}
      >
        {menu}
      </ScrollView>

      <View style={s.foot}>
        <NavRow
          item={{
            label: mode === "light" ? "Dark mode" : "Light mode",
            icon: mode === "light" ? Moon : Sun,
            testID: "admin-theme-toggle",
          }}
          collapsed={collapsed}
          onPress={toggle}
          s={s}
          c={c}
        />
        <NavRow
          item={{ label: "Sign out", icon: LogOut, testID: "admin-logout" }}
          collapsed={collapsed}
          onPress={onLogout}
          s={s}
          c={c}
          danger
        />
        <View style={[s.who, collapsed && { justifyContent: "center", paddingHorizontal: 0 }]}>
          <View style={s.avatar}>
            <Text style={s.avatarText}>{user.initials}</Text>
          </View>
          {!collapsed ? (
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={s.whoName}>
                {user.name || "Admin"}
              </Text>
              {user.email ? (
                <Text numberOfLines={1} style={s.whoMail}>
                  {user.email}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
      </View>
      {collapsed && tip ? (
        <View pointerEvents="none" testID="admin-sidebar-tip" style={[s.tooltip, { top: tip.top }]}>
          <Text style={s.tooltipText}>{tip.label}</Text>
        </View>
      ) : null}
    </View>
    </TipContext.Provider>
  );
}
