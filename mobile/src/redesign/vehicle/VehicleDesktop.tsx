/** Desktop submission detail: compact two-column trading workspace, matched to the approved vehicle-detail reference. */
import React, { useEffect, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";
import Svg, { Circle, Path } from "react-native-svg";

import { extrasText, panelsText } from "@/src/features/submit/options";
import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { ESTIMATE_TAG, valueLabel } from "@/src/features/vehicle/tuAnswer";
import { EstimateTag } from "../InfoTip";
import { dayMonthTime, km, rand, signed } from "../format";
import { body, TYPE } from "../fonts";
import { Page } from "../Page";
import { DTable, type Col } from "../Table";
import { TransUnionLogo } from "../TransUnionLogo";
import { C } from "../tokens";
import { useNow } from "../useNow";
import { Back, Btn, Plate, Tag, TabsBar } from "../ui";
import { bestCoverId, isOpen, stripItems, type Cover } from "./model";
import { Overlays } from "./Overlays";
import { BuyIn, Contact, DealerCell, feedLine, OutcomeSheets, StateCallout, StatusCell } from "./parts";
import { HistoryTab, MarketTab, ReconTab, ReportsTab, tabsFor } from "./Tabs";
import type { VehicleScreen } from "./useVehicleScreen";
import { coverRange, gaugeFigures } from "./view";
import { feedUntil } from "../carStatus";
import { NavIcon, type IconName } from "../NavIcon";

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

/** A photo that failed to load is never presented as a valid empty grey image. */
function GalleryPhoto({ uri, name }: { uri: string; name: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [uri]);
  return failed ? <View style={s.photoError}><NavIcon name="gallery" color={C.sand} size={22} /><Text style={s.meta}>Photo unavailable</Text></View>
    : <Image source={{ uri }} accessibilityLabel={name} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setFailed(true)} />;
}
function Section({ title, children, style }: { title?: string; children: React.ReactNode; style?: import("react-native").StyleProp<import("react-native").ViewStyle> }) {
  return <View style={[s.panel, style]}>{title ? <Text style={s.sectionTitle}>{title}</Text> : null}{children}</View>;
}

function VerticalTimeline({ x }: { x: VehicleScreen }) {
  return <Section title="Submission timeline" style={{ flex: 1, minWidth: 0, alignSelf: "stretch" }}>
    <View accessibilityRole="list" style={{ flex: 1, justifyContent: "space-between", gap: 5 }}>
      {x.track.map((step, index) => {
        const date = index === 0 ? x.sub?.created_at : index === 1 && x.sub?.status === "priced" ? x.sub?.priced_at : index === 3 && x.committed ? x.sub?.deal?.sold_at || x.sub?.deal?.updated_at : null;
        const current = !step.on && x.track.slice(0, index).every(st => st.on);
        return <View key={step.label} accessibilityLabel={`${step.label}: ${step.sub}`} style={s.timelineRow}>
          <View style={s.timelineRail}>
            {index < x.track.length - 1 ? <View style={[s.timelineLine, { backgroundColor: step.on ? C.green : C.mist }]} /> : null}
            <View style={[s.timelineDot, { backgroundColor: step.on ? C.green : C.slate, borderColor: step.on ? C.green : current ? C.amber : C.fog }]}>
              {step.on ? <NavIcon name="check" size={12} color={C.void} /> : <Text style={[s.small, { color: current ? C.amber : C.sand }]}>{index + 1}</Text>}
            </View>
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Text style={[s.label, { color: step.on || current ? C.white : C.sand }]}>{step.label}</Text>
            <Text style={s.meta}>{date ? dayMonthTime(date) : step.sub}</Text>
            {date && index === 3 ? <Text style={s.meta}>{step.sub}</Text> : null}
          </View>
        </View>;
      })}
    </View>
  </Section>;
}

/** The mockup's small dial is integrated into the action card. Use only real
 * open covers and the current trade value; no fabricated percentage or price. */
