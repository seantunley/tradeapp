/**
 * The car page for a covering dealer (Car Feed #621, app.js vCover, desktop.css `.cv-top` `.cv-three`): the car as a
 * cover agent may see it (core/cover_view, through /api/cover/submissions/{id}) and the cover form, never the owner's
 * actions. Desktop: back and Previous / Next over the photos, the title, the TransUnion strip with the live listings
 * and the seller's VIN reports, beside Your cover, Identity and Mileage; then condition, recon and recalls. Phone: the
 * same sections in one column, with the cover box on the page under the title (owner, 9 Dec 2026, #687). A car out of the
 * live feed is read-only (#454).
 */
import React, { useEffect, useRef, useState } from "react";
import { Image, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { OFF_FEED, offFeedMine } from "@/src/utils/coverFeed";
import { openGuardedPdf } from "@/src/utils/guardedPdf";
import { carValues, valueLabel } from "@/src/features/vehicle/tuAnswer";
import { EstimateTag } from "../InfoTip";
import { dayMonth, km, rand, randK } from "../format";
import { body, heading, mono, TYPE } from "../fonts";
import { Page, PhoneHead } from "../Page";
import { Sheet } from "../Sheet";
import { TransUnionLogo } from "../TransUnionLogo";
import { C, LAYOUT, useDesk } from "../tokens";
import { useNow } from "../useNow";
import { Back, Btn, Callout, Panel, Row, Rows, TabsBar, Tag } from "../ui";
import { conditionLabel, serviceLabel } from "../vehicle/model";
import { ReportSheet } from "../vehicle/Sheets";
import { countText, useMarket, type SiteSummary } from "../vehicle/useMarket";
import { ConditionService, Identity, Listings, LOGOS, MileageIndicator, Recalls, Recon, TuValues } from "./DetailSections";
import { timeLeft } from "./filters";
import { carTitle, CoverAction, Gallery } from "./OpenCar";
import { useCarDetail, type CarDetail } from "./useCarDetail";

const sand = [TYPE.textSm, { color: C.sand }];
const detailTabs = [{ key: "condition", label: "Condition & recon" }, { key: "market", label: "Market" }, { key: "reports", label: "Reports" }];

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
function ReportsSheet({ open, onClose, d, onView }: { open: boolean; onClose: () => void; d: CarDetail; onView: (r: any) => void }) {
  const sub = d.sub;
  return (
    <Sheet open={open} onClose={onClose} title="VIN-linked reports" testID="reports-sheet"
      actions={<Btn block label="Close" onPress={onClose} />}>
      <View style={{ gap: 8 }}>
        <Text style={sand}>{[carTitle(sub), sub?.vin].filter(Boolean).join(" · ")}</Text>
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

/** `.sitebtn`: a listing site's logo, name, how many exact matches and their median asking price. Read only: no listing
 *  link is approved for cover agents yet (review #234). */
function SiteCard({ x }: { x: SiteSummary }) {
  return (
    <View style={s.site}>
      <Image source={LOGOS[x.site]} style={s.logo} resizeMode="cover" accessibilityIgnoresInvertColors />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[heading(600), { fontSize: 24, lineHeight: 26, color: C.white, textTransform: "none" }]}>{x.label}</Text>
        <Text style={sand}>{x.loading ? "Looking…" : x.count != null ? countText(x) : "No figures yet"}</Text>
        {x.price ? <Text style={sand}>{`median ${randK(x.price)}`}</Text> : null}
      </View>
    </View>
  );
}

/** desktop.css `.tu-strip`: the TransUnion values in a row, the live listings, when they were read and the reports. */
function TuStrip({ sub, sites, reports, onReports }: { sub: any; sites: SiteSummary[]; reports: number; onReports: () => void }) {
  const v = carValues(sub); // TransUnion's, or the estimate, labelled as one (#704)
  const cells: [string, string, boolean][] = [["M&M code", sub?.tu_values_mm_code ?? sub?.mm_code ?? "—", true],
    ["New list price", rand(sub?.tu_values_list_price), false], [valueLabel("trade", v.estimate), rand(v.trade), false],
    [valueLabel("retail", v.estimate), rand(v.retail), false]];
  return (
    <View style={s.strip} testID="tu-strip">
      <View style={s.stripRow}>
        <View style={[s.cell, { flex: 0.9 }]}>
          <TransUnionLogo height={18} color={C.white} />
          <Text style={sand}>Vehicle values</Text>
          {v.estimate ? <View testID="tu-strip-estimate" style={{ zIndex: 2 }}><EstimateTag answered={v.answered} /></View> : null}
        </View>
        {cells.map(([k, v, code]) => (
          <View key={k} style={[s.cell, s.cellLine]}>
            <Text style={sand}>{k}</Text>
            <Text style={code ? [mono, { fontSize: 24, lineHeight: 30, color: C.white }] : [heading(600), { fontSize: 28, lineHeight: 30, color: C.white }]}>{v}</Text>
          </View>
        ))}
      </View>
      <View style={[s.stripPad, s.lineTop]}>
        <Text style={sand}>Live listings</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
          {sites.map((x) => <View key={x.site} style={{ flexGrow: 1, flexBasis: 200 }}><SiteCard x={x} /></View>)}
        </View>
      </View>
      <View style={[s.stripPad, s.lineTop, { flexDirection: "row", alignItems: "center", justifyContent: "space-between" }]}>
        <Text style={sand}>{sub?.tu_values_fetched_at ? `Updated ${dayMonth(sub.tu_values_fetched_at)}` : ""}</Text>
        <Btn small icon="vinReports" label={`VIN reports · ${reports}`} onPress={onReports} testID="open-reports" />
      </View>
    </View>
  );
}

/** The title and its line (app.js vCover's P_top): where it stands for you, mileage, condition, service, where, the
 *  reference and how long it stays in the live feed. */
function Title({ d, now }: { d: CarDetail; now: number }) {
  const sub = d.sub;
  const mine = d.mine;
  const left = timeLeft({ id: "", open_until: d.feedUntil ?? undefined }, now).replace(/ left$/, "");
  const soon = /^\d+h$/.test(left);
  const tag = !d.canPlace ? <Tag label="No longer in the live feed" tone="dim" />
    : mine && mine.status !== "declined" ? <Tag label={`You covered ${rand(mine.price_zar)}`} tone="green" />
      : mine ? <Tag label={`Declined ${rand(mine.price_zar)} · give another price`} /> : <Tag label="Waiting for your cover" />;
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>{carTitle(sub)}</Text>
      <View style={s.line}>
        {tag}
        <Text style={[TYPE.textMd, { color: C.sand, flexShrink: 1 }]}>
          {[km(sub?.mileage), conditionLabel(sub), serviceLabel(sub), sub?.dealership_province, sub?.reference].filter(Boolean).join(" · ")}
          {d.canPlace && left ? <Text style={{ color: soon ? C.amber : C.sand }}>{` · leaves the live feed in ${left}`}</Text> : null}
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
export function CoverCar({ id, opening, queue, initialTab = "market" }: {
  id: string; opening: string; queue: string[]; initialTab?: "market" | "reports";
}) {
  const desk = useDesk();
  const { width } = useWindowDimensions();
  const router = useRouter();
  const now = useNow();
  const d = useCarDetail(id, `${opening}#car`);
  const market = useMarket(d.sub, !!d.sub);
  const [reports, setReports] = useState(false);
  const [tab, setTab] = useState<string>(initialTab);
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
  const at = queue.indexOf(id);
  const go = (to: string) => router.replace(`/cover/${to}` as never);
  const back = () => (router.canGoBack() ? router.back() : router.replace("/cover" as never));
  const done = (m: string) => { toast.success(m); d.retry(); }; // the page shows where the car stands now
  const declined = (m: string) => { toast.success(m); router.replace("/cover" as never); };

  const nav = (
    <View style={s.nav}>
      <Back label={desk ? "Back to Give cover" : "Back to all cars"} onPress={back} testID="cover-back" />
      {at >= 0 && queue.length > 1 ? (
        <View style={s.line}>
          <Btn small label="Previous" onPress={() => go(queue[(at - 1 + queue.length) % queue.length])} testID="cover-prev" />
          <Btn small label="Next" onPress={() => go(queue[(at + 1) % queue.length])} testID="cover-next" />
          <Text style={sand}>{`${at + 1} of ${queue.length}`}</Text>
        </View>
      ) : null}
    </View>
  );
  if (!sub) {
    const body = d.error && !ownStock ? (
      <Callout lead="Couldn't open this car" testID="cover-car-error"><Text style={sand}>{d.error}</Text><Btn small label="Retry" onPress={d.retry} style={{ marginTop: 8, alignSelf: "flex-start" }} /></Callout>
    ) : <Text style={sand} testID="cover-car-loading">Loading the car…</Text>;
    return desk ? <Page>{nav}{body}</Page> : (
      <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: C.void }}><PhoneHead /><View style={{ paddingHorizontal: LAYOUT.gutter, gap: 16 }}>{nav}{body}</View></SafeAreaView>
    );
  }
  const cover = <CoverAction d={d} title={title} onGiven={done} onDeclined={declined} compact={desk} />;
  const sheets = (
    <>
      <ReportsSheet open={reports} onClose={() => setReports(false)} d={d} onView={(r) => { setReports(false); show(r); }} />
      <ReportSheet report={viewing} car={title} vin={sub?.vin} onClose={() => show(null)} onOpenPdf={(type) => openReport(sub, type, pdfFor())} />
    </>
  );

  if (desk) {
    const twoColumns = width >= 1120;
    return (
      <Page testID="cover-car">
        {nav}
        <Title d={d} now={now} />
        <View style={[s.top, !twoColumns && { flexDirection: "column" }]}>
          <View style={{ flex: 1, minWidth: 0, gap: 12, alignSelf: "stretch" }}>
            <Gallery sub={sub} title={title} height={twoColumns ? 300 : 245} />
            <Identity sub={sub} columns={2} />
          </View>
          <View style={[s.actionColumn, twoColumns && { width: 335, alignSelf: "flex-start" }]}>
            <Panel title="Your cover" testID="cover-panel">{cover}</Panel>
            <MileageIndicator sub={sub} />
          </View>
        </View>
        <TabsBar tabs={detailTabs} value={tab} onChange={setTab} label="Vehicle information" />
        {tab === "condition" ? (
          <View style={s.three}>
            <View style={s.third}><ConditionService sub={sub} /></View>
            <View style={s.third}><Recon sub={sub} /></View>
            <View style={s.third}><Recalls sub={sub} /></View>
          </View>
        ) : tab === "market" ? <TuStrip sub={sub} sites={market} reports={d.reports.length} onReports={() => setReports(true)} />
          : <Panel title="VIN-linked reports">
            <Text style={sand}>{d.reports.length ? `${d.reports.length} ordered by the seller` : "No reports ordered by the seller."}</Text>
            <Btn small label="See the reports" onPress={() => setReports(true)} style={{ alignSelf: "flex-start" }} testID="open-reports" />
          </Panel>}
        {sheets}
      </Page>
    );
  }
  const mine = d.mine;
  const again = mine?.status === "declined";
  // The cover box is on the page, as on desktop (owner, 9 Dec 2026, #687): no bar fixed at the foot, no pop-up.
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: C.void }} testID="cover-car">
      <ScrollView contentContainerStyle={{ paddingBottom: 32 }}>
        <PhoneHead />
        <View style={{ paddingHorizontal: LAYOUT.gutter }}>{nav}</View>
        <Gallery sub={sub} title={title} height={380} thumbs={false} flat />
        <View style={s.body}>
          <Title d={d} now={now} />
          {!d.canPlace ? <Callout tone="dim" lead="No longer in the live feed" testID="open-off-feed">{mine ? `${offFeedMine(again)} Your cover: ${rand(mine.price_zar)}.` : OFF_FEED}</Callout> : null}
          <Panel title="Your cover" testID="cover-panel">{cover}</Panel>
          <Identity sub={sub} columns={2} />
          <TuValues sub={sub} />
          <MileageIndicator sub={sub} />
          <ConditionService sub={sub} />
          <Recalls sub={sub} />
          <Recon sub={sub} />
          <Panel title="VIN-linked reports" right={<Text style={sand}>{d.reports.length ? `${d.reports.length} ordered by the seller` : "None ordered"}</Text>}>
            <Btn small label="See the reports" onPress={() => setReports(true)} style={{ alignSelf: "flex-start" }} testID="open-reports" />
          </Panel>
          <Listings sites={market} />
        </View>
      </ScrollView>
      {sheets}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  nav: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 },
  line: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  top: { flexDirection: "row", alignItems: "flex-start", gap: 14 },
  actionColumn: { gap: 14, alignSelf: "stretch" },
  three: { flexDirection: "row", flexWrap: "wrap", alignItems: "stretch", gap: 14 },
  third: { flexGrow: 1, flexBasis: 260, minWidth: 0 },
  body: { paddingHorizontal: LAYOUT.gutter, paddingTop: 16, gap: 16 },
  strip: { borderWidth: 1, borderColor: C.mist, borderRadius: 14, backgroundColor: C.ink, overflow: "hidden" },
  stripRow: { flexDirection: "row", flexWrap: "wrap" },
  stripPad: { paddingVertical: 16, paddingHorizontal: 20, gap: 10 },
  cell: { flex: 1, minWidth: 130, paddingVertical: 18, paddingHorizontal: 20, gap: 6 },
  cellLine: { borderLeftWidth: 1, borderLeftColor: C.mist },
  lineTop: { borderTopWidth: 1, borderTopColor: C.mist },
  site: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, paddingHorizontal: 12, borderWidth: 1, borderColor: C.mist, borderRadius: 12, backgroundColor: C.void },
  logo: { width: 36, height: 36, borderRadius: 8, backgroundColor: C.white },
});

