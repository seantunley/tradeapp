/** Covers received, beside the photos on the desktop Get cover page: every cover, its dealer's contact and history, and the outcome. */
import React, { useState } from "react";
import { BuyerStatus } from "../ExternalDealers";
import { SUBMISSION_STATUS } from "../carStatus";
import { Linking, Pressable, StyleSheet, Text, View, type TextStyle } from "react-native";
import Phone from "lucide-react-native/icons/phone";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import CircleCheck from "lucide-react-native/icons/circle-check";
import CircleX from "lucide-react-native/icons/circle-x";
import { body } from "../fonts";
import { InfoTip } from "../InfoTip";
import { COVERS_TIP } from "../keyTerms";
import { Sheet } from "../Sheet";
import { C, CONTROL, radius } from "../tokens";
import { ScrollRegion } from "../ScrollRegion";
import { nextTableSort, sortDate, sortTableRows, TableHeading, type TableSort } from "../Table";
import { RiseGlow, RollingRand, useArrivals } from "../Moving";
import { Btn, FOCUS_ROOM } from "../ui";
import { rand, signed } from "../format";
import { isOpen, type Cover } from "./model";
import { StateCallout } from "./parts";
import { telHref, waHref, coverAgentName, coverDealerName, coverStatus } from "./view";
import { CoverTradingDesk } from "./CoverTradingDesk";
import { useExternalCoverSheets } from "./ExternalCovers";
import { externalColor, externalStatus, externalTime, type ExternalCover } from "./useExternalCovers";
import { useCoverSignal } from "../useCoverSignal";
import { coverChange, coverTimeLines, detailTime, feedCountdown } from "./desktopModel";
import { Card } from "./detailDesktop";
import { D, ds } from "./desktopStyles";
import type { VehicleScreen } from "./useVehicleScreen";

function Outcome({ x, now, history }: { x: VehicleScreen; now: number; history: React.ReactNode }) {
  const [refreshing, setRefreshing] = useState(false);
  const offFeed = x.sub?.can_place_cover === false || feedCountdown(x.sub?.feed_until, now) === "Covers closed";
  const loaded = x.v.coversLoadedAt;
  const canRecord = x.canEdit && !x.committed && x.stage === "decide";
  const settled = x.committed || x.stage === "await";
  return <View style={s.footer} testID="vehicle-outcome">
    {settled ? <StateCallout x={x} /> : null}
    <View style={s.updated}>
      {settled ? x.committed && x.canEdit && !x.outcome.outsideSale ? <Btn small label="Change outcome" style={ds.button} textStyle={ds.buttonText}
        onPress={x.outcome.reopen} disabled={x.outcome.saving} testID="change-outcome" /> : <View /> : <Pressable accessibilityRole="button" accessibilityLabel="Refresh covers" disabled={refreshing || x.outcome.saving}
        testID="refresh-covers" {...FOCUS_ROOM} style={s.room} onPress={async () => {
          setRefreshing(true);
          try { await x.v.loadCoverOffers(true); } finally { setRefreshing(false); }
        }}>
        <Text style={ds.label}>{refreshing ? "Refreshing…" : loaded === null ? "Refresh failed · Retry" :
          loaded ? "Last updated " + detailTime(loaded).slice(-5) : "Refresh covers"}</Text>
      </Pressable>}
      {history}
    </View>
    {!settled && offFeed ? <Text style={ds.small}>No longer open for covers. The covers given stay open until an outcome is recorded.</Text> : null}
    {!settled && !x.canEdit ? <Text style={ds.small}>A manager at your dealership records the outcome.</Text> : null}
    {x.committed && x.canEdit && x.outcome.outsideSale ?
      <BuyerStatus id={x.sub.id} vehicleDealershipId={x.sub.dealership_id}
        key={x.sub.id + x.sub.deal.updated_at} reopen={x.outcome.reopenOutside}
        choose={(revision, reason) => x.sheet.reviewBuyer(x.sub.deal.sale_price_zar, revision, reason)} /> : null}
    {canRecord ? <View style={s.outcomes}>
      <Btn kind="success" onPress={x.sheet.record} disabled={x.outcome.saving}
        testID="record-sale" style={s.choice} accessibilityLabel={SUBMISSION_STATUS.done.label}
        label={<>
          <CircleCheck size={16} color={CONTROL.selectedText} aria-hidden />
          <Text style={[s.choiceLabel, { color: CONTROL.selectedText }]}>{SUBMISSION_STATUS.done.label}</Text>
        </>} />
      <Btn onPress={x.sheet.noDeal} disabled={x.outcome.saving}
        testID="no-deal" style={s.choice} accessibilityLabel={SUBMISSION_STATUS.nodeal.label}
        label={<>
          <CircleX size={16} color={C.amber} aria-hidden />
          <Text style={s.choiceLabel}>{SUBMISSION_STATUS.nodeal.label}</Text>
        </>} />
    </View> : null}
  </View>;
}

