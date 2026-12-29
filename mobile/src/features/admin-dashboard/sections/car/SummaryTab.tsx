import { Linking, View } from "react-native";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import { fonts } from "@/src/theme";
import { reportCaughtWithoutDetail } from "@/src/utils/reportError";
import { Badge, Button, Card, formatRand, useAdminUi } from "@/src/features/admin-shell/ui";
import { Callout, Cols, Fact, Facts, Kv, Link, Muted, Plain, Rows, type Column } from "./parts";
import {
  archivesOn, coverFacts, fullTime, feedFacts, loadedAt, mmBadge, outcomeOf, reportRows, shortTime, tuCard,
  type Car, type CoverBook, type ReportRow,
} from "./model";

const REPORT_COLUMNS = (c: { textSecondary: string }): Column<ReportRow>[] => [
  { key: "label", label: "Report", flex: 2, render: (r) => <Plain>{r.label}</Plain> },
  { key: "state", label: "State", flex: 1, render: (r) => <Badge label={r.stateLabel} tone={r.delivered ? "ok" : r.stateLabel === "Failed" ? "danger" : "info"} /> },
  { key: "detail", label: "Result", flex: 2, render: (r) => <Text style={{ color: c.textSecondary, fontSize: 14 }}>{r.detail}</Text> },
  { key: "at", label: "When", flex: 1, align: "right", render: (r) => <Text style={{ color: c.textSecondary, fontSize: 14 }}>{r.at ? shortTime(r.at) : ""}</Text> },
];

/** Summary: what needs a look, four facts, the car's identity and timeline, and the reports on it. */
export function SummaryTab({ car, covers, now, onReports }: { car: Car; covers: CoverBook; now: number; onReports: () => void }) {
  const { c } = useAdminUi();
  const tu = tuCard(car, formatRand);
  const feed = feedFacts(car, now);
  const cf = coverFacts(covers.rows, covers.counts);
  const reports = reportRows(car);
  const place = loadedAt(car);
  const delivered = reports.filter((r) => r.delivered).length;
  const badge = mmBadge(car);
  const outcome = outcomeOf(car.deal, covers.rows);
  const identifier = (value: string | undefined) => value
    ? <Text selectable style={{ color: c.text, fontSize: 14, fontFamily: fonts.mono }}>{value}</Text>
    : "Not provided";
  const chosenCode = car.mm_code && String(car.mm_code).toUpperCase() !== "FREETEXT" ? String(car.mm_code) : null;
  const outcomeText = outcome.state === "done"
    ? [outcome.buyer, outcome.price != null ? formatRand(outcome.price) : null].filter(Boolean).join(" · ") || "Deal done"
    : outcome.state === "nodeal" ? `No deal: ${outcome.reason}` : "Not recorded yet";
  return (
    <View style={{ gap: 16 }}>
      {tu.state === "found" && tu.foundBy === "M&M code" ? (
        <Callout tone="info" title="TransUnion found this car by its M&M code">
          {tu.vinVariant ? `TransUnion matched the VIN to ${tu.vinVariant}, so the car was looked up by the M&M code of the variant picked.`
            : tu.vinMissed ? "The VIN is not on TransUnion's file, so the first lookup by VIN returned nothing."
            : "The car was looked up by the M&M code of the variant picked. What TransUnion said for the VIN was not kept with this lookup."}
        </Callout>
      ) : null}
      {tu.state !== "found" ? (
        <Callout tone="warn" title="No current TransUnion value">
          {(tu.note ?? (tu.noCarForVin ? "TransUnion has no car for this VIN. Look the car up by its M&M code." : "TransUnion has not returned a trade value for this car."))
            + (tu.state === "estimate" ? " Dealers see an estimate from the M&M code, year and model instead." : "")}
        </Callout>
      ) : null}
      {car.unseen ? (
        <Callout tone="warn" title="Vehicle unseen">The dealer has not inspected this car. Its condition is as the dealer described it, and covers are subject to view.</Callout>
      ) : null}

      <Facts>
        {covers.status === "ready" ? (
          <>
            <Fact label="Covers" value={cf.total} note={cf.note} />
            <Fact label="Highest cover" value={cf.highest ? formatRand(cf.highest.price_zar) : "None"} note={cf.highest ? cf.highest.agent_dealership_name || cf.highest.agent_name : "No open cover"} />
          </>
        ) : (
          <>
            <Fact label="Covers" value="—" note={covers.status === "failed" ? "Couldn't load the covers" : "Loading…"} />
            <Fact label="Highest cover" value="—" note={covers.status === "failed" ? "Not known" : "Loading…"} />
          </>
        )}
        <Fact label="Days left open for covers" value={feed.closed ? "Closed" : feed.left ?? "—"} small={feed.closed}
          note={feed.closed ? "No longer open for covers" : `of ${feed.chosen} chosen at loading`} />
        <Fact label="Reports" value={delivered} note={reports.length === 0 ? "none ordered" : delivered === reports.length ? "all delivered" : `${reports.length - delivered} not delivered`} />
      </Facts>
      {covers.status === "failed" ? <Link label="Load the covers again" onPress={covers.reload} testID="admin-covers-retry" /> : null}

      <Cols>
        <Card title="Identity">
          <Kv
            rows={[
              ["VIN", identifier(car.vin)],
              ["Engine number", identifier(car.engine_number)],
              ["Registration", identifier(car.license_number)],
              ["M&M code chosen", chosenCode ? (
                <View style={{ flexDirection: "row", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  {identifier(chosenCode)}
                  {badge?.kind === "matches" ? <Badge label="matches TransUnion" tone="ok" testID="admin-mm-matches" /> : null}
                  {badge?.kind === "differs" ? <Badge label={`differs from TransUnion's ${badge.tuCode}`} tone="warn" testID="admin-mm-differs" /> : null}
                </View>
              ) : "None chosen"],
              ["Body · fuel · gearbox", [car.body_type, car.fuel_type, car.transmission].filter(Boolean).join(" · ") || "Not provided"],
              ["Year registered · built", [car.year_registered ?? car.year, car.year_of_production].filter(Boolean).join(" · ") || "Not provided"],
            ]}
          />
        </Card>
        <Card title="Timeline">
          <Kv
            rows={[
              ["Loaded", fullTime(car.submitted_at ?? car.created_at)],
              ["Loaded from", place.map ? (
                <View style={{ flexDirection: "row", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  {identifier(place.text)}
                  <Link label="Open map" testID="admin-loaded-map"
                    onPress={() => { Linking.openURL(place.map!).catch(reportCaughtWithoutDetail("open the map")); }} />
                </View>
              ) : place.text],
              ["Days open for covers", typeof car.feed_days === "number" ? `${car.feed_days} (dealer's choice)` : `${feed.chosen} (the usual)`],
              ["Open for covers until", feed.until ? fullTime(feed.until).split(",")[0] : "—"],
              ["Re-submitted", car.cover_relisted_at ? fullTime(car.cover_relisted_at) : "Never"],
              ["Outcome", outcomeText],
              ["Archives on", fullTime(archivesOn(car)).split(",")[0]],
            ]}
          />
        </Card>
      </Cols>

      <Card title="Reports on this car" flush actions={<Button size="small" label="Reports tab" onPress={onReports} />}>
        {reports.length ? <Rows columns={REPORT_COLUMNS(c)} rows={reports} rowKey={(r) => r.key} /> : <View style={{ padding: 16 }}><Muted>No reports were ordered for this car.</Muted></View>}
      </Card>
    </View>
  );
}
