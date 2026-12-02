/**
 * Why TradeApp (canvas "17 · Why TradeApp"): what the network offers, and the featured partners. The paid ad slots
 * (Admin > Advertising, /api/ads/active) moved here from Home in the refresh; the section is left out when no ad is
 * running, never filled with placeholders.
 */
import React, { useCallback, useState } from "react";
import { Image, Platform, Text, View, useWindowDimensions } from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChevronLeft } from "lucide-react-native";
import { apiFetch } from "@/src/api";
import { Pressable } from "@/src/components/HapticButtons";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { Card, Eyebrow, H1, Screen, Sub } from "@/src/ui/Surfaces";
import { CARD, LOOK } from "@/src/ui/look";

type Ad = { slot_number: number; image_base64: string; dealership_name?: string | null };

const POINTS: [string, string][] = [
  ["Verified dealer network", "Every dealer is checked before joining."],
  ["Trade with confidence", "A fair value before you commit."],
  ["Real market intelligence", "Live listings beside every offer."],
  ["Get more cover", "Blind cover from managerial dealers."],
  ["Know the vehicle", "VIN-linked reports on demand."],
];

const asImage = (b64: string) => ({ uri: b64.startsWith("data:") ? b64 : `data:image/jpeg;base64,${b64}` });

export default function WhyScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const wide = Platform.OS === "web" && width >= 1024;
  const [ads, setAds] = useState<Ad[]>([]);
  const request = useCallback(() => apiFetch("/api/ads/active") as Promise<{ ads: Ad[] }>, []);
  const apply = useCallback((r: { ads: Ad[] }) => setAds(r.ads || []), []);
  useLoadOnOpen(request, { apply, fail: () => setAds([]) });  // no partners shown is the safe answer to a failure

  const header = wide ? null : (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingTop: insets.top + 10 }}>
      <Pressable accessibilityRole="button" accessibilityLabel="Back" testID="why-back"
        onPress={() => (router.canGoBack() ? router.back() : router.replace("/(app)" as never))}
        style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
        <ChevronLeft size={22} strokeWidth={1.8} color={LOOK.ink} />
      </Pressable>
      <Text style={{ color: LOOK.ink, fontSize: 17, fontWeight: "800", letterSpacing: 0.3 }}>Why TradeApp</Text>
    </View>
  );

  return (
    <Screen header={header} testID="why-screen">
      <View style={{ gap: 8 }}>
        <Eyebrow>Why TradeApp</Eyebrow>
        <H1 size={32}>Trade with confidence</H1>
        <Sub>Everything you need to reduce your risk.</Sub>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        {POINTS.map(([title, text]) => (
          <Card key={title} style={{ flexGrow: 1, flexBasis: 200, padding: 20, gap: 8, minHeight: 96, justifyContent: "flex-end" }}>
            <Text style={{ color: LOOK.ink, fontSize: 15, fontWeight: "800" }}>{title}</Text>
            <Text style={{ color: LOOK.muted, fontSize: 13 }}>{text}</Text>
          </Card>
        ))}
      </View>
      {ads.length ? (
        <>
          <View style={{ gap: 6, marginTop: 8 }}>
            <Eyebrow>Advertising</Eyebrow>
            <Text accessibilityRole="header" style={{ color: LOOK.ink, fontSize: 22, fontWeight: "800" }}>Featured partners</Text>
          </View>
          <View testID="why-partners" style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
            {ads.map((ad) => (
              <View key={ad.slot_number} accessibilityRole="image" accessibilityLabel={`Advertisement${ad.dealership_name ? `: ${ad.dealership_name}` : ""}`}
                style={[CARD, { flexGrow: 1, flexBasis: 200, height: 160, overflow: "hidden" }]}>
                <Image source={asImage(ad.image_base64)} resizeMode="cover" style={{ width: "100%", height: "100%" }} />
              </View>
            ))}
          </View>
        </>
      ) : null}
    </Screen>
  );
}
