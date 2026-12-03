/**
 * VIN reports 2b (docs/design/README.md): your reports on the left (title, VIN, make, date, a Ready / Processing
 * pill, Open) and, on desktop, the "New VIN report" card on the right. That card is today's order form (embedded),
 * so makes, the per-make report list, disc scan, CarTrust details, prices and billing are unchanged; an order
 * reloads the list. On a phone the list has a "New VIN report" button to today's form.
 */
import React, { useCallback, useState } from "react";
import { FlatList, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import { useThemeColors } from "@/src/theme";
import { apiFetch } from "@/src/api";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { useBottomTabBarHeight } from "@/src/utils/useSafeTabBarHeight";
import { PrimaryButton, SecondaryButton, Tag, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";
import VinReportsNewScreen from "@/app/(app)/vin-reports/new";

export type VinOrder = { id: string; make?: string; vin?: string; report_label?: string; report_type?: string; status?: string; ordered_at?: string; cost_zar?: number };

const STATUS: Record<string, string> = { completed: "Ready", pending: "Processing", failed: "Failed", expired: "Expired", late_held: "On hold" };
export const vinStatus = (o: VinOrder) => STATUS[o.status || ""] || "Processing";

export function TradeVinReports() {
  const c = useThemeColors();
  const s = useTradeStyles();
  const router = useRouter();
  const wide = useWindowDimensions().width >= 1024;
  const tabBar = useBottomTabBarHeight();
  const [orders, setOrders] = useState<VinOrder[]>([]);
  const [visits, setVisits] = useState(0);
  useFocusEffect(useCallback(() => { setVisits((n) => n + 1); }, []));
  const request = useCallback(async () => {
    const r = await apiFetch("/api/vin-reports/mine");
    return (Array.isArray(r?.orders) ? r.orders : []) as VinOrder[];
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `visits` reloads on each return, and after an order
  }, [visits]);
  const loading = useLoadOnOpen(request, { apply: setOrders });
  const open = (id: string) => router.push({ pathname: "/(app)/vin-reports/new", params: { orderId: id } } as never);

  const list = (
    <FlatList
      data={orders}
      keyExtractor={(o) => o.id}
      contentContainerStyle={{ gap: 10, paddingBottom: wide ? 44 : tabBar + 24 }}
      ListHeaderComponent={
        <View style={{ gap: 8, marginBottom: 6 }}>
          <Text style={[s.h2, { fontSize: wide ? 34 : 26 }]}>VIN reports</Text>
          <Text style={s.muted}>Accident and claim history and CarTrust ownership, linked to the VIN. Charged on your monthly invoice.</Text>
          {wide ? null : <PrimaryButton label="New VIN report" onPress={() => router.push("/(app)/vin-reports/new" as never)} testID="vin-new" />}
        </View>
      }
      ListEmptyComponent={<Text style={[s.muted, { padding: 24, textAlign: "center" }]}>{loading ? "Loading…" : "No reports yet."}</Text>}
      renderItem={({ item: o }) => {
        const st = vinStatus(o);
        return (
          <View style={[s.card, { flexDirection: "row", alignItems: "center", gap: 14, padding: 14 }]} testID={`vin-row-${o.id}`}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ color: c.text, fontSize: 17, fontWeight: "700" }} numberOfLines={1}>{o.report_label || o.report_type}</Text>
              <Text style={[s.muted, { fontSize: 12 }]} numberOfLines={1}>
                <Text style={{ fontFamily: "monospace" }}>{o.vin}</Text>
                {[o.make, o.ordered_at ? new Date(o.ordered_at).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" }) : ""].filter(Boolean).map((x) => ` · ${x}`).join("")}
              </Text>
            </View>
            <Tag label={st} accent={st === "Ready"} />
            <SecondaryButton label="Open" onPress={() => open(o.id)} disabled={st === "Processing"} testID={`vin-open-${o.id}`} />
          </View>
        );
      }}
    />
  );

  if (!wide) {
    return <SafeAreaView style={{ flex: 1, backgroundColor: c.bg, paddingHorizontal: 16, paddingTop: 16 }} edges={["top"]} testID="trade-vin-phone">{list}</SafeAreaView>;
  }
  return (
    <View style={{ flex: 1, flexDirection: "row", gap: 32, paddingHorizontal: 40, paddingTop: 36, backgroundColor: c.bg }} testID="trade-vin-desktop">
      <View style={{ flex: 1, minWidth: 0 }}>{list}</View>
      {/* Full height, so the embedded form scrolls inside the card. */}
      <View style={[s.card, { width: 400, marginBottom: 44, borderRadius: 14, overflow: "hidden" }]}>
        <Text style={{ color: c.text, fontSize: 24, fontWeight: "700", paddingHorizontal: 16, paddingTop: 20 }}>New VIN report</Text>
        <VinReportsNewScreen embedded onOrdered={() => setVisits((n) => n + 1)} />
      </View>
    </View>
  );
}
