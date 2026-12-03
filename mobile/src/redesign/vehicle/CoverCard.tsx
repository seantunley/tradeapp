/** A cover on the owner's car (desktop #1a): dealer, tags, expiry, Call / WhatsApp, price, vs valuation, Sell to. */
import React from "react";
import { Linking, StyleSheet, Text, View } from "react-native";

import { ago, expiry, rand } from "../format";
import { body, heading } from "../fonts";
import { useTokens } from "../tokens";
import { Btn, Card, Tag } from "../ui";
import { coverPlace, TERMS_LABEL, versus, type Cover } from "./model";

const digits = (p: string) => p.replace(/[^\d+]/g, "");
/** South African numbers for WhatsApp: 082… → 2782…. */
const waNumber = (p: string) => { const d = digits(p).replace(/^\+/, ""); return d.startsWith("0") ? `27${d.slice(1)}` : d; };

export function CoverCard({ cover, best, valuation, selected, onPick, pickable, now }: {
  cover: Cover; best: boolean; valuation: number | null; selected: boolean; onPick: () => void; pickable: boolean; now: number;
}) {
  const t = useTokens();
  const exp = expiry(cover.expires_at, now);
  return (
    <Card selected={selected} style={s.card}>
      <View style={s.who}>
        <View style={s.nameRow}>
          <Text style={[heading(600), { fontSize: 18, color: t.text }]}>{cover.agent_name || "Dealer"}</Text>
          {best ? <Tag label="Highest" /> : null}
          <Tag label={TERMS_LABEL[cover.terms ?? "subject_to_view"]} tone="neutral" />
        </View>
        <Text style={[s.line13, { color: t.text65 }]}>{[coverPlace(cover), ago(cover.updated_at || cover.created_at, now)].filter(Boolean).join(" · ")}</Text>
        {exp.text ? (
          <Text style={[exp.warn ? body(700) : body(400), s.line12, { color: exp.warn ? t.warning : t.muted }]}>{exp.text}</Text>
        ) : null}
        {cover.agent_phone ? (
          <View style={s.contact}>
            {/* The prototype's button holds "Call" and the number as two pieces, 6px apart, each underlined. */}
            <Btn kind="ghost" onPress={() => Linking.openURL(`tel:${digits(cover.agent_phone!)}`)} accessibilityLabel={`Call ${cover.agent_phone}`}
              label={<>{["Call", cover.agent_phone].map((w) => <Text key={w} style={[heading(600), s.link, { color: t.text, textDecorationColor: t.accent }]}>{w}</Text>)}</>} />
            <Btn kind="ghost" size={13} label="WhatsApp" onPress={() => Linking.openURL(`https://wa.me/${waNumber(cover.agent_phone!)}`)} />
          </View>
        ) : null}
      </View>
      <View style={{ alignItems: "flex-end" }}>
        <Text style={[heading(600), s.price, { color: t.text }]}>{rand(cover.price_zar)}</Text>
        <Text style={[s.line12, { marginTop: 4, color: t.muted }]}>{versus(cover.price_zar, valuation)}</Text>
      </View>
      {pickable ? <Btn label={selected ? "Selected" : "Sell to"} on={selected} onPress={onPick} style={{ minWidth: 92 }} testID={`sell-to-${cover.id}`} /> : null}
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
  link: { fontSize: 13, lineHeight: 15.6, textDecorationLine: "underline" },
  price: { fontSize: 30, lineHeight: 30, fontVariant: ["tabular-nums"] },
});
