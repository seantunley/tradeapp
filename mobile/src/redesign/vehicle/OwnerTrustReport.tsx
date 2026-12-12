import React, { useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { body, TYPE } from "../fonts";
import { parseRand, rand } from "../format";
import { NavIcon, type IconName } from "../NavIcon";
import { C, useDesk } from "../tokens";
import { TrustReportSheet } from "../TrustReportSheet";
import { Btn, Field } from "../ui";

const EDITIONS = [
  { key: "standard", label: "Trust Report", detail: "Full vehicle report", path: "valuation.pdf", suffix: "", icon: "vinReports" },
  { key: "offer", label: "Trust Report + Offer", detail: "Full report and your purchase offer", path: "valuation-with-offer.pdf", suffix: "_Customer_Offer", icon: "user" },
  { key: "dealer", label: "Dealer File", detail: "Full report, purchase offer and covers received", path: "valuation-dealer-file.pdf", suffix: "_Dealer_File", icon: "key" },
] as const satisfies readonly { key: string; label: string; detail: string; path: string; suffix: string; icon: IconName }[];

type EditionKey = typeof EDITIONS[number]["key"];

export function OwnerTrustReport({ id, reference, offer, canRecordOffer, savingOffer, onRecordOffer, onClose }: {
  id: string; reference?: string; offer: number | null; canRecordOffer: boolean; savingOffer: boolean;
  onRecordOffer: (offer: number) => Promise<boolean>; onClose: () => void;
}) {
  const desk = useDesk();
  const [selection, setSelection] = useState<{ key: EditionKey; omitOffer: boolean }>({ key: "standard", omitOffer: false });
  const [amountText, setAmountText] = useState("");
  const hasOffer = offer != null && Number.isInteger(offer) && offer > 0;
  const active = EDITIONS.find(edition => edition.key === selection.key) ?? EDITIONS[0];
  const { omitOffer } = selection;
  const needsOffer = active.key !== "standard" && !hasOffer && !omitOffer;
  const pdf = active.key === "offer" && omitOffer ? EDITIONS[0] : active;
  const query = active.key === "dealer" && omitOffer ? "?include_offer=false" : "";
  const filename = `TradeAPP_Trust_Report_${reference || id}${pdf.suffix}.pdf`.replace(/[^A-Za-z0-9._-]+/g, "_");
  const amount = parseRand(amountText);
  const validAmount = amount != null && amount > 0 && amount <= 1e12 && /^[\d ,]+$/.test(amountText);
  const controls = (
    <View style={s.controls}>
      <View style={[s.choices, desk && s.choicesWide]} role="group" accessibilityLabel="Report version">
        {EDITIONS.map(edition => {
          const selected = edition.key === active.key;
          const internal = edition.key === "dealer";
          const accent = internal ? C.reportGold : C.green;
          return (
            <Pressable key={edition.key} accessibilityRole="button" aria-pressed={selected} disabled={savingOffer}
              onPress={() => { setAmountText(""); setSelection({ key: edition.key, omitOffer: false }); }} testID={`trust-report-edition-${edition.key}`}
              style={({ hovered, focused, pressed }: any) => [s.choice, desk && s.choiceWide,
                { borderColor: selected || focused ? accent : C.fog, backgroundColor: selected || hovered ? C.wash : C.ink },
                Platform.OS === "web" && { backgroundImage: selected ? `linear-gradient(160deg, ${accent}20, transparent 70%)` : undefined,
                  boxShadow: pressed ? `inset 0 1px 3px ${C.void}` : `inset 0 1px 0 ${C.washGlyph}` },
                savingOffer && s.disabled]}>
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
      {active.key === "dealer" ? <Text style={s.internal}>Internal only. Contains other dealers’ names and cover prices.</Text> : null}
      {needsOffer ? (
        <View style={s.prompt} testID="trust-report-offer-prompt">
          <Text accessibilityRole="header" style={s.label}>No purchase offer recorded</Text>
          <Text style={s.detail}>{canRecordOffer ? "Enter My Offer to save it on this vehicle and include it in the report." : "A dealership manager can record My Offer. You can continue without an offer."}</Text>
          {canRecordOffer ? <View style={s.offerField}><Field testID="trust-report-offer-amount" accessibilityLabel="My Offer amount"
            prefix="R" keyboardType="number-pad" placeholder="Enter amount" value={amountText} onChangeText={setAmountText} editable={!savingOffer} /></View> : null}
          <View style={s.promptActions}>
            {canRecordOffer ? <Btn small kind="report" label={savingOffer ? "Saving offer…" : "Save and include offer"}
              testID="trust-report-save-offer" disabled={!validAmount || savingOffer}
              onPress={() => { if (validAmount) void onRecordOffer(amount); }} /> : null}
            <Btn small kind="graphite" label="Continue without offer" testID="trust-report-skip-offer" disabled={savingOffer}
              onPress={() => setSelection({ key: active.key, omitOffer: true })} />
          </View>
        </View>
      ) : omitOffer ? <Text style={s.detail}>{active.key === "dealer" ? "The cover schedule is included. Purchase offer omitted." : "Previewing the standard Trust Report. Purchase offer omitted."}</Text>
        : active.key === "offer" ? <Text style={s.detail}>Saved purchase offer · {rand(offer)}</Text> : null}
    </View>
  );
  return <TrustReportSheet path={needsOffer ? null : `/api/submissions/${encodeURIComponent(id)}/${pdf.path}${query}`} filename={filename}
    controls={controls} editionLabel={pdf.label} onClose={onClose} />;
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
  prompt: { gap: 8, padding: 12, borderWidth: 1, borderColor: C.fog, borderRadius: 9, backgroundColor: C.ink },
  offerField: { width: 220, maxWidth: "100%" },
  promptActions: { gap: 8, flexDirection: "row", flexWrap: "wrap" },
});
