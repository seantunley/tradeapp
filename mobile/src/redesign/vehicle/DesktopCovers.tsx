import React, { useState } from "react";
import { BuyerStatus } from "../ExternalDealers";
import { SUBMISSION_STATUS } from "../carStatus";
import { Linking, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Phone from "lucide-react-native/icons/phone";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import CircleCheck from "lucide-react-native/icons/circle-check";
import CircleX from "lucide-react-native/icons/circle-x";
import { body } from "../fonts";
import { InfoTip } from "../InfoTip";
import { COVERS_TIP } from "../keyTerms";
import { Sheet } from "../Sheet";
import { C, radius } from "../tokens";
import { ScrollRegion } from "../ScrollRegion";
import { nextTableSort, sortDate, sortTableRows, TableHeading, type TableSort } from "../Table";
import { Btn, FOCUS_ROOM } from "../ui";
import { rand, signed } from "../format";
import { isOpen, type Cover } from "./model";
import { StateCallout } from "./parts";
import { telHref, waHref, coverAgentName, coverDealerName, coverStatus } from "./view";
import { CoverTradingDesk } from "./CoverTradingDesk";
import { useExternalCoverSheets } from "./ExternalCovers";
import { externalColor, externalStatus, externalTime, type ExternalCover } from "./useExternalCovers";
import { useCoverSignal } from "../useCoverSignal";
import { coverChange, pricePosition, coverTime, detailTime, feedCountdown } from "./desktopModel";
import { D, ds } from "./desktopStyles";
import { MileageForAge } from "./MileageForAge";
import type { VehicleScreen } from "./useVehicleScreen";

/** The percentage is red below trade, green inside the trade band and amber above it. */
const BAND_COLOR = { below: D.red, inside: D.green, above: D.amber };

function CoverSummary({ x, large }: { x: VehicleScreen; large: boolean }) {
  const value = pricePosition(x.highest, x.tu.trade);
  const high = x.highest;
  const comparison = !value ? "—" : value.percent === 0 ? "At trade" :
    `${Math.abs(value.percent).toFixed(1)}% ${value.percent > 0 ? "above" : "below"}`;
  const label = x.tu.estimate ? "vs estimated trade" : "vs trade value";
  // The trade needle gave way to the mileage chart above (owner, 15 Dec 2026, #1101); the two figures stay.
  return <View style={s.summary} testID="cover-summary">
    <View style={[s.metric, s.firstMetric]}>
      <Text style={ds.text}>Highest cover</Text>
      <Text style={[s.figure, large && s.big]} testID="highest-cover">{rand(high)}</Text>
    </View>
    <View style={s.metric}>
      <Text style={ds.text}>{label}</Text>
      <Text testID="cover-percent" style={[s.figure, large && s.big, { color: !value ? D.muted : BAND_COLOR[value.side] }]}>{comparison}</Text>
    </View>
  </View>;
}

function Outcome({ x, now, history }: { x: VehicleScreen; now: number; history: React.ReactNode }) {
  const [refreshing, setRefreshing] = useState(false);
  const offFeed = x.sub?.can_place_cover === false || feedCountdown(x.sub?.feed_until, now) === "Covers closed";
  const loaded = x.v.coversLoadedAt;
  const canRecord = x.canEdit && !x.committed && x.stage === "decide";
  return <View style={[s.footer, x.outcome.outsideSale && { flexWrap: "wrap" }]} testID="vehicle-outcome">
    <View style={{ flex: 1, minWidth: 0 }}>
      {x.committed || x.stage === "await" ? <StateCallout x={x} /> : <>
        <Pressable accessibilityRole="button" accessibilityLabel="Refresh covers" disabled={refreshing || x.outcome.saving}
          testID="refresh-covers" {...FOCUS_ROOM} style={s.room} onPress={async () => {
            setRefreshing(true);
            try { await x.v.loadCoverOffers(true); } finally { setRefreshing(false); }
          }}>
          <Text style={ds.text}>{refreshing ? "Refreshing…" : loaded === null ? "Refresh failed · Retry" :
            loaded ? "Last updated " + detailTime(loaded).slice(-5) : "Refresh covers"}</Text>
        </Pressable>
        {offFeed ? <Text style={ds.small}>No longer open for covers. The covers given stay open until an outcome is recorded.</Text> : null}
        {!x.canEdit ? <Text style={ds.small}>A manager at your dealership records the outcome.</Text> : null}
      </>}
      {history}
    </View>
    {x.committed && x.canEdit && x.outcome.outsideSale ?
      <BuyerStatus id={x.sub.id} vehicleDealershipId={x.sub.dealership_id}
        key={x.sub.id + x.sub.deal.updated_at} reopen={x.outcome.reopenOutside}
        choose={(revision, reason) => x.sheet.reviewBuyer(x.sub.deal.sale_price_zar, revision, reason)} /> : null}
    {x.committed && x.canEdit && !x.outcome.outsideSale ? <Btn small label="Change outcome" onPress={x.outcome.reopen} disabled={x.outcome.saving} testID="change-outcome" /> : null}
    {canRecord ? <View style={s.outcomes}>
      <Btn kind="success" onPress={x.sheet.record} disabled={x.outcome.saving}
        testID="record-sale" style={s.choice} accessibilityLabel={SUBMISSION_STATUS.done.label}
        label={<>
          <CircleCheck size={19} color={C.void} aria-hidden />
          <Text style={[s.choiceLabel, { color: C.void }]}>{SUBMISSION_STATUS.done.label}</Text>
        </>} />
      <Btn kind="graphite" onPress={x.sheet.noDeal} disabled={x.outcome.saving}
        testID="no-deal" style={s.choice} accessibilityLabel={SUBMISSION_STATUS.nodeal.label}
        label={<>
          <CircleX size={19} color={C.amber} aria-hidden />
          <Text style={s.choiceLabel}>{SUBMISSION_STATUS.nodeal.label}</Text>
        </>} />
    </View> : null}
  </View>;
}

type Row = { c: Cover } | { ext: ExternalCover };

function ExternalRow({ c, now, large, onContact, onOpen }: { c: ExternalCover; now: number; large: boolean; onContact: () => void; onOpen: () => void }) {
  const cell = [ds.td, large && s.largeCell];
  const time = externalTime(c);
  return <View role="row" style={[ds.tableRow, large && s.tallRow]} testID={`external-row-${c.id}`}>
    <View role="cell" style={[ds.cell, ds.dealer]}>
      <Text style={cell}>{c.dealer}</Text>
      <Text style={[ds.small, { color: externalColor(c) }]}>External · {externalStatus(c)}</Text>
    </View>
    <View role="cell" style={[ds.cell, ds.amount, s.amount]}><Text style={[cell, body(700)]}>{rand(c.amount)}</Text></View>
    <View role="cell" style={[ds.cell, ds.versus]}><Text style={[cell, { color: D.muted }]}>—</Text></View>
    <View role="cell" style={[ds.cell, ds.updated]} accessibilityLabel={detailTime(time)}><Text style={cell}>{coverTime({ created_at: time }, now)}</Text></View>
    <View role="cell" style={[ds.cell, s.actions]}>
      <Pressable accessibilityRole="button" onPress={onContact} testID={`contact-${c.id}`} accessibilityLabel={`Contact ${c.dealer}`} style={s.action}>
        <Phone size={19} color={D.text} />
      </Pressable>
      <Pressable accessibilityRole="button" onPress={onOpen} testID={`external-cover-${c.id}`} accessibilityLabel={`External cover from ${c.dealer}`} style={s.action}>
        <ChevronRight size={20} color={D.text} />
      </Pressable>
    </View>
  </View>;
}

export function DesktopCoverTable({ x, now }: { x: VehicleScreen; now: number }) {
  const { width } = useWindowDimensions();
  const large = width >= 1640;
  const [history, setHistory] = useState<{ id?: string } | null>(null);
  // Cover history owns its refresh while open. Never race a sale or its conflict reload.
  useCoverSignal(!history && !x.committed ? x.sub.id : null, "dealer_version",
    version => x.outcome.saving ? Promise.resolve("busy") : x.v.checkCovers(version));
  const [contactId, setContactId] = useState<string | null>(null);
  const external = useExternalCoverSheets(x);
  const cover = x.covers.find(c => c.id === contactId);
  const outside = x.external.items.find(c => c.id === contactId);
  const contact = cover ? { dealer: coverDealerName(cover), person: coverAgentName(cover), phone: cover.agent_phone?.trim() }
    : outside ? { dealer: outside.dealer, person: outside.person, phone: outside.mobile } : null;
  const contactPhone = contact?.phone;
  const [sort, setSort] = useState<TableSort>({ key: "amount", dir: -1 });
  const columns = [
    { key: "dealer", label: "Dealer", style: ds.dealer, value: (r: Row) => "ext" in r ? r.ext.dealer : coverDealerName(r.c) },
    { key: "amount", label: "Cover", style: [ds.amount, s.amount], value: (r: Row) => "ext" in r ? r.ext.amount : r.c.price_zar },
    { key: "change", label: "Change", style: ds.versus, value: (r: Row) => {
      const change = "ext" in r ? null : coverChange(r.c, now);
      return typeof change === "number" ? change : null;
    } },
    { key: "updated", label: "Updated", style: ds.updated, value: (r: Row) => sortDate("ext" in r ? externalTime(r.ext) : r.c.updated_at || r.c.created_at) },
    { key: "action", label: "", style: s.actions },
  ];
  const rows = sortTableRows<Row>([...x.covers.map(c => ({ c })), ...x.external.items.map(ext => ({ ext }))], columns.find(c => c.key === sort.key)?.value, sort.dir);
  const truncated = x.coverActivity?.truncated || x.v.totalCoverOffers > x.covers.length;
  const cell = [ds.td, large && s.largeCell];
  return <>
    <View style={[ds.panel, ds.table]} testID="covers">
      <View style={s.title}>
        <Text accessibilityRole="header" style={[ds.heading, large && s.big]}>Covers received</Text>
        <Text style={s.count} testID="received-cover-count">{x.v.coversLoadedAt == null && !rows.length ? "—"
          : !x.committed && x.coverCount < rows.length ? `${x.coverCount} open` : x.coverCount}</Text>
        <InfoTip {...COVERS_TIP} below />
        {external.add ? <View style={s.add}>{external.add}</View> : null}
      </View>
      <MileageForAge sub={x.sub} now={now} />
      {x.committed ? null : <CoverSummary x={x} large={large} />}
      {truncated ? <Text style={ds.small}>Showing {x.covers.length} covers, open covers first.</Text> : null}
      <View role="table" accessibilityLabel="Covers on this car">
        <View role="row" style={ds.tableHead}>
          {columns.map(c => <TableHeading key={c.key} label={c.label} style={[ds.cell, c.style]} textStyle={[ds.th, large && s.largeCell]}
            dir={sort.key === c.key ? sort.dir : undefined}
            onSort={c.value ? () => setSort(previous => nextTableSort(previous, c.key)) : undefined}
            testID={`covers-head-${c.key}`} buttonID={`covers-sort-${c.key}`} buttonStyle={s.sort} />)}
        </View>
        <ScrollRegion style={{ maxHeight: large ? 246 : 216 }} role="rowgroup" testID="cover-comparison-scroll">
          {rows.map(r => {
            if ("ext" in r) return <ExternalRow key={r.ext.id} c={r.ext} now={now} large={large} onContact={() => setContactId(r.ext.id)} onOpen={() => external.show(r.ext.id)} />;
            const c = r.c;
            const status = coverStatus(c, x.sub?.deal);
            const change = coverChange(c, now);
            const dealer = coverDealerName(c);
            const agent = coverAgentName(c);
            return <View key={c.id} role="row" style={[ds.tableRow, large && s.tallRow]} testID={`covers-row-${c.id}`}>
              <View role="cell" style={[ds.cell, ds.dealer]}>
                <Text style={cell}>{dealer}</Text>
                {agent ? <Text style={ds.small} testID={`cover-agent-${c.id}`}>{agent}</Text> : null}
                {status.result || !isOpen(c) ? <Text testID={`cover-result-${c.id}`} style={[ds.small, { color: status.bought ? D.green : D.muted }]}>{status.text}</Text> : null}
              </View>
              <View role="cell" style={[ds.cell, ds.amount, s.amount]}><Text style={[cell, body(700)]}>{rand(c.price_zar)}</Text></View>
              <View role="cell" style={[ds.cell, ds.versus]}>
                <Text style={[cell, body(600), { color: change == null || change === "Unchanged" ? D.muted : change === "New" || change < 0 ? D.amber : D.green }]}>
                  {typeof change === "number" ? signed(change) : change ?? "—"}
                </Text>
              </View>
              <View role="cell" style={[ds.cell, ds.updated]} accessibilityLabel={detailTime(c.updated_at || c.created_at)}><Text style={cell}>{coverTime(c, now)}</Text></View>
              <View role="cell" style={[ds.cell, s.actions]}>
                <Pressable accessibilityRole="button" disabled={!c.agent_phone?.trim()} onPress={() => setContactId(c.id)}
                  testID={`contact-${c.id}`} accessibilityLabel={c.agent_phone?.trim() ? `Contact ${dealer}` : `No phone on file for ${dealer}`} style={s.action}>
                  <Phone size={19} color={c.agent_phone?.trim() ? D.text : D.border} />
                </Pressable>
                <Pressable accessibilityRole="button" onPress={() => setHistory({ id: c.id })}
                  testID={`history-${c.id}`} accessibilityLabel={`Cover history for ${dealer}`} style={s.action}>
                  <ChevronRight size={20} color={D.text} />
                </Pressable>
              </View>
            </View>;
          })}
          {!rows.length ? <View role="row"><View role="cell"><Text style={[ds.text, { paddingVertical: 24 }]}>{x.v.coversLoadedAt === null ? "Unable to load covers." :
            x.v.coversLoadedAt === undefined ? "Loading covers…" : x.committed ? "No covers received." : "No covers yet. Dealer covers will appear here."}</Text></View></View> : null}
        </ScrollRegion>
      </View>
      {external.retry}
      {/* Add external cover took this link's place beside the heading (owner, 23 Dec 2026). */}
      <Outcome x={x} now={now} history={<Pressable accessibilityRole="button" style={s.history} testID="open-cover-trading-desk" {...FOCUS_ROOM} onPress={() => setHistory({})}>
        <Text style={ds.text}>Cover history</Text><ArrowUpRight size={16} color={D.text} />
      </Pressable>} />
    </View>
    {external.sheets}
    {history ? <CoverTradingDesk x={x} open initialCoverId={history.id} now={now} onClose={() => setHistory(null)} onContact={c => setContactId(c.id)} /> : null}
    <Sheet open={!!contact} onClose={() => setContactId(null)} title={contact ? `Contact ${contact.dealer}` : "Contact dealer"}
      width={510} accent={C.whatsapp} icon="phone" testID="dealer-contact"
      actions={contactPhone ? <>
        <Btn kind="graphite" label="Call" icon="phone" iconColor={C.sky} onPress={() => void Linking.openURL(telHref(contactPhone))} style={s.contactAction} />
        <Btn kind="graphite" label="WhatsApp" icon="chat" iconColor={C.whatsapp} onPress={() => void Linking.openURL(waHref(contactPhone))} style={s.contactAction} />
      </> : undefined}>
      <View style={s.contact}>
        <Text style={ds.small}>{contact?.person || "Phone number"}</Text>
        <Text selectable style={s.number}>{contactPhone}</Text>
      </View>
    </Sheet>
  </>;
}

const s = StyleSheet.create({
  // zIndex: the covers ⓘ opens below the title (the panel clips above it), over the rows that follow (#726).
  title: { flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center", paddingBottom: 8, borderBottomWidth: 1, borderColor: D.border, zIndex: 3 },
  count: { ...body(600), fontSize: 15, color: D.text, backgroundColor: C.slate, borderRadius: 14, paddingHorizontal: 11, paddingVertical: 3 },
  room: { paddingVertical: 3, marginVertical: -3 }, // for the focus ring
  sort: { paddingVertical: 3, marginVertical: -3, paddingLeft: 6, marginLeft: -6 },
  add: { marginLeft: "auto" },
  history: { alignSelf: "flex-start", flexDirection: "row", gap: 5, alignItems: "center", minHeight: 26 },
  summary: { flexDirection: "row", alignItems: "stretch", borderBottomWidth: 1, borderColor: D.border, paddingVertical: 10 },
  firstMetric: { borderLeftWidth: 0, paddingLeft: 0 },
  metric: { flex: 1, minWidth: 0, borderLeftWidth: 1, borderColor: D.border, paddingLeft: "4%", gap: 4 },
  figure: { ...body(700), fontSize: 22, lineHeight: 27, color: D.text },
  big: { fontSize: 29, lineHeight: 35 },
  largeCell: { fontSize: 18, lineHeight: 24 },
  tallRow: { minHeight: 45 },
  amount: { minWidth: 96 }, // an amount never wraps
  actions: { width: 84, flexDirection: "row", justifyContent: "space-between", paddingVertical: 0 },
  action: { width: 36, height: 38, alignItems: "center", justifyContent: "center" },
  footer: { flexDirection: "row", alignItems: "center", marginTop: "auto", gap: 12, paddingTop: 12 },
  outcomes: { flexDirection: "row", gap: 10 },
  choice: { minWidth: 152, minHeight: 44, paddingHorizontal: 12, gap: 8, borderRadius: radius.nav },
  choiceLabel: { ...body(700), fontSize: 14, lineHeight: 20, color: C.white },
  contact: { gap: 4, padding: 14, borderWidth: 1, borderColor: C.mist, borderRadius: radius.nav, backgroundColor: C.slate },
  number: { ...ds.text, color: C.white, fontSize: 22, lineHeight: 28, fontWeight: "700", fontVariant: ["tabular-nums"] },
  contactAction: { borderRadius: radius.nav, minWidth: 104 },
});
