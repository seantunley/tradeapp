/** A cover on the owner's car (desktop #1a): dealer, tags, Call / WhatsApp, price, vs valuation, Sell to. */
import React from "react";
import { Linking, StyleSheet, Text, View } from "react-native";

import { ago, rand } from "../format";
import { body, heading } from "../fonts";
import { useTokens } from "../tokens";
import { Btn, Card, Tag } from "../ui";
import { coverPlace, versus, type Cover } from "./model";

const digits = (p: string) => p.replace(/[^\d+]/g, "");
/** South African numbers for WhatsApp: 082… → 2782…. */
const waNumber = (p: string) => { const d = digits(p).replace(/^\+/, ""); return d.startsWith("0") ? `27${d.slice(1)}` : d; };

export function CoverCard({ cover, best, valuation, selected, onPick, pickable, onDecline, declinable, now, result }: {
  cover: Cover; best: boolean; valuation: number | null; selected: boolean; onPick: () => void; pickable: boolean;
  onDecline: () => void; declinable: boolean; now: number;
  /** What became of it once the deal is closed (#462, coverResult). */
  result?: { bought: boolean; text: string } | null;
}) {
  const t = useTokens();
  const declined = cover.status === "declined"; // the owner declined it; its dealer may give another price (#442)
  return (
    <Card selected={selected} style={[s.card, declined && { opacity: 0.6 }]}>
      <View style={s.who}>
        <View style={s.nameRow}>
          <Text style={[heading(600), { fontSize: 18, color: t.text }]}>{cover.agent_name || "Dealer"}</Text>
          {result?.bought ? <Tag label="Bought" /> : declined ? <Tag label="Declined" tone="neutral" /> : best ? <Tag label="Highest" /> : null}
        </View>
        <Text style={[s.line13, { color: t.text65 }]}>{[coverPlace(cover), ago(cover.updated_at || cover.created_at, now)].filter(Boolean).join(" · ")}</Text>
        {result ? (
          <Text style={[s.line12, { color: t.muted }]} testID={`cover-result-${cover.id}`}>{result.text}</Text>
        ) : declined ? (
          <Text style={[s.line12, { color: t.muted }]}>You declined this cover. The dealer can give you another price while the car is in the live feed.</Text>
        ) : null}
        {cover.agent_phone ? (
          <View style={s.contact}>
            {/* The prototype's button holds "Call" and the number as two pieces, 6px apart, each underlined. */}
            <Btn kind="ghost" onPress={() => Linking.openURL(`tel:${digits(cover.agent_phone!)}`)} accessibilityLabel={`Call ${cover.agent_phone}`}
              size={13} label={["Call", cover.agent_phone!]} />
            <Btn kind="ghost" size={13} label="WhatsApp" onPress={() => Linking.openURL(`https://wa.me/${waNumber(cover.agent_phone!)}`)} />
          </View>
        ) : null}
      </View>
      <View style={{ alignItems: "flex-end" }}>
        <Text style={[heading(600), s.price, { color: t.text }]}>{rand(cover.price_zar)}</Text>
        <Text style={[s.line12, { marginTop: 4, color: t.muted }]}>{versus(cover.price_zar, valuation)}</Text>
      </View>
      {pickable || declinable ? (
        <View style={{ gap: 6 }}>
          {pickable ? <Btn label={selected ? "Selected" : "Sell to"} on={selected} onPress={onPick} style={{ minWidth: 92 }} testID={`sell-to-${cover.id}`} /> : null}
          {declinable ? <Btn kind="ghost" size={13} label="Decline" onPress={onDecline} testID={`decline-cover-${cover.id}`} /> : null}
        </View>
      ) : null}
    </Card>
  );
}

const s = StyleSheet.create({
  card: { flexDirection: "row", alignItems: "center", gap: 18, paddingVertical: 16, paddingHorizontal: 18 },
  who: { flex: 1, minWidth: 0, gap: 3 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
  line13: { ...body(400), fontSize: 13, lineHeight: 20.15 },
  line12: { ...body(400), fontSize: 12, lineHeight: 18.6 },
  contact: { flexDirection: "row", gap: 6, marginTop: 4 },
  price: { fontSize: 30, lineHeight: 30, fontVariant: ["tabular-nums"] },
});
