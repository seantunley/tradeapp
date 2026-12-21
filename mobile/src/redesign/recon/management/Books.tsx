/** A private, on-demand view. Mutations return the next complete snapshot. */
import React, { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration } from "@/src/context/authGeneration";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { dayMonthYear, reconRand } from "../../format";
import { TYPE } from "../../fonts";
import { phone as p, PhoneCard } from "../../Phone";
import { Sheet } from "../../Sheet";
import { C } from "../../tokens";
import { Btn, Field, TabsBar } from "../../ui";
import { CostEditor } from "./Editor";
import { type Editor, type Invoices, type Network, type Rates, type Summary, type Totals, endpoint, workName } from "./contract";

type Props = {
  generation: number;
  vehicle?: { id: string; reference?: string };
  close: () => void;
};
type Book = Rates | Invoices | Summary;
const tabs = [{ key: "rates", label: "Rate card" }, { key: "report", label: "Accuracy" }];
const breakdown = [{ key: "by_vehicle", label: "Vehicle" }, { key: "by_supplier", label: "Supplier" }, { key: "by_agent", label: "Buyer" }];
const money = (value: number) => reconRand(Math.abs(value));
const variance = (value: number) => value ? money(value) + (value > 0 ? " over" : " under") : "On estimate";
const target = [p.row, { flexWrap: "wrap" as const, justifyContent: "space-between" as const }];

export default function Books({ generation, vehicle, close }: Props) {
  const [tab, select] = useState("rates");
  const [edit, setEdit] = useState<Editor | null>(null);
  const [network, confirm] = useState<Network | null>(null);
  const [page, setPage] = useState<{ path: string; data: Book | null } | null>(null);
  const [version, refresh] = useState(0);
  const [notice, tell] = useState("");
  const path = tab === "report" ? "/api/recon/summary" : endpoint(vehicle?.id);
  const data = page?.path === path ? page.data : undefined;
  useEffect(() => {
    const request = new AbortController();
    const done = (result: Book | null) => {
      if (!request.signal.aborted && generation === authGeneration()) setPage({ path, data: result });
    };
    apiFetch(path, { generation, signal: request.signal }).then(done, () => done(null));
    return () => request.abort();
  }, [path, generation, version]);
  function reload() {
    confirm(null);
    setEdit(null);
    setPage(null);
    tell("");
    refresh(n => n + 1);
  }
  if (network) return <Benchmarks setting={network} generation={generation} cancel={() => confirm(null)}
    reload={reload} saved={result => {
      setPage({ path, data: result });
      tell(result.network?.enabled ? "Provincial benchmarks turned on." : "Provincial benchmarks turned off.");
      confirm(null);
    }} />;
  if (edit) return <CostEditor edit={edit} path={path} generation={generation} cancel={() => setEdit(null)}
    reload={reload} saved={(result, removed) => {
      setPage({ path, data: result });
      tell((vehicle ? "Invoice entry" : "Rate") + (removed ? " removed." : " saved."));
      setEdit(null);
    }} />;
  return <Sheet open onClose={close} title={vehicle ? "Recon invoices" : "Recon costs"} testID="cost-book" width={660} accent={C.green}
    headerControl={vehicle ? null : <TabsBar mint testID="cost-tab" label="Recon costs" tabs={tabs} value={tab}
      onChange={key => { if (key !== tab) { tell(""); setPage(null); select(key); } }} />}>
    <View key={path} style={{ gap: 14 }}>
      {notice ? <Text role="status" accessibilityLiveRegion="polite" style={[p.label, { color: C.green }]}>{notice}</Text> : null}
      {data === undefined ? <Text style={p.small}>Loading recon costs…</Text>
        : data === null ? <>
          <Text role="alert" style={p.small}>Couldn’t load recon costs. Check your connection and selected dealership.</Text>
          <Btn label="Retry" onPress={reload} small testID="cost-retry" />
        </> : "rates" in data ? <>
          {data.network ? <View style={target}>
            <Text style={[p.label, p.grow]}>Provincial benchmarks · {data.network.enabled ? "On" : "Off"}</Text>
            <Btn label="Manage" accessibilityLabel="Manage provincial benchmarks" small testID="cost-network"
              onPress={() => confirm(data.network ?? null)} />
          </View> : null}
          <RateCard book={data} open={setEdit} />
        </>
          : "lines" in data ? <InvoiceList book={data} open={setEdit} reference={vehicle?.reference} />
            : <Report book={data} />}
    </View>
  </Sheet>;
}

