/**
 * VIN reports (Car Feed #482, prototype `#vin`: app.js vVin, desktop.css `.vin-two`). Desktop: the reports table with
 * its search beside the New VIN report form (400 wide), filling the window. Phone: title, search, the reports as
 * cards, then the form. Reports are the dealer's own orders; a missing field is said under that field only.
 */
import React, { useState } from "react";
import { Platform, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { heading, TYPE } from "../fonts";
import { dayMonthYear } from "../format";
import { NavIcon } from "../NavIcon";
import { Columns, Main, Page, PageHead, Rail } from "../Page";
import { Select } from "../submit/controls";
import { DTable, type Col } from "../Table";
import { C, radius, railWidth, useDesk } from "../tokens";
import { Btn, Callout, Chip, Chips, Empty, Field, Labelled, Panel, Tag } from "../ui";
import { useScopeKey } from "../useScopeKey";
import { GAP_FIELD, matching, statusOf, type Order } from "./model";
import { useVinReports, type VinReports } from "./useVinReports";
import { withoutSource } from "@/src/utils/dataSources";

const SUB = "Accident & claim history, ownership and spec reports, linked to the VIN.";
const sand = [TYPE.textSm, { color: C.sand }];

const reportOf = (o: Order) => o.report_label || o.report_type || "Report";
const failText = (o: Order) => (o.status === "failed" && o.error ? withoutSource(o.error, "The report couldn't be completed.") : null);

function Pdf({ o, v }: { o: Order; v: VinReports }) {
  if (o.status !== "completed") return null;
  return <Btn small label="Download PDF" onPress={() => v.download(o)} testID={`vin-pdf-${o.id}`} accessibilityLabel={`Download the ${reportOf(o)} PDF for ${o.vin ?? "this VIN"}`} />;
}

/** `.dtab` columns: Car and VIN, Report (ordered on), Status, Download PDF. */
const columns = (v: VinReports): Col<Order>[] => [
  { key: "car", label: "Car and VIN", flex: 1.3, render: (o) => (
    <View style={{ minWidth: 0 }}>
      <Text numberOfLines={1} style={[heading(600), { fontSize: 16, lineHeight: 18, marginBottom: 2, color: C.white }]}>{o.make || "Vehicle"}</Text>
      <Text style={sand}>{o.vin}</Text>
    </View>
  ) },
  { key: "report", label: "Report", flex: 1.1, render: (o) => (
    <View style={{ minWidth: 0 }}>
      <Text style={[TYPE.textSm, { color: C.white }]}>{reportOf(o)}</Text>
      {o.ordered_at ? <Text style={sand}>{`Ordered ${dayMonthYear(o.ordered_at)}`}</Text> : null}
      {failText(o) ? <Text style={[TYPE.textSm, { color: C.red }]}>{failText(o)}</Text> : null}
    </View>
  ) },
  { key: "status", label: "Status", width: 96, render: (o) => <Tag {...statusOf(o)} /> },
  { key: "pdf", label: "", width: 130, align: "right", render: (o) => <Pdf o={o} v={v} /> },
];

/** `.rcard`: one report on the phone. */
function Card({ o, v, last }: { o: Order; v: VinReports; last: boolean }) {
  return (
    <View style={[s.card, !last && s.line]} testID={`vin-order-${o.id}`}>
      <View style={s.cardInfo}>
        <Text style={[TYPE.displaySm, { color: C.white }]}>{o.make || "Vehicle"}</Text>
        <Text style={sand}>{[o.vin, reportOf(o), o.ordered_at && dayMonthYear(o.ordered_at)].filter(Boolean).join(" · ")}</Text>
        {failText(o) ? <Text style={[TYPE.textSm, { color: C.red }]}>{failText(o)}</Text> : null}
      </View>
      <View style={s.cardEnd}><Tag {...statusOf(o)} /><Pdf o={o} v={v} /></View>
    </View>
  );
}

function Reports({ v, q, desk }: { v: VinReports; q: string; desk: boolean }) {
  const shown = matching(v.orders, q);
  const none = q.trim() ? "No reports match. Try a make or part of the VIN." : "No reports yet. Order your first one with New VIN report.";
  return (
    <>
      {v.refreshError ? (
        <Callout lead="Couldn't refresh your VIN reports." testID="vin-refresh-error">
          <View style={s.inline}>
            <Text style={[TYPE.textSm, { color: C.sand, flexShrink: 1 }]}>Showing what loaded before.</Text>
            <Btn small label="Retry" onPress={v.reload} testID="vin-refresh-retry" />
          </View>
        </Callout>
      ) : null}
      {v.error ? (
        <Empty text="Couldn't load your VIN reports.">
          <Btn small label="Retry" onPress={v.reload} testID="vin-list-retry" />
        </Empty>
      ) : desk ? (
        <DTable label="Your VIN reports" columns={columns(v)} rows={shown} rowKey={(o) => o.id} testID="vin-table" style={s.hug}
          empty={v.loading ? null : <Empty text={none} />} />
      ) : (
        <View>
          {shown.map((o, i) => <Card key={o.id} o={o} v={v} last={i === shown.length - 1} />)}
          {!v.loading && !shown.length ? <Empty text={none} /> : null}
        </View>
      )}
    </>
  );
}

/** The make list: a select drawn as `.input` with its chevron on the web; the wheel sheet on iOS and Android. */
function MakeSelect({ v, bad }: { v: VinReports; bad: boolean }) {
  const desk = useDesk();
  if (Platform.OS !== "web") return <Select title="Make" value={v.make || null} options={v.makes} onChange={v.setMake} placeholder="Choose a make" testID="vin-make" />;
  return (
    <View style={{ justifyContent: "center" }}>
      {React.createElement(
        "select",
        {
          value: v.make, "data-testid": "vin-make", "aria-label": "Make", "aria-invalid": bad || undefined,
          onChange: (e: { target: { value: string } }) => e.target.value && v.setMake(e.target.value),
          style: {
            height: desk ? 44 : 52, borderRadius: desk ? 10 : radius.field, border: `1.5px solid ${bad ? C.red : C.mist}`, backgroundColor: C.ink,
            color: C.white, fontFamily: TYPE.textMd.fontFamily, fontSize: 16, padding: "0 40px 0 14px", width: "100%", minWidth: 0,
            appearance: "none", WebkitAppearance: "none", colorScheme: "dark", cursor: "pointer",
          },
        },
        <option value="" disabled>Choose a make</option>,
        ...v.makes.map((m) => <option key={m} value={m}>{m}</option>),
      )}
      <View style={s.chevron}><NavIcon name="down" size={16} color={C.white} /></View>
    </View>
  );
}

function Form({ v, desk }: { v: VinReports; desk: boolean }) {
  const at = v.gap ? GAP_FIELD[v.gap.title] : null;
  const err = (f: string) => (at === f ? v.gap!.text : undefined);
  const blurb = v.reports.find((r) => r.id === v.pick)?.blurb;
  const plate = (
    <Labelled label="Licence plate" error={err("plate")} style={desk ? { flex: 1 } : null}>
      <Field value={v.plate} onChangeText={(x) => v.setPlate(x.toUpperCase())} placeholder="e.g. CA 482-913" autoCapitalize="characters"
        autoCorrect={false} maxLength={12} testID="vin-plate" />
    </Labelled>
  );
  const mileage = (
    <Labelled label="Mileage (km)" error={err("km")} style={desk ? { flex: 1 } : null}>
      <Field value={v.km} onChangeText={(x) => v.setKm(x.replace(/\D/g, "").replace(/\B(?=(\d{3})+(?!\d))/g, " "))} placeholder="e.g. 45 000"
        keyboardType="number-pad" maxLength={9} testID="vin-km" />
    </Labelled>
  );
  return (
    <Panel title="New VIN report" testID="vin-form">
      <Labelled label="VIN" error={err("vin")}>
        {/* The VIN is kept exactly as typed or pasted (#457, review on #499): no upper-casing and no length cut here,
            so the shared rule (utils/vin.ts, in missing()) checks the raw text and the order sends typedVin(raw). */}
        <Field value={v.vin} onChangeText={v.setVin} placeholder="Enter VIN" autoCapitalize="characters" autoCorrect={false}
          testID="vin-input" style={{ letterSpacing: 1 }} />
      </Labelled>
      <Btn icon="getCover" label="Scan disc" onPress={v.scan} testID="vin-scan" />
      {desk ? <View style={s.pair}>{plate}{mileage}</View> : <>{plate}{mileage}</>}
      <Labelled label="Make" error={err("make")}><MakeSelect v={v} bad={at === "make"} /></Labelled>
      <View style={{ gap: 6 }}>
        <Text nativeID="vin-report-label" style={sand}>Report</Text>
        {v.reports.length ? (
          <View role="group" aria-labelledby="vin-report-label">
            <Chips>{v.reports.map((r) => <Chip key={r.id} label={r.label} on={v.pick === r.id} onPress={() => v.setPick(r.id)} testID={`vin-report-${r.id}`} />)}</Chips>
          </View>
        ) : null}
        {v.reportsFailed ? (
          <View style={s.inline}>
            <Text style={[TYPE.textSm, { color: C.sand, flexShrink: 1 }]}>{"Couldn't load the reports for this make."}</Text>
            <Btn small label="Retry" onPress={v.retryReports} testID="vin-reports-retry" />
          </View>
        ) : !v.reports.length ? (
          <Text style={sand}>{v.reportsLoading ? "Loading the reports for this make…" : "Choose a make to see the reports for it."}</Text>
        ) : blurb ? <Text style={sand}>{blurb}</Text> : null}
        {err("report") ? <Text role="alert" style={[TYPE.textSm, { color: C.red }]}>{err("report")}</Text> : null}
      </View>
      {v.failed ? <Text role="alert" style={[TYPE.textSm, { color: C.red }]} testID="vin-failed">{v.failed}</Text> : null}
      {v.unsure ? (
        <Callout lead="Couldn't confirm this order yet" testID="vin-unsure">
          <Text style={[TYPE.textSm, { color: C.sand }]}>
            {v.busy ? "Checking whether the order was placed…" : "Check again, or try again: trying again can't order it twice."}
          </Text>
          <View style={[s.pair, { marginTop: 10 }]}>
            <View style={{ flex: 1 }}><Btn small block label="Check again" onPress={v.checkAgain} disabled={v.busy} testID="vin-check-again" /></View>
            <View style={{ flex: 1 }}><Btn small block label="Try again" onPress={v.tryAgain} disabled={v.busy} testID="vin-try-again" /></View>
          </View>
        </Callout>
      ) : (
        <Btn kind="primary" block label={v.busy ? "Ordering…" : "Order report"} disabled={v.busy} onPress={v.order} testID="vin-order" />
      )}
    </Panel>
  );
}

/** Keyed by user and acting dealership: a change starts afresh (form, pending order, the old list). */
export function VinReportsRedesign() {
  return <Screen key={useScopeKey()} />;
}

function Screen() {
  const v = useVinReports();
  const desk = useDesk();
  const { width } = useWindowDimensions();
  const [q, setQ] = useState("");
  const search = (
    <Field value={q} onChangeText={setQ} placeholder="Search car, VIN or report" accessibilityLabel="Search car, VIN or report"
      autoCorrect={false} testID="vin-search" style={desk ? { maxWidth: 420 } : null} />
  );
  if (desk) {
    return (
      <Page fit>
        <Columns style={{ gap: 40 }}>
          <Main>
            <PageHead title="VIN reports" sub={SUB} />
            {search}
            <Reports v={v} q={q} desk />
          </Main>
          <Rail width={width >= 1200 ? 400 : railWidth(width)}><Form v={v} desk /></Rail>
        </Columns>
      </Page>
    );
  }
  return (
    <Page>
      <PageHead title="VIN reports" sub={SUB} />
      {search}
      <Reports v={v} q={q} desk={false} />
      <Form v={v} desk={false} />
    </Page>
  );
}

const s = StyleSheet.create({
  card: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 14, paddingVertical: 16 },
  line: { borderBottomWidth: 1, borderBottomColor: C.mist },
  cardInfo: { flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0 },
  cardEnd: { flexDirection: "row", alignItems: "center", gap: 8 },
  inline: { flexDirection: "row", alignItems: "center", gap: 10 },
  pair: { flexDirection: "row", gap: 14 },
  chevron: { position: "absolute", right: 14, pointerEvents: "none" },
  /** The table is as tall as its rows, and scrolls them once it reaches the foot of the window (`.vscroll`). */
  hug: { flexGrow: 0, flexBasis: "auto", marginTop: 14 },
});
