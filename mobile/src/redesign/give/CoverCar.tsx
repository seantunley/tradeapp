/**
 * The car page for a covering dealer (Car Feed #621, app.js vCover, desktop.css `.cv-top` `.cv-three`): the car as a
 * cover agent may see it (core/cover_view, through /api/cover/submissions/{id}) and the cover form, never the owner's
 * actions. Desktop: back and Previous / Next over the photos, the title, the TransUnion strip with the live listings
 * and the seller's VIN reports, beside Your cover, Identity and Mileage; then condition, recon and recalls. Phone: the
 * same sections in one column, with the cover box on the page under the title (owner, 9 Dec 2026, #687). A car out of the
 * live feed is read-only (#454).
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { apiFetch } from "@/src/api";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { toast } from "@/src/components/feedback/toast";
import type { ListingsSite } from "@/src/features/vehicle/liveListingsNames";
import { OFF_FEED, offFeedMine } from "@/src/utils/coverFeed";
import { openGuardedPdf } from "@/src/utils/guardedPdf";
import { km, rand } from "../format";
import { useVehicleSupport } from "../dealerDialogContext";
import { useDeskBack } from "../trading-desk/useDeskBack";
import { body, TYPE } from "../fonts";
import { Page, PhoneHead } from "../Page";
import { PhoneHeader } from "../Phone";
import { Sheet } from "../Sheet";
import type { FeedOpening } from "./AppDetail";
import { C, LAYOUT, nativeApp, useDesk } from "../tokens";
import { TrustReportButton } from "../TrustReportButton";
import { useNow } from "../useNow";
import { Back, Btn, Callout, Panel, Row, Rows, Tag } from "../ui";
import { conditionLabel, serviceLabel } from "../vehicle/model";
import { ListingsSheet, ReportSheet } from "../vehicle/Sheets";
import { SiteButtons } from "../vehicle/Tabs";
import { useMarket } from "../vehicle/useMarket";
import { CoverCarDesktop } from "./CoverCarDesktop";
import { TrustReportSheet } from "../TrustReportSheet";
import { ConditionService, Identity, MileageIndicator, Recalls, Recon, TuValues } from "./DetailSections";
import { timeLeft } from "./filters";
import { carTitle, CoverAction, Gallery } from "./OpenCar";
import { useCarDetail, type CarDetail } from "./useCarDetail";

const sand = [TYPE.textSm, { color: C.sand }];

/** The Give cover queue's car ids, for Previous / Next (app.js vCover's bar). Empty until loaded, or on a failure.
 *  Held by the route (app/(app)/cover/[id]), above the page, so it loads once per user and dealership. */
export function useQueue(scope: string) {
  const [queue, setQueue] = useState<{ scope: string; ids: string[] }>({ scope, ids: [] });
  useEffect(() => {
    let live = true;
    apiFetch("/api/cover/submissions")
      .then((r: any) => { if (live) setQueue({ scope, ids: (r?.submissions ?? []).map((c: any) => c.id) }); })
      .catch(() => {}); // Previous / Next simply don't show: the car itself loads on its own
    return () => { live = false; };
  }, [scope]);
  return queue.scope === scope ? queue.ids : []; // another scope's list never shows while this one loads
}

/** A report the seller ordered, as a PDF the server builds for this agent (vehicle_reports: the agent's own copy),
 *  through the shared guarded delivery (src/utils/guardedPdf): only while this opening is still the page and the
 *  session it started in holds; a blocked tab or a refusal says so, a dropped answer says nothing. Called from the press. */
function openReport(sub: any, type: string, isCurrent: () => boolean) {
  void openGuardedPdf(`/api/submissions/${encodeURIComponent(sub.id)}/reports/${encodeURIComponent(type)}.pdf`,
    `${type}_${sub.reference || sub.vin || sub.id}.pdf`, "view", { isCurrent, title: "VIN report" })
    .catch((e) => { if (isCurrent()) toast.error("Couldn't open the report", e); });
}

