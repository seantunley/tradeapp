import React, { useState } from "react";
import { Linking, ScrollView, Text, View } from "react-native";
import Svg, { Path, Circle } from "react-native-svg";
import Info from "lucide-react-native/icons/info";
import { Sheet } from "../Sheet";
import { Btn } from "../ui";
import { useNow } from "../useNow";
import { rand, signed } from "../format";
import { isOpen, type Cover } from "./model";
import { StateCallout } from "./parts";
import { telHref, waHref, coverStatus } from "./view";
import { coverPosition, coverTime, detailTime, feedCountdown } from "./desktopModel";
import { D, ds } from "./desktopStyles";
import type { VehicleScreen } from "./useVehicleScreen";
export function CompactCoverGauge({ x }: { x: VehicleScreen }) {
  const value = coverPosition(x.committed ? [] : x.covers, x.tu.trade);
  // -10% to +10%, clamping only the needle. The label always reports the actual percentage.
  const angle = Math.PI * (1 - Math.max(0, Math.min(1, ((value?.percent ?? 0) + 10) / 20)));
  const nx = 65 + 51 * Math.cos(angle), ny = 65 - 51 * Math.sin(angle);
  return <View style={ds.gauge} testID="cover-gauge" accessibilityLabel={value ? `Average open cover ${rand(value.mean)}, ${value.percent.toFixed(1)} percent versus ${x.tu.estimate ? "estimated " : ""}trade value` : "No open covers or current trade value"}>
    <Text style={[ds.text, { fontSize: 12, lineHeight: 18, fontWeight: "600" }]}>Where covers sit</Text>
    <Svg width={130} height={70} viewBox="0 0 130 70" aria-hidden>
      <Path d="M10 65 A55 55 0 0 1 120 65" stroke="#737674" strokeWidth={13} fill="none" />
      <Path d="M10 65 A55 55 0 0 1 65 10" stroke={value ? "#91D18E" : "#737674"} strokeWidth={13} fill="none" />
      <Path d="M65 10 A55 55 0 0 1 103.9 26.1" stroke={value ? "#E6C675" : "#737674"} strokeWidth={13} fill="none" />
      {value ? <><Path d={`M62 65 L${nx} ${ny} L68 65 Z`} fill={D.text} /><Circle cx={65} cy={65} r={3} fill={D.text} /></> : null}
    </Svg>
    <Text style={[ds.gaugePercent, value && value.percent < 0 && { color: D.amber }]}>{value ? `${value.percent >= 0 ? "+" : ""}${value.percent.toFixed(1)}%` : "—"}</Text>
    <Text style={[ds.small, { textAlign: "center" }]}>{x.tu.estimate ? "vs estimated trade" : "vs trade value"}</Text>
  </View>;
}
export function DesktopOutcome({ x }: { x: VehicleScreen }) {
  const now = useNow();
  const feedEnded = feedCountdown(x.sub?.feed_until, now) === "Feed ended";
  const open = x.covers.filter(isOpen);
  const amounts = open.map(c => c.price_zar);
  const low = amounts.length ? Math.min(...amounts) : null, high = amounts.length ? Math.max(...amounts) : null;
  return <View style={[ds.panel, ds.summary]} testID="vehicle-outcome">
    <View style={ds.summaryMain}>
      {x.committed || x.stage === "await" ? <StateCallout x={x} /> : <>
        <Text style={ds.heading}>{open.length ? `${open.length} open cover${open.length === 1 ? "" : "s"}` : "No open covers yet"}</Text>
        {open.length ? <Text style={ds.price} testID="open-cover-range">{low === high ? rand(low) : `${rand(low)} – ${rand(high)}`}</Text> : <Text style={ds.small}>Covers will appear as dealers respond.</Text>}
        {x.canEdit ? <View style={[ds.row, { marginTop: 4 }]}>
          <Btn small kind="primary" label="Deal done" onPress={x.sheet.record} disabled={x.outcome.saving} testID="record-sale" style={[ds.button, { flex: 1 }]} textStyle={ds.buttonText} />
          <Btn small label="No deal" onPress={x.sheet.noDeal} disabled={x.outcome.saving} testID="no-deal" style={[ds.button, { flex: 1 }]} textStyle={ds.buttonText} />
        </View> : <Text style={ds.small}>A manager at your dealership records the outcome.</Text>}
        <View style={[ds.row, { gap: 7, marginTop: 3 }]}><Info size={15} color={D.muted} /><Text style={[ds.small, { flex: 1 }]}>{feedEnded ? "No longer in the live feed. Covers stay open until an outcome is recorded." : "Covers stay open until an outcome is recorded."}</Text></View>
      </>}
      {x.committed && x.canEdit ? <Btn small kind="link" label="Change outcome" onPress={x.outcome.reopen} disabled={x.outcome.saving} testID="change-outcome" /> : null}
    </View><CompactCoverGauge x={x} />
  </View>;
}
export function DesktopCoverTable({ x, fill }: { x: VehicleScreen; fill: boolean }) {
  const [contact, setContact] = useState<Cover | null>(null);
  const covers = [...x.covers].sort((a, b) => b.price_zar - a.price_zar);
  const trade = x.tu.trade;
  const name = (c: Cover) => c.agent_dealership_name || c.agent_name || "Dealer";
  const table = (
      <ScrollView horizontal contentContainerStyle={{ flexGrow: 1 }}>
        <View role="table" accessibilityLabel="Covers on this car, highest first" style={{ flex: 1, minWidth: 510 }}>
          <View role="row" style={ds.tableHead}>
            {[["Dealer", ds.dealer], ["Cover amount", ds.amount], [x.tu.estimate ? "vs Est. trade" : "vs Trade value", ds.versus], ["Updated", ds.updated], ["Action", ds.action]].map(([label, style]) => <View key={label as string} role="columnheader" style={[ds.cell, style as any]}><Text style={ds.th}>{label as string}</Text></View>)}
          </View>
          {covers.map(c => {
            const status = coverStatus(c, x.sub?.deal);
            const delta = trade != null ? c.price_zar - trade : null;
            return <View key={c.id} role="row" style={ds.tableRow} testID={`covers-row-${c.id}`}>
              <View role="cell" style={[ds.cell, ds.dealer]}><Text style={ds.td}>{name(c)}</Text>{status.result || c.status === "declined" || c.status === "expired" ? <Text testID={`cover-result-${c.id}`} style={[ds.small, { color: status.bought ? D.green : D.muted }]}>{c.status === "expired" && !status.result ? "Expired" : status.text}</Text> : null}</View>
              <View role="cell" style={[ds.cell, ds.amount]}><Text style={[ds.td, { fontWeight: "700" }]}>{rand(c.price_zar)}</Text></View>
              <View role="cell" style={[ds.cell, ds.versus]}><Text style={[ds.td, { fontWeight: "600", color: delta == null ? D.muted : delta >= 0 ? D.green : D.amber }]}>{delta == null ? "—" : signed(delta)}</Text></View>
              <View role="cell" style={[ds.cell, ds.updated]} accessibilityLabel={detailTime(c.updated_at || c.created_at)}><Text style={ds.td}>{coverTime(c)}</Text></View>
              <View role="cell" style={[ds.cell, ds.action]}><Btn small icon="phone" label="Contact" disabled={!c.agent_phone} onPress={() => setContact(c)} testID={`contact-${c.id}`} accessibilityLabel={`Contact ${name(c)}`} style={[ds.button, { minHeight: 25, paddingHorizontal: 7, borderRadius: 6 }]} textStyle={{ fontFamily: "System", fontSize: 12 }} /></View>
            </View>;
          })}
          {!covers.length ? <Text style={[ds.text, { paddingVertical: 20 }]}>No covers yet. Covers from the dealer network will appear here.</Text> : null}
        </View>
      </ScrollView>
  );
  return <>
    <View style={[ds.panel, ds.table, fill && ds.tableFill]} testID="covers">
      <Text style={ds.text}><Text style={{ fontWeight: "700" }}>Cover comparison</Text> (highest first)</Text>
      {fill ? <ScrollView style={ds.tableFill} testID="cover-comparison-scroll">{table}</ScrollView> : table}
    </View>
    <Sheet open={!!contact} onClose={() => setContact(null)} title={contact ? `Contact ${name(contact)}` : "Contact dealer"}>
      <Text style={ds.text}>{contact?.agent_name}</Text><Text style={ds.text}>{contact?.agent_phone}</Text>
      <View style={ds.row}><Btn label="Call" icon="phone" onPress={() => contact?.agent_phone && void Linking.openURL(telHref(contact.agent_phone))} /><Btn label="WhatsApp" icon="chat" onPress={() => contact?.agent_phone && void Linking.openURL(waHref(contact.agent_phone))} /></View>
    </Sheet>
  </>;
}
