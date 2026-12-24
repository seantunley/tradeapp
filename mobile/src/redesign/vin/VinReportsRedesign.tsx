/**
 * VIN reports (Car Feed #482, prototype `#vin`: app.js vVin, desktop.css `.vin-two`). Desktop: the reports table with
 * its search beside the New VIN report form (400 wide), filling the window. Phones separate ordering and saved reports. Reports are the dealer's own orders; a missing field is said under that field only. A report
 * opens in the report sheet (app.js `reportSheet`, #623), from its row or from a link to the order (`?orderId=`).
 */
import { OWNERSHIP_NOTICE, ownershipMessage } from "@/src/utils/ownershipSchedule";
import React, { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";

import { body, heading, TYPE } from "../fonts";
import { dayMonthYear } from "../format";
import { NavIcon } from "../NavIcon";
import { Page, PageControls, PageHead } from "../Page";
import { ListSearch, ListToolbar } from "../ListToolbar";
import { Select } from "../submit/controls";
import { DTable, type Col } from "../Table";
import { phone as p, PhoneCard } from "../Phone";
import { C, HOME, radius, useDesk } from "../tokens";
import { Btn, Callout, Chip, Chips, Empty, Field, Labelled, Panel, Row, Rows, TabsBar, Tag } from "../ui";
import { useScopeKey } from "../useScopeKey";
import { CARTRUST, GAP_FIELD, matching, reportLines, statusOf, type Order } from "./model";
import { useVinReports, type VinReports } from "./useVinReports";
import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { openVinReportPdf } from "@/src/utils/vinReportPdf";
import { withoutSource } from "@/src/utils/dataSources";
import { Sheet } from "../Sheet";

const SUB = "Accident & claim history, ownership and spec reports, linked to the VIN.";
const sand = [TYPE.textSm, { color: C.sand }];

const reportOf = (o: Order) => o.report_label || o.report_type || "Report";
const failText = (o: Order) => (o.status === "failed" && o.error ? withoutSource(o.error, "The report couldn't be completed.") : null);

/** A ready report's button: as in the prototype (`viewreport`), it opens the report sheet, which has the PDF. */
function Pdf({ o, v }: { o: Order; v: VinReports }) {
  const desk = useDesk();
  if (o.status !== "completed") return null;
  return <Btn small kind={desk ? "ghost" : "graphite"} icon={desk ? undefined : "eye"} iconColor={HOME.tiles.get.light} label="View report" onPress={() => v.open(o.id)} testID={`vin-pdf-${o.id}`} accessibilityLabel={`View ${reportOf(o)} for ${o.vin ?? "this VIN"}`} />;
}

const GONE = "This report isn't available.";
type OrderView = Order & { result_data?: unknown };

/** One opening of the sheet: the order asked for, a number that is new for every opening (a new order, or the same one
 * again after a close), and whether it is still open (closing keeps what it showed while it slides away). */
type Opening = { id: string | null; n: number; open: boolean };

/** The order read for one opening (a stored record: never a supplier call). Nothing from an earlier opening is used. */
function useOrder(op: Opening, status?: string) {
  const [got, setGot] = useState<{ n: number; order?: OrderView; error?: string } | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!op.open || !op.id) return;
    const c = new AbortController();
    const n = op.n;
    apiFetch(`/api/vin-reports/${encodeURIComponent(op.id)}`, { signal: c.signal })
      .then((r: any) => !c.signal.aborted && setGot(r?.order ? { n, order: r.order } : { n, error: GONE }))
      .catch((e: any) => !c.signal.aborted && setGot({ n, error: e?.status === 403 || e?.status === 404 ? GONE : "Couldn't open this report." }));
    return () => c.abort();
  }, [op.open, op.id, op.n, tries, status]);
  const now = got?.n === op.n ? got : null;
  return { order: now?.order ?? null, error: now?.error ?? null, retry: () => { setGot(null); setTries((t) => t + 1); } };
}

/** The report sheet (prototype `reportSheet`): the report's name, the car and VIN, its lines on hairlines, then the PDF
 * and Close (desktop: Close, then the PDF, on the right). A processing or failed order says so instead. Each opening
 * starts empty and reads the order again; a refused or missing order shows nothing of it, not even the list's row. */