/** The server's answer to an owner on a cover link (routes/cover: get_cover_submission): their own car opens as theirs. */
const OWN_STOCK = "You cannot cover your own stock.";

/** app.js vinSheet: the VIN reports the seller ordered; a finished one opens as its PDF. Nothing is ordered here. */
function ReportsSheet({ open, onClose, d, onView, onTrustReport }: {
  open: boolean; onClose: () => void; d: CarDetail; onView: (r: any) => void; onTrustReport: () => void;
}) {
  const sub = d.sub;
  return (
    <Sheet open={open} onClose={onClose} title="VIN-linked reports" testID="reports-sheet" accent={C.sky} icon="vinReports"
      actions={<Btn block label="Close" onPress={onClose} />}>
      <View style={{ gap: 8 }}>
        <Text style={sand}>{[carTitle(sub), sub?.vin].filter(Boolean).join(" · ")}</Text>
        {d.hasTrustReport ? (
          <View style={s.trustReportEntry}>
            <TrustReportButton preview waiting={d.historyArriving} testID="vin-open-trust-report" onPress={onTrustReport} />
            <Text style={sand}>The full report includes the available VIN-linked findings.</Text>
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
        ) : <Text style={sand}>{"The seller hasn't ordered any VIN reports."}</Text>}
      </View>
    </Sheet>
  );
}

function CoverStatus({ d }: { d: CarDetail }) {
  const mine = d.mine;
  if (!d.canPlace) return <Tag label="No longer in the live feed" tone="dim" />;
  if (mine?.status === "cancelled") return <Tag label="Cancelled · vehicle condition changed" />;
  if (mine?.status === "declined") return <Tag label={`Declined ${rand(mine.price_zar)} · give another price`} />;
  if (mine) return <Tag label={`You covered ${rand(mine.price_zar)}`} tone="green" />;
  return <Tag label="Waiting for your cover" />;
}

/** The title and its line (app.js vCover's P_top): where it stands for you, mileage, condition, service, where, the
 *  reference and how long it stays in the live feed. */
function Title({ d, now }: { d: CarDetail; now: number }) {
  const sub = d.sub;
  const deadline = timeLeft({ id: "", open_until: d.feedUntil ?? undefined, can_place_cover: d.canPlace }, now);
  const soon = /^\d+(h|m) left$/.test(deadline);
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>{carTitle(sub)}</Text>
      <View style={s.line}>
        <CoverStatus d={d} />
        <Text style={[TYPE.textMd, { color: C.sand, flexShrink: 1 }]}>
          {[km(sub?.mileage), conditionLabel(sub), serviceLabel(sub), sub?.dealership_province, sub?.reference].filter(Boolean).join(" · ")}
          <Text style={{ color: soon ? C.amber : C.sand }}>{` · ${deadline}`}</Text>
        </Text>
      </View>
    </View>
  );
}

/**
 * One opening of a car (`opening`: user, acting dealership and car). The route keys this page by it, so every opening
 * is a new page: its sheets, the report on show, the cover form and every request start fresh, and anything an earlier
 * opening started answers into a page that is gone (useCarDetail's writes and this page's PDFs check that).
 */
