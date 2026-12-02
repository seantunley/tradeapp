/**
 * The dealer's Home in the refresh (canvas "1 · Home"): the dealership, "Get cover. Give cover.", one card for each
 * job and links to the rest. Desktop sits under DealerHeader; on phones the logo heads the page and the tab bar
 * carries Submit. Get cover and Give cover go through the suspended-account guard; Give cover is for cover agents.
 */
import React from "react";
import { Platform, Text, View, useWindowDimensions } from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ArrowDown, ArrowUp } from "lucide-react-native";
import BrandLogo from "@/src/components/BrandLogo";
import { useAuth } from "@/src/context/AuthContext";
import { useGuardedNavigate } from "@/src/features/home/useGuardedNavigate";
import { isCoverAgent } from "@/src/features/shell/dealerNav";
import { Card, Eyebrow, H1, Orb, PillButton, Screen, Sub, TextLink } from "@/src/ui/Surfaces";
import { LOOK } from "@/src/ui/look";

function JobCard({ title, text, icon, cta, onPress, primary, testID }: {
  title: string; text: string; icon: "up" | "down"; cta: string; onPress: () => void; primary: boolean; testID: string;
}) {
  const Icon = icon === "up" ? ArrowUp : ArrowDown;
  return (
    <Card testID={testID} style={{ flexGrow: 1, flexBasis: 280, padding: 28, gap: 18 }}>
      <Orb size={48}><Icon size={22} strokeWidth={1.8} color="#000000" /></Orb>
      <Text accessibilityRole="header" style={{ color: LOOK.ink, fontSize: 28, fontWeight: "800", letterSpacing: 0.3 }}>{title}</Text>
      <Sub>{text}</Sub>
      <View style={{ flex: 1 }} />
      <PillButton label={cta} variant={primary ? "primary" : "ghost"} onPress={onPress} testID={`${testID}-go`} />
    </Card>
  );
}

export default function DealerHome() {
  const router = useRouter();
  const { user } = useAuth();
  const go = useGuardedNavigate();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const wide = Platform.OS === "web" && width >= 1024;  // DealerHeader carries the logo there
  const dealership = user?.dealership?.name || user?.company_info?.company_name || "";
  const agent = isCoverAgent(user);

  const header = wide ? null : (
    <View style={{ paddingHorizontal: 16, paddingTop: insets.top + 10, paddingBottom: 6, alignItems: "flex-start" }}>
      <BrandLogo size="md" variant="dark" testID="home-logo" />
    </View>
  );

  return (
    <Screen header={header} testID="dealer-home">
      <View style={{ flex: 1, justifyContent: "center", gap: 20 }}>
        <View style={{ gap: 10 }}>
          {dealership ? <Eyebrow>{dealership}</Eyebrow> : null}
          <H1>{agent ? "Get cover.\nGive cover." : "Get cover."}</H1>
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 20 }}>
          <JobCard testID="home-get-cover" title="Get cover" icon="up" cta="Get cover" primary
            text="Scan the disc. TradeApp prices the vehicle and the network places cover."
            onPress={() => go("/(app)/submit?intent=cover", "Get Cover")} />
          {agent ? (
            <JobCard testID="home-give-cover" title="Give cover" icon="down" cta="Give cover" primary={false}
              text="See vehicles waiting for cover and place your blind number."
              onPress={() => go("/(app)/cover", "Give Cover")} />
          ) : null}
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 28, rowGap: 4 }}>
          <TextLink label="My submissions" testID="home-link-submissions" onPress={() => router.push("/(app)/submissions" as never)} />
          <TextLink label="Deal outcomes" testID="home-link-outcomes" onPress={() => router.push("/(app)/deal-outcomes" as never)} />
          <TextLink label="Suppliers" testID="home-link-suppliers" onPress={() => router.push("/(app)/suppliers" as never)} />
          <TextLink label="Why TradeApp" testID="home-link-why" onPress={() => router.push("/(app)/why" as never)} />
        </View>
      </View>
    </Screen>
  );
}