function ReportSheet({ id, v }: { id: string | null; v: VinReports }) {
  const desk = useDesk();
  const [op, setOp] = useState<Opening>({ id: null, n: 0, open: false });
  // Adjusted while rendering, so no frame ever shows an earlier opening's report or its Download.
  if (id && (!op.open || op.id !== id)) setOp({ id, n: op.n + 1, open: true });
  else if (!id && op.open) setOp({ ...op, open: false });
  const summary = v.orders.find(o => o.id === op.id);
  const { order, error, retry } = useOrder(op, `${summary?.status}|${summary?.ownership_stage}|${summary?.ownership_resumes_at}`);
  const [busyN, setBusyN] = useState(-1);
  const flight = useRef<AbortController | null>(null);
  // A close, a new opening or leaving the screen drops a PDF still on its way (nothing is saved or shared late).
  useEffect(() => () => { flight.current?.abort(); flight.current = null; }, [op.open, op.n]);
  const known = order ?? (error ? null : summary ?? null);
  const ready = op.open && order?.status === "completed";
  const lines = order?.status === "completed" ? reportLines(order) : null;
  const busy = busyN === op.n;
  const pdf = () => {
    if (!order || !ready || flight.current) return; // one at a time
    const mine = op.n;
    const ctrl = new AbortController();
    flight.current = ctrl;
    setBusyN(mine);
    openVinReportPdf(order, "download", { signal: ctrl.signal })
      .catch((e) => { if (!ctrl.signal.aborted) toast.error("Couldn't open the report PDF", e); })
      .finally(() => {
        if (flight.current === ctrl) flight.current = null;
        setBusyN((b) => (b === mine ? -1 : b));
      });
  };
  const btn = desk ? { minWidth: 140 } : p.btn;
  const close = <Btn key="close" block={!desk} style={btn} label="Close" onPress={v.close} testID="vin-sheet-close" />;
  const get = ready ? <Btn key="pdf" kind={desk ? "info" : "success"} icon="download" block={!desk} style={desk ? btn : [p.btn, p.primary]} label={busy ? "Opening…" : "Download PDF"} disabled={busy} onPress={pdf} testID="vin-sheet-pdf" /> : null;
  return (
    <Sheet open={op.open} onClose={v.close} title={known ? reportOf(known) : "Report"} testID="vin-sheet" accent={desk ? C.sky : HOME.tiles.get.light} icon="vinReports"
      actions={op.open ? (desk ? <>{close}{get}</> : <>{get}{close}</>) : undefined}>
      <View style={{ gap: 12 }}>
        {known ? <Text style={[TYPE.textMd, { color: C.sand }]} testID="vin-sheet-car">{[known.make || "Vehicle", known.vin].filter(Boolean).join(" · ")}</Text> : null}
        {error ? (
          <View style={s.inline}>
            <Text role="alert" style={[TYPE.textSm, { color: C.sand, flexShrink: 1 }]} testID="vin-sheet-error">{error}</Text>
            {error === GONE ? null : <Btn small label="Retry" onPress={retry} testID="vin-sheet-retry" />}
          </View>
        ) : !order ? (
          <Text style={sand} testID="vin-sheet-loading">Opening the report…</Text>
        ) : lines ? (
          <>
            {lines.blocks.map((b, i) => (
              <View key={i} style={{ gap: 4 }}>
                {b.title ? <Text style={[heading(600), { fontSize: 18, lineHeight: 22, color: C.white }]}>{b.title}</Text> : null}
                <Rows>{b.rows.map(([k, val], j) => <Row key={j} label={k} value={<Text style={s.val}>{val}</Text>} />)}</Rows>
              </View>
            ))}
            {lines.notes.map((n) => <Text key={n} style={sand}>{n}</Text>)}
          </>
        ) : (
          <Rows>
            <Row label="Status" value={<Tag {...statusOf(order)} />} />
            {order.ordered_at ? <Row label="Ordered" value={dayMonthYear(order.ordered_at)} /> : null}
            {failText(order) ? <Text role="alert" style={[TYPE.textSm, { color: C.red, paddingVertical: 12 }]}>{failText(order)}</Text>
              : order.status === "failed" || order.status === "expired" ? null
              : <Text style={[sand, { paddingVertical: 12 }]}>{ownershipMessage(order) ?? "It usually arrives within 1–2 minutes. We'll notify you when it's ready."}</Text>}
          </Rows>
        )}
      </View>
    </Sheet>
  );
}

