/**
 * The dealer's desktop header (web, 1024 px and wider): the logo (Home), every destination in capitals with a lime
 * underline under the current one, and the profile orb with the dealer's initials. Replaces the old icon tab strip.
 */
import React from "react";
import { Text, View } from "react-native";
import { usePathname, useRouter } from "expo-router";
import { Pressable } from "@/src/components/HapticButtons";
import BrandLogo from "@/src/components/BrandLogo";
import { useAuth } from "@/src/context/AuthContext";
import { useGuardedNavigate } from "@/src/features/home/useGuardedNavigate";
import { LOOK } from "@/src/ui/look";
import { Orb } from "@/src/ui/Surfaces";
import { DEALER_NAV, currentKey, initials, isCoverAgent } from "./dealerNav";

export function DealerHeader() {
  const router = useRouter();
  const pathname = usePathname() || "/";
  const { user } = useAuth();
  const go = useGuardedNavigate();
  const active = currentKey(pathname);
  const items = DEALER_NAV.filter((d) => !d.coverAgentsOnly || isCoverAgent(user));

  return (
    <View testID="web-top-nav" accessibilityRole="header"
      style={{ borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.08)", backgroundColor: "rgba(10,10,10,0.85)" }}>
      <View style={{ width: "100%", maxWidth: LOOK.maxWidth, alignSelf: "center", paddingVertical: 14, paddingHorizontal: 16,
                     flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 36, rowGap: 12 }}>
        <BrandLogo size="lg" variant="dark" linkToHome testID="web-top-nav-logo" />
        <View accessibilityRole="navigation" style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", columnGap: 26, rowGap: 6 }}>
          {items.map((d) => {
            const on = d.key === active;
            return (
              <Pressable key={d.key} testID={`web-nav-${d.key}`} accessibilityRole="link"
                accessibilityState={{ selected: on }}
                onPress={() => (d.guarded ? go(d.to, d.guarded) : router.push(d.to as never))}
                style={{ paddingVertical: 14, borderBottomWidth: 2, borderBottomColor: on ? LOOK.lime : "transparent" }}>
                <Text style={{ fontSize: 12, fontWeight: "700", letterSpacing: 1.2, textTransform: "uppercase",
                               color: on ? LOOK.ink : LOOK.muted }}>
                  {d.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <Pressable testID="web-nav-profile" accessibilityRole="link" accessibilityLabel="Profile"
          onPress={() => router.push("/(app)/profile" as never)}>
          <Orb size={40}>
            <Text style={{ color: "#000000", fontSize: 13, fontWeight: "800" }}>{initials(user)}</Text>
          </Orb>
        </Pressable>
      </View>
    </View>
  );
}
