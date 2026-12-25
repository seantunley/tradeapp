/**
 * The car page for a covering dealer (Car Feed #621, app.js vCover, desktop.css `.cv-top` `.cv-three`): the car as a
 * cover agent may see it (core/cover_view, through /api/cover/submissions/{id}) and the cover form, never the owner's
 * actions. Desktop: back and Previous / Next over the photos, the title, the TransUnion strip with the live listings
 * and the seller's VIN reports, beside Your cover, Identity and Mileage; then condition, recon and recalls. Phone: the
 * same sections in one column, with the cover box inline and separate vehicle actions. A car out of the
 * live feed is read-only (#454).
 */
import React, { useEffect, useRef, useState } from "react";
import { Image, Platform, StyleSheet, Text, type TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { apiFetch } from "@/src/api";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { toast } from "@/src/components/feedback/toast";
import type { ListingsSite } from "@/src/features/vehicle/liveListingsNames";
import { openGuardedPdf } from "@/src/utils/guardedPdf";
import { rand } from "../format";
import { useVehicleSupport } from "../dealerDialogContext";
import { useDeskBack } from "../trading-desk/useDeskBack";
import { phoneMotion } from "../phoneMotion";
import { body, TYPE } from "../fonts";
import { Page } from "../Page";
import { phone, PhoneHeader } from "../Phone";
import { DetailIdentity } from "./AppControls";
import { Sheet } from "../Sheet";
import { AppDetail, type FeedOpening } from "./AppDetail";
import { C, HOME, LAYOUT, useDesk } from "../tokens";
import { TrustReportButton } from "../TrustReportButton";
import { useNow } from "../useNow";
import { Back, Btn, Callout, Row, Rows, Tag } from "../ui";
import { ListingsSheet, ReportSheet } from "../vehicle/Sheets";
import { SiteButtons } from "../vehicle/Tabs";
import { useMarket } from "../vehicle/useMarket";
import { CoverCarDesktop } from "./CoverCarDesktop";
import { carTitle, CoverAction, vehiclePhotos } from "./OpenCar";
import { useCarDetail, type CarDetail } from "./useCarDetail";
import { useSavedCars } from "./useSavedCars";

const sand = [TYPE.textSm, { color: C.sand }];

// The prepared neighbour is never a visible detail page. Reuse only the decoded
// thumbnail as a poster in the authorised gallery.
function NextPreview({ listing }: { listing: NonNullable<FeedOpening["listing"]> }) {
  return (
    <View style={s.ahead} pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants"
      testID="next-car-preview">
      {listing.thumbnail ? <Image source={{ uri: listing.thumbnail }} resizeMode="contain"
        fadeDuration={0} style={StyleSheet.absoluteFill} testID="opening-thumbnail" /> : null}
      <DetailIdentity car={listing} />
    </View>
  );
}

// Leave the list in place on the first tap. On a pager step the previous
// vehicle has been discarded, so never expose the feed underneath the dialog.
function OpeningProgress({ back, fromList }: { back: () => void; fromList?: boolean }) {
  // Do not flash a progress dialog on a quick list opening. The enclosing
  // sheet consumes taps and supports Escape or hardware Back immediately.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!fromList) return;
    const timer = setTimeout(() => setSlow(true), 450);
    return () => clearTimeout(timer);
  }, [fromList]);
  return (
    <SafeAreaView edges={["top", "bottom"]} style={[s.loading, !fromList && phone.frame]}
      testID="cover-car-loading" accessibilityState={{ busy: true }}>
      {!fromList || slow ? <View style={[phone.row, s.progress]}>
        <TradeAppLoading accessibilityLabel="Opening vehicle details" />
        <Text style={phone.meta} accessibilityLiveRegion="polite">Opening details…</Text>
        <Btn kind="link" small label="Cancel" accessibilityLabel="Cancel opening details" onPress={back} />
      </View> : null}
    </SafeAreaView>
  );
}

const NONE: string[] = [];

/** The Give cover queue: its car ids for Previous / Next (app.js vCover's bar), and the cars saved for later (#1536).
 *  Empty until loaded, or on a failure.
 *  Held by the route (app/(app)/cover/[id]), above the page, so it loads once per user and dealership. */