/** `.dtab` columns: Car and VIN, Report (ordered on), Status, Download PDF. */
const columns = (v: VinReports): Col<Order>[] => [
  { key: "car", label: "Car and VIN", flex: 1.3, sortValue: o => `${o.make ?? ""} ${o.vin}`, render: (o) => (
    <View style={{ minWidth: 0 }}>
      <Text numberOfLines={1} style={[heading(600), { fontSize: 16, lineHeight: 18, marginBottom: 2, color: C.white }]}>{o.make || "Vehicle"}</Text>
      <Text style={sand}>{o.vin}</Text>
    </View>
  ) },
  { key: "report", label: "Report", flex: 1.1, sortValue: reportOf, render: (o) => (
    <View style={{ minWidth: 0 }}>
      <Text style={[TYPE.textSm, { color: C.white }]}>{reportOf(o)}</Text>
      {ownershipMessage(o) ? <Text style={sand}>{ownershipMessage(o)}</Text> : null}
      {o.ordered_at ? <Text style={sand}>{`Ordered ${dayMonthYear(o.ordered_at)}`}</Text> : null}
      {failText(o) ? <Text style={[TYPE.textSm, { color: C.red }]}>{failText(o)}</Text> : null}
    </View>
  ) },
  { key: "status", label: "Status", width: 96, sortValue: o => statusOf(o).label, render: (o) => <Tag {...statusOf(o)} /> },
  { key: "pdf", label: "", width: 130, align: "right", render: (o) => <Pdf o={o} v={v} /> },
];

/** `.rcard`: one report on the phone. */
function Card({ o, v }: { o: Order; v: VinReports }) {
  return <View testID={`vin-order-${o.id}`}>
    <PhoneCard>
      <View style={p.row}>
        <NavIcon name="vinReports" size={23} color={HOME.tiles.get.light} />
        <View style={p.grow}>
          <Text style={p.label}>{o.make || "Vehicle"}</Text>
          <Text style={p.meta}>{o.vin}</Text>
        </View>
      </View>
      <Text style={p.small}>{[reportOf(o), o.ordered_at && dayMonthYear(o.ordered_at)].filter(Boolean).join(" · ")}</Text>
      {ownershipMessage(o) ? <Text style={p.meta}>{ownershipMessage(o)}</Text> : null}
      {failText(o) ? <Text style={[p.small, { color: C.red }]}>{failText(o)}</Text> : null}
      <View style={[p.row, { justifyContent: "space-between", flexWrap: "wrap" }]}>
        <Tag {...statusOf(o)} />
        <Pdf o={o} v={v} />
      </View>
    </PhoneCard>
  </View>;
}

function Reports({ v, q, desk, status }: { v: VinReports; q: string; desk: boolean; status?: string }) {
  const shown = matching(v.orders, q).filter(order => !status || order.status === status);
  const none = q.trim() || status ? "No reports match. Try a make or part of the VIN." :
    desk ? "No reports yet. Order your first one with New report." : "No reports yet. Choose New report to order one.";
  return (
    <>
      {v.refreshError ? (
        <Callout lead="Couldn't refresh your reports." testID="vin-refresh-error">
          <View style={s.inline}>
            <Text style={[TYPE.textSm, { color: C.sand, flexShrink: 1 }]}>Showing what loaded before.</Text>
            <Btn small label="Retry" onPress={v.reload} testID="vin-refresh-retry" />
          </View>
        </Callout>
      ) : null}
      {v.error ? (
        <Empty text="Couldn't load your reports.">
          <Btn small label="Retry" onPress={v.reload} testID="vin-list-retry" />
        </Empty>
      ) : desk ? (
        <DTable label="Your reports" columns={columns(v)} rows={shown} rowKey={(o) => o.id} onOpen={o => v.open(o.id)} testID="vin-table" style={s.hug}
          empty={v.loading ? null : <Empty text={none} />} />
      ) : (
        <View style={{ gap: 10 }}>
          {shown.map(o => <Card key={o.id} o={o} v={v} />)}
          {v.loading && !shown.length ? <Text style={p.small}>Loading reports…</Text> : null}
          {!v.loading && !shown.length ? <Empty text={none} /> : null}
        </View>
      )}
    </>
  );
}

