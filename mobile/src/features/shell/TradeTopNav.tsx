/**
 * Redesigned web top bar for dealers at >= 1024px (docs/design/README.md, "Web chrome"): logo, the eight uppercase
 * items (active = text colour + a 2px lime underline, inactive at 60%), and the initials avatar linking to Profile.
 */
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { usePathname, useRouter } from "expo-router";
import { Pressable } from "@/src/components/HapticButtons";
import { useThemeColors } from "@/src/theme";
import { useAuth } from "@/src/context/AuthContext";
import { activeNav, initials, navItems } from "./navModel";
import { TradeLogo } from "./TradeLogo";

export function TradeTopNav() {
  const c = useThemeColors();
  const router = useRouter();
  const { user } = useAuth();
  const path = usePathname() || "/";
  const active = activeNav(path);
  const canCover = !!(user?.is_cover_agent ?? user?.is_pricing_agent);
  const name = user?.name || [user?.dealer_info?.first_name, user?.dealer_info?.last_name].filter(Boolean).join(" ");
  return (
    <View style={[styles.bar, { borderBottomColor: c.border, backgroundColor: c.bg }]} testID="trade-top-nav">
      <Pressable onPress={() => router.push("/(app)" as never)} accessibilityRole="link" accessibilityLabel="Home"><TradeLogo /></Pressable>
      <View style={styles.items}>
        {navItems(canCover).map((i) => {
          const on = i.key === active;
          return (
            <Pressable key={i.key} onPress={() => router.push(i.to as never)} accessibilityRole="link" accessibilityState={{ selected: on }}
              testID={`trade-nav-${i.key}`} style={[styles.item, { borderBottomColor: on ? c.lime : "transparent" }]}>
              <Text style={[styles.label, { color: c.text, opacity: on ? 1 : 0.6 }]}>{i.label}</Text>
            </Pressable>
          );
        })}
      </View>
      <Pressable onPress={() => router.push("/(app)/profile" as never)} accessibilityRole="link" accessibilityLabel="Profile" testID="trade-nav-avatar"
        style={[styles.avatar, { borderColor: path.includes("/profile") ? c.lime : c.border }]}>
        <Text style={{ color: c.text, fontWeight: "700", fontSize: 12 }}>{initials(name)}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { height: 60, flexDirection: "row", alignItems: "center", gap: 22, paddingHorizontal: 28, borderBottomWidth: StyleSheet.hairlineWidth },
  items: { flex: 1, flexDirection: "row", gap: 18, marginLeft: 12 },
  item: { paddingVertical: 6, borderBottomWidth: 2 },
  label: { fontSize: 12, fontWeight: "600", letterSpacing: 0.96, textTransform: "uppercase" },
  avatar: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, alignItems: "center", justifyContent: "center" },
});
