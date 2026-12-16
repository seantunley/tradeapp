import { Text, View } from "react-native";
import FileText from "lucide-react-native/icons/file-text";
import { Badge, Button, Card, formatRand, useAdminUi } from "@/src/features/admin-shell/ui";
import ComparableListingsCard from "@/src/components/ComparableListingsCard";
import WeBuyCarsListingsCard from "@/src/components/WeBuyCarsListingsCard";
import { formatReportName } from "@/src/features/admin-dashboard/helpers";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";
import { useAdminPdfOpener } from "@/src/features/admin-dashboard/hooks/useAdminPdfOpener";
import { Chip, Chips, Cols, Fact, Facts, Kv, Muted, Plain, Rows, type Column } from "./parts";
import { claimsOf, fullTime, optionsOf, ownershipState, ownershipSummary, serviceOf, shortTime, type Car } from "./model";

type Screen = Pick<WebAdminDashboardVM, "selected">;
type Doc = "report" | "original" | "certificate";
const QUERY: Record<Doc, string> = { report: "", original: "&original=1", certificate: "&certificate=1" };

type Owner = ReturnType<typeof ownershipSummary>["timeline"][number] & { n: number };
const OWNER_COLUMNS: Column<Owner>[] = [
  { key: "n", label: "#", width: 40, render: (o) => <Plain>{o.n}</Plain> },
  { key: "name", label: "Name", flex: 3, render: (o) => <Plain>{o.name || "Name not on record"}</Plain> },
  { key: "kind", label: "Status", flex: 1, render: (o) => <Plain>{o.kind === "current" ? "Current" : o.kind === "previous" ? "Previous" : "—"}</Plain> },
  { key: "role", label: "Type", flex: 1, render: (o) => <Plain>{o.role === "title_holder" ? "Title holder" : o.role === "owner" ? "Owner" : "—"}</Plain> },
  { key: "date", label: "Date", flex: 1, render: (o) => <Plain>{o.date_iso ? fullTime(o.date_iso).split(",")[0] : "—"}</Plain> },
];

/**
 * The car's ownership (CarTrust) report (#468): its state, the owners with names, status, type and date (never ID
 * numbers or contact details), TradeAPP's report as the dealer gets it, and the supplier's original and certificate
 * when stored, which only admins may open (#390, #471). One open at a time; an open begun for one car never shows
 * after the admin moves to another, leaves the screen or signs out (#469 review).
 */
export function OwnershipCard({ screen }: { screen: Screen }) {
  const { c } = useAdminUi();
  const { selected } = screen;
  const { opening, open: openPdf } = useAdminPdfOpener(selected?.id);
  if (!selected) return null;
  const report = (selected as Car).reports?.kredo_cartrust ?? null;
  const state = ownershipState(report);
  const sum = ownershipSummary(report);
  // Called in the click itself: the new tab is reserved before anything is awaited.
  const open = (which: Doc) => openPdf(which,
    `/api/kredo/cartrust/pdf/${encodeURIComponent(selected.id)}?t=${Date.now()}${QUERY[which]}`,
    "Couldn't open the ownership report");
  const owners: Owner[] = sum.timeline.map((o, i) => ({ ...o, n: i + 1 }));
  const times = [report?.ordered_at ? `Ordered ${fullTime(report.ordered_at)}` : null, report?.completed_at ? `delivered ${fullTime(report.completed_at)}` : null].filter(Boolean);
  const none = sum.status === "no_record" ? "No ownership record was returned." : sum.status === "not_included" ? "Ownership history is not part of this report."
    : sum.status === "pending" ? "The owners query is still pending." : sum.sealed ? "The owner list is stored sealed and is not sent with the car; open the report to read it." : "Owner details could not be read; open the report.";
  return (
    <Card
      title="Ownership report"
      description="Dealers see names, dates and status; ID numbers and contact details stay hidden"
      testID="admin-ownership-report"
      actions={<Badge label={state.label} tone={state.tone} testID="admin-ownership-status" />}
    >
      <View style={{ gap: 14 }}>
        {state.ready ? (
          <Facts>
            <Fact label="Owners on record" value={sum.count != null ? `${sum.atLeast ? "At least " : ""}${sum.count}` : "—"} />
            <Fact label="Last change" value={sum.lastChange ? fullTime(sum.lastChange).split(",")[0] : "—"} small />
            <Fact label="Finance, police and microdot" value="In the report" note="Not read into the car's record" small />
          </Facts>
        ) : null}
        {state.ready && owners.length ? <View style={{ marginHorizontal: -18 }}><Rows columns={OWNER_COLUMNS} rows={owners} rowKey={(o) => String(o.n)} /></View> : null}
        {state.ready && !owners.length ? <Muted>{none}</Muted> : null}
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          {times.length ? <Text style={{ color: c.textSecondary, fontSize: 13 }}>{times.join(" · ")}</Text> : null}
          <View style={{ flex: 1 }} />
          {state.ready ? (
            <>
              <Button label="Open report" icon={FileText} variant="primary" size="small" onPress={() => open("report")}
                loading={opening === "report"} disabled={!!opening} testID="admin-ownership-open" />
              {report?.has_original_pdf ? (
                <Button label="Original PDF (admin only)" size="small" onPress={() => open("original")}
                  loading={opening === "original"} disabled={!!opening} testID="admin-ownership-original" />
              ) : (
                <Text style={{ fontSize: 13, color: c.textSecondary }} testID="admin-ownership-no-original">
                  {"The supplier's original PDF isn't stored for this report."}
                </Text>
              )}
              {report?.has_certificate ? (
                <Button label="Certificate (admin only)" size="small" onPress={() => open("certificate")}
                  loading={opening === "certificate"} disabled={!!opening} testID="admin-ownership-certificate" />
              ) : null}
            </>
          ) : null}
        </View>
      </View>
    </Card>
  );
}

