/**
 * The phone Profile's list of the dealer's other places (canvas "14 · Profile"): with Home reduced to Get cover and
 * Give cover, this is how a phone reaches submissions, VIN reports, rewards, billing, suppliers, support and privacy.
 */
import React from "react";
import { Text, View } from "react-native";
import { useRouter } from "expo-router";
import { ChevronRight } from "lucide-react-native";
import { Pressable } from "@/src/components/HapticButtons";
import { CARD, LOOK } from "@/src/ui/look";

const LINKS: [string, string][] = [
  ["My submissions", "/(app)/submissions"],
  ["VIN reports", "/(app)/vin-reports"],
  ["Rewards", "/(app)/rewards"],
  ["Billing", "/(app)/billing"],
  ["Suppliers", "/(app)/suppliers"],
  ["Support", "/support"],
  ["Privacy policy", "/privacy"],
];

export function ProfileLinks() {
  const router = useRouter();
  return (
    <View testID="profile-links" style={[CARD, { overflow: "hidden", marginTop: 16 }]}>
      {LINKS.map(([label, to], i) => (
        <Pressable key={to} accessibilityRole="link" testID={`profile-link-${to.split("/").pop()}`}
          onPress={() => router.push(to as never)}
          style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 14, minHeight: 44,
                   paddingVertical: 16, paddingHorizontal: 20,
                   borderBottomWidth: i < LINKS.length - 1 ? 1 : 0, borderBottomColor: LOOK.divider }}>
          <Text style={{ color: LOOK.ink, fontSize: 15, fontWeight: "600" }}>{label}</Text>
          <ChevronRight size={18} strokeWidth={1.8} color={LOOK.muted} />
        </Pressable>
      ))}
    </View>
  );
}
