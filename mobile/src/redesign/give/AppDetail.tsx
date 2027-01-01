/** A covering dealer's car page on a phone (#1673): the photo, six facts, the cover form, then a row for each section.
 * Trade, retail and the time left stay above the bar. */
import React, { useEffect, useRef } from "react";
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text, type TextInput, useWindowDimensions, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { SafeAreaView } from "react-native-safe-area-context";
import { carValues, valueLabel } from "@/src/features/vehicle/tuAnswer";
import { km, rand, reconRand } from "../format";
import { InfoTip } from "../InfoTip";
import { FEED_TIP, valueTip } from "../keyTerms";
import { NavIcon, type IconName } from "../NavIcon";
import { body } from "../fonts";
import { Disclosure, phone as p, PhoneCard, PhoneHeader } from "../Phone";
import { PoliceVin } from "../PoliceVin";
import { ActionBar } from "../TabBar";
import { C, HOME } from "../tokens";
import { TransUnionMark } from "../TransUnionLogo";
import { conditionLabel, serviceLabel } from "../vehicle/model";
import { PhotosTab } from "../vehicle/Tabs";
import { useDetailPhotos } from "../vehicle/useDetailPhotos";
import { amount, Bookmark, CarPills, Pager, TrustPill, vehicleName, VehicleActions } from "./AppControls";
import { ConditionService, Identity, MileageIndicator, Recalls, Recon, SubjectToView, TuValues } from "./DetailSections";
import { fuelOf, timeLeft, transOf, type GiveCar } from "./filters";
import { Gallery } from "./OpenCar";
import type { CarDetail, DetailLaunch } from "./useCarDetail";
import type { Give } from "./useGiveCover";
import { closingSoon, reconTotal } from "./view";

export type FeedOpening = {
  launch?: DetailLaunch;
  listing?: GiveCar;
  ready: (id: string) => void;
  back: () => void;
  go: (id: string) => void;
  price: boolean;
  fromList?: boolean;
  pending: React.RefObject<(() => boolean) | null>;
  dismissMore?: React.RefObject<(() => boolean) | null>;
  declined: boolean;
  saved: Give["savedCars"];
  mark?: React.ReactNode;
  takes: boolean;
  reload: () => void;
};

/** Six facts at a glance. `waiting`: the car's own answer isn't in yet, so what the list didn't say may still come. */
function Facts({ car, waiting }: { car: GiveCar; waiting: boolean }) {
  const facts: [IconName, string, string | null | undefined][] = [
    ["gauge", "Mileage", car.mileage == null ? null : km(car.mileage)],
    ["gearbox", "Gearbox", transOf(car)],
    ["fuel", "Fuel", fuelOf(car)],
    ["colour", "Colour", car.colour],
    ["serviceBook", "Service history", serviceLabel(car)],
    ["wrench", "Condition", car.unseen ? "Subject to View" : conditionLabel(car)],
  ];
  return (
    <LinearGradient colors={HOME.surfaces.normal} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={s.facts} testID="car-facts">
      {[facts.slice(0, 3), facts.slice(3)].map((row, i) => (
        <View key={i} style={[s.factRow, !i && p.edge]}>
          {row.map(([icon, label, value]) => (
            <View key={label} accessible accessibilityLabel={`${label}: ${value || "Not stated"}`} style={s.fact}>
              <NavIcon name={icon} size={25} color={C.green} />
              <Text style={[p.meta, s.factLabel]}>{label}</Text>
              <Text style={[p.label, s.factValue]}>{value || (waiting ? "…" : "Not stated")}</Text>
            </View>
          ))}
        </View>
      ))}
    </LinearGradient>
  );
}

/** The dealer's own certificate: a row like the sections under it, locked until they have an active cover. */
function Certificate({ locked, waiting, onPress }: { locked: boolean; waiting: boolean; onPress: () => void }) {
  const off = locked || waiting;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={locked ? "Cover Certificate locked" : "Download Cover Certificate PDF"}
      accessibilityState={{ disabled: off, busy: waiting }} disabled={off} onPress={onPress} testID="open-trust-report"
      style={({ pressed }) => [p.row, p.edge, s.line, pressed && { opacity: 0.7 }]}>
      <NavIcon name="shield" size={20} color={C.green} />
      <Text style={[p.label, p.grow]}>Cover Certificate</Text>
      <Text style={[p.meta, !off && { color: C.green }]}>{locked ? "After your cover" : waiting ? "Vehicle history still arriving" : "Download PDF"}</Text>
      <NavIcon name={off ? "lock" : "download"} size={16} color={HOME.muted} />
    </Pressable>
  );
}