function Benchmarks({ setting, generation, cancel, reload, saved }: {
  setting: Network; generation: number; cancel: () => void; reload: () => void; saved: (book: Rates) => void;
}) {
  const { user } = useAuth();
  const dealer = useActingDealership() ?? user?.dealership_id;
  const name = user?.dealer_group ? user.dealer_group.dealerships.find(d => d.id === dealer)?.name
    : user?.dealership?.name || user?.company_info?.company_name;
  const [busy, wait] = useState(false);
  const [failure, fail] = useState("");
  const flight = useRef(false);
  const enabled = !setting.enabled;
  const close = () => {
    if (flight.current) return;
    if (failure) reload();
    else cancel();
  };
  const save = async () => {
    if (!dealer || flight.current || generation !== authGeneration()) return;
    flight.current = true;
    wait(true);
    try {
      const result: Rates = await apiFetch("/api/recon/network", {
        method: "PUT", generation, headers: { "X-Dealership-Id": dealer },
        body: JSON.stringify({ enabled, revision: setting.revision }),
      });
      if (generation === authGeneration()) saved(result);
    } catch (error: any) {
      if (generation === authGeneration()) fail(error?.status === 409
        ? "Another manager changed this setting. Reload to see the latest choice."
        : "Couldn’t confirm the change. Reload to check the current setting.");
    } finally {
      flight.current = false;
      wait(false);
    }
  };
  return <Sheet open title="Provincial benchmarks" accent={C.green} testID="cost-network-review" onClose={close}
    actions={failure ? <Btn label="Reload" small onPress={reload} testID="cost-network-reload" /> : <View style={target}>
      <Btn label="Cancel" small onPress={close} disabled={busy} testID="cost-network-cancel" />
      <Btn label={busy ? "Saving…" : enabled ? "Join benchmarks" : "Leave benchmarks"} kind="primary"
        testID="cost-network-confirm" small onPress={() => { void save(); }} disabled={busy} />
    </View>}>
    <View style={{ gap: 12 }}>
      <Text style={p.label}>{name || "This dealership"} · {setting.enabled ? "On" : "Off"}</Text>
      <Text style={p.small}>Joining includes your dealership’s invoice amounts for completed cosmetic work by independent workshops over the past 90 days. This includes invoices already recorded.</Text>
      <Text style={p.small}>Only participants receive provincial estimates. Each group needs at least 5 dealerships and 10 vehicles. Other dealers see grouped prices without names, vehicle identifiers or individual invoices.</Text>
      <Text style={p.small}>{enabled ? "Joining applies to the whole dealership. A manager can leave at any time."
        : "Leaving stops this dealership from contributing to and receiving future benchmarks."}</Text>
      {failure ? <Text role="alert" style={[p.small, { color: C.amber }]}>{failure}</Text> : null}
    </View>
  </Sheet>;
}

function List<T>({ rows, label, identify, draw }: {
  rows: T[]; label: string; identify: (r: T) => string; draw: (r: T, index: number) => React.ReactNode;
}) {
  const [query, search] = useState("");
  const [limit, show] = useState(15);
  const q = query.trim().toLowerCase();
  const filtered = q ? rows.filter(r => identify(r).toLowerCase().includes(q)) : rows;
  return <>
    {rows.length > 6 ? <Field value={query} onChangeText={v => { search(v); show(15); }} placeholder={label} accessibilityLabel={label} /> : null}
    {filtered.slice(0, limit).map(draw)}
    {!filtered.length && q ? <Text style={p.small}>No matches. Try another search.</Text> : null}
    {filtered.length > limit ? <Btn label="Show more" small onPress={() => show(limit + 15)} /> : null}
  </>;
}