export function CoverCar({ id, opening, queue, openReportsOnLoad = false, fromDesk = false, feed }: {
  feed?: FeedOpening;
  id: string; opening: string; queue: string[]; openReportsOnLoad?: boolean; fromDesk?: boolean;
}) {
  const desk = useDesk();
  const router = useRouter();
  const backToDesk = useDeskBack(fromDesk);
  const now = useNow();
  const d = useCarDetail(id, `${opening}#car`, true);
  React.useImperativeHandle(feed?.pending, () => d.pending, [d.pending]); // Android hardware Back must honour the same write lock.
  useVehicleSupport(d.sub?.reference, "Give cover vehicle");
  const market = useMarket(d.sub, !!d.sub);
  const [listingSite, setListingSite] = useState<ListingsSite | null>(null);
  const [reportView, setReportView] = useState<"preferred" | "trust" | "vin" | null>(openReportsOnLoad ? "preferred" : null);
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
  const sub = d.sub;
  const title = carTitle(sub);
  const trustReportPath = `/api/cover/submissions/${encodeURIComponent(id)}/trust-report.pdf`;
  const trustReportFilename = `TradeAPP_Trust_Report_${sub?.reference || id}.pdf`.replace(/[^A-Za-z0-9._-]+/g, "_");
  const openNativeTrustReport = useCallback(() => {
    void openGuardedPdf(trustReportPath, trustReportFilename, "view", { isCurrent: () => alive.current, title: "Trust Report" })
      .catch(error => { if (alive.current) toast.error("Couldn't open the Trust Report", error); });
  }, [trustReportPath, trustReportFilename]);
  // While the vehicle history is still arriving the Trust Report is held (#838): a link straight to it shows the VIN
  // reports instead.
  const trustReady = d.hasTrustReport && !d.historyArriving;
  const showTrust = (reportView === "trust" && !d.historyArriving) || (reportView === "preferred" && trustReady);
  const showVin = reportView === "vin" || (reportView === "preferred" && !trustReady);
  useEffect(() => {
    if (!sub || !showTrust || Platform.OS === "web") return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setReportView(null);
      openNativeTrustReport();
    });
    return () => { active = false; };
  }, [sub, showTrust, openNativeTrustReport]);
  const at = queue.indexOf(id);
  const go = (to: string) => feed ? feed.go(to) : router.replace(fromDesk
    ? { pathname: "/cover/[id]", params: { id: to, from: "trading-desk" } } : `/cover/${to}` as never);
  const back = feed ? feed.back : fromDesk ? backToDesk : () => (router.canGoBack() ? router.back() : router.replace("/cover" as never));
  const done = (m: string) => { toast.success(m); d.retry(); feed?.reload(); }; // the page shows where the car stands now
  const declined = (m: string) => { toast.success(m); if (feed) { feed.back(); feed.reload(); } else router.replace("/cover" as never); };
  const navigation = at >= 0 && queue.length > 1 ? {
    previous: () => go(queue[(at - 1 + queue.length) % queue.length]),
    next: () => go(queue[(at + 1) % queue.length]),
    position: `${at + 1} of ${queue.length}`,
  } : null;

  const nav = (
    <View style={s.nav}>
      <Back label={fromDesk ? "Back to Trading desk" : desk ? "Back to Give cover" : "Back to all cars"} onPress={back} testID="cover-back" />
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
    const body = d.error && !ownStock ? (
      <Callout lead="Couldn't open this car" testID="cover-car-error"><Text style={sand}>{d.error}</Text><Btn small label="Retry" onPress={d.retry} style={{ marginTop: 8, alignSelf: "flex-start" }} /></Callout>
    ) : <View style={s.line} testID="cover-car-loading"><TradeAppLoading /><Text style={sand}>Loading the car…</Text></View>;
    if (!desk && nativeApp()) return (
      <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: C.void }}>
        <PhoneHeader title="Give cover" back={back} />
        <View style={{ paddingHorizontal: LAYOUT.gutter }}>{body}</View>
      </SafeAreaView>
    );
    return desk ? <Page>{nav}{body}</Page> : (
      <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: C.void }}><PhoneHead /><View style={{ paddingHorizontal: LAYOUT.gutter, gap: 16 }}>{nav}{body}</View></SafeAreaView>
    );
  }
  const app = !desk && nativeApp();
  const cover = <CoverAction app={app} takes={feed?.takes} d={d} title={title} onGiven={done} onDeclined={declined} onSkip={desk ? navigation?.next ?? back : undefined} />;
  const sheets = (
    <>
      <ReportsSheet open={showVin} onClose={() => setReportView(null)} d={d}
        onView={(r) => { setReportView(null); show(r); }} onTrustReport={() => setReportView("trust")} />
      <ReportSheet report={viewing} car={title} vin={sub?.vin} onClose={() => show(null)} onOpenPdf={(type) => openReport(sub, type, pdfFor())} />
      {listingSite ? <ListingsSheet open site={listingSite} onSite={setListingSite} onClose={() => setListingSite(null)} sub={sub} /> : null}
      {showTrust && Platform.OS === "web" ? <TrustReportSheet path={trustReportPath} filename={trustReportFilename} onClose={() => setReportView(null)} /> : null}
    </>
  );

  if (desk) {
    return (
      <>
        <CoverCarDesktop d={d} title={title} now={now} market={market} onBack={back} fromDesk={fromDesk}
          onReports={() => setReportView("vin")} onListings={site => setListingSite(site.site)} onTrustReport={() => setReportView("trust")}
          queue={navigation} status={<CoverStatus d={d} />} cover={cover} />
        {sheets}
      </>
    );
  }
  const mine = d.mine;
  const again = mine?.status === "declined" || mine?.status === "cancelled";
  if (Platform.OS === "ios" || Platform.OS === "android") {
    const { AppDetail } = require("./AppDetail") as typeof import("./AppDetail");
    const decline = d.canPlace && feed?.takes !== false && !feed?.declined && (!mine || again) ? () => {
      void d.decline().then(ok => { if (ok) declined(`Declined · ${title}`); });
    } : undefined;
    return (
      <>
        <AppDetail d={d} id={id} title={title} now={now} queue={queue} go={go} back={back} feed={feed}
          onTrust={() => setReportView("trust")} onReports={() => setReportView("vin")}
          listings={<SiteButtons sites={market} onOpen={site => setListingSite(site.site)} />}
          cover={cover} decline={decline} />
        {sheets}
      </>
    );
  }
  // The cover box is on the page, as on desktop (owner, 9 Dec 2026, #687): no bar fixed at the foot, no pop-up.
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: C.void }} testID="cover-car">
      <ScrollView contentContainerStyle={{ paddingBottom: 32 }}>
        <PhoneHead />
        <View style={{ paddingHorizontal: LAYOUT.gutter }}>{nav}</View>
        <Gallery sub={sub} title={title} height={380} thumbs={false} flat />
        <View style={s.body}>
          <Title d={d} now={now} />
          <TrustReportButton block preview waiting={d.historyArriving} testID="open-trust-report" onPress={() => setReportView("trust")} />
          {!d.canPlace ? <Callout tone="dim" lead="No longer in the live feed" testID="open-off-feed">{mine?.status === "cancelled" ? "Your cover was cancelled when the vehicle condition changed." : mine ? `${offFeedMine(again)} Your cover: ${rand(mine.price_zar)}.` : OFF_FEED}</Callout> : null}
          <Panel title="Your cover" testID="cover-panel">{cover}</Panel>
          <Identity sub={sub} columns={2} />
          <TuValues sub={sub} />
          <MileageIndicator sub={sub} />
          <ConditionService sub={sub} />
          <Recalls sub={sub} />
          <Recon sub={sub} />
          <Panel title="VIN-linked reports" right={<Text style={sand}>{d.reports.length ? `${d.reports.length} ordered by the seller` : "None ordered"}</Text>}>
            <Btn small label="See the reports" onPress={() => setReportView("vin")} style={{ alignSelf: "flex-start" }} testID="open-reports" />
          </Panel>
          <Panel title="Live listings"><SiteButtons sites={market} onOpen={site => setListingSite(site.site)} /></Panel>
        </View>
      </ScrollView>
      {sheets}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  nav: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 },
  line: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  body: { paddingHorizontal: LAYOUT.gutter, paddingTop: 16, gap: 16 },
  trustReportEntry: { gap: 8, paddingVertical: 6 },
});

