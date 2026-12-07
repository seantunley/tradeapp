/**
 * My car, phone (Car Feed #479, app.js vCar): the photo hero with the title, the timeline and state, the covers
 * highest first (no rank numbers; Sell to and Decline on each open cover), the buy-in, the tabs, Close the trade, the
 * specs and the Trust Report PDF. A Deal done / No deal bar sticks to the foot once the page is scrolled.
 */
import React, { useState } from "react";
import { Image, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import { SafeAreaView } from "react-native-safe-area-context";

import { ago, rand, signed } from "../format";
import { body, heading, TYPE } from "../fonts";
import { NavIcon } from "../NavIcon";
import { PhoneHead } from "../Page";
import { C, LAYOUT } from "../tokens";
import { useNow } from "../useNow";
import { Btn, KV, Panel, Plate, Sec, Tag, TabsBar } from "../ui";
import { bestCoverId, coverPlace, isOpen, type Cover } from "./model";
import { Overlays } from "./Overlays";
import { BuyIn, OutcomeSheets, StateCallout, Timeline } from "./parts";
import { PhotosTab, tabsFor } from "./Tabs";
import type { VehicleScreen } from "./useVehicleScreen";
import { photoList, STAGE_TONE, TabBody } from "./VehicleDesktop";
import { coverRange, coverStatus, showBar, telHref, waHref } from "./view";

const sand = [TYPE.textSm, { color: C.sand }];


export function VehicleMobile({ s: x }: { s: VehicleScreen }) {
  const now = useNow();
  const router = useRouter();
  const [sheet, setSheet] = useState<"sale" | "nodeal" | null>(null);
  const [bar, setBar] = useState(false);
  const o = x.outcome;
  const open = !x.committed && x.canEdit;
  const best = bestCoverId(x.covers, now);
  const photos = photoList(x.sub);
  const trade = x.sub?.tu_values_trade, retail = x.sub?.tu_values_retail;
  const plate = x.sub?.license_number;
  const n = x.covers.length;
  const sell = (c: Cover) => { o.setDraft({ outcome: "done", buyer: c.id, final: null }); setSheet("sale"); };
  const record = () => { o.setDraft({ outcome: "done", buyer: null, final: null, reason: null }); setSheet("sale"); };
  const noDeal = () => { o.setDraft({ outcome: "nodeal", buyer: null, final: null, reason: null }); setSheet("nodeal"); };
  const canClose = open && x.stage !== "await";

  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: C.void }}>
      <ScrollView onScroll={(e) => setBar(showBar(e.nativeEvent.contentOffset.y))} scrollEventThrottle={64} contentContainerStyle={{ paddingBottom: canClose ? 96 : 28 }}>
        <PhoneHead />
        <View style={s.hero}>
          {photos[0] ? <Image source={{ uri: photos[0] }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : null}
          <LinearGradient colors={["rgba(10,10,10,0.05)", "rgba(10,10,10,0.55)", C.void]} locations={[0.3, 0.7, 1]} style={StyleSheet.absoluteFill} />
          <Pressable onPress={() => (router.canGoBack() ? router.back() : router.push("/(app)/submissions" as never))} accessibilityRole="button"
            accessibilityLabel="Back" style={s.back}>
            <NavIcon name="back" size={22} color={C.white} />
          </Pressable>
          {photos.length ? (
            <Pressable onPress={() => x.openPhoto(photos[0])} accessibilityRole="button" accessibilityLabel={`See ${photos.length} photo${photos.length === 1 ? "" : "s"}`} style={s.cnt}>
              <Text style={[TYPE.textXs, { color: C.white }]}>{`${photos.length} photo${photos.length === 1 ? "" : "s"}`}</Text>
            </Pressable>
          ) : null}
          <View style={s.heroIn}>
            <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>{x.title}</Text>
            <View style={s.line}>
              <Tag label={x.stageLabel} tone={STAGE_TONE[x.stage]} />
              {plate ? <Plate small text={plate} /> : null}
              <Text style={[TYPE.textMd, { color: C.sand, flexShrink: 1 }]}>{[x.meta, x.reference].filter(Boolean).join(" · ")}</Text>
            </View>
          </View>
        </View>
        <View style={s.body}>
          <Timeline track={x.track} />
          <StateCallout x={x} />
          {x.committed && x.canEdit ? <Btn kind="link" label="Change outcome" onPress={o.reopen} disabled={o.saving} testID="change-outcome" /> : null}
          {n ? (
            <View>
              <Sec title={`${n} cover${n > 1 ? "s" : ""}, highest first`} style={{ marginTop: 8, marginBottom: 6 }} />
              {typeof trade === "number" ? <Text style={sand}>{`TransUnion trade ${rand(trade)} · retail ${rand(retail ?? null)}`}</Text> : null}
              {x.covers.map((c, i) => {
                const declined = c.status === "declined";
                const st = coverStatus(c, now);
                const can = open && isOpen(c, now);
                return (
                  <View key={c.id} style={[s.cover, i < n - 1 && s.rule]} testID={`cover-${c.id}`}>
                    <View style={s.coverTop}>
                      <View style={{ flex: 1, minWidth: 0, opacity: declined ? 0.6 : 1 }}>
                        <View style={s.line}>
                          <Text style={[body(700), { fontSize: 16, lineHeight: 24, color: C.white }]}>{c.agent_name || "Dealer"}</Text>
                          {declined ? <Tag label="Declined" tone="dim" /> : c.id === best ? <Tag label="Highest" /> : null}
                        </View>
                        <Text style={sand}>{declined ? "You declined this cover. The dealer can give you another price."
                          : [coverPlace(c), ago(c.updated_at || c.created_at, now)].filter(Boolean).join(" · ")}</Text>
                        <Text style={sand}>
                          <Text style={{ color: st.warn ? C.amber : C.sand }}>{st.text}</Text>
                          {x.valuation != null ? ` · ${c.price_zar === x.valuation ? "at the trade value" : `${signed(c.price_zar - x.valuation)} vs the trade value`}` : ""}
                        </Text>
                      </View>
                      <Text style={[heading(600), c.id === best ? s.top : s.amt]}>{rand(c.price_zar)}</Text>
                    </View>
                    <View style={s.act}>
                      {c.agent_phone ? (
                        <>
                          <Btn small icon="phone" label={`Call ${c.agent_phone}`} onPress={() => void Linking.openURL(telHref(c.agent_phone!))} accessibilityLabel={`Call ${c.agent_name || "the dealer"} on ${c.agent_phone}`} />
                          <Btn small icon="chat" label="WhatsApp" onPress={() => void Linking.openURL(waHref(c.agent_phone!))} accessibilityLabel={`WhatsApp ${c.agent_name || "the dealer"}`} />
                        </>
                      ) : null}
                      {can ? <Btn small label="Sell to" onPress={() => sell(c)} testID={`sell-to-${c.id}`} accessibilityLabel={`Sell to ${c.agent_name || "this dealer"}`} /> : null}
                      {can ? <Btn small label="Decline" onPress={() => void o.decline(c)} disabled={o.saving} testID={`decline-cover-${c.id}`} accessibilityLabel={`Decline ${c.agent_name || "this dealer"}'s cover`} /> : null}
                    </View>
                  </View>
                );
              })}
            </View>
          ) : null}
          <Panel title="My buy-in price"><BuyIn x={x} /></Panel>
          <View>
            <TabsBar label="Car details" tabs={tabsFor(false)} value={x.tab} onChange={(k) => x.setTab(k as never)} testID="tab" />
            <View role="tabpanel" style={{ paddingTop: 8 }}>
              {x.tab === "photos" ? <PhotosTab photos={x.sub?.photos} onOpen={x.openPhoto} /> : <TabBody x={x} />}
            </View>
          </View>
          {canClose ? (
            <Panel title="Close the trade">
              {x.validLine ? <Text style={sand}>{`${x.validLine}.`}</Text> : null}
              <Btn kind="primary" block label="Deal done" onPress={record} testID="record-sale" />
              <Btn block label="No deal" onPress={noDeal} testID="no-deal" />
            </Panel>
          ) : null}
          <Panel>
            <KV items={[...x.specs.map((sp) => [sp.k, sp.v] as [string, string]), ...(x.sub?.vin ? [["VIN", x.sub.vin, "mono"] as [string, string, "mono"]] : [])]} />
          </Panel>
          <Btn block icon="download" label={x.v.downloadingPdf ? "Preparing…" : "Download Trust Report PDF"} onPress={x.v.handleDownloadPdf} disabled={!!x.v.downloadingPdf} testID="download-pdf" />
        </View>
      </ScrollView>
      {canClose && bar ? (
        <View style={s.cbar} testID="close-bar">
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={[heading(600), { fontSize: 16, lineHeight: 20, color: C.white }]}>{x.title}</Text>
            <Text numberOfLines={1} style={[TYPE.textXs, body(400), { color: C.sand }]}>{`Covers ${coverRange(x.covers, now) ?? "none open"}`}</Text>
          </View>
          <Btn small label="No deal" onPress={noDeal} />
          <Btn small kind="primary" label="Deal done" onPress={record} />
        </View>
      ) : null}
      <OutcomeSheets x={x} which={sheet} onClose={() => setSheet(null)} />
      <Overlays v={x.v} />
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  hero: { height: 380, backgroundColor: C.slate, justifyContent: "flex-end" },
  back: { position: "absolute", top: 14, left: 14, width: 44, height: 44, borderRadius: 22, backgroundColor: C.veil, borderWidth: 1.5, borderColor: C.mist, alignItems: "center", justifyContent: "center" },
  cnt: { position: "absolute", top: 22, right: LAYOUT.gutter, backgroundColor: C.overPhoto, paddingVertical: 4, paddingHorizontal: 10, borderRadius: 999 },
  heroIn: { paddingHorizontal: LAYOUT.gutter, paddingBottom: 16, gap: 8 },
  line: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  body: { paddingHorizontal: LAYOUT.gutter, paddingTop: 16, gap: 16 },
  cover: { paddingVertical: 16, gap: 8 },
  rule: { borderBottomWidth: 1, borderBottomColor: C.mist },
  coverTop: { flexDirection: "row", alignItems: "center", gap: 12 },
  amt: { fontSize: 24, lineHeight: 26, color: C.white },
  top: { fontSize: 40, lineHeight: 39, color: C.white },
  act: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  cbar: { position: "absolute", left: 0, right: 0, bottom: 0, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, paddingHorizontal: LAYOUT.gutter, backgroundColor: C.ink, borderTopWidth: 1, borderTopColor: C.mist },
});