function CoverDial({ x }: { x: VehicleScreen }) {
  const trade = x.tu.trade, amounts = x.covers.map(c => c.price_zar);
  const open = x.covers.filter(isOpen).map(c => c.price_zar);
  const g = amounts.length ? gaugeFigures(trade, x.tu.retail, amounts) : null;
  if (!g || trade == null) return <View style={s.dial}><Text style={s.label}>Where the covers sit</Text><Text style={s.meta}>Covers show here against the trade value as they land.</Text></View>;
  const highest = open.length ? Math.max(...open) : null;
  const fraction = (amount: number) => Math.max(0, Math.min(1, (amount - g.min) / (g.max - g.min || 1)));
  const point = (f: number, radius = 43) => [54 - radius * Math.cos(Math.PI * f), 49 - radius * Math.sin(Math.PI * f)] as const;
  const arc = (a: number, b: number) => { const p = point(a), q = point(b); return `M${p[0]} ${p[1]} A43 43 0 0 1 ${q[0]} ${q[1]}`; };
  const tip = point(fraction(highest ?? trade), 38);
  const pct = highest == null ? null : (highest - trade) / trade * 100;
  return <View style={s.dial} accessibilityLabel={`Where the covers sit. ${x.tu.estimate ? "Estimated" : "TransUnion"} trade value ${rand(trade)}. ${highest == null ? "No open covers" : `Highest open cover ${rand(highest)}, ${pct!.toFixed(1)} percent relative to trade`}`}>
    <Text style={s.label}>Where the covers sit</Text>
    <Svg viewBox="0 0 108 55" width="100%" style={{ maxWidth: 132, aspectRatio: 108 / 55 }}>
      <Path d={arc(0, 1)} stroke={C.fog} strokeWidth={9} fill="none" />
      <Path d={arc(fraction(g.lo), fraction(g.hi))} stroke={C.green} strokeWidth={9} fill="none" />
      {amounts.map((a, i) => { const p = point(fraction(a), 36); return <Circle key={i} cx={p[0]} cy={p[1]} r={1.8} fill={C.sand} />; })}
      <Path d={`M54 49 L${tip[0]} ${tip[1]}`} stroke={C.white} strokeWidth={2} strokeLinecap="round" />
      <Circle cx={54} cy={49} r={2.5} fill={C.white} />
    </Svg>
    {pct == null ? <Text style={s.meta}>No open covers</Text> : <Text style={[s.amount, { color: pct >= 0 ? C.green : C.amber }]}>{`${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`}</Text>}
    <Text style={[s.meta, { textAlign: "center" }]}>{x.tu.estimate ? "vs estimated trade value" : "vs trade value"}{pct == null ? "" : " · highest open cover"}</Text>
    <Text style={[s.meta, { textAlign: "center" }]}>{`Close to trade: ${rand(g.lo)}–${rand(g.hi)}`}</Text>
    <Text style={s.meta}>{`Retail: ${rand(x.tu.retail)}`}</Text>
  </View>;
}

