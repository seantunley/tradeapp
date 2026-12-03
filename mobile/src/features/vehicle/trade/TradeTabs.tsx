/**
 * 1a's tabbed modules (no long scroll): Market · Condition & recon · Photos · VIN reports · Offer history. Each tab
 * hosts the existing desktop module, so TransUnion refresh, live listings, the AI cards, report ordering and the
 * photo viewer keep working unchanged.
 */
import React, { useState } from "react";
import { Text, View } from "react-native";
import { Pressable } from "@/src/components/HapticButtons";
import { useThemeColors } from "@/src/theme";
import { CheckLiveListingsCard } from "@/src/components/vehicle/CheckLiveListingsCard";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import { DesktopTuValues } from "@/src/features/vehicle/desktop/DesktopTuValues";
import { DesktopVehicleDetails } from "@/src/features/vehicle/desktop/DesktopVehicleDetails";
import { DesktopReconAndHistory } from "@/src/features/vehicle/desktop/DesktopReconAndHistory";
import { DesktopPhotos } from "@/src/features/vehicle/desktop/DesktopPhotos";
import { DesktopVinReports } from "@/src/features/vehicle/desktop/DesktopVinReports";
import { OfferHistory } from "@/src/features/vehicle/trade/OfferHistory";

const TABS = [["market", "Market"], ["recon", "Condition & recon"], ["photos", "Photos"], ["reports", "VIN reports"], ["history", "Offer history"]] as const;
type Tab = (typeof TABS)[number][0];

export function TradeTabs({ view }: { view: VehicleDetailView }) {
  const c = useThemeColors();
  const [tab, setTab] = useState<Tab>("market");
  return (
    <View style={{ marginTop: 14, gap: 14 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, borderBottomWidth: 1, borderBottomColor: c.border }} accessibilityRole="tablist">
        {TABS.map(([k, label]) => (
          <Pressable key={k} onPress={() => setTab(k)} accessibilityRole="tab" accessibilityState={{ selected: tab === k }}
            testID={`trade-tab-${k}`}
            style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 14, marginBottom: -1, borderBottomWidth: 2,
              borderBottomColor: tab === k ? c.lime : "transparent" }}>
            <Text style={{ fontSize: 15, fontWeight: "700", color: tab === k ? c.text : c.textSecondary }}>{label}</Text>
          </Pressable>
        ))}
      </View>
      {tab === "market" ? (
        <View style={{ gap: 14 }}>
          <DesktopTuValues view={view} />
          <CheckLiveListingsCard colors={c} onOpen={(b) => { view.setLiveListingsBrand(b); view.setLiveListingsOpen(true); }} />
        </View>
      ) : null}
      {tab === "recon" ? (<View style={{ gap: 14 }}><DesktopVehicleDetails view={view} /><DesktopReconAndHistory view={view} /></View>) : null}
      {tab === "photos" ? <DesktopPhotos view={view} /> : null}
      {tab === "reports" ? <DesktopVinReports view={view} /> : null}
      {tab === "history" ? <OfferHistory view={view} /> : null}
    </View>
  );
}