export function useQueue(scope: string) {
  const [queue, setQueue] = useState<{ scope: string; ids: string[]; saved: string[] | null; started: number }>({ scope, ids: [], saved: null, started: 0 });
  useEffect(() => {
    const controller = new AbortController();
    const started = Date.now();
    apiFetch("/api/cover/submissions?queue_only=1", { signal: controller.signal })
      .then(r => {
        if (controller.signal.aborted) return;
        // An older server ignores queue_only and returns cards.
        const ids = r?.ids ?? r?.submissions?.map((car: { id: string }) => car.id);
        if (Array.isArray(ids)) setQueue({ scope, ids, saved: Array.isArray(r?.saved_ids) ? r.saved_ids : null, started });
      })
      .catch(() => {}); // silent-ok: apiFetch reports a failed request; Previous and Next don't show; the car loads on its own
    return () => controller.abort();
  }, [scope]);
  // Declined here: left out of Previous / Next, as it has left the list.
  const [declined, setDeclined] = useState<string[]>([]);
  const own = queue.scope === scope; // another scope's list never shows while this one loads
  const savedCars = useSavedCars(own ? queue.saved : null, own ? queue.started : null);
  return { ids: own ? queue.ids : NONE, declined, decline: (id: string) => setDeclined(ids => [...ids, id]),
    saved: own && queue.saved ? savedCars : null };
}

/** A report the seller ordered, as a PDF the server builds for this agent (vehicle_reports: the agent's own copy),
 *  through the shared guarded delivery (src/utils/guardedPdf): only while this opening is still the page and the
 *  session it started in holds; a blocked tab or a refusal says so, a dropped answer says nothing. Called from the press. */
function openReport(sub: any, type: string, isCurrent: () => boolean) {
  void openGuardedPdf(`/api/submissions/${encodeURIComponent(sub.id)}/reports/${encodeURIComponent(type)}.pdf`,
    `${type}_${sub.reference || sub.vin || sub.id}.pdf`, "view", { isCurrent, title: "Report" })
    .catch((e) => { if (isCurrent()) toast.error("Couldn't open the report", e); });
}

/** The server's answer to an owner on a cover link (routes/cover: get_cover_submission): their own car opens as theirs. */
const OWN_STOCK = "You cannot cover your own stock.";

/** Read-only seller reports in the phone VIN tab and the desktop / direct-link sheet. */
function SellerReports({ d, onView, onTrustReport }: {
  d: CarDetail; onView: (r: any) => void; onTrustReport: () => void;
}) {
  const sub = d.sub;
  return (
    <View style={{ gap: 8 }}>
      <Text style={sand}>{[carTitle(sub), sub?.vin].filter(Boolean).join(" · ")}</Text>
      {d.historyMessage ? <Text style={sand}>{d.historyMessage}</Text> : null}
      {d.hasTrustReport ? (
        <View style={s.trustReportEntry}>
          <TrustReportButton certificate locked={!d.canDownloadCertificate} waiting={d.historyArriving} testID="vin-open-trust-report" onPress={onTrustReport} />
          <Text style={sand}>Your private certificate includes the available VIN-linked findings and your submitted cover.</Text>
        </View>
      ) : null}
      {d.reports.length ? (
        <Rows>
          {d.reports.map((r: any) => (
            <Row key={r.id ?? r.type}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[body(700), { fontSize: 16, lineHeight: 24, color: C.white }]}>{r.name || r.type}</Text>
                <Text style={sand}>{r.status === "delivered" ? "Ordered by the seller" : "Ordered by the seller · pending"}</Text>
              </View>
              {r.status === "delivered" ? <Btn small label="View" onPress={() => onView(r)} testID={`report-view-${r.type}`}
                accessibilityLabel={`View ${r.name || r.type}`} /> : <Tag label="Processing" tone="dim" />}
            </Row>
          ))}
        </Rows>
      ) : <Text style={sand}>{"The seller hasn't ordered any reports."}</Text>}
    </View>
  );
}

function CoverStatus({ d }: { d: CarDetail }) {
  const mine = d.mine;
  if (!d.canPlace) return <Tag label="No longer open for covers" tone="dim" />;
  if (mine?.status === "cancelled") return <Tag label="Cancelled · vehicle changed" />;
  if (mine?.status === "declined") return <Tag label={`Declined ${rand(mine.price_zar)} · give another price`} />;
  if (mine) return <Tag label={`You covered ${rand(mine.price_zar)}`} tone="green" />;
  return <Tag label="Waiting for your cover" tone="line" />;
}

/**
 * One opening of a car (`opening`: user, acting dealership and car). The route keys this page by it, so every opening
 * is a new page: its sheets, the report on show, the cover form and every request start fresh, and anything an earlier
 * opening started answers into a page that is gone (useCarDetail's writes and this page's PDFs check that).
 */
type Opening = {
  feed?: FeedOpening;
  id: string; opening: string; queue: string[]; onDecline?: () => void;
  /** Save for later (#687), on the desktop page: null while the marks are not known. */
  saved?: { has: (id: string) => boolean; toggle: (id: string) => unknown } | null; openReportsOnLoad?: boolean; fromDesk?: boolean;
};

