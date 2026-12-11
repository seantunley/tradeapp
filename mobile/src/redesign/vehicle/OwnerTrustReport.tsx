import React, { useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { body, TYPE } from "../fonts";
import { rand } from "../format";
import { NavIcon, type IconName } from "../NavIcon";
import { C, useDesk } from "../tokens";
import { TrustReportSheet } from "../TrustReportSheet";

const EDITIONS = [
  { key: "standard", label: "Trust Report", detail: "Full vehicle report", path: "valuation.pdf", suffix: "", icon: "vinReports" },
  { key: "offer", label: "Trust Report + Offer", detail: "Full report and your purchase offer", path: "valuation-with-offer.pdf", suffix: "_Customer_Offer", icon: "user" },
  { key: "dealer", label: "Dealer File", detail: "Full report, purchase offer and covers received", path: "valuation-dealer-file.pdf", suffix: "_Dealer_File", icon: "key" },
] as const satisfies readonly { key: string; label: string; detail: string; path: string; suffix: string; icon: IconName }[];

export function OwnerTrustReport({ id, reference, offer, onClose }: {
  id: string; reference?: string; offer: number | null; onClose: () => void;
}) {
  const desk = useDesk();
  const [key, setKey] = useState<typeof EDITIONS[number]["key"]>("standard");
  const hasOffer = offer != null && Number.isInteger(offer) && offer > 0;
  const active = (hasOffer && EDITIONS.find(edition => edition.key === key)) || EDITIONS[0];
  const filename = `TradeAPP_Trust_Report_${reference || id}${active.suffix}.pdf`.replace(/[^A-Za-z0-9._-]+/g, "_");
  const controls = (
    <View style={s.controls}>
      <View style={[s.choices, desk && s.choicesWide]} role="group" accessibilityLabel="Report version">
        {EDITIONS.map(edition => {
          const selected = edition.key === active.key;
          const internal = edition.key === "dealer";
          const disabled = !hasOffer && edition.key !== "standard";
          const accent = internal ? C.reportGold : C.green;
          return (
            <Pressable key={edition.key} accessibilityRole="button" aria-pressed={selected} disabled={disabled}
              onPress={() => setKey(edition.key)} testID={`trust-report-edition-${edition.key}`}
              style={({ hovered, focused, pressed }: any) => [s.choice, desk && s.choiceWide,
                { borderColor: selected || focused ? accent : C.fog, backgroundColor: selected || hovered ? C.wash : C.ink },
                Platform.OS === "web" && { backgroundImage: selected ? `linear-gradient(160deg, ${accent}20, transparent 70%)` : undefined,
                  boxShadow: pressed ? `inset 0 1px 3px ${C.void}` : `inset 0 1px 0 ${C.washGlyph}` },
                disabled && s.disabled]}>
              <View style={[s.icon, { borderColor: accent + "60" }]}><NavIcon name={edition.icon} color={accent} size={17} /></View>
              <View style={s.copy}>
                <Text style={s.label}>{edition.label}</Text>
                <Text style={s.detail}>{edition.detail}</Text>
                <Text style={[s.audience, { color: accent }]}>{internal ? "Internal only" : "Customer copy"}</Text>
              </View>
              {selected ? <NavIcon name="check" color={accent} size={14} /> : null}
            </Pressable>
          );
        })}
      </View>
      {!hasOffer ? <Text style={s.detail}>Save My Offer on this vehicle to enable the offer and dealer-file copies.</Text>
        : active.key === "dealer" ? <Text style={s.internal}>Internal only. Contains other dealers’ names and cover prices.</Text>
        : active.key === "offer" ? <Text style={s.detail}>Saved purchase offer · {rand(offer)}</Text> : null}
    </View>
  );
  return <TrustReportSheet path={`/api/submissions/${encodeURIComponent(id)}/${active.path}`} filename={filename}
    controls={controls} editionLabel={active.label} onClose={onClose} />;
}

const s = StyleSheet.create({
  controls: { gap: 8, marginBottom: 10 },
  choices: { gap: 8 },
  choicesWide: { flexDirection: "row" },
  choice: { flexDirection: "row", alignItems: "flex-start", padding: 10, gap: 8, borderWidth: 1, borderRadius: 9 },
  choiceWide: { flex: 1, padding: 12, gap: 10 },
  disabled: { opacity: 0.48 },
  icon: { width: 30, height: 30, borderWidth: 1, borderRadius: 7, alignItems: "center", justifyContent: "center", backgroundColor: C.void },
  copy: { flex: 1, minWidth: 0, gap: 2 },
  label: { ...TYPE.textSm, ...body(700), color: C.white },
  detail: { ...TYPE.textXs, color: C.sand },
  audience: { ...TYPE.textXs, ...body(700) },
  internal: { ...TYPE.textXs, ...body(700), color: C.reportGold },
});
