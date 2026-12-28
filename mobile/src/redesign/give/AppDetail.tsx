import React, { useEffect, useRef } from "react";
import { Image, Platform, ScrollView, Text, type TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import Gauge from "lucide-react-native/icons/gauge";
import Wrench from "lucide-react-native/icons/wrench";
import { DetailGroup, DetailRow, VehicleDetailTabs } from "../vehicle/VehicleDetailTabs";
import { km, rand } from "../format";
import { InfoTip } from "../InfoTip";
import { FEED_TIP } from "../keyTerms";
import { phone as p, PhoneCard, PhoneHeader } from "../Phone";
import { TrustReportButton } from "../TrustReportButton";
import { ActionBar } from "../TabBar";
import { C, HOME } from "../tokens";
import { conditionLabel, serviceLabel } from "../vehicle/model";
import { tuGuide } from "@/src/features/vehicle/tuAnswer";
import { Bookmark, DETAIL_PHOTO_HEIGHT, DetailIdentity, Pager, TradeFigures, VehicleActions } from "./AppControls";
import { ConditionService, Identity, MileageIndicator, Recalls, Recon, SubjectToView, TuValues } from "./DetailSections";
import { timeLeft, type GiveCar } from "./filters";
import { Gallery } from "./OpenCar";
import { useDetailPhotos } from "../vehicle/useDetailPhotos";
import type { CarDetail, DetailLaunch } from "./useCarDetail";
import type { Give } from "./useGiveCover";
import { reconTotal } from "./view";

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
  // Give the current car the first frame. A quick Next still opens from the live feed.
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
  const total = reconTotal(sub);
  const condition = sub.unseen ? "Subject to View" : [conditionLabel(sub), total ? rand(total) : null].filter(Boolean).join(" · ");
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
        right={
          <View style={p.row}>
            {feed && !d.loading ? <Bookmark id={id} saved={feed.saved} /> : null}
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
        {d.opening ? <View style={{ height: DETAIL_PHOTO_HEIGHT, backgroundColor: HOME.panel }}>
          {d.opening.thumbnail ? <Image source={{ uri: d.opening.thumbnail }} resizeMode="contain" fadeDuration={0}
            style={{ width: "100%", height: "100%" }} testID="opening-thumbnail" /> : null}
        </View> : <Gallery
          {...photos.gallery}
          title={title}
          thumbnail={feed?.listing?.id === id ? feed.listing.thumbnail : undefined}
          warmNext
          height={DETAIL_PHOTO_HEIGHT}
          thumbs={false}
          flat
        />}
        <View
          style={[p.page, { gap: 10 }]}
          onLayout={(e) => {
            bodyAt.current = e.nativeEvent.layout.y;
            if (jump.current) jumpToPrice();
          }}
        >
          <DetailIdentity car={sub}>
            <Text style={p.meta}>{left.endsWith(" left") ? "Open for covers · " + left : left}</Text>
            {!d.loading && left.endsWith(" left") ? <InfoTip {...FEED_TIP} /> : null}
          </DetailIdentity>
          {condition ? <Text style={p.meta}>Condition & recon · {condition}</Text> : null}
          {feed?.declined && !d.mine ? <Text style={p.meta}>Previously declined by you</Text> : null}
          {d.loading ? <View style={[p.card, { minHeight: 58, justifyContent: "center" }]}>
            <Text accessibilityLiveRegion="polite" style={p.meta}>Checking current vehicle details…</Text>
          </View> : <TrustReportButton
            block
            simple
            certificate
            locked={!d.canDownloadCertificate}
            waiting={d.historyArriving}
            testID="open-trust-report"
            onPress={onTrust}
          />}
          {d.historyMessage ? <Text style={p.meta}>{d.historyMessage}</Text> : null}
          <TradeFigures car={sub} />
          {tuGuide(sub) ? <Text style={p.meta} testID="cover-tu-guide">{`TransUnion's ${tuGuide(sub)}`}</Text> : null}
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
          {!d.loading ? <>
            <DetailGroup title="Vehicle checks">
              <DetailRow icon={Gauge} title="Identity & mileage" summary={km(sub.mileage)}>
                <Identity sub={sub} columns={2} />
                <MileageIndicator sub={sub} />
              </DetailRow>
              <DetailRow icon={Wrench} secondary title="Service & recalls" summary={serviceLabel(sub)}>
                <ConditionService sub={sub} compact section="service" />
                <Recalls sub={sub} />
              </DetailRow>
            </DetailGroup>
            <VehicleDetailTabs
              photos={photos} requestMarket={requestMarket}
              market={<><TuValues sub={sub} />{listings}</>}
              reconSummary={sub.unseen ? "" : condition}
              recon={sub.unseen ? <SubjectToView /> : <>
                <ConditionService sub={sub} compact section="condition" />
                <Recon sub={sub} compact />
              </>}
              reportSummary={d.reports.length ? `${readyReports} of ${d.reports.length} ready` : "None ordered"}
              reports={reports}
            />
          </> : null}
          {navigation ? (
            <Pager
              index={index}
              total={queue.length}
              locked={d.busy}
              go={step}
            />
          ) : null}
        </View>
      </ScrollView>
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