function ContactAction({ c }: { c: Cover }) {
  const [open, setOpen] = useState(false);
  if (!c.agent_phone) return <Text style={s.meta}>—</Text>;
  return <View style={{ alignItems: "flex-end", gap: 3 }}>
    <Btn small icon="phone" label="Contact" onPress={() => setOpen(v => !v)} on={open} accessibilityLabel={`Contact ${c.agent_name || "the dealer"}`} testID={`contact-${c.id}`} />
    {open ? <View style={{ flexDirection: "row", gap: 4 }}><Contact name={c.agent_name || "the dealer"} phone={c.agent_phone} /></View> : null}
  </View>;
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
  const trade = x.tu.trade, retail = x.tu.retail;
  const plate = x.sub?.license_number;
  const expires = feedUntil(x.sub);
  const mins = expires == null ? 0 : Math.max(0, Math.floor((expires - now) / 60000));
  const inFeed = expires != null && expires > now && x.sub?.can_place_cover !== false && !x.committed;
  const timeLeft = `${Math.floor(mins / 60)}h ${mins % 60}m left in feed`;
  const wide = width >= 1280;

  const columns: Col<Cover>[] = [
    { key: "dealer", label: "Dealer", flex: 2, render: c => <View style={{ gap: 1 }}>
      <DealerCell compact c={c} best={c.id === best} deal={deal} now={now} />
      <StatusCell c={c} deal={deal} />
    </View> },
    { key: "cover", label: "Cover amount", flex: 1.15, align: "right", render: c => <Text style={s.label}>{rand(c.price_zar)}</Text> },
    { key: "vs", label: "Vs trade value", flex: 1.1, align: "right", render: c => <Text style={[s.label, { color: x.valuation == null ? C.sand : c.price_zar >= x.valuation ? C.green : C.amber }]}>{x.valuation == null ? "—" : c.price_zar === x.valuation ? "at valuation" : signed(c.price_zar - x.valuation)}</Text> },
    { key: "updated", label: "Updated", flex: 0.9, render: c => <Text style={s.meta}>{dayMonthTime(c.updated_at || c.created_at)}</Text> },
    { key: "act", label: "Action", width: 100, align: "right", render: c => <ContactAction c={c} /> },
  ];
  const selectedTab = x.tab === "photos" ? "market" : x.tab;
  const icons: Record<string, IconName> = { Transmission: "type", Fuel: "getCover", Colour: "gallery", "Service history": "check" };
  return <Page style={{ paddingTop: 10, gap: 8 }} testID="vehicle-detail-mockup">
    <Back label="Submissions" onPress={() => router.push("/(app)/submissions" as never)} testID="back" />
    <View style={[s.header, !wide && { flexDirection: "column", alignItems: "stretch" }]}>
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <Text accessibilityRole="header" style={s.title}>{x.title}</Text>
        <View style={s.line}>
          <Text style={s.meta}>{[x.reference, x.sub?.mileage != null ? km(x.sub.mileage) : null, x.condition].filter(Boolean).join(" · ")}</Text>
          {plate ? <Plate small text={plate} /> : null}
          <Tag label={x.stage === "decide" && openN ? "Ready to sell" : x.stageLabel} tone={x.stage === "decide" && openN ? "green" : STAGE_TONE[x.stage]} />
          {inFeed ? <View style={s.feedBadge}><NavIcon name="clock" color={C.amber} size={12} /><Text style={[s.small, { color: C.amber }]}>{timeLeft}</Text></View> : feedLine(x.sub) ? <Text style={s.meta}>{feedLine(x.sub)}</Text> : null}
        </View>
      </View>
      <View style={{ flexShrink: 0, maxWidth: wide ? "48%" : "100%" }}>
        <TabsBar compact label="Car details" tabs={tabsFor(true)} value={selectedTab} onChange={k => x.setTab(k as never)} testID="tab" />
      </View>
    </View>
    <View style={[s.workspace, !wide && { flexDirection: "column" }]}>
      <View style={[s.column, { flex: wide ? 1.28 : undefined }]}>
        <View style={[s.galleryRow, !wide && { flexWrap: "wrap" }]}>
          <View style={[s.gallery, { flex: wide ? 2.05 : 1 }]}>
            <View style={s.photoFrame}>
              {photos.length ? <>
                <Pressable onPress={() => x.openPhoto(photos[current])} accessibilityRole="button" accessibilityLabel={`See ${photos.length} photos`} style={StyleSheet.absoluteFill}>
                  <GalleryPhoto key={photos[current]} uri={photos[current]} name={x.title} />
                </Pressable>
                <View style={s.expandPhoto}><Btn small icon="gallery" label="" accessibilityLabel="Expand photo" onPress={() => x.openPhoto(photos[current])} style={s.photoButton} /></View>
                <Text style={s.count}>{`${current + 1} / ${photos.length} · ${photos.length} photos`}</Text>
              </> : <View style={s.photoError}><NavIcon name="gallery" color={C.sand} size={22} /><Text style={s.meta}>No photos yet</Text></View>}
            </View>
            {photos.length ? <View style={s.thumbRow}>
              <Btn small icon="back" label="" accessibilityLabel="Previous photo" disabled={current === 0} onPress={() => setPhotoIndex(current - 1)} style={s.thumbButton} />
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1, minWidth: 0 }} contentContainerStyle={{ gap: 5 }}>
                {photos.map((uri, i) => <Pressable key={i} onPress={() => setPhotoIndex(i)} accessibilityRole="button" accessibilityLabel={`Photo ${i + 1}`} accessibilityState={{ selected: i === current }} style={[s.thumbnail, { borderColor: i === current ? C.white : C.mist }]}><GalleryPhoto uri={uri} name={`Photo ${i + 1}`} /></Pressable>)}
              </ScrollView>
              <Btn small icon="chevron" label="" accessibilityLabel="Next photo" disabled={current >= photos.length - 1} onPress={() => setPhotoIndex(current + 1)} style={s.thumbButton} />
            </View> : null}
          </View>
          <VerticalTimeline x={x} />
        </View>
        <Section title="Vehicle details">
          <View style={s.specStrip}>
            {stripItems(x.specs, x.sub).map(sp => <View key={sp.k} style={s.specItem}>
              {icons[sp.k] ? <NavIcon name={icons[sp.k]} size={16} color={C.sand} /> : null}
              <View style={{ flexShrink: 1 }}><Text style={s.meta}>{sp.k}</Text><Text selectable={sp.mono} style={s.label}>{sp.v}</Text></View>
            </View>)}
          </View>
          <View style={s.valueStrip}>
            {x.tu.estimate ? <View style={s.tu} testID="spec-estimate" accessibilityLabel={`${ESTIMATE_TAG}. Estimated trade ${rand(trade)}, estimated retail ${rand(retail)}`}>
              <EstimateTag answered={x.tu.answered} /><View><Text style={s.meta}>{valueLabel("trade", true)}</Text><Text style={s.amount}>{rand(trade)}</Text></View><View><Text style={s.meta}>{valueLabel("retail", true)}</Text><Text style={s.amount}>{rand(retail)}</Text></View>
            </View> : <View style={s.tu} testID={x.tu.note ? "spec-tu-latest" : undefined}>
              <TransUnionLogo height={18} color={C.white} />
              {x.tu.note ? <View style={{ flexShrink: 1 }}><Text style={s.meta}>{x.tu.note}</Text>{x.tu.previous ? <Text style={s.meta}>{x.tu.previous}</Text> : null}</View> : null}
              <View><Text style={s.meta}>Trade value</Text><Text style={s.amount}>{rand(trade)}</Text></View><View><Text style={s.meta}>Retail value</Text><Text style={s.amount}>{rand(retail)}</Text></View>
            </View>}
            <Btn small kind="primary" icon="download" label={x.v.downloadingPdf ? "Preparing…" : "Trust Report PDF"} onPress={x.v.handleDownloadPdf} disabled={!!x.v.downloadingPdf} testID="download-pdf" />
          </View>
        </Section>
      </View>
      <View style={[s.column, { flex: wide ? 1 : undefined }]}>
        <Section>
          <View style={s.summary}>
            <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
              {x.committed || x.stage === "await" ? <StateCallout x={x} /> : <>
                <Text style={s.sectionTitle}>{openN ? `${openN} open cover${openN === 1 ? "" : "s"}` : "No open covers yet"}</Text>
                {range ? <Text style={s.range}>{range}</Text> : null}
                {x.canEdit ? <View style={s.btns}><Btn small kind="primary" label="Deal done" onPress={record} style={s.btn} testID="record-sale" /><Btn small label="No deal" onPress={noDeal} style={s.btn} testID="no-deal" /></View> : <Text style={s.meta}>A manager at your dealership records the outcome.</Text>}
                <Text style={s.meta}>{[openN ? "Covers stay open until you record the outcome. When you sell, press Deal done and choose the dealer who covered it." : null, feedLine(x.sub)].filter(Boolean).join(" ")}</Text>
              </>}
              {x.committed && x.canEdit ? <Btn kind="link" label="Change outcome" onPress={o.reopen} disabled={o.saving} testID="change-outcome" /> : null}
            </View>
            <CoverDial x={x} />
          </View>
          <View style={s.offer}><BuyIn x={x} inline /></View>
        </Section>
        <Section title="Cover comparison (highest first)">
          {x.covers.length ? <DTable compact label="Covers on this car, highest first" columns={columns} rows={x.covers} rowKey={c => c.id} testID="covers" style={{ flex: 0, height: Math.min(420, 44 + x.covers.length * 106) }} /> :
            <Text style={s.meta}>No covers yet. Dealers in the network will see this vehicle and place covers without seeing each other's.</Text>}
        </Section>
      </View>
    </View>
    <Section style={{ marginTop: 2 }}><View role="tabpanel"><TabBody x={x} /></View></Section>
    <OutcomeSheets x={x} which={x.sheet.which} onClose={x.sheet.close} />
    <Overlays v={x.v} />
  </Page>;
}