/** Every VIN report ordered for the car, each delivered one opening the PDF the dealer gets (#487). */
export function OrderedReports({ screen }: { screen: Screen }) {
  const { selected } = screen;
  const { opening, open } = useAdminPdfOpener(selected?.id);
  const orders: Car[] = Array.isArray((selected as Car | null)?.report_orders) ? (selected as Car).report_orders : [];
  if (!selected || !orders.length) return null;
  const columns: Column<Car>[] = [
    { key: "name", label: "Report", flex: 2, render: (r) => <Plain>{r.name || formatReportName(r.type)}</Plain> },
    { key: "state", label: "State", flex: 1, render: (r) => <Badge label={String(r.status || "pending")} tone={r.status === "delivered" || r.status === "completed" ? "ok" : r.status === "failed" ? "danger" : "info"} /> },
    { key: "at", label: "Ordered", flex: 1, render: (r) => <Plain>{r.ordered_at ? shortTime(r.ordered_at) : ""}</Plain> },
    { key: "open", label: "", flex: 1, align: "right", render: (r) => (r.status === "delivered" && r.type ? (
      <Button label="Open" size="small" testID={`admin-report-open-${r.type}`} loading={opening === r.type} disabled={!!opening}
        onPress={() => open(r.type, `/api/submissions/${encodeURIComponent(selected.id)}/reports/${encodeURIComponent(r.type)}.pdf?t=${Date.now()}`,
          `Couldn't open ${r.name || formatReportName(r.type)}`)} />
    ) : null) },
  ];
  return <Card title="Ordered reports" description="Every report ordered for this car" flush testID="admin-ordered-reports"><Rows columns={columns} rows={orders} rowKey={(r) => String(r.id ?? r.type)} /></Card>;
}