/** What the car is worth and how long it takes covers, always in view. Each explains itself when pressed. */
function CarFigures({ car, left }: { car: GiveCar; left: string }) {
  const v = carValues(car);
  const trade = valueLabel("trade", v.estimate);
  const figures = [
    { label: trade, value: rand(v.trade), color: C.green as string, tip: valueTip("trade", v.estimate, v.answered) },
    { label: v.estimate ? "Est. retail" : "Retail", value: rand(v.retail), color: C.white as string, tip: valueTip("retail", v.estimate, v.answered) },
    { label: "Time left", value: left.endsWith(" left") ? left.slice(0, -5) : left === "Covers closed" ? "Closed" : "—",
      color: closingSoon(left) ? C.amber : C.white, tip: FEED_TIP },
  ];
  const { width } = useWindowDimensions();
  const size = width < 375 && figures.some(f => f.value.length > 9) ? 17 : 21; // a seven-figure price stays whole
  return (
    <View style={s.figures} testID="car-figures">
      {figures.map(({ label, value, color, tip }, i) => (
        <InfoTip key={tip.testID} {...tip} label={`${label}: ${value}. ${tip.label}`} style={{ ...s.figure, ...(!i && { flex: 1.35 }) }}>
          <LinearGradient colors={HOME.surfaces.normal} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={s.figureFace} />
          <View style={[p.row, { gap: 3 }]}>
            {label.startsWith("TransUnion") ? <TransUnionMark size={11} color={HOME.hint} /> : null}
            <Text numberOfLines={1} style={[p.meta, s.figureLabel]}>{label}</Text>
          </View>
          <Text numberOfLines={1} adjustsFontSizeToFit style={[amount(size, 26), { color }]}>{value}</Text>
        </InfoTip>
      ))}
    </View>
  );
}

