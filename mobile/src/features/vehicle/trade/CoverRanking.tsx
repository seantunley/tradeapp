/**
 * 1a: the covers on the owner's car, highest first. Each row: rank, dealer (Highest tag, terms), dealership and age,
 * Call and WhatsApp, the price against TradeAPP's valuation, and "Sell to", which starts a done outcome with that
 * buyer. Then the private "My buy-in price" row.
 */
import React from "react";
import { Linking, StyleSheet, Text, TextInput, View } from "react-native";
import { numberStyle, radius, useThemeColors } from "@/src/theme";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import { formatMoneyString } from "@/src/features/vehicle/vehicleTypes";
import { buildWhatsappUrl } from "@/src/utils/whatsapp";
import { formatZAR } from "@/src/utils/format";
import { ago, delta, rangeLine, rankCovers } from "@/src/features/vehicle/trade/tradeModel";
import type { TradeOutcome } from "@/src/features/vehicle/trade/useTradeOutcome";
import { GhostButton, SecondaryButton, PrimaryButton, Tag, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";

export function CoverRanking({ view, outcome }: { view: VehicleDetailView; outcome: TradeOutcome }) {
  const { sub, coverOffers } = view;
  const s = useTradeStyles();
  const c = useThemeColors();
  const covers = rankCovers(coverOffers);
  const valuation = sub.status === "priced" ? sub.price : null;
  const n = covers.length;
  return (
    <View style={{ gap: 12 }} testID="trade-covers">
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
        <Text style={s.eyebrow}>{n ? `${n} cover${n > 1 ? "s" : ""} from dealers, highest first` : "Covers from dealers"}</Text>
        <Text style={[s.muted, { fontSize: 12 }]}>{rangeLine(sub)}</Text>
      </View>
      {!n ? (
        <View style={[s.card, { padding: 28 }]}>
          <Text style={[s.muted, { fontSize: 14 }]}>No covers yet. Dealers in the network will see this vehicle and place blind covers.</Text>
        </View>
      ) : null}
      {covers.map((cv, i) => {
        const selected = !outcome.committed && outcome.draft.outcome === "done" && outcome.chosen.key === cv.id;
        return (
          <View key={cv.id} testID={`trade-cover-${cv.id}`}
            style={[s.card, styles.row, selected && { borderColor: c.text, borderWidth: 1, backgroundColor: c.limeTint }]}>
            <Text style={[styles.rank, { color: c.textDisabled }]}>{String(i + 1).padStart(2, "0")}</Text>
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <View style={{ flexDirection: "row", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <Text style={{ fontSize: 18, fontWeight: "700", color: c.text }}>{cv.agent_name || "Cover dealer"}</Text>
                {i === 0 ? <Tag label="Highest" accent /> : null}
                <Tag label="Subject to view" />
              </View>
              <Text style={[s.muted, { fontSize: 13 }]}>{[cv.agent_dealership_name, ago(cv.created_at)].filter(Boolean).join(" · ")}</Text>
              {cv.agent_phone ? (
                <View style={{ flexDirection: "row", gap: 14, marginTop: 4 }}>
                  <GhostButton label={`Call ${cv.agent_phone}`} onPress={() => Linking.openURL(`tel:${cv.agent_phone}`)} />
                  <GhostButton label="WhatsApp" onPress={() => Linking.openURL(buildWhatsappUrl(cv.agent_phone!, `Hi, about your cover on ${sub.reference || "my vehicle"}`))} />
                </View>
              ) : null}
            </View>
            <View style={{ alignItems: "flex-end" }}>
              <Text style={[s.money, { fontSize: 30 }]}>{formatZAR(cv.price_zar)}</Text>
              <Text style={[s.muted, { fontSize: 12, marginTop: 4 }]}>{delta(cv.price_zar, valuation)}</Text>
            </View>
            {outcome.committed || !outcome.canRecord ? null : selected ? (
              <PrimaryButton label="Selected" onPress={() => {}} style={{ minWidth: 92, minHeight: 40 }} testID={`trade-sell-${cv.id}`} />
            ) : (
              <SecondaryButton label="Sell to" onPress={() => outcome.setDraft({ outcome: "done", buyer: cv.id, final: null })}
                style={{ minWidth: 92, minHeight: 40 }} testID={`trade-sell-${cv.id}`} accessibilityLabel={`Sell to ${cv.agent_name || "this dealer"}`} />
            )}
          </View>
        );
      })}
      {n && !outcome.committed && outcome.canRecord ? (
        <SecondaryButton label="Accept a cover" onPress={() => view.router.push(`/get-cover/${sub.id}` as never)}
          testID="trade-open-accept" style={{ alignSelf: "flex-start" }} />
      ) : null}
      <BuyIn view={view} />
    </View>
  );
}

/** "My buy-in price": what the dealership paid. Private to the dealership (deal.dealer_offer_zar); managers edit it. */
export function BuyIn({ view }: { view: VehicleDetailView }) {
  const { dealOfferInput, setDealOfferInput, patchDeal, dealSaving, canEditDealerOffer, parsedDealerOffer, dealerOfferDirty, dealerOfferAmount } = view;
  const s = useTradeStyles();
  const c = useThemeColors();
  return (
    <View style={[styles.buyIn, { borderColor: c.border }]} testID="trade-buy-in">
      <View style={{ flex: 1, minWidth: 180 }}>
        <Text style={{ fontSize: 16, fontWeight: "700", color: c.text }}>My buy-in price</Text>
        <Text style={[s.muted, { fontSize: 12 }]}>What you paid for it. Private to your dealership.</Text>
      </View>
      {canEditDealerOffer ? (
        <>
          <TextInput value={dealOfferInput} onChangeText={(t) => setDealOfferInput(formatMoneyString(t))} placeholder="R 0"
            placeholderTextColor={c.textSecondary} keyboardType="numeric" accessibilityLabel="My buy-in price"
            style={[styles.input, numberStyle, { color: c.text, borderColor: c.border, backgroundColor: c.inputBg }]} />
          <SecondaryButton label={dealSaving ? "Saving" : "Save"} disabled={!dealerOfferDirty || dealSaving}
            onPress={() => patchDeal({ dealer_offer_zar: parsedDealerOffer })} testID="trade-buy-in-save" />
        </>
      ) : (
        <Text style={[s.money, { fontSize: 18 }]}>{dealerOfferAmount ? formatZAR(dealerOfferAmount) : "—"}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 18, paddingVertical: 16, paddingHorizontal: 18 },
  rank: { fontSize: 22, fontWeight: "800", width: 34 },
  buyIn: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 14, padding: 14, borderWidth: 1, borderStyle: "dashed", borderRadius: radius.md },
  input: { width: 160, minHeight: 44, borderWidth: 1, borderRadius: radius.sm, paddingHorizontal: 12, fontSize: 16 },
});