const s = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 10 },
  title: { ...body(700), color: C.white, fontSize: 25, lineHeight: 30 },
  line: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 7 },
  feedBadge: { borderWidth: 1, borderColor: C.amber, borderRadius: 6, paddingHorizontal: 5, paddingVertical: 2, flexDirection: "row", alignItems: "center", gap: 4 },
  workspace: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  column: { minWidth: 0, alignSelf: "stretch", gap: 8 },
  galleryRow: { flexDirection: "row", alignItems: "stretch", gap: 8 },
  gallery: { minWidth: 0, backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: 8, overflow: "hidden" },
  photoFrame: { aspectRatio: 2.7, backgroundColor: C.slate, overflow: "hidden" },
  photoError: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center", gap: 4 },
  expandPhoto: { position: "absolute", right: 5, top: 5 },
  photoButton: { backgroundColor: C.overPhoto, minHeight: 25, paddingHorizontal: 5, borderRadius: 4 },
  count: { ...TYPE.textXs, color: C.white, position: "absolute", bottom: 4, right: 4, backgroundColor: C.overPhoto, paddingHorizontal: 5, borderRadius: 4 },
  thumbRow: { flexDirection: "row", alignItems: "center", gap: 3, padding: 4 },
  thumbnail: { width: 65, height: 37, borderWidth: 1.5, borderRadius: 5, overflow: "hidden", backgroundColor: C.slate },
  thumbButton: { minHeight: 28, paddingHorizontal: 4, borderWidth: 0 },
  panel: { backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: 7, padding: 10, gap: 7 },
  sectionTitle: { ...body(700), fontSize: 14, lineHeight: 19, color: C.white },
  label: { ...body(600), fontSize: 13, lineHeight: 17, color: C.white },
  meta: { ...body(400), color: C.sand, fontSize: 12, lineHeight: 16 },
  small: { ...body(600), color: C.sand, fontSize: 11, lineHeight: 15 },
  timelineRow: { flexDirection: "row", gap: 7, minHeight: 33 },
  timelineRail: { width: 17, alignItems: "center" },
  timelineLine: { width: 1, position: "absolute", top: 16, bottom: -7 },
  timelineDot: { width: 17, height: 17, borderRadius: 9, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  specStrip: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 12 },
  specItem: { flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 1 },
  valueStrip: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 9, borderTopWidth: 1, borderTopColor: C.mist, paddingTop: 7 },
  tu: { flexGrow: 1, flexShrink: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 13 },
  amount: { ...body(700), fontSize: 16, lineHeight: 20, color: C.white },
  range: { ...body(700), fontSize: 23, lineHeight: 28, color: C.white },
  summary: { flexDirection: "row", alignItems: "stretch", gap: 10 },
  dial: { width: 142, paddingLeft: 9, borderLeftWidth: 1, borderLeftColor: C.mist, alignItems: "center", justifyContent: "center", gap: 2 },
  offer: { borderTopWidth: 1, borderTopColor: C.mist, paddingTop: 6 },
  btns: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  btn: { flex: 1, minWidth: 80 },
});
