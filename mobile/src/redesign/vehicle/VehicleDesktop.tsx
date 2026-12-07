/**
 * My car, desktop (Car Feed #479, app.js carDesk, desktop.css `.mc`): the header with photo, timeline and the action
 * block (covers and range, Record a sale / No deal, the buy-in); the spec bar with the TransUnion values and the Trust
 * Report PDF; then the covers table beside the gauge and the tabs. Fills the window; each block scrolls inside itself.
 */
import React, { useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";

import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { ago, rand, signed } from "../format";
import { heading, TYPE } from "../fonts";
import { Columns, Main, Page, Rail } from "../Page";
import { DTable, type Col } from "../Table";
import { TransUnionLogo } from "../TransUnionLogo";
import { C } from "../tokens";
import { useNow } from "../useNow";
import { Back, Btn, Panel, Plate, Tag, TabsBar } from "../ui";
import { bestCoverId, coverPlace, isOpen, type Cover } from "./model";
import { Overlays } from "./Overlays";
import { BuyIn, Contact, CoverGauge, OutcomeSheets, StateCallout, Timeline } from "./parts";
import { HistoryTab, MarketTab, ReconTab, ReportsTab, tabsFor } from "./Tabs";
import type { VehicleScreen } from "./useVehicleScreen";
import { coverRange, coverStatus } from "./view";

const sand = [TYPE.textSm, { color: C.sand }];
export const STAGE_TONE = { await: "dim", decide: "amber", done: "green", nodeal: "dim" } as const;

export const photoList = (sub: any) => PHOTO_ORDER.map((p) => resolvePhoto(sub?.photos, p.key, p.fallback)).filter(Boolean) as string[];

export function TabBody({ x }: { x: VehicleScreen }) {
  if (x.tab === "market") return <MarketTab trade={x.sub?.tu_values_trade ?? null} retail={x.sub?.tu_values_retail ?? null} sites={x.market} onOpen={(m) => x.openListings(m.site)} />;
  if (x.tab === "recon") return <ReconTab items={x.sub?.reconditioning_items || []} condition={x.condition} service={x.specs.find((sp) => sp.k === "Service history")?.v ?? null} />;
  if (x.tab === "reports") return <ReportsTab rows={x.reportRows} />;
  if (x.tab === "history") return <HistoryTab history={x.sub?.price_history || []} />;
  return null;
}

export function VehicleDesktop({ s: x }: { s: VehicleScreen }) {
  const now = useNow();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const [sheet, setSheet] = useState<"sale" | "nodeal" | null>(null);
  const o = x.outcome;
  const open = !x.committed && x.canEdit;
  const best = bestCoverId(x.covers, now);
  const photos = photoList(x.sub);
  const openN = x.covers.filter((c) => isOpen(c, now)).length;
  const range = coverRange(x.covers, now);
  const sell = (c: Cover) => { o.setDraft({ outcome: "done", buyer: c.id, final: null }); setSheet("sale"); };
  const record = () => { o.setDraft({ outcome: "done", buyer: null, final: null, reason: null }); setSheet("sale"); };
  const noDeal = () => { o.setDraft({ outcome: "nodeal", buyer: null, final: null, reason: null }); setSheet("nodeal"); };
  const trade = x.sub?.tu_values_trade, retail = x.sub?.tu_values_retail;
  const plate = x.sub?.license_number;

  const columns: Col<Cover>[] = [
    { key: "dealer", label: "Dealer", flex: 1.6, render: (c) => (
      <View style={{ minWidth: 0, opacity: c.status === "declined" ? 0.6 : 1 }}>
        <Text style={[heading(600), { fontSize: 16, lineHeight: 18, marginBottom: 2, color: C.white }]}>{c.agent_name || "Dealer"}</Text>
        <Text style={sand}>{c.status === "declined" ? "You declined this cover. The dealer can give you another price."
          : [coverPlace(c), `placed ${ago(c.updated_at || c.created_at, now).toLowerCase()}`].filter(Boolean).join(" · ")}</Text>
        {c.status === "declined" ? <Tag label="Declined" tone="dim" style={s.tag} /> : c.id === best ? <Tag label="Highest" style={s.tag} /> : null}
      </View>
    ) },
    { key: "status", label: "Status", width: 96, align: "right", render: (c) => {
      const st = coverStatus(c, now);
      return <Text style={[TYPE.textSm, { color: st.warn ? C.amber : C.sand, textAlign: "right" }]}>{st.text}</Text>;
    } },
    { key: "vs", label: "Vs trade value", width: 110, align: "right", render: (c) => (x.valuation != null ? (c.price_zar === x.valuation ? "at valuation" : signed(c.price_zar - x.valuation)) : "—") },
    { key: "cover", label: "Cover", width: 100, align: "right", render: (c) => <Text style={s.fig}>{rand(c.price_zar)}</Text> },
    { key: "act", label: "", width: 250, align: "right", render: (c) => (
      <View style={s.act}>
        <Contact name={c.agent_name || "the dealer"} phone={c.agent_phone} />
        {open && isOpen(c, now) ? <Btn kind="primary" small label="Sell to" onPress={() => sell(c)} testID={`sell-to-${c.id}`} accessibilityLabel={`Sell to ${c.agent_name || "this dealer"}`} /> : null}
        {open && isOpen(c, now) ? <Btn small label="Decline" onPress={() => void o.decline(c)} disabled={o.saving} testID={`decline-cover-${c.id}`} accessibilityLabel={`Decline ${c.agent_name || "this dealer"}'s cover`} /> : null}
      </View>
    ) },
  ];

  const action = x.committed || x.stage === "await" ? <StateCallout x={x} /> : (
    <>
      <Text style={[heading(600), { fontSize: 24, lineHeight: 26, color: C.white, textAlign: "right" }]}>
        {openN ? `${openN} cover${openN > 1 ? "s" : ""} · ${range}` : "No open covers yet"}
      </Text>
      <Text style={[sand, { textAlign: "right", maxWidth: 300 }]}>
        {`${openN ? "Choose any cover below and press Sell to, or record the outcome." : "Dealers in the network see this car and place blind covers."}${x.validLine ? ` ${x.validLine}.` : ""}`}
      </Text>
      {x.canEdit ? (
        <View style={s.btns}>
          <Btn small label="Record a sale" onPress={record} style={s.btn} testID="record-sale" />
          <Btn small label="No deal" onPress={noDeal} style={s.btn} testID="no-deal" />
        </View>
      ) : <Text style={sand}>A manager at your dealership records the outcome.</Text>}
    </>
  );

  return (
    <Page fit style={{ paddingTop: 16, gap: 12 }}>
      <Back label="Submissions" onPress={() => router.push("/(app)/submissions" as never)} testID="back" />
      <Panel style={s.head}>
        {photos.length ? (
          <Pressable onPress={() => x.openPhoto(photos[0])} accessibilityRole="button" accessibilityLabel={`See ${photos.length} photo${photos.length === 1 ? "" : "s"}`}
            style={({ hovered }: any) => [s.thumb, hovered && { borderColor: C.sand }]}>
            <Image source={{ uri: photos[0] }} style={StyleSheet.absoluteFill} resizeMode="cover" />
            <Text style={s.count}>{`${photos.length} photo${photos.length === 1 ? "" : "s"}`}</Text>
          </Pressable>
        ) : null}
        <View style={{ flex: 1, minWidth: 0, gap: 8 }}>
          <Text accessibilityRole="header" numberOfLines={2} style={[TYPE.displayMd, { color: C.white }]}>{x.title}</Text>
          <View style={s.line}>
            <Tag label={x.stageLabel} tone={STAGE_TONE[x.stage]} />
            {plate ? <Plate small text={plate} /> : null}
            <Text style={[TYPE.textMd, { color: C.sand }]}>{[x.condition, x.reference].filter(Boolean).join(" · ")}</Text>
          </View>
          <View style={{ marginTop: 6 }}><Timeline track={x.track} /></View>
        </View>
        <View style={s.actBlock}>
          {action}
          {x.committed && x.canEdit ? <Btn kind="link" label="Change outcome" onPress={o.reopen} disabled={o.saving} testID="change-outcome" /> : null}
          <BuyIn x={x} inline />
        </View>
      </Panel>
      <Panel style={s.specs}>
        <View style={s.dl}>
          {[...x.specs.filter((sp) => sp.k !== "Condition"), ...(x.sub?.vin ? [{ k: "VIN", v: x.sub.vin, mono: true }] : []),
            ...(x.sub?.body_type ? [{ k: "Body type", v: x.sub.body_type }] : [])].map((sp: { k: string; v: string; mono?: boolean }) => (
            <View key={sp.k}>
              <Text style={[TYPE.textXs, { color: C.sand, fontFamily: TYPE.textSm.fontFamily }]}>{sp.k}</Text>
              <Text style={sp.mono ? [heading(600), { fontSize: 16, lineHeight: 21, letterSpacing: 1, color: C.white }] : [TYPE.textSm, { fontFamily: TYPE.textXs.fontFamily, color: C.white }]}>{sp.v}</Text>
            </View>
          ))}
        </View>
        {typeof trade === "number" ? (
          <View style={s.tu} accessibilityLabel={`TransUnion trade value ${rand(trade)}, retail value ${rand(retail ?? null)}`}>
            <TransUnionLogo height={18} color={C.white} />
            <View><Text style={[TYPE.textXs, { color: C.sand, fontFamily: TYPE.textSm.fontFamily }]}>Trade value</Text><Text style={s.fig}>{rand(trade)}</Text></View>
            <View><Text style={[TYPE.textXs, { color: C.sand, fontFamily: TYPE.textSm.fontFamily }]}>Retail value</Text><Text style={s.fig}>{rand(retail ?? null)}</Text></View>
          </View>
        ) : null}
        <Btn small icon="download" label={x.v.downloadingPdf ? "Preparing…" : "Trust Report PDF"} onPress={x.v.handleDownloadPdf} disabled={!!x.v.downloadingPdf} testID="download-pdf" />
      </Panel>
      <Columns style={{ gap: 16 }}>
        <Main>
          {x.covers.length ? (
            <DTable label="Covers on this car, highest first" columns={columns} rows={x.covers} rowKey={(c) => c.id} testID="covers" />
          ) : (
            <Panel title="Covers"><Text style={sand}>No covers yet. Dealers in the network will see this vehicle and place blind covers.</Text></Panel>
          )}
        </Main>
        <Rail width={width >= 1280 ? 440 : 400}>
          <Panel title="Where the covers sit"><CoverGauge x={x} compact /></Panel>
          <Panel style={{ minHeight: 220 }}>
            {/* `.mc-tabs .tabsbar`: one line that scrolls sideways when the rail is narrow. */}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, marginHorizontal: -12 }} contentContainerStyle={{ flexGrow: 1 }}>
              <View style={{ flexGrow: 1 }}><TabsBar label="Car details" tabs={tabsFor(true)} value={x.tab === "photos" ? "market" : x.tab} onChange={(k) => x.setTab(k as never)} testID="tab" /></View>
            </ScrollView>
            <View role="tabpanel"><TabBody x={x} /></View>
          </Panel>
        </Rail>
      </Columns>
      <OutcomeSheets x={x} which={sheet} onClose={() => setSheet(null)} />
      <Overlays v={x.v} />
    </Page>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: 24, paddingTop: 14, paddingBottom: 14, paddingHorizontal: 20, zIndex: 2 },
  thumb: { width: 144, height: 96, borderRadius: 10, overflow: "hidden", backgroundColor: C.slate, borderWidth: 2, borderColor: "transparent", justifyContent: "flex-end", padding: 6 },
  count: { ...TYPE.textXs, alignSelf: "flex-start", color: C.white, backgroundColor: "rgba(10,10,10,0.7)", paddingVertical: 3, paddingHorizontal: 8, borderRadius: 999, overflow: "hidden" },
  line: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  actBlock: { alignItems: "flex-end", gap: 10, maxWidth: 340 },
  btns: { flexDirection: "row", gap: 10 },
  btn: { minWidth: 130 },
  specs: { flexDirection: "row", alignItems: "center", gap: 20, paddingTop: 12, paddingBottom: 12, paddingHorizontal: 20 },
  dl: { flex: 1, flexDirection: "row", flexWrap: "wrap", rowGap: 6, columnGap: 22 },
  tu: { flexDirection: "row", alignItems: "center", gap: 22, paddingHorizontal: 22, borderLeftWidth: 1, borderRightWidth: 1, borderColor: C.mist },
  fig: { ...heading(600), fontSize: 18, lineHeight: 24, color: C.white },
  tag: { marginTop: 4 },
  act: { flexDirection: "row", alignItems: "center", gap: 6 },
});