type Row = { c: Cover } | { ext: ExternalCover };
/** The card is as tall as the photo beside it and shows this many rows; more than that scroll inside it. */
const ROWS = 8;

/** The day over the time. */
function Updated({ at, now }: { at: Pick<Cover, "updated_at" | "created_at">; now: number }) {
  const [day, time] = coverTimeLines(at, now);
  return <View role="cell" style={[ds.cell, ds.updated]} accessibilityLabel={detailTime(at.updated_at || at.created_at)}>
    <Text style={s.day}>{day}</Text>
    {time ? <Text style={ds.small}>{time}</Text> : null}
  </View>;
}

function ExternalRow({ c, now, first, onContact, onOpen }: { c: ExternalCover; now: number; first: boolean; onContact: () => void; onOpen: () => void }) {
  return <View role="row" style={[s.row, !first && ds.rule]} testID={`external-row-${c.id}`}>
    <View role="cell" style={[ds.cell, ds.dealer]}>
      <Text style={ds.value}>{c.dealer}</Text>
      <Text style={[ds.small, { color: externalColor(c) }]}>External · {externalStatus(c)}</Text>
    </View>
    <View role="cell" style={[ds.cell, ds.amount]}><Text style={s.price}>{rand(c.amount)}</Text></View>
    <View role="cell" style={[ds.cell, ds.change]}><Text style={[s.change, { color: D.muted }]}>—</Text></View>
    <Updated at={{ created_at: externalTime(c) }} now={now} />
    <View role="cell" style={[ds.actions, s.actions]}>
      <Pressable accessibilityRole="button" onPress={onContact} testID={`contact-${c.id}`} accessibilityLabel={`Contact ${c.dealer}`} style={s.action}>
        <Phone size={16} color={D.green} />
      </Pressable>
      <Pressable accessibilityRole="button" onPress={onOpen} testID={`external-cover-${c.id}`} accessibilityLabel={`External cover from ${c.dealer}`} style={s.action}>
        <ChevronRight size={17} color={D.text} />
      </Pressable>
    </View>
  </View>;
}

