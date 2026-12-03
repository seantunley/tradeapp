/** "Offer history": how TradeAPP's valuation changed, newest first (sub.price_history). Shared by 1a and 1d. */
import React from "react";
import { Text, View } from "react-native";
import { useThemeColors } from "@/src/theme";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import { formatZAR } from "@/src/utils/format";
import { useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";

export function OfferHistory({ view }: { view: VehicleDetailView }) {
  const s = useTradeStyles();
  const c = useThemeColors();
  const rows = [...(view.sub.price_history || [])].reverse();
  if (!rows.length) return <Text style={[s.muted, { fontSize: 14, paddingVertical: 12 }]}>No TradeAPP offer history yet</Text>;
  return (
    <View testID="trade-offer-history">
      {rows.map((h) => (
        <View key={h.id} style={{ flexDirection: "row", gap: 14, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: c.border, alignItems: "center" }}>
          <Text style={[s.muted, { width: 140, fontSize: 13 }]}>{new Date(h.at).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" })}</Text>
          <Text style={{ flex: 1, fontSize: 14, color: c.text }}>
            {h.action === "offer" ? "TradeAPP valued the vehicle" : `Valuation changed${h.previous_price ? ` from ${formatZAR(h.previous_price)}` : ""}`}
            {h.comment ? ` · ${h.comment}` : ""}
          </Text>
          <Text style={[s.money, { fontSize: 17 }]}>{formatZAR(h.new_price)}</Text>
        </View>
      ))}
    </View>
  );
}