/** The make list: a select drawn as `.input` with its chevron on the web; the wheel sheet on iOS and Android. */
function MakeSelect({ v, bad }: { v: VinReports; bad: boolean }) {
  const desk = useDesk();
  if (v.makesError) return <View style={s.inline}>
    <Text role="alert" style={[sand, { flexShrink: 1 }]}>Couldn’t load vehicle makes.</Text>
    <Btn small label="Retry" onPress={v.retryMakes} testID="vin-makes-retry" />
  </View>;
  if (v.makesLoading) return <Text role="status" style={sand}>Loading vehicle makes…</Text>;
  if (!v.makes.length) return <Text style={sand}>No vehicle makes are available.</Text>;
  if (Platform.OS !== "web") return <Select title="Make" value={v.make || null} options={v.makes} onChange={v.setMake} placeholder="Choose a make" testID="vin-make" />;
  return (
    <View style={{ justifyContent: "center" }}>
      {React.createElement(
        "select",
        {
          value: v.make, "data-testid": "vin-make", "aria-label": "Make", "aria-invalid": bad || undefined,
          onChange: (e: { target: { value: string } }) => e.target.value && v.setMake(e.target.value),
          style: {
            height: desk ? 44 : 52, borderRadius: desk ? 10 : radius.field, border: `1.5px solid ${bad ? C.red : C.fog}`, backgroundColor: C.ink,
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
    <Panel flat={!desk} title={desk ? "New report" : undefined} testID="vin-form">
      {!desk ? <Btn block kind="success" style={[p.btn, p.primary]} icon="getCover" label="Scan disc" onPress={v.scan} testID="vin-scan" /> : null}
      <Labelled label="VIN" error={err("vin")}>
        {/* The VIN is kept exactly as typed or pasted (#457, review on #499): no upper-casing and no length cut here,
            so the shared rule (utils/vin.ts, in missing()) checks the raw text and the order sends typedVin(raw). */}
        <Field value={v.vin} onChangeText={v.setVin} placeholder="Enter VIN" autoCapitalize="characters" autoCorrect={false}
          testID="vin-input" style={{ letterSpacing: 1 }} />
      </Labelled>
      {desk ? <Btn icon="getCover" label="Scan disc" onPress={v.scan} testID="vin-scan" /> : null}
      {desk ? <View style={s.pair}>{plate}{mileage}</View> : <>{plate}{mileage}</>}
      <Labelled label="Make" error={err("make")}><MakeSelect v={v} bad={at === "make"} /></Labelled>
      <View style={{ gap: 6 }}>
        <Text nativeID="vin-report-label" style={sand}>Report</Text>
        {v.reports.length ? (
          <View role="group" aria-labelledby="vin-report-label">
            <Chips>{v.reports.map((r) => <Chip key={r.id} label={r.label} style={desk ? undefined : s.choice} on={v.pick === r.id} onPress={() => v.setPick(r.id)} testID={`vin-report-${r.id}`} />)}</Chips>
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
        {v.pick === CARTRUST ? <Text style={sand}>{OWNERSHIP_NOTICE}</Text> : null}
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
        <Btn kind={desk ? "primary" : "graphite"} style={!desk && p.btn} block label={v.busy ? "Ordering…" : "Order report"} disabled={v.busy} onPress={v.order} testID="vin-order" />
      )}
    </Panel>
  );
}

/** Keyed by user and acting dealership: a change starts afresh (form, pending order, the old list). */
export function VinReportsRedesign({ orderPage = false }: { orderPage?: boolean } = {}) {
  return <Screen key={useScopeKey()} orderPage={orderPage} />;
}

const filters = [["", "All reports"], ["completed", "Ready"], ["pending", "Pending"], ["failed", "Failed"]] as const;
function Screen({ orderPage }: { orderPage: boolean }) {
  const desk = useDesk();
  const [q, setQ] = useState("");
  const [phoneTab, setPhoneTab] = useState<string | null>(null);
  const v = useVinReports(desk ? undefined : () => {
    setQ("");
    setPhoneTab("reports");
  });
  const [status, setStatus] = useState("");
  const [ordering, setOrdering] = useState(orderPage && !v.openId);
  const searchLabel = "Search car, VIN or report";
  if (desk) {
    const report = v.reports.find(item => item.id === v.pick);
    const header = <PageHead title={ordering ? "Order a report" : "Reports"} sub={ordering ? "Choose a report and verify the vehicle details." : SUB}
      right={ordering ? <Btn small label="Back to Reports" onPress={() => setOrdering(false)} disabled={v.busy} />
        : <Btn small kind="primary" label="Order report" onPress={() => setOrdering(true)} />} />;
    return (
      <Page fit={!ordering} testID="vin-desktop">
        {ordering ? (
          <>
          {header}
          <View style={s.orderLayout}>
            <View style={s.orderForm}><Form v={v} desk /></View>
            <Panel title="Order summary" style={s.orderSummary}>
              <Rows>
                <Row label="VIN" value={v.vin || "—"} />
                <Row label="Make" value={v.make || "—"} />
                <Row label="Report" value={report?.label || "—"} />
              </Rows>
            </Panel>
          </View>
          </>
        ) : (
          <>
            <PageControls>
              {header}
              <ListToolbar search={<ListSearch value={q} onChangeText={setQ} placeholder={searchLabel} testID="vin-search" />}
                filters={<Chips>{filters.map(([value, label]) => <Chip key={value} label={label} on={status === value} onPress={() => setStatus(value)} />)}</Chips>} />
            </PageControls>
            <Reports v={v} q={q} desk status={status} />
          </>
        )}
        <ReportSheet id={v.openId} v={v} />
      </Page>
    );
  }
  // Keep the form and request key in the hook when moving between the two views.
  // An empty loading list is not evidence that this is the dealer’s first order.
  const firstOrder = !v.loading && !v.error && !v.orders.length;
  const formStarted = v.vin || v.plate || v.km || v.make;
  const tab = phoneTab ?? (orderPage || firstOrder || formStarted ? "new" : "reports");
  return (
    <Page style={p.page}>
      <Text accessibilityRole="header" style={p.title}>Reports</Text>
      <TabsBar mint label="Reports" value={tab} onChange={key => setPhoneTab(key)} testID="vin-tab"
        tabs={[{ key: "new", label: "New report" }, { key: "reports", label: "My reports" }]} />
      {tab === "reports" && (v.failed || v.unsure || v.busy) ? (
        <Text role="status" style={p.small}>{v.busy ? "Checking your order…" : "Open New report to check your last order."}</Text>
      ) : null}
      {tab === "new" ? (
        <PhoneCard>
          <Form v={v} desk={false} />
        </PhoneCard>
      ) : <>
        <Field value={q} onChangeText={setQ} placeholder={searchLabel} accessibilityLabel={searchLabel} autoCorrect={false} testID="vin-search" />
        <Reports v={v} q={q} desk={false} />
      </>}
      <ReportSheet id={v.openId} v={v} />
    </Page>
  );
}

const s = StyleSheet.create({
  orderLayout: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap: 14 },
  orderForm: { flex: 1, minWidth: 350 },
  orderSummary: { flexBasis: 285, flexGrow: 0 },
  choice: { paddingHorizontal: 10, maxWidth: "100%" },
  inline: { flexDirection: "row", alignItems: "center", gap: 10 },
  pair: { flexDirection: "row", gap: 14 },
  chevron: { position: "absolute", right: 14, pointerEvents: "none" },
  /** The table is as tall as its rows, and scrolls them once it reaches the foot of the window (`.vscroll`). */
  hug: { flexGrow: 0, flexBasis: "auto", marginTop: 14 },
  /** A report line's value: bold white on the right, wrapping under a long label (`.rows b`). */
  val: { ...body(700), fontSize: 16, lineHeight: 24, color: C.white, flexShrink: 1, textAlign: "right" },
});