export function CoverCar(props: Opening & { prepare?: FeedOpening["listing"] }) {
  const { prepare, id, opening, feed } = props;
  // A prepared opening has no detail id, write lock, view, history check or report work.
  const d = useCarDetail(prepare ? null : id, `${opening}#car`, !prepare, feed?.launch,
    !prepare && feed?.price && !props.openReportsOnLoad ? feed.listing : undefined);
  React.useImperativeHandle(feed?.pending, () => d.pending, [d.pending]);
  if (prepare) return <NextPreview listing={prepare} />;
  if (feed && d.loading && !d.opening) {
    return <OpeningProgress back={feed.back} fromList={feed.fromList} />;
  }
  return <ActiveCar {...props} d={d} />;
}

function ActiveCar({ id, queue, onDecline, saved, openReportsOnLoad = false, fromDesk = false, feed, d }: Opening & { d: CarDetail }) {
  const desk = useDesk();
  const router = useRouter();
  const backToDesk = useDeskBack(fromDesk);
  const now = useNow();
  useVehicleSupport(d.sub?.reference, "Give cover vehicle");
  const amountRef = useRef<TextInput>(null);
  const [marketRequested, setMarketRequested] = useState(false);
  const market = useMarket(d.sub, !!d.sub && (desk || marketRequested));
  const [listingSite, setListingSite] = useState<ListingsSite | null>(null);
  const [reportView, setReportView] = useState<"preferred" | "vin" | null>(openReportsOnLoad ? "preferred" : null);
  const [viewing, setViewing] = useState<any>(null); // the report open in its sheet
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  // The report on show: each open and close of its sheet is a new showing, so a PDF still on its way when the sheet
  // closes (or opens another report, or the same one again) is dropped, never shown into a later showing.
  const showing = useRef(0);
  const show = (r: any) => { showing.current += 1; setViewing(r); };
  const pdfFor = () => { const at = showing.current; return () => alive.current && showing.current === at; };
  // An owner who followed a cover link to their own car (an old ?cover=1 link, a shared link): the cover endpoint
  // refuses it without any owner-side read, and the car opens as theirs (VehicleRedesign).
  const ownStock = d.errorStatus === 403 && d.error === OWN_STOCK;
  useEffect(() => { if (ownStock) router.replace(`/vehicle/${id}` as never); }, [ownStock, id, router]);
  const sub = d.sub ?? d.opening;
  const title = carTitle(sub);
  const trustReportPath = `/api/cover/submissions/${encodeURIComponent(id)}/cover-certificate.pdf`;
  const trustReportFilename = `TradeApp_Cover_Certificate_${sub?.reference || id}.pdf`.replace(/[^A-Za-z0-9._-]+/g, "_");
  const trustReady = d.canDownloadCertificate && !d.historyArriving;
  const certificateRequest = useRef<AbortController | null>(null);
  useEffect(() => () => certificateRequest.current?.abort(), [id]);
  const downloadCertificate = () => {
    if (!trustReady || certificateRequest.current) return;
    if (Platform.OS !== "web") {
      toast.error("Private certificate", "Open TradeApp in your signed-in phone browser to download your certificate.");
      return;
    }
    const request = new AbortController();
    certificateRequest.current = request;
    void openGuardedPdf(trustReportPath, trustReportFilename, "download", { signal: request.signal, isCurrent: () => alive.current, title: "Cover Certificate" })
      .catch(error => { if (alive.current && !request.signal.aborted) toast.error("Couldn't download the Cover Certificate", error); })
      .finally(() => {
        if (certificateRequest.current === request) {
          certificateRequest.current = null;
        }
      });
  };
  // A report shortcut opens the VIN list, never downloads a certificate without an explicit press.
  const showVin = reportView === "vin" || reportView === "preferred";
  const at = queue.indexOf(id);
  const go = (to: string) => feed ? feed.go(to) : router.replace(fromDesk
    ? { pathname: "/cover/[id]", params: { id: to, from: "trading-desk" } } : `/cover/${to}` as never);
  const back = feed ? feed.back : fromDesk ? backToDesk : () => (router.canGoBack() ? router.back() : router.replace("/cover" as never));
  const done = (m: string) => {
    if (!desk && phoneMotion()) toast.success(m, undefined, "cover");
    else toast.success(m);
    d.retry();
    feed?.reload();
  };
  const navigation = at >= 0 && queue.length > 1 ? {
    previous: () => go(queue[(at - 1 + queue.length) % queue.length]),
    next: () => go(queue[(at + 1) % queue.length]),
    position: `${at + 1} of ${queue.length}`,
  } : null;

  const declined = (m: string) => {
    toast.success(m);
    onDecline?.();
    if (feed) { feed.back(); feed.reload(); }
    else if (desk && navigation) navigation.next(); // on to the next car, as the queue is worked through
    else router.replace("/cover" as never);
  };

  const nav = (
    <View style={s.nav}>
      <Back label={fromDesk ? "Back to Trading desk" : "Back to Give cover"} onPress={back} testID="cover-back" />
      {navigation ? (
        <View style={s.line}>
          <Btn small label="Previous" onPress={navigation.previous} testID="cover-prev" />
          <Btn small label="Next" onPress={navigation.next} testID="cover-next" />
          <Text style={sand}>{navigation.position}</Text>
        </View>
      ) : null}
    </View>
  );
  if (!sub) {
    if (!desk && d.loading) {
      return <OpeningProgress back={back} />;
    }
    const body = d.error && !ownStock ? (
      <Callout lead="Couldn't open this car" testID="cover-car-error"><Text style={sand}>{d.error}</Text><Btn small label="Retry" onPress={d.retry} style={{ marginTop: 8, alignSelf: "flex-start" }} /></Callout>
    ) : <View style={s.line} testID="cover-car-loading"><TradeAppLoading /><Text style={sand}>Loading the car…</Text></View>;
    if (!desk) return (
      <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: C.void }}>
        <PhoneHeader title="Give cover" back={back} />
        <View style={{ paddingHorizontal: LAYOUT.gutter }}>{body}</View>
      </SafeAreaView>
    );
    return <Page>{nav}{body}</Page>;
  }
  const cover = <CoverAction app={!desk} amountRef={desk ? undefined : amountRef} takes={feed?.takes} d={d} title={title} onGiven={done} onDeclined={declined} onSkip={desk ? navigation?.next ?? back : undefined} />;
  const sheets = !d.loading && (
    <>
      <Sheet open={showVin} onClose={() => setReportView(null)} title="Reports" testID="reports-sheet" accent={C.sky} icon="vinReports"
        actions={<Btn block label="Close" onPress={() => setReportView(null)} />}>
        <SellerReports d={d} onView={(r) => { setReportView(null); show(r); }} onTrustReport={downloadCertificate} />
      </Sheet>
      <ReportSheet report={viewing} car={title} vin={sub?.vin} onClose={() => show(null)} onOpenPdf={(type) => openReport(sub, type, pdfFor())} />
      {listingSite ? <ListingsSheet open site={listingSite} onSite={setListingSite} onClose={() => setListingSite(null)} sub={sub}
        placed={{ title, mileage: sub.mileage ?? null, photo: vehiclePhotos(sub.photos)[0]?.uri, own: false }} /> : null}
    </>
  );

  if (desk && !d.loading) {
    return (
      <>
        <CoverCarDesktop d={d} now={now} market={market} onBack={back} fromDesk={fromDesk}
          onReport={show} onListings={site => setListingSite(site.site)} onTrustReport={downloadCertificate}
          saved={saved ? { on: saved.has(id), toggle: () => { void saved.toggle(id); } } : null} queue={navigation} status={<CoverStatus d={d} />} cover={cover} />
        {sheets}
      </>
    );
  }
  const mine = d.mine;
  const again = mine?.status === "declined" || mine?.status === "cancelled";
  const decline = d.canPlace && feed?.takes !== false && !feed?.declined && (!mine || again) ? () => {
    void d.decline().then(ok => { if (ok) declined(`Declined · ${title}`); });
  } : undefined;
  return (
    <>
      <AppDetail amountRef={amountRef} d={d} id={id} title={title} now={now} queue={queue} go={go} back={back} feed={feed}
        onTrust={downloadCertificate} reports={<SellerReports d={d} onView={show} onTrustReport={downloadCertificate} />}
        requestMarket={() => setMarketRequested(true)}
        listings={<SiteButtons sites={market} onOpen={site => setListingSite(site.site)} />}
        cover={cover} decline={decline} />
      {sheets}
    </>
  );
}

const s = StyleSheet.create({
  ahead: { ...StyleSheet.absoluteFill, opacity: 0 },
  loading: { flex: 1, alignItems: "center", justifyContent: "center" },
  progress: { backgroundColor: HOME.panel, borderColor: HOME.edge, borderWidth: 1, borderRadius: 16,
    paddingLeft: 16, paddingRight: 8, gap: 10, minHeight: 52 },
  nav: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 },
  line: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  trustReportEntry: { gap: 8, paddingVertical: 6 },
});