export function DesktopCoverTable({ x, now }: { x: VehicleScreen; now: number }) {
  const [history, setHistory] = useState<{ id?: string } | null>(null);
  // Cover history owns its refresh while open. Never race a sale or its conflict reload.
  useCoverSignal(!history && !x.committed ? x.sub.id : null, "dealer_version",
    version => x.outcome.saving ? Promise.resolve("busy") : x.v.checkCovers(version));
  const [contactId, setContactId] = useState<string | null>(null);
  const external = useExternalCoverSheets(x, true);
  const cover = x.covers.find(c => c.id === contactId);
  const outside = x.external.items.find(c => c.id === contactId);
  const contact = cover ? { dealer: coverDealerName(cover), person: coverAgentName(cover), phone: cover.agent_phone?.trim() }
    : outside ? { dealer: outside.dealer, person: outside.person, phone: outside.mobile } : null;
  const contactPhone = contact?.phone;
  const [sort, setSort] = useState<TableSort>({ key: "amount", dir: -1 });
  const columns = [
    { key: "dealer", label: "Dealer", style: ds.dealer, value: (r: Row) => "ext" in r ? r.ext.dealer : coverDealerName(r.c) },
    { key: "amount", label: "Cover", style: ds.amount, value: (r: Row) => "ext" in r ? r.ext.amount : r.c.price_zar },
    { key: "change", label: "Change", style: ds.change, value: (r: Row) => {
      const change = "ext" in r ? null : coverChange(r.c, now);
      return typeof change === "number" ? change : null;
    } },
    { key: "updated", label: "Updated", style: ds.updated, value: (r: Row) => sortDate("ext" in r ? externalTime(r.ext) : r.c.updated_at || r.c.created_at) },
    { key: "action", label: "", style: ds.actions },
  ];
  const rows = sortTableRows<Row>([...x.covers.map(c => ({ c })), ...x.external.items.map(ext => ({ ext }))], columns.find(c => c.key === sort.key)?.value, sort.dir);
  const truncated = x.coverActivity?.truncated || x.v.totalCoverOffers > x.covers.length;
  const arrived = useArrivals(x.covers.map(c => c.id), !!x.v.coversLoadedAt);
  const list = rows.map((r, i) => {
    if ("ext" in r) return <ExternalRow key={r.ext.id} c={r.ext} now={now} first={!i} onContact={() => setContactId(r.ext.id)} onOpen={() => external.show(r.ext.id)} />;
    const c = r.c;
    const status = coverStatus(c, x.sub?.deal);
    const change = coverChange(c, now);
    const dealer = coverDealerName(c);
    const agent = coverAgentName(c);
    return <View key={c.id} role="row" style={[s.row, i > 0 && ds.rule]} testID={`covers-row-${c.id}`}>
      <View role="cell" style={[ds.cell, ds.dealer]}>
        <Text style={ds.value}>{dealer}</Text>
        {agent ? <Text style={ds.small} testID={`cover-agent-${c.id}`}>{agent}</Text> : null}
        {status.result || !isOpen(c) ? <Text testID={`cover-result-${c.id}`} style={[ds.small, s.result, { color: status.bought ? D.green : D.muted }]}>{status.text}</Text> : null}
      </View>
      <View role="cell" style={[ds.cell, ds.amount]}><RollingRand amount={c.price_zar} arrived={arrived.has(c.id)} style={s.price} /></View>
      <View role="cell" style={[ds.cell, ds.change]}>
        <Text style={[s.change, { color: change == null || change === "Unchanged" ? D.muted : change === "New" || change < 0 ? D.amber : D.green }]}>
          {typeof change === "number" ? signed(change) : change ?? "—"}
        </Text>
      </View>
      <Updated at={c} now={now} />
      <View role="cell" style={[ds.actions, s.actions]}>
        <Pressable accessibilityRole="button" disabled={!c.agent_phone?.trim()} onPress={() => setContactId(c.id)}
          testID={`contact-${c.id}`} accessibilityLabel={c.agent_phone?.trim() ? `Contact ${dealer}` : `No phone on file for ${dealer}`} style={s.action}>
          <Phone size={16} color={c.agent_phone?.trim() ? D.green : D.border} />
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => setHistory({ id: c.id })}
          testID={`history-${c.id}`} accessibilityLabel={`Cover history for ${dealer}`} style={s.action}>
          <ChevronRight size={17} color={D.text} />
        </Pressable>
      </View>
      <RiseGlow amount={c.price_zar} arrived={arrived.has(c.id)} />
    </View>;
  });
  return <>
    <Card title="Covers received" testID="covers" right={external.add} after={<>
        <Text style={s.count} testID="received-cover-count">{x.v.coversLoadedAt == null && !rows.length ? "—"
          : !x.committed && x.coverCount < rows.length ? `${x.coverCount} open` : x.coverCount}</Text>
        <InfoTip {...COVERS_TIP} below />
      </>}>
      {truncated ? <Text style={[ds.small, { paddingTop: 6 }]}>Showing {x.covers.length} covers, open covers first.</Text> : null}
      <View role="table" accessibilityLabel="Covers on this car" style={s.table}>
        <View role="row" style={s.head}>
          {columns.map(c => <TableHeading key={c.key} label={c.label} style={[ds.cell, c.style]} textStyle={ds.th}
            dir={sort.key === c.key ? sort.dir : undefined}
            onSort={c.value ? () => setSort(previous => nextTableSort(previous, c.key)) : undefined}
            testID={`covers-head-${c.key}`} buttonID={`covers-sort-${c.key}`} buttonStyle={s.sort} />)}
        </View>
        {rows.length > ROWS ? <ScrollRegion style={s.scroll} role="rowgroup" testID="cover-comparison-scroll">{list}</ScrollRegion>
          : <View style={[s.rows, rows.length > 3 && s.share]} role="rowgroup" testID="cover-comparison-scroll">
            {list}
            {!rows.length ? <View role="row"><View role="cell"><Text style={[ds.text, { paddingVertical: 24 }]}>{x.v.coversLoadedAt === null ? "Unable to load covers." :
            x.v.coversLoadedAt === undefined ? "Loading covers…" : x.committed ? "No covers received." : "No covers yet. Dealer covers will appear here."}</Text></View></View> : null}
          </View>}
      </View>
      {external.retry}
      <Outcome x={x} now={now} history={<Pressable accessibilityRole="button" style={s.history} testID="open-cover-trading-desk" {...FOCUS_ROOM} onPress={() => setHistory({})}>
        <Text style={[ds.buttonText, body(600)]}>Cover history</Text><ArrowUpRight size={14} color={D.text} />
      </Pressable>} />
    </Card>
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
  count: { ...body(700), fontSize: 12.5, lineHeight: 22, minWidth: 24, textAlign: "center", color: D.text, backgroundColor: CONTROL.surface, borderRadius: 11, paddingHorizontal: 8 },
  table: { flexGrow: 1 },
  head: { flexDirection: "row", alignItems: "center", minHeight: 28, borderBottomWidth: 1, borderColor: D.border },
  sort: { paddingVertical: 3, marginVertical: -3, paddingLeft: 6, marginLeft: -6, gap: 3 },
  rows: {},
  // Enough covers to fill the card share its height between them.
  share: { flexGrow: 1 },
  scroll: { maxHeight: ROWS * 45 },
  row: { flexDirection: "row", alignItems: "center", flexGrow: 1, minHeight: 45, paddingVertical: 4 },
  // Under the amount and the change too, so what became of a cover stays on one line.
  result: { marginRight: "-105%" },
  price: { ...body(700), fontSize: 14.5, lineHeight: 19, color: D.text, whiteSpace: "nowrap" } as TextStyle, // an amount never wraps
  change: { ...body(600), fontSize: 12.2, lineHeight: 16 },
  day: { ...ds.label, color: C.paper },
  actions: { flexDirection: "row", justifyContent: "flex-end" },
  action: { width: 27, height: 36, alignItems: "center", justifyContent: "center" },
  footer: { borderTopWidth: 1, borderColor: D.border, paddingTop: 7, gap: 8 },
  updated: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  room: { paddingVertical: 3, marginVertical: -3 }, // for the focus ring
  history: { flexDirection: "row", gap: 4, alignItems: "center", minHeight: 24 },
  outcomes: { flexDirection: "row", gap: 10 },
  choice: { flexGrow: 1, flexBasis: 0, minHeight: 42, paddingHorizontal: 12, gap: 7, borderRadius: 8 },
  choiceLabel: { ...body(600), fontSize: 13, lineHeight: 17, color: C.white },
  contact: { gap: 4, padding: 14, borderWidth: 1, borderColor: C.mist, borderRadius: radius.nav, backgroundColor: C.slate },
  number: { ...ds.text, color: C.white, fontSize: 22, lineHeight: 28, fontWeight: "700", fontVariant: ["tabular-nums"] },
  contactAction: { borderRadius: radius.nav, minWidth: 104 },
});
