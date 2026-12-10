/**
 * Give cover, phone (Car Feed #478, app.js vGive, styles.css `.feed` `.card` `.rail`): a full-screen feed, one car per
 * screen, with the title, count and Waiting · Given · Declined in the header over the photo, and the glyph rail: Place
 * cover (or Give another price), Details and Skip. Given and Declined are lists. Place cover opens the cover sheet.
 */
import React, { useRef, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { SafeAreaView } from "react-native-safe-area-context";

import { carValues, valueLabel } from "@/src/features/vehicle/tuAnswer";
import { km, rand } from "../format";
import { body, heading, TYPE } from "../fonts";
import { Hatch } from "../Hatch";
import { NavIcon, type IconName } from "../NavIcon";
import { C, LAYOUT } from "../tokens";
import { Btn, Chip, Chips, Empty, Tag } from "../ui";
import { REPORT_FILTERS, timeLeft, type GiveCar } from "./filters";
import { TrustReportBadge } from "./TrustReportBadge";
import { ListStatus } from "./ListStatus";
import { carTitle } from "./OpenCar";
import { TABS, type GiveScreenProps } from "./shared";
import { feedCount, rowTag, takesCovers } from "./view";

function Glyph({ icon, label, onPress, primary, testID }: { icon: IconName; label: string; onPress: () => void; primary?: boolean; testID?: string }) {
  const size = primary ? 64 : 52;
  return (
    <View style={s.cell}>
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} testID={testID}
        style={({ pressed }) => [s.glyph, { width: size, height: size }, primary ? { backgroundColor: C.white, borderColor: C.white } : null, pressed && { transform: [{ scale: 0.96 }] }]}>
        <NavIcon name={icon} size={primary ? 26 : 22} color={primary ? C.void : C.white} />
      </Pressable>
      <Text style={s.lb}>{label}</Text>
    </View>
  );
}