export function AppDetail({
  d,
  id,
  title,
  now,
  queue,
  go,
  back,
  feed,
  amountRef,
  onTrust,
  reports,
  requestMarket,
  listings,
  cover,
  decline,
}: {
  d: CarDetail;
  id: string;
  title: string;
  now: number;
  queue: string[];
  go: (id: string) => void;
  back: () => void;
  feed?: FeedOpening;
  amountRef: React.RefObject<TextInput | null>;
  onTrust: () => void;
  reports: React.ReactNode;
  requestMarket: () => void;
  listings: React.ReactNode;
  cover: React.ReactNode;
  decline?: () => void;
}) {
  const scroll = useRef<ScrollView>(null);
  const panel = useRef<View>(null);
  // Phone browsers may shrink only the visual viewport when the number pad opens.
  // Measure after layout and move just this ScrollView, only while the amount has focus.
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const box = panel.current as unknown as HTMLElement | null;
    if (!box?.addEventListener) return;
    const viewport = window.visualViewport;
    let frame = 0;
    const reveal = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const field = document.activeElement;
        const scroller = scroll.current?.getScrollableNode() as HTMLElement | undefined;
        if (!scroller || !field || field.tagName !== "INPUT" || !box.contains(field)) return;
        const bounds = scroller.getBoundingClientRect();
        const offset = viewport?.offsetTop ?? 0;
        const top = Math.max(bounds.top, offset) + 10;
        const bottom = Math.min(bounds.bottom, offset + (viewport?.height ?? window.innerHeight)) - 10;
        const group = box.getBoundingClientRect();
        const target = group.height <= bottom - top ? group : field.getBoundingClientRect();
        if (target.top < top) scroller.scrollTop += target.top - top;
        else if (target.bottom > bottom) scroller.scrollTop += target.bottom - bottom;
      });
    };
    box.addEventListener("focusin", reveal);
    viewport?.addEventListener("resize", reveal);
    window.addEventListener("resize", reveal);
    return () => {
      cancelAnimationFrame(frame);
      box.removeEventListener("focusin", reveal);
      viewport?.removeEventListener("resize", reveal);
      window.removeEventListener("resize", reveal);
    };
  }, []);
  const priceAt = useRef<number | null>(null);
  const bodyAt = useRef<number | null>(null);
  const jump = useRef(feed?.price);
  const sub = d.sub ?? d.opening;
  const photos = useDetailPhotos(d.sub);
  const readyReports = d.reports.filter(r => r.status === "delivered").length;
  const ready = feed?.ready;
  const index = queue.indexOf(id);
  const following = index >= 0 ? queue[index + 1] : undefined;
  // Give the current car the first frame. A quick Next still opens from the live list.
  React.useEffect(() => {
    if (!ready || d.loading || sub?.id !== id || !following) return;
    const prepare = () => ready(id);
    if (typeof requestIdleCallback === "function" && typeof cancelIdleCallback === "function") {
      const task = requestIdleCallback(prepare, { timeout: 250 });
      return () => cancelIdleCallback(task);
    }
    const timer = setTimeout(prepare, 32);
    return () => clearTimeout(timer);
  }, [id, sub?.id, ready, following, d.loading]);
  const step = (i: number) => {
    if (!d.pending() && queue[i]) go(queue[i]);
  };
  const { name, derivative } = vehicleName(sub);
  const total = reconTotal(sub);
  const condition = sub.unseen ? "Subject to View" : [conditionLabel(sub), total ? reconRand(total) : null].filter(Boolean).join(" · ");
  const left = d.opening ? timeLeft(d.opening, now) : timeLeft({ id, open_until: d.feedUntil, can_place_cover: d.canPlace }, now);
  const navigation = !d.loading && index >= 0 && queue.length > 1;
  const leave = () => {
    if (!d.pending()) back();
  };
  const jumpToPrice = () => {
    if (priceAt.current == null || bodyAt.current == null) return;
    jump.current = false;
    scroll.current?.scrollTo({ y: Math.max(0, bodyAt.current + priceAt.current - 10), animated: false });
  };
  const placeCover = () => {
    jumpToPrice();
    // Keep focus in the tap gesture so mobile browsers can open the number pad.
    amountRef.current?.focus();
  };
  const vehicle = (
    <>
      <PhoneHeader
        title="Give cover"
        back={leave}
        right={navigation ? <VehicleActions title={title} locked={d.busy} skip={() => step((index + 1) % queue.length)} /> : null}
      />
      <ScrollView
        ref={scroll}
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 20 }}
        onContentSizeChange={() => {
          if (jump.current) jumpToPrice();
        }}
      >
        <View>
          {d.opening ? <View style={{ aspectRatio: PHOTO, backgroundColor: HOME.panel }}>
            {d.opening.thumbnail ? <Image source={{ uri: d.opening.thumbnail }} resizeMode="cover" fadeDuration={0}
              style={{ width: "100%", height: "100%" }} testID="opening-thumbnail" /> : null}
          </View> : <Gallery
            {...photos.gallery}
            title={title}
            thumbnail={feed?.listing?.id === id ? feed.listing.thumbnail : undefined}
            warmNext
            aspectRatio={PHOTO}
            thumbs={false}
            flat
            swipe
          />}
          {d.hasTrustReport || d.opening?.has_trust_report ? <View pointerEvents="none" style={s.report}><TrustPill /></View> : null}
          {feed && !d.loading ? <Bookmark id={id} saved={feed.saved} /> : null}
        </View>
        <View
          style={p.page}
          onLayout={(e) => {
            bodyAt.current = e.nativeEvent.layout.y;
            if (jump.current) jumpToPrice();
          }}
        >
          <View>
            <View style={[p.row, { gap: 9 }]}>
              <Text accessibilityRole="header" style={[p.name, { flexShrink: 1, fontSize: 27, lineHeight: 33 }]}>{name}</Text>
              {feed?.mark}
            </View>
            <Text style={p.small}>{[derivative, sub.reference].filter(Boolean).join(" · ")}</Text>
            <CarPills car={sub} covers={feed?.listing?.open_cover_count} />
          </View>
          <Facts car={sub} waiting={d.loading} />
          {feed?.declined && !d.mine ? <Text style={p.meta}>Previously declined by you</Text> : null}
          {d.historyMessage ? <Text style={p.meta}>{d.historyMessage}</Text> : null}
          <PoliceVin vin={sub.vin} style={p.card} />
          <View
            ref={panel}
            testID="cover-panel"
            onLayout={(e) => {
              priceAt.current = e.nativeEvent.layout.y;
              if (jump.current) jumpToPrice();
            }}
          >
            <PhoneCard>
              <Text style={p.label}>Your cover</Text>
              {cover}
            </PhoneCard>
          </View>
          {d.loading ? <Text accessibilityLiveRegion="polite" style={p.meta}>Checking current vehicle details…</Text> : <View>
            <Certificate locked={!d.canDownloadCertificate} waiting={d.historyArriving} onPress={onTrust} />
            <Disclosure card initiallyOpen icon="wrench" title="Condition & recon" summary={condition} testID="car-recon">
              {sub.unseen ? <SubjectToView /> : <View style={s.sections}>
                <ConditionService sub={sub} compact section="condition" />
                <Recon sub={sub} compact />
              </View>}
            </Disclosure>
            <Disclosure card icon="gauge" title="Identity & mileage" summary={km(sub.mileage)} testID="car-identity">
              <View style={s.sections}>
                <Identity sub={sub} columns={2} />
                <MileageIndicator sub={sub} />
              </View>
            </Disclosure>
            <Disclosure card icon="serviceBook" title="Service & recalls" summary={serviceLabel(sub) ?? undefined} testID="car-service">
              <View style={s.sections}>
                <ConditionService sub={sub} compact section="service" />
                <Recalls sub={sub} />
              </View>
            </Disclosure>
            <Disclosure card icon="gallery" title="Photos" summary={`${photos.all.length} photo${photos.all.length === 1 ? "" : "s"}`} testID="car-photos">
              <PhotosTab photos={photos} />
            </Disclosure>
            <Disclosure card icon="submissions" title="Market listings" summary="AutoTrader, WeBuyCars" onExpand={requestMarket} testID="car-market">
              <View style={s.sections}><TuValues sub={sub} /></View>
              {listings}
            </Disclosure>
            <Disclosure card icon="vinReports" title="Reports" summary={d.reports.length ? `${readyReports} of ${d.reports.length} ready` : "None ordered"} testID="car-reports">
              {reports}
            </Disclosure>
          </View>}
          {navigation ? <Pager index={index} total={queue.length} locked={d.busy} go={step} /> : null}
        </View>
      </ScrollView>
      <CarFigures car={sub} left={left} />
    </>
  );
  return (
    <SafeAreaView edges={["top"]} style={p.frame} testID={d.loading ? "cover-card-draft" : "cover-car"}>
      <ActionBar dismissMore={feed?.dismissMore} canLeave={() => !d.pending()} actions={[
        { key: "back", label: "Back", icon: "back", onPress: leave, testID: "bar-back" },
        ...(decline ? [{ key: "decline", label: "Decline", icon: "x" as const, color: C.amber,
          onPress: decline, disabled: d.busy, testID: "cover-decline" }] : []),
        ...(d.canPlace && feed?.takes !== false ? [{ key: "place", label: "Place cover", icon: "giveCover" as const, color: C.green,
          onPress: placeCover, disabled: d.busy, testID: "bar-place-cover" }] : []),
      ]}>
        {vehicle}
      </ActionBar>
    </SafeAreaView>
  );
}

