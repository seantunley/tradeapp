import React, { useState } from "react";
import { SUBMISSION_STATUS } from "../carStatus";
import { Linking, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Info from "lucide-react-native/icons/info";
import { Gauge } from "../Gauge";
import { coverGauge } from "../give/view";
import { Sheet } from "../Sheet";
import { C, radius } from "../tokens";
import { ScrollRegion } from "../ScrollRegion";
import { nextTableSort, sortDate, sortTableRows, TableHeading, type TableSort } from "../Table";
import { Btn } from "../ui";
import { useNow } from "../useNow";
import { rand, signed } from "../format";
import { isOpen, type Cover } from "./model";
import { StateCallout } from "./parts";
import { telHref, waHref, coverAgentName, coverDealerName, coverStatus } from "./view";
import { CoverTradingDesk } from "./CoverTradingDesk";
import { coverPosition, coverTime, detailTime, feedCountdown } from "./desktopModel";
import { COVER_TABLE, D, ds } from "./desktopStyles";
import type { VehicleScreen } from "./useVehicleScreen";

const actionWidth = 156;

export function CompactCoverGauge({ x }: { x: VehicleScreen }) {
  const value = coverPosition(x.committed ? [] : x.covers, x.tu.trade);
  const scale = coverGauge(x.tu.trade, x.tu.retail, value?.mean) ?? { min: -10, max: 10, lo: -5, hi: 5 };
  const caption = value ? `${value.percent >= 0 ? "+" : ""}${value.percent.toFixed(1)}%` : "—";
  return <View style={ds.gauge} testID="cover-gauge" accessibilityLabel={value ? `Average open cover ${rand(value.mean)}, ${value.percent.toFixed(1)} percent versus ${x.tu.estimate ? "estimated " : ""}trade value` : "No open covers or current trade value"}>
    <Text style={ds.gaugeTitle}>Where covers sit</Text>
    <Gauge width={220} {...scale} val={x.tu.trade ?? undefined} retail={x.tu.retail ?? undefined}
      amount={value?.mean ?? x.tu.trade ?? 0} title="Where covers sit" caption={caption}
      coverComparison={{ estimated: x.tu.estimate, hasAmount: !!value, hasReference: x.tu.trade != null && x.tu.trade > 0 }} />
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
          <Btn small kind="primary" label={SUBMISSION_STATUS.done.label} onPress={x.sheet.record} disabled={x.outcome.saving} testID="record-sale" style={[ds.button, { flex: 1 }]} textStyle={ds.buttonText} />
          <Btn small kind="graphite" label={SUBMISSION_STATUS.nodeal.label} onPress={x.sheet.noDeal} disabled={x.outcome.saving} testID="no-deal" style={[ds.button, { flex: 1 }]} textStyle={ds.buttonText} />
        </View> : <Text style={ds.small}>A manager at your dealership records the outcome.</Text>}
        <View style={[ds.row, { gap: 7, marginTop: 3 }]}><Info size={15} color={D.muted} /><Text style={[ds.small, { flex: 1 }]}>{feedEnded ? "No longer in the live feed. Covers stay open until an outcome is recorded." : "Covers stay open until an outcome is recorded."}</Text></View>
      </>}
      {x.committed && x.canEdit ? <Btn small kind="link" label="Change outcome" onPress={x.outcome.reopen} disabled={x.outcome.saving} testID="change-outcome" /> : null}
    </View><CompactCoverGauge x={x} />
  </View>;
}
export function DesktopCoverTable({ x, fill, now }: { x: VehicleScreen; fill: boolean; now: number }) {
  const { height } = useWindowDimensions();
  const [deskOpen, setDeskOpen] = useState(false);
  const [contact, setContact] = useState<Cover | null>(null);
  const contactPhone = contact?.agent_phone?.trim();
  const [sort, setSort] = useState<TableSort>({ key: "amount", dir: -1 });
  const trade = x.tu.trade;
  const columns = [
    { key: "dealer", label: "Dealer", style: ds.dealer, value: coverDealerName },
    { key: "amount", label: "Cover amount", style: ds.amount, value: (c: Cover) => c.price_zar },
    { key: "versus", label: x.tu.estimate ? "vs Est. trade" : "vs Trade value", style: ds.versus, value: (c: Cover) => trade == null ? null : c.price_zar - trade },
    { key: "updated", label: "Updated", style: ds.updated, value: (c: Cover) => sortDate(c.updated_at || c.created_at) },
    { key: "action", label: "Action", style: s.actionColumn },
  ];
  const covers = sortTableRows(x.covers, columns.find(c => c.key === sort.key)?.value, sort.dir);
  const tableHeight = COVER_TABLE.headerGap + COVER_TABLE.header + Math.max(1, covers.length) * COVER_TABLE.row;
  const table = (
        <View role="table" accessibilityLabel="Covers on this car"
          style={fill ? ds.tableFill : { height: Math.min(tableHeight, height * 0.46) }}>
          <View role="row" style={ds.tableHead}>
            {columns.map(c => (
              <TableHeading key={c.key} label={c.label} style={[ds.cell, c.style]} textStyle={ds.th}
                dir={sort.key === c.key ? sort.dir : undefined}
                onSort={c.value ? () => setSort(previous => nextTableSort(previous, c.key)) : undefined}
                testID={`covers-head-${c.key}`} buttonID={`covers-sort-${c.key}`} />
            ))}
          </View>
          <ScrollRegion style={ds.tableFill} role="rowgroup" testID="cover-comparison-scroll">
            {covers.map(c => {
              const status = coverStatus(c, x.sub?.deal);
              const agent = coverAgentName(c);
              const delta = trade != null ? c.price_zar - trade : null;
              return <View key={c.id} role="row" style={ds.tableRow} testID={`covers-row-${c.id}`}>
                <View role="cell" style={[ds.cell, ds.dealer]}>
                  <Text style={ds.td}>{coverDealerName(c)}</Text>
                  {agent ? <Text style={ds.small} testID={`cover-agent-${c.id}`}>{agent}</Text> : null}
                  {status.result || c.status === "declined" || c.status === "expired" ? <Text testID={`cover-result-${c.id}`} style={[ds.small, { color: status.bought ? D.green : D.muted }]}>{c.status === "expired" && !status.result ? "Expired" : status.text}</Text> : null}
                </View>
                <View role="cell" style={[ds.cell, ds.amount]}><Text style={[ds.td, { fontWeight: "700" }]}>{rand(c.price_zar)}</Text></View>
                <View role="cell" style={[ds.cell, ds.versus]}><Text style={[ds.td, { fontWeight: "600", color: delta == null ? D.muted : delta >= 0 ? D.green : D.amber }]}>{delta == null ? "—" : signed(delta)}</Text></View>
                <View role="cell" style={[ds.cell, ds.updated]} accessibilityLabel={detailTime(c.updated_at || c.created_at)}><Text style={ds.td}>{coverTime(c)}</Text></View>
                <View role="cell" style={[ds.cell, s.actionColumn]}>
                  {c.agent_phone?.trim() ? (
                    <Btn small kind="graphite" icon="phone" label="Contact" onPress={() => setContact(c)}
                      testID={`contact-${c.id}`} accessibilityLabel={`Contact ${coverDealerName(c)}`} style={s.tableButton} textStyle={s.tableLabel} />
                  ) : <Text style={ds.small}>No phone on file</Text>}
                </View>
              </View>;
            })}
            {!covers.length ? <Text style={[ds.text, { paddingVertical: 20 }]}>No covers yet. Covers from the dealer network will appear here.</Text> : null}
          </ScrollRegion>
        </View>
  );
  return <>
    <View style={[ds.panel, ds.table, fill && ds.tableFill]} testID="covers">
      <View style={s.tableTitle}>
        <Text accessibilityRole="header" style={ds.heading}>Cover comparison</Text>
        <Btn small kind="graphite" icon="eye" label="Open trading desk" onPress={() => setDeskOpen(true)}
          testID="open-cover-trading-desk" style={s.tableButton} textStyle={s.tableLabel} />
      </View>
      {table}
    </View>
    <CoverTradingDesk key={x.sub?.id} x={x} open={deskOpen} now={now} onClose={() => setDeskOpen(false)} onContact={setContact} />
    <Sheet open={!!contact} onClose={() => setContact(null)} title={contact ? `Contact ${coverDealerName(contact)}` : "Contact dealer"}
      width={510} accent={C.whatsapp} icon="phone" testID="dealer-contact"
      actions={contactPhone ? <>
        <Btn kind="graphite" label="Call" icon="phone" iconColor={C.sky} onPress={() => void Linking.openURL(telHref(contactPhone))} style={s.contactAction} />
        <Btn kind="graphite" label="WhatsApp" icon="chat" iconColor={C.whatsapp} onPress={() => void Linking.openURL(waHref(contactPhone))} style={s.contactAction} />
      </> : undefined}>
      <View style={s.contact}>
        <Text style={ds.small}>{(contact && coverAgentName(contact)) || "Phone number"}</Text>
        <Text selectable style={s.number}>{contactPhone}</Text>
      </View>
    </Sheet>
  </>;
}

const s = StyleSheet.create({
  tableTitle: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center", justifyContent: "space-between", paddingRight: ds.cell.paddingHorizontal },
  actionColumn: { width: actionWidth + 2 * ds.cell.paddingHorizontal, alignItems: "center" },
  tableButton: { ...ds.button, width: actionWidth, gap: 7, paddingHorizontal: 8 },
  tableLabel: { ...ds.th, fontSize: 13 },
  contact: { gap: 4, padding: 14, borderWidth: 1, borderColor: C.mist, borderRadius: radius.nav, backgroundColor: C.slate },
  number: { ...ds.text, color: C.white, fontSize: 22, lineHeight: 28, fontWeight: "700", fontVariant: ["tabular-nums"] },
  contactAction: { borderRadius: radius.nav, minWidth: 104 },
});