function List({ g, open }: { g: GiveScreenProps["g"]; open: GiveScreenProps["open"] }) {
  if (!g.res.length && !g.loading) {
    return <Empty text={g.tab === "given" ? "No covers standing. Covers you give show here until the dealer declines them or the deal closes."
      : "No declined cars. Cars you decline leave Waiting and show here."} />;
  }
  return (
    <View>
      {g.res.map((c, i) => {
        const tag = rowTag(c, g.tab);
        return (
          <Pressable key={c.id} onPress={() => open(c)} testID={`car-${c.id}`} accessibilityRole="button" accessibilityLabel={carTitle(c)}
            style={[s.li, i < g.res.length - 1 && s.rule]}>
            <View style={s.th}>{c.thumbnail ? <Image source={{ uri: c.thumbnail }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <Hatch />}</View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={[body(700), { fontSize: 16, lineHeight: 22, color: C.white }]}>{carTitle(c)}</Text>
              <Text style={[TYPE.textSm, { color: C.sand }]}>{[km(c.mileage), c.dealership_province].filter(Boolean).join(" · ")}</Text>
              {tag ? <Text style={[TYPE.textSm, { color: tag.tone === "green" ? C.green : C.sand }]}>{tag.label}{takesCovers(c) ? "" : " · no longer in the live feed"}</Text> : null}
              {c.has_trust_report === true ? <TrustReportBadge /> : null}
            </View>
            <NavIcon name="chevron" size={16} color={C.sand} />
          </Pressable>
        );
      })}
    </View>
  );
}

export function GiveMobile({ g, open, onPlace }: GiveScreenProps & { onPlace?: (c: GiveCar) => void }) {
  const [h, setH] = useState(0);
  const [cur, setCur] = useState(0);
  const feed = useRef<ScrollView>(null);
  const cars = g.res;
  const go = (i: number) => feed.current?.scrollTo({ y: Math.max(0, Math.min(cars.length - 1, i)) * h, animated: true });
  const waiting = g.tab === "waiting";
  const head = (
    <View style={s.head} pointerEvents="box-none">
      <View style={s.headRow}>
        <Text accessibilityRole="header" style={[TYPE.displaySm, { color: C.white }]}>Give cover</Text>
        <Text style={[TYPE.textMd, { color: C.sand }]}>{waiting ? feedCount(cur, cars.length) : ""}</Text>
      </View>
      <View role="tablist" aria-label="Give cover lists">
        <Chips>
          {TABS.map(([k, l]) => <Chip key={k} label={`${l} · ${g.counts[k]}`} on={g.tab === k} onPress={() => { setCur(0); g.setTab(k); }} testID={`give-tab-${k}`} />)}
          <Chip label={`Saved · ${g.savedN}`} on={g.savedOnly} onPress={() => { setCur(0); g.setSavedOnly(!g.savedOnly); }} testID="give-saved" />
        </Chips>
      </View>
      <View role="group" accessibilityLabel="Trust Report filter">
        <Chips>
          {[{ value: null, label: "All reports" }, ...REPORT_FILTERS].map(({ value, label }) => (
            <Chip key={label} label={label} on={g.f.reports === value} onPress={() => {
              setCur(0);
              feed.current?.scrollTo({ y: 0, animated: false });
              g.set({ reports: value });
            }} testID={`give-reports-${value ?? "all"}`} />
          ))}
        </Chips>
      </View>
    </View>
  );
  if (!waiting || !cars.length) {
    return (
      <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: C.void }}>
        {head}
        <ScrollView contentContainerStyle={{ paddingHorizontal: LAYOUT.gutter, paddingBottom: 24, gap: 12 }}>
          <ListStatus g={g} />
          {waiting ? (
            g.loading ? null : (
              <Empty text={g.counts.waiting ? "No cars match." : "You're through the queue. New cars appear here as dealers submit them."}>
                {g.counts.waiting ? <Btn small label="Clear filters" onPress={g.clear} /> : <Btn label="See covers you've given" onPress={() => g.setTab("given")} />}
              </Empty>
            )
          ) : <List g={g} open={open} />}
        </ScrollView>
      </SafeAreaView>
    );
  }
  return (
    <View style={{ flex: 1, backgroundColor: C.void }} onLayout={(e) => setH(e.nativeEvent.layout.height)}>
      <ScrollView ref={feed} pagingEnabled showsVerticalScrollIndicator={false} scrollEventThrottle={64} testID="give-feed"
        accessibilityLabel="Car feed" onScroll={(e) => h && setCur(Math.round(e.nativeEvent.contentOffset.y / h))}>
        {h ? cars.map((c, i) => {
          const tag = rowTag(c, g.tab);
          const again = c.my_cover?.status === "declined";
          const left = timeLeft(c).replace(/ left$/, "");
          return (
            <View key={c.id} style={{ height: h }} accessibilityLabel={carTitle(c)} testID={`card-${c.id}`}>
              {c.thumbnail ? <Image source={{ uri: c.thumbnail }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <Hatch />}
              <LinearGradient colors={["rgba(10,10,10,0.7)", "rgba(10,10,10,0)"]} style={[s.scrim, { top: 0, height: 180 }]} />
              <LinearGradient colors={["rgba(10,10,10,0)", "rgba(10,10,10,0.92)"]} style={[s.scrim, { bottom: 0, height: "60%" }]} />
              <View style={s.info}>
                {tag ? <Tag label={tag.label} tone={tag.tone} /> : null}
                {c.has_trust_report === true ? <TrustReportBadge /> : null}
                <Text style={[TYPE.displayMd, { color: C.white }]}>{carTitle(c)}</Text>
                <Text style={[TYPE.textMd, { color: C.sand }]}>{[c.body_type, km(c.mileage), c.dealership_province].filter(Boolean).join(" · ")}</Text>
                <View style={s.figs}>
                  {((v) => [[valueLabel("trade", v.estimate), rand(v.trade)], [valueLabel("retail", v.estimate), rand(v.retail)],
                    ["Covers", String(c.open_cover_count ?? "—")]])(carValues(c)).map(([k, v]) => (
                    <View key={k}><Text style={[TYPE.textSm, { color: C.sand }]}>{k}</Text><Text style={[heading(600), { fontSize: 24, lineHeight: 26, color: C.white }]}>{v}</Text></View>
                  ))}
                </View>
                {left ? <Text style={[body(600), { fontSize: 14, lineHeight: 21, color: /^\d+h$/.test(left) ? C.amber : C.sand }]}>{`Leaves the live feed in ${left}`}</Text> : null}
                {c.my_cover && !again ? <Text style={[TYPE.textSm, { color: C.green }]}>{`Your cover ${rand(c.my_cover.price_zar)}`}</Text> : null}
              </View>
              <View style={s.rail}>
                {takesCovers(c) && onPlace ? <Glyph primary icon="plus" label={again ? "Give another price" : "Place cover"} onPress={() => onPlace(c)} testID={`place-${c.id}`} /> : null}
                <Glyph icon="bookmark" label={g.savedCars.has(c.id) ? "Saved" : "Save"} onPress={() => void g.savedCars.toggle(c.id)} testID={`save-${c.id}`} />
                <Glyph icon="info" label="Details" onPress={() => open(c)} testID={`details-${c.id}`} />
                <Glyph icon="downArrow" label="Skip" onPress={() => go(i + 1)} testID={`skip-${c.id}`} />
              </View>
            </View>
          );
        }) : null}
      </ScrollView>
      <SafeAreaView edges={["top"]} style={s.over} pointerEvents="box-none">{head}</SafeAreaView>
    </View>
  );
}

const s = StyleSheet.create({
  head: { paddingHorizontal: LAYOUT.gutter, paddingTop: 12, paddingBottom: 8, gap: 10 },
  headRow: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between" },
  over: { position: "absolute", top: 0, left: 0, right: 0 },
  scrim: { position: "absolute", left: 0, right: 0 },
  info: { position: "absolute", left: LAYOUT.gutter, right: 96, bottom: 24, gap: 8 },
  figs: { flexDirection: "row", flexWrap: "wrap", gap: 18 },
  rail: { position: "absolute", right: 12, bottom: 24, alignItems: "center", gap: 14 },
  cell: { alignItems: "center", gap: 6, width: 84 },
  glyph: { borderRadius: 999, borderWidth: 1.5, borderColor: C.white, backgroundColor: C.overPhoto, alignItems: "center", justifyContent: "center" },
  lb: { ...TYPE.textXs, color: C.white, textAlign: "center" },
  li: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 14 },
  rule: { borderBottomWidth: 1, borderBottomColor: C.mist },
  th: { width: 72, height: 56, borderRadius: 10, overflow: "hidden", backgroundColor: C.slate },
});
