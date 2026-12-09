/**
 * My car, desktop (Car Feed #479, app.js carDesk, desktop.css `.mc`): the header with photo, timeline and the action
 * block (covers and range, Deal done / No deal, the buy-in); the spec bar with the TransUnion values and the Trust
 * Report PDF; then the covers table beside the gauge and the tabs. Fills the window; each block scrolls inside itself.
 */
import React, { useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";

import { extrasText, panelsText } from "@/src/features/submit/options";
import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { ESTIMATE_TAG, valueLabel } from "@/src/features/vehicle/tuAnswer";
import { EstimateTag } from "../InfoTip";
import { rand, signed } from "../format";
import { body, heading, TYPE } from "../fonts";
import { Page } from "../Page";
import { DTable, type Col } from "../Table";
import { TransUnionLogo } from "../TransUnionLogo";
import { C } from "../tokens";
import { useNow } from "../useNow";
import { Back, Btn, Panel, Plate, Tag, TabsBar } from "../ui";
import { bestCoverId, isOpen, stripItems, type Cover } from "./model";
import { Overlays } from "./Overlays";
import { BuyIn, Contact, CoverGauge, DealerCell, feedLine, OutcomeSheets, StateCallout, StatusCell, Timeline } from "./parts";
import { HistoryTab, MarketTab, ReconTab, ReportsTab, tabsFor } from "./Tabs";
import type { VehicleScreen } from "./useVehicleScreen";
import { coverRange } from "./view";

const sand = [TYPE.textSm, { color: C.sand }];
export const STAGE_TONE = { await: "dim", decide: "amber", done: "green", nodeal: "dim" } as const;

export const photoList = (sub: any) => PHOTO_ORDER.map((p) => resolvePhoto(sub?.photos, p.key, p.fallback)).filter(Boolean) as string[];

export function TabBody({ x }: { x: VehicleScreen }) {
  if (x.tab === "market") return <MarketTab trade={x.tu.trade} retail={x.tu.retail} note={x.tu.note} previous={x.tu.previous} estimate={x.tu.estimate} answered={x.tu.answered} sites={x.market} onOpen={(m) => x.openListings(m.site)} />;
  if (x.tab === "recon") return <ReconTab items={x.sub?.reconditioning_items || []} condition={x.condition} service={x.specs.find((sp) => sp.k === "Service history")?.v ?? null}
    extras={extrasText(x.sub)} panels={panelsText(x.sub)} />;
  if (x.tab === "reports") return <ReportsTab rows={x.reportRows} />;
  if (x.tab === "history") return <HistoryTab history={x.sub?.price_history || []} />;
  return null;
}

export function VehicleDesktop({ s: x }: { s: VehicleScreen }) {
  const now = useNow();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const o = x.outcome;
  const { record, noDeal } = x.sheet;
  const deal = x.sub?.deal;
  const best = bestCoverId(x.covers, deal);
  const photos = photoList(x.sub);
  const [photoIndex, setPhotoIndex] = useState(0);
  const current = Math.min(photoIndex, Math.max(0, photos.length - 1));
  const openN = x.covers.filter(isOpen).length;
  const range = coverRange(x.covers);
  const trade = x.tu.trade, retail = x.tu.retail;  // never an older price as current (#571)
  const plate = x.sub?.license_number;

  const columns: Col<Cover>[] = [
    { key: "rank", label: "#", width: 20, render: c => String(x.covers.indexOf(c) + 1) },
    { key: "dealer", label: "Dealer", flex: 1.6, render: (c) => <DealerCell c={c} best={c.id === best} deal={deal} now={now} /> },
    { key: "status", label: x.committed ? "Result" : "Status", flex: 0.8, align: "right", render: (c) => <StatusCell c={c} deal={deal} /> },
    { key: "vs", label: "Vs trade value", flex: 0.9, align: "right", render: (c) => (x.valuation != null ? (c.price_zar === x.valuation ? "at valuation" : signed(c.price_zar - x.valuation)) : "—") },
    { key: "cover", label: "Cover", flex: 1, align: "right", render: (c) => <Text style={s.fig}>{rand(c.price_zar)}</Text> },
    // Contact only (owner, 9 Dec 2026): no Sell to or Decline per cover; Deal done records who covered it.
    { key: "act", label: "", width: 92, align: "right", render: (c) => (
      <View style={s.act}><Contact name={c.agent_name || "the dealer"} phone={c.agent_phone} /></View>
    ) },
  ];

  const action = x.committed || x.stage === "await" ? <StateCallout x={x} /> : (
    <>
      <Text style={[heading(600), { fontSize: 24, lineHeight: 26, color: C.white, textAlign: "left" }]}>
        {openN ? `${openN} cover${openN > 1 ? "s" : ""} · ${range}` : "No open covers yet"}
      </Text>
      <Text style={[sand, { textAlign: "left" }]}>
        {[openN ? "When you sell, press Deal done and choose the dealer who covered it. Covers stay open until you record the outcome." : null, feedLine(x.sub)].filter(Boolean).join(" ")}
      </Text>
      {x.canEdit ? (
        <View style={s.btns}>
          <Btn small kind="primary" label="Deal done" onPress={record} style={s.btn} testID="record-sale" />
          <Btn small kind="primary" label="No deal" onPress={noDeal} style={s.btn} testID="no-deal" />
        </View>
      ) : <Text style={sand}>A manager at your dealership records the outcome.</Text>}
    </>
  );

  return (
    <Page style={{ paddingTop: 14, gap: 10 }}>
      <View style={{ flexDirection: width >= 1280 ? "row" : "column", alignItems: "flex-start", gap: 14 }}>
        <View style={s.detailColumn}>
          <Back label="Submissions" onPress={() => router.push("/(app)/submissions" as never)} testID="back" />
      <View style={{ minWidth: 0, gap: 8 }}>
          <Text accessibilityRole="header" numberOfLines={2} style={[body(700), { fontSize: 25, lineHeight: 30, color: C.white }]}>{x.title}</Text>
          <View style={s.line}>
            <Tag label={x.stageLabel} tone={STAGE_TONE[x.stage]} />
            {plate ? <Plate small text={plate} /> : null}
            <Text style={[TYPE.textMd, { color: C.sand }]}>{[x.condition, x.reference].filter(Boolean).join(" · ")}</Text>
          </View>
        </View>

        {photos.length ? <View style={{ minWidth: 0, gap: 8 }}>
          
          <View>
          <Pressable onPress={() => x.openPhoto(photos[current])} accessibilityRole="button" accessibilityLabel={`See ${photos.length} photo${photos.length === 1 ? "" : "s"}`}
            style={({ hovered }: any) => [s.thumb, hovered && { borderColor: C.sand }]}>
            <Image source={{ uri: photos[current] }} style={StyleSheet.absoluteFill} resizeMode="cover" />
            <Text style={s.count}>{`${current + 1} / ${photos.length} · ${photos.length} photo${photos.length === 1 ? "" : "s"}`}</Text>
          </Pressable>
          <View style={[s.galleryArrow, { left: 10 }]}><Btn small icon="back" label="" accessibilityLabel="Previous photo" disabled={current === 0} onPress={() => setPhotoIndex(current - 1)} style={{ backgroundColor: C.overPhoto }} /></View>
          <View style={[s.galleryArrow, { right: 10 }]}><Btn small icon="chevron" label="" accessibilityLabel="Next photo" disabled={current >= photos.length - 1} onPress={() => setPhotoIndex(current + 1)} style={{ backgroundColor: C.overPhoto }} /></View>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
            {photos.map((uri, index) => <Pressable key={index} accessibilityRole="button" accessibilityLabel={`Photo ${index + 1}`} accessibilityState={{ selected: index === current }} onPress={() => setPhotoIndex(index)} style={{ width: 64, height: 44, borderRadius: 8, overflow: "hidden", borderWidth: 2, borderColor: index === current ? C.white : C.mist }}><Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" /></Pressable>)}
          </ScrollView>
        </View> : null}

          <Panel title="Submission timeline" style={s.compactPanel}><Timeline track={x.track} /></Panel>
      <Panel style={[s.specs, { zIndex: 5 }]}>
        {x.tu.estimate ? (
          // No TransUnion trade and retail: the estimate by M&M code, year and model, never under TransUnion's name (#704)
          <View style={s.tu} testID="spec-estimate"
            accessibilityLabel={`${ESTIMATE_TAG}. Estimated trade ${rand(trade ?? null)}, estimated retail ${rand(retail ?? null)}`}>
            <EstimateTag answered={x.tu.answered} />
            <View><Text style={[TYPE.textXs, { color: C.sand, fontFamily: TYPE.textSm.fontFamily }]}>{valueLabel("trade", true)}</Text><Text style={s.fig}>{rand(trade ?? null)}</Text></View>
            <View><Text style={[TYPE.textXs, { color: C.sand, fontFamily: TYPE.textSm.fontFamily }]}>{valueLabel("retail", true)}</Text><Text style={s.fig}>{rand(retail ?? null)}</Text></View>
          </View>
        ) : typeof trade === "number" ? (
          <View style={s.tu} accessibilityLabel={`TransUnion trade value ${rand(trade)}, retail value ${rand(retail ?? null)}`}>
            <TransUnionLogo height={18} color={C.white} />
            <View><Text style={[TYPE.textXs, { color: C.sand, fontFamily: TYPE.textSm.fontFamily }]}>Trade value</Text><Text style={s.fig}>{rand(trade)}</Text></View>
            <View><Text style={[TYPE.textXs, { color: C.sand, fontFamily: TYPE.textSm.fontFamily }]}>Retail value</Text><Text style={s.fig}>{rand(retail ?? null)}</Text></View>
          </View>
        ) : x.tu.note ? (
          // TransUnion's latest answer had no price: said so, with the older price labelled as such (#571)
          <View style={s.tu} testID="spec-tu-latest">
            <TransUnionLogo height={18} color={C.white} />
            <View style={{ flexShrink: 1 }}>
              <Text style={[TYPE.textSm, { color: C.white, fontFamily: TYPE.textXs.fontFamily }]}>{x.tu.note}</Text>
              {x.tu.previous ? <Text style={[TYPE.textXs, { color: C.sand, fontFamily: TYPE.textSm.fontFamily }]}>{x.tu.previous}</Text> : null}
            </View>
          </View>
        ) : null}
        <Btn small icon="download" label={x.v.downloadingPdf ? "Preparing…" : "Trust Report PDF"} onPress={x.v.handleDownloadPdf} disabled={!!x.v.downloadingPdf} testID="download-pdf" />
      </Panel>

          <Panel title="Vehicle details" style={s.compactPanel}>        <View style={s.dl}>
          {stripItems(x.specs, x.sub).map((sp) => (
            <View key={sp.k}>
              <Text style={[TYPE.textXs, { color: C.sand, fontFamily: TYPE.textSm.fontFamily }]}>{sp.k}</Text>
              <Text style={sp.mono ? [heading(600), { fontSize: 16, lineHeight: 21, letterSpacing: 1, color: C.white }] : [TYPE.textSm, { fontFamily: TYPE.textXs.fontFamily, color: C.white }]}>{sp.v}</Text>
            </View>
          ))}
        </View>
</Panel>
        </View>
        <View style={s.detailColumn}>
          <Panel style={s.compactPanel}>        <View style={s.actBlock}>
          {action}
          {x.committed && x.canEdit ? <Btn kind="link" label="Change outcome" onPress={o.reopen} disabled={o.saving} testID="change-outcome" /> : null}
          <BuyIn x={x} inline />
        </View>
</Panel>
          <Panel title="Cover comparison (highest first)" style={s.compactPanel}>          {x.covers.length ? (
            <DTable compact style={{ flex: 0, height: Math.min(320, 37 + x.covers.length * 52) }} label="Covers on this car, highest first" columns={columns} rows={x.covers} rowKey={(c) => c.id} testID="covers" />
          ) : (
            <Panel title="Covers"><Text style={sand}>{"No covers yet. Dealers in the network will see this vehicle and place covers without seeing each other's."}</Text></Panel>
          )}
</Panel>
          <Panel title="Where the covers sit"><CoverGauge x={x} compact /></Panel>
          <Panel style={s.compactPanel}>
            {/* `.mc-tabs .tabsbar`: one line that scrolls sideways when the rail is narrow. */}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, marginHorizontal: -12 }} contentContainerStyle={{ flexGrow: 1 }}>
              <View style={{ flexGrow: 1 }}><TabsBar label="Car details" tabs={tabsFor(true)} value={x.tab === "photos" ? "market" : x.tab} onChange={(k) => x.setTab(k as never)} testID="tab" /></View>
            </ScrollView>
            <View role="tabpanel"><TabBody x={x} /></View>
          </Panel>

        </View>
      </View>
      <OutcomeSheets x={x} which={x.sheet.which} onClose={x.sheet.close} />
      <Overlays v={x.v} />
    </Page>
  );
}

const s = StyleSheet.create({
  detailColumn: { flex: 1, minWidth: 0, alignSelf: "stretch", gap: 8 },
  compactPanel: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 8, gap: 8, borderRadius: 8 },
  galleryArrow: { position: "absolute", top: "42%" },
  head: { flexDirection: "row", alignItems: "center", gap: 24, paddingTop: 14, paddingBottom: 14, paddingHorizontal: 20, zIndex: 2 },
  thumb: { width: "100%", aspectRatio: 2.7, borderRadius: 10, overflow: "hidden", backgroundColor: C.slate, borderWidth: 2, borderColor: "transparent", justifyContent: "flex-end", padding: 6 },
  count: { ...TYPE.textXs, alignSelf: "flex-end", color: C.white, backgroundColor: "rgba(10,10,10,0.7)", paddingVertical: 3, paddingHorizontal: 8, borderRadius: 999, overflow: "hidden" },
  line: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  actBlock: { alignItems: "stretch", gap: 10 },
  btns: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  btn: { flex: 1, minWidth: 100 },
  specs: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 20, paddingTop: 12, paddingBottom: 12, paddingHorizontal: 20 },
  dl: { flex: 1, flexDirection: "row", flexWrap: "wrap", rowGap: 6, columnGap: 22 },
  tu: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12, flex: 1 },
  fig: { ...heading(600), fontSize: 18, lineHeight: 24, color: C.white },
  tag: { marginTop: 4 },
  act: { flexDirection: "row", alignItems: "center", gap: 6 },
});
