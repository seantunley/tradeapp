import React, { useEffect, useRef, useState } from "react";
import { Platform, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { km, rand } from "../format";
import { InfoTip } from "../InfoTip";
import { FEED_TIP } from "../keyTerms";
import { phone as p, PhoneCard, PhoneHeader, Disclosure } from "../Phone";
import { TrustReportButton } from "../TrustReportButton";
import { Btn } from "../ui";
import { ActionBar } from "../TabBar";
import { C } from "../tokens";
import { conditionLabel, serviceLabel } from "../vehicle/model";
import { Bookmark, IdentityHeading, Pager, TradeFigures, VehicleActions } from "./AppControls";
import { ConditionService, Identity, MileageIndicator, Recalls, Recon, SubjectToView, TuValues } from "./DetailSections";
import { timeLeft, type GiveCar } from "./filters";
import { Gallery } from "./OpenCar";
import type { CarDetail } from "./useCarDetail";
import type { Give } from "./useGiveCover";
import { reconTotal } from "./view";

export type FeedOpening = {
  listing?: GiveCar;
  ready: (id: string) => void;
  back: () => void;
  go: (id: string) => void;
  price: boolean;
  pending: React.RefObject<(() => boolean) | null>;
  dismissMore?: React.RefObject<(() => boolean) | null>;
  declined: boolean;
  saved: Give["savedCars"];
  takes: boolean;
  reload: () => void;
};

export function AppDetail({
  d,
  id,
  title,
  now,
  queue,
  go,
  back,
  feed,
  onTrust,
  onReports,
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
  onTrust: () => void;
  onReports: () => void;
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
  const [zoom, setZoom] = useState(false);
  const priceAt = useRef<number | null>(null);
  const bodyAt = useRef<number | null>(null);
  const jump = useRef(feed?.price);
  const sub = d.sub;
  const ready = feed?.ready;
  const index = queue.indexOf(id);
  const following = index >= 0 ? queue[index + 1] : undefined;
  // Give the current car the first frame. A quick Next still opens from the live feed.
  React.useEffect(() => {
    if (!ready || sub?.id !== id || !following) return;
    const prepare = () => ready(id);
    if (typeof requestIdleCallback === "function" && typeof cancelIdleCallback === "function") {
      const task = requestIdleCallback(prepare, { timeout: 250 });
      return () => cancelIdleCallback(task);
    }
    const timer = setTimeout(prepare, 32);
    return () => clearTimeout(timer);
  }, [id, sub?.id, ready, following]);
  const step = (i: number) => {
    if (!d.pending() && queue[i]) go(queue[i]);
  };
  const total = reconTotal(sub);
  const left = timeLeft({ id, open_until: d.feedUntil, can_place_cover: d.canPlace }, now);
  const navigation = index >= 0 && queue.length > 1;
  const leave = () => {
    if (!d.pending()) back();
  };
  const jumpToPrice = () => {
    if (priceAt.current == null || bodyAt.current == null) return;
    jump.current = false;
    scroll.current?.scrollTo({ y: Math.max(0, bodyAt.current + priceAt.current - 10), animated: false });
  };
  const vehicle = (
    <>
      <PhoneHeader
        title="Give cover"
        back={leave}
        right={
          <View style={p.row}>
            {feed ? <Bookmark id={id} saved={feed.saved} /> : null}
            {navigation ? (
              <VehicleActions title={title} locked={d.busy} skip={() => step((index + 1) % queue.length)} />
            ) : null}
          </View>
        }
      />
      <ScrollView
        ref={scroll}
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: 18 }}
        onContentSizeChange={() => {
          if (jump.current) jumpToPrice();
        }}
      >
        <Gallery
          sub={sub}
          title={title}
          thumbnail={feed?.listing?.id === id ? feed.listing.thumbnail : undefined}
          warmNext
          height={190}
          thumbs={false}
          flat
          preview={{ open: zoom, setOpen: setZoom, arrowsOnPhoto: true }}
        />
        <View
          style={[p.page, { gap: 10 }]}
          onLayout={(e) => {
            bodyAt.current = e.nativeEvent.layout.y;
            if (jump.current) jumpToPrice();
          }}
        >
          <View style={p.row}>
            <Text style={[p.meta, p.grow]}>{sub.reference}</Text>
            <Text style={p.meta}>{left.endsWith(" left") ? "Covers close in " + left.slice(0, -5) : left}</Text>
            {left.endsWith(" left") ? <InfoTip {...FEED_TIP} /> : null}
          </View>
          <IdentityHeading car={sub} />
          {feed?.declined && !d.mine ? <Text style={p.meta}>Previously declined by you</Text> : null}
          <View>
            <Disclosure
              card
              title="Condition & recon"
              summary={sub.unseen ? "Subject to View" : [conditionLabel(sub), total ? rand(total) : null].filter(Boolean).join(" · ")}
              testID="condition-recon"
            >
              {sub.unseen ? <SubjectToView /> : <>
                <ConditionService sub={sub} compact section="condition" />
                <Recon sub={sub} />
              </>}
            </Disclosure>
            <TrustReportButton
              block
              simple
              certificate
              locked={!d.canDownloadCertificate}
              waiting={d.historyArriving}
              testID="open-trust-report"
              onPress={onTrust}
            />
          </View>
          <TradeFigures car={sub} />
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
          <View>
            <Disclosure card title="Identity & mileage" summary={km(sub.mileage)}>
              <Identity sub={sub} columns={2} />
              <MileageIndicator sub={sub} />
            </Disclosure>
            <Disclosure card title="Service & recalls" summary={serviceLabel(sub) ?? undefined}>
              <ConditionService sub={sub} compact section="service" />
              <Recalls sub={sub} />
            </Disclosure>
            <Disclosure card title="Market & listings" summary="Compare">
              <TuValues sub={sub} />
              {listings}
            </Disclosure>
            <Btn
              small
              kind="link"
              label={d.reports.length ? `VIN reports · ${d.reports.length} ordered` : "VIN reports · None ordered"}
              onPress={onReports}
              testID="open-reports"
              style={{ minHeight: 48, alignSelf: "flex-start" }}
            />
          </View>
          {navigation ? (
            <Pager
              index={index}
              total={queue.length}
              locked={d.busy}
              go={step}
              center={
                <Btn kind="link" small label="Your cover ↑" onPress={jumpToPrice} style={{ minHeight: 44 }} />
              }
            />
          ) : null}
          {decline ? (
            <Btn
              kind="link"
              small
              label="Decline this car"
              onPress={decline}
              disabled={d.busy}
              testID="cover-decline"
              style={{ minHeight: 44 }}
            />
          ) : null}
        </View>
      </ScrollView>
    </>
  );
  return (
    <SafeAreaView edges={["top"]} style={p.frame} testID="cover-car">
      <ActionBar dismissMore={feed?.dismissMore} canLeave={() => !d.pending()} actions={[
        { key: "back", label: "Back", icon: "back", onPress: leave, testID: "bar-back" },
        ...(d.canPlace ? [{ key: "place", label: "Place cover", icon: "giveCover" as const, color: C.green,
          onPress: jumpToPrice, disabled: d.busy, testID: "bar-place-cover" }] : []),
      ]}>
        {vehicle}
      </ActionBar>
    </SafeAreaView>
  );
}
