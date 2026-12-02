/**
 * The dealer's bottom tab bar on phones and narrow web (the refresh): Home, History, a raised lime Submit orb,
 * Billing and Profile. Submit goes through the suspended-account guard like Get cover. Hidden on wide web, where
 * DealerHeader takes its place.
 */
import React from "react";
import { Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { History, Home, Plus, Receipt, User, type LucideIcon } from "lucide-react-native";
import { Pressable } from "@/src/components/HapticButtons";
import { useGuardedNavigate } from "@/src/features/home/useGuardedNavigate";
import { LOOK, gradient } from "@/src/ui/look";
import { Orb } from "@/src/ui/Surfaces";

const TABS: { route: string; label: string; icon: LucideIcon }[] = [
  { route: "index", label: "Home", icon: Home },
  { route: "history", label: "History", icon: History },
  { route: "submit", label: "Submit", icon: Plus },
  { route: "billing", label: "Billing", icon: Receipt },
  { route: "profile", label: "Profile", icon: User },
];

/** The parts of the tab navigator's bar props this uses (expo-router passes the full BottomTabBarProps). */
type BarProps = { state: { index: number; routes: { name: string }[] }; navigation: { navigate: (name: never) => void } };

export function DealerTabBar({ state, navigation }: BarProps) {
  const insets = useSafeAreaInsets();
  const go = useGuardedNavigate();
  const current = state.routes[state.index]?.name;

  return (
    <View accessibilityRole="tablist" testID="dealer-tab-bar"
      style={[gradient("linear-gradient(180deg, #161617, #0a0a0a)", "#101011"),
              { height: 76 + insets.bottom, paddingBottom: insets.bottom, flexDirection: "row", alignItems: "center",
                borderTopWidth: 1, borderTopColor: "rgba(255,255,255,0.1)",
                boxShadow: "0 -14px 30px rgba(0,0,0,0.6)" } as object]}>
      {TABS.map(({ route, label, icon: Icon }) => {
        const on = current === route;
        const submit = route === "submit";
        const color = on || submit ? LOOK.ink : LOOK.muted;
        return (
          <Pressable key={route} testID={`tab-${route}`} accessibilityRole="tab" accessibilityLabel={label}
            accessibilityState={{ selected: on }}
            onPress={() => (submit ? go("/(app)/submit", "Get Cover") : navigation.navigate(route as never))}
            style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 4, paddingVertical: submit ? 0 : 10 }}>
            {submit ? (
              <Orb size={52} lime style={{ marginTop: -26 }}>
                <Icon size={22} strokeWidth={1.8} color="#000000" />
              </Orb>
            ) : (
              <Icon size={22} strokeWidth={1.8} color={color} />
            )}
            <Text style={{ color, fontSize: 11, fontWeight: "700" }}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}