const PHOTO = 1.6;

const s = StyleSheet.create({
  report: { position: "absolute", bottom: 10, left: 10 },
  facts: { borderRadius: 16, borderWidth: 1, borderColor: HOME.edge, overflow: "hidden" },
  factRow: { flexDirection: "row" },
  fact: { flex: 1, minWidth: 0, alignItems: "center", gap: 1, paddingTop: 13, paddingHorizontal: 4, paddingBottom: 12 },
  factLabel: { fontSize: 12.5, lineHeight: 18, marginTop: 4 },
  factValue: { fontSize: 14.5, lineHeight: 20, textAlign: "center" },
  sections: { gap: 12, marginTop: -21 }, // each starts with its own line and 20 of space: the card's edge does that for the first
  line: { minHeight: 54, gap: 12, paddingVertical: 8 },
  figures: { flexDirection: "row", gap: 6, paddingVertical: 8, paddingHorizontal: 12, backgroundColor: HOME.canvas, borderTopWidth: 1, borderTopColor: HOME.edge, zIndex: 2 },
  figure: { flex: 1, minWidth: 0, alignItems: "flex-start", paddingTop: 5, paddingHorizontal: 9, paddingBottom: 6, borderRadius: 10, borderWidth: 1, borderColor: HOME.edge },
  figureFace: { ...StyleSheet.absoluteFill, borderRadius: 9 },
  figureLabel: { ...body(400), fontSize: 12.5, lineHeight: 17 },
});