function RateCard({ book, open }: { book: Rates; open: (e: Editor) => void }) {
  const suppliers = new Map(book.suppliers.map(s => [s.id, s.name]));
  const describe = (r: Rates["rates"][number]) => [
    book.operations[r.operation], r.panel && book.panels[r.panel], r.make, r.model, r.derivative, r.year, r.province,
    r.paint, r.parts, r.tyre_size, r.repairer, suppliers.get(r.supplier_id ?? ""), r.reference,
  ].filter(Boolean).join(" ");
  return <>
    <View style={target}>
      <Text style={[p.label, p.grow]}>{book.rates.length} {book.rates.length === 1 ? "rate" : "rates"}</Text>
      <Btn label="Add rate" icon="plus" testID="cost-add" kind="primary" small onPress={() => open({ book })} />
    </View>
    <Text style={p.small}>Optional rates apply when a market average is missing or the dealer chooses Dealership only. Prices expire after 365 days.</Text>
    <List rows={book.rates} label="Search repairs, vehicles or suppliers" identify={describe} draw={r => {
      const specs = [r.year, r.make, r.model, r.derivative, r.province, r.paint, r.parts, r.tyre_size].filter(Boolean).join(" · ");
      const title = [book.operations[r.operation], r.panel && book.panels[r.panel]].filter(Boolean).join(" · ");
      return <View key={r.id}><PhoneCard>
        <Text style={p.label}>{title}</Text>
        <Text style={p.meta}>{[r.repairer === "approved" ? "Manufacturer-approved" : "Independent", specs].filter(Boolean).join(" · ")}</Text>
        <View style={target}>
          <Text style={[p.name, { flexShrink: 1 }]}>{money(r.low)}{r.high !== r.low ? " – " + money(r.high) : ""}</Text>
          <Btn label="Edit" accessibilityLabel={"Edit " + title} small testID={"cost-edit-" + r.id} onPress={() => open({ book, rate: r })} />
        </View>
        <Text style={p.meta}>{[r.source === "dealer" ? "Dealership rate" : suppliers.get(r.supplier_id ?? "") || "Supplier quote",
          r.reference, dayMonthYear(r.as_of)].filter(Boolean).join(" · ")}</Text>
      </PhoneCard></View>;
    }} />
  </>;
}

function InvoiceList({ book, open, reference }: { book: Invoices; open: (e: Editor) => void; reference?: string }) {
  const paid = book.lines.filter(l => l.actual);
  const actual = paid.reduce((n, l) => n + l.actual!.amount, 0);
  const estimated = paid.reduce((n, l) => n + Math.round(Number(l.estimate) * 100), 0) / 100;
  return <>
    <Text style={p.small}>{[reference, "Individual invoices stay private to your dealership"].filter(Boolean).join(" · ")}</Text>
    {book.lines.length ? <View style={target}>
      <Text style={p.label}>{paid.length} of {book.lines.length} {book.lines.length === 1 ? "repair" : "repairs"} invoiced</Text>
      {paid.length ? <Text style={p.small}>{money(actual)} · {variance(actual - estimated)}</Text> : null}
    </View> : <Text style={p.label}>No recon lines are available for this deal.</Text>}
    <List rows={book.lines} label="Search recon lines" identify={line => workName(line) + " " + (line.actual?.invoice ?? "")}
      draw={line => <View key={line.index}><PhoneCard>
        <Text style={p.label}>{workName(line)}</Text>
        <Text style={p.small}>Estimated {money(line.estimate)}</Text>
        {line.actual ? <>
          <Text style={p.meta}>{[line.actual.invoice, dayMonthYear(line.actual.as_of), book.operations[line.actual.operation]].join(" · ")}</Text>
          <Text style={p.label}>Invoiced {money(line.actual.amount)} · {variance(line.actual.amount - line.estimate)}</Text>
        </> : line.supplier_name ? <Text style={p.meta}>{line.supplier_name}</Text> : null}
        <Btn label={line.actual ? "Edit invoice" : "Record invoice"} testID={"invoice-" + line.index}
          accessibilityLabel={(line.actual ? "Edit invoice for " : "Record invoice for ") + workName(line)}
          kind={line.actual ? "graphite" : "primary"} small onPress={() => open({ book, line })} />
      </PhoneCard></View>} />
  </>;
}