/** Market analysis (admin may say AI), the tyre estimate, and the links to the live listings. */
export function MarketCard({ screen }: { screen: Pick<WebAdminDashboardVM, "selected" | "analysing" | "handleAnalyse" | "estimatingTyres" | "handleTyreEstimate"> }) {
  const { selected, analysing, handleAnalyse, estimatingTyres, handleTyreEstimate } = screen;
  const { c } = useAdminUi();
  if (!selected) return null;
  const car = selected as Car;
  const ma = car.market_analysis;
  const a = ma?.analysis;
  // Over 30 days old: still shown, with a note to refresh (owner, 8 Dec 2026; never re-run on its own). The server
  // decides (routes/submission_ai.mark_aged, with `age_days`), so the cockpit, the car page and the PDF agree.
  const aged = !!a && !!ma?.aged;
  const tyres = car.tyre_estimate?.estimate;
  const recalls = Array.isArray(car.vehicle_insights?.recalls) ? car.vehicle_insights.recalls.length : null;
  return (
    <Card
      title="Market analysis (AI)"
      testID="admin-market-analysis"
      actions={(
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Button size="small" testID="admin-analyse-button" label={ma ? "Refresh" : "Analyse"} loading={analysing} onPress={handleAnalyse} />
          <Button size="small" testID="admin-tyre-estimate-button" label={car.tyre_estimate ? "Refresh tyres" : "Estimate tyres"} loading={estimatingTyres} onPress={handleTyreEstimate} />
        </View>
      )}
    >
      <View style={{ gap: 12 }}>
        {aged ? (
          <Text style={{ color: c.warn, fontSize: 13 }} testID="admin-analysis-aged">
            {`Made ${ma?.age_days ?? "over 30"} days ago. Over 30 days, the adverts and TransUnion values it rests on ` +
              "may have moved: click REFRESH for a current estimate (one paid AI call; it is never re-run on its own)."}
          </Text>
        ) : null}
        {a ? (
          <>
            <Facts>
              {a.estimated_market_range_zar ? <Fact label="Typical market value" value={formatRand(a.estimated_market_range_zar.typical)} small
                note={`${formatRand(a.estimated_market_range_zar.low)} to ${formatRand(a.estimated_market_range_zar.high)}`} /> : null}
              {a.trade_price_estimate_zar ? <Fact label="Trade estimate" value={formatRand(a.trade_price_estimate_zar)} small /> : null}
              {a.retail_price_estimate_zar ? <Fact label="Retail estimate" value={formatRand(a.retail_price_estimate_zar)} small /> : null}
              {tyres?.total_replacement_estimate_zar ? <Fact label="Tyre estimate" value={formatRand(tyres.total_replacement_estimate_zar)} small /> : null}
              {recalls != null ? <Fact label="Recalls found" value={recalls} small /> : null}
            </Facts>
            {a.listings_summary ? <Muted>{a.listings_summary}</Muted> : null}
            {Array.isArray(a.key_factors) && a.key_factors.length ? <Chips>{a.key_factors.map((f: string) => <Chip key={f} label={f} />)}</Chips> : null}
            <Muted>
              {ma?.generated_at ? `Made ${fullTime(ma.generated_at)} from the car's current details. ` : ""}Dealers see this as &quot;Market estimate&quot;, never as AI.
            </Muted>
          </>
        ) : (
          <Muted>
            {ma?.outdated
              ? "This estimate is out of date (made by an older method) and is no longer shown. Click REFRESH to get a current estimate."
              : "Click ANALYSE for a market estimate from the vehicle's details, TransUnion values and live adverts on AutoTrader and WeBuyCars."}
          </Muted>
        )}
        {tyres?.notes ? <Muted>{tyres.notes}</Muted> : null}
        <View testID="admin-compare-listings" style={{ gap: 8 }}>
          <Text style={{ color: c.text, fontSize: 13, fontWeight: "700" }}>Compare live listings</Text>
          <ComparableListingsCard make={car.make_name} model={car.model_name} derivative={car.derivative_name} fuelType={car.fuel_type}
            transmission={car.transmission} year={car.year_of_production ?? car.year}
            yearFrom={car.variant_manufacture_range?.min ?? null} yearTo={car.variant_manufacture_range?.max ?? null} />
          <WeBuyCarsListingsCard make={car.make_name} model={car.model_name} derivative={car.derivative_name} fuelType={car.fuel_type}
            transmission={car.transmission} year={car.year_of_production ?? car.year}
            yearFrom={car.variant_manufacture_range?.min ?? null} yearTo={car.variant_manufacture_range?.max ?? null} />
        </View>
      </View>
    </Card>
  );
}

/** Reports: ownership, accident and claim history, service history, factory options, market analysis. */
export function ReportsTab({ screen }: { screen: WebAdminDashboardVM }) {
  const car = screen.selected as Car;
  const claims = claimsOf(car);
  const svc = serviceOf(car);
  const opts = optionsOf(car);
  return (
    <View style={{ gap: 16 }}>
      <OwnershipCard screen={screen} />
      <Cols>
        <Card title="Accident and claim history">
          {claims.claims != null ? (
            <Kv rows={[
              ["Claims", claims.claims ? `${claims.claims} claim record${claims.claims === 1 ? "" : "s"} on file` : "None found"],
              ["Delivered", claims.fetchedAt ? fullTime(claims.fetchedAt) : "—"],
              ["Source", "Kredo VIN history"],
            ]} />
          ) : <Muted>Not ordered for this car.</Muted>}
        </Card>
        <Card title="Land Rover / Jaguar service history">
          {svc ? (
            <Kv rows={[
              ["Services", String(svc.count)],
              ["Last", svc.lastDate ? `${svc.lastDate}${svc.lastKm ? ` at ${svc.lastKm}` : ""}` : "—"],
              ["Open campaigns", svc.alerts ? String(svc.alerts) : "None"],
              ["Source", "JLR OSH"],
            ]} />
          ) : <Muted>Not ordered for this car.</Muted>}
        </Card>
      </Cols>
      <Card title="Factory options" description={opts ? `${opts.total} option${opts.total === 1 ? "" : "s"} · ${opts.source}${opts.at ? ` · delivered ${fullTime(opts.at)}` : ""}` : undefined}>
        {opts ? (
          opts.list.length ? <Chips>{opts.list.slice(0, 40).map((o, i) => <Chip key={`${o}-${i}`} label={o} />)}{opts.list.length > 40 ? <Chip label={`+${opts.list.length - 40} more`} /> : null}</Chips>
            : <Muted>No factory options were returned for this VIN.</Muted>
        ) : <Muted>Not ordered for this car.</Muted>}
      </Card>
      <MarketCard screen={screen} />
      <OrderedReports screen={screen} />
    </View>
  );
}