function ComparisonBar({ label, amount, scale, color }: { label: string; amount: number; scale: number; color: string }) {
  return <View style={{ gap: 5 }}>
    <View style={target}><Text style={p.small}>{label}</Text><Text style={p.label}>{money(amount)}</Text></View>
    <View style={{ height: 8, backgroundColor: C.wash, borderRadius: 4 }}>
      <View testID={"bar-" + label} style={{ height: 8, width: `${100 * amount / scale}%`, borderRadius: 4, backgroundColor: color }} />
    </View>
  </View>;
}

function Report({ book }: { book: Summary }) {
  const [by, group] = useState("by_vehicle");
  const overall = book.overall;
  const rows = by === "by_supplier" ? book.by_supplier : by === "by_agent" ? book.by_agent : book.by_vehicle;
  if (!overall.count) return <Text style={p.small}>No invoices recorded in the past 365 days. Open a completed vehicle’s Condition & recon section to record a cost.</Text>;
  const tone = overall.variance > 0 ? C.amber : C.green;
  const scale = Math.max(overall.estimated, overall.actual, 1);
  const difference = overall.estimated ? Math.abs(overall.variance) * 100 / overall.estimated : 0;
  return <>
    <Text style={p.meta}>Last 365 days · Invoiced repairs only{book.truncated ? " · Latest 2 000 lines" : ""}</Text>
    <PhoneCard>
      <View style={target}>
        <Text style={[p.title, { color: tone }]}>{variance(overall.variance)}</Text>
        {difference > 0 ? <Text style={[TYPE.textXs, { color: tone, backgroundColor: C.wash, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 8 }]}>
          {difference < 1 ? "<1" : Math.round(difference)}% {overall.variance > 0 ? "above" : "below"} budget
        </Text> : null}
      </View>
      <ComparisonBar label="Estimated" amount={overall.estimated} scale={scale} color={C.sky} />
      <ComparisonBar label="Invoiced" amount={overall.actual} scale={scale} color={tone} />
      <View style={[target, { borderTopWidth: 1, borderTopColor: C.washGlyph, paddingTop: 10 }]}>
        {[[overall.vehicles, overall.vehicles === 1 ? "Vehicle" : "Vehicles"],
          [overall.count, overall.count === 1 ? "Repair" : "Repairs"],
          [overall.overruns, "Over estimate"]].map(([value, label]) =>
          <View key={label}>
            <Text style={p.sub}>{value}</Text>
            <Text style={p.meta}>{label}</Text>
          </View>)}
      </View>
      <Text style={p.small}>Margin impact {overall.margin_impact < 0 ? "−" : "+"}{money(overall.margin_impact)}</Text>
    </PhoneCard>
    <TabsBar mint tabs={breakdown} value={by} label="Group costs by" onChange={group} testID="cost-by" />
    <List key={by} rows={rows} label="Search groups" identify={(row: Totals) => row.name} draw={(row, index) => <View key={index + row.name} style={{ gap: 4, paddingBottom: 12, ...p.edge }}>
      <View style={target}>
        <Text style={[p.label, p.grow]}>{row.name}</Text>
        <Text style={[p.label, { color: row.variance > 0 ? C.amber : C.green }]}>{variance(row.variance)}</Text>
      </View>
      <Text style={p.small}>{money(row.actual)} invoiced · {money(row.estimated)} estimated</Text>
      <Text style={p.meta}>{row.count} {row.count === 1 ? "repair" : "repairs"} · {money(row.average)} per vehicle · {row.overruns} over estimate</Text>
    </View>} />
  </>;
}
