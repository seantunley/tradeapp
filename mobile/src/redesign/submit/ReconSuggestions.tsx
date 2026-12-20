/** The estimator never changes the inspection while fetching. Dealers explicitly
 * accept amounts, or enter them through the existing fields as before. */
import React, { createContext, useContext, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useDialog } from "@/src/components/feedback/dialog";
import { PANELS, photoSlots } from "@/src/features/submit/options";
import { type CostLine, type ReconSuggestions, priced } from "@/src/features/submit/useReconSuggestions";
import { body, TYPE } from "../fonts";
import { dayMonthYear, rand } from "../format";
import { C } from "../tokens";
import { Btn, Field } from "../ui";
import { Select } from "./controls";
import { ReconPhotoHint } from "./ReconPhotoHint";

export const ReconContext = createContext<ReconSuggestions | null>(null);
const nameOf = (panel: string) => PANELS.find(([id]) => panel === id)?.[1] ?? panel;
const initialCap = (s: string) => s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ") : "";
const band = (low: number, high: number) => low === high ? rand(low) : rand(low) + " – " + rand(high);

function Basis({ quote }: { quote: ReconSuggestions }) {
  const { basis, change } = quote;
  return <View style={s.group}>
    <Text style={s.body}>Pricing</Text>
    <View style={s.row}>
      <Btn small label="Smart pricing" style={s.button} on={!basis.pricing}
        onPress={() => change({ pricing: undefined })} />
      <Btn small label="Dealership only" style={s.button} on={basis.pricing === "local"}
        onPress={() => change({ pricing: "local" })} />
    </View>
    <Text style={s.hint}>Smart pricing checks past repairs and available benchmarks before searching for missing prices. Dealership only uses your own rates, invoices and quotes.</Text>
    <Text style={s.body}>Repairer</Text>
    <View style={s.row}>
      {(["approved", "independent"] as const).map(value =>
        <Btn small key={value} label={initialCap(value)} style={s.button}
          on={basis.repairer === value || (!basis.repairer && quote.data?.repairer === value)}
          onPress={() => change({ repairer: basis.repairer === value ? undefined : value })} />)}
    </View>
    <Text style={s.hint}>Confirm warranty and maintenance cover before booking work.</Text>
    <Text style={s.body}>Paint</Text>
    <View style={s.row}>
      {(["standard", "metallic", "pearl"] as const).map(value =>
        <Btn small key={value} label={initialCap(value)} style={s.button} on={basis.paint === value}
          onPress={() => change({ paint: basis.paint === value ? undefined : value })} />)}
    </View>
    <Text style={s.body}>Parts</Text>
    <View style={s.row}>
      {(["original", "alternative"] as const).map(value =>
        <Btn small key={value} label={initialCap(value)} style={s.button} on={basis.parts === value}
          onPress={() => change({ parts: basis.parts === value ? undefined : value })} />)}
    </View>
    <Text style={s.body}>Tyre size (optional)</Text>
    <Field value={basis.tyre_size ?? ""} accessibilityLabel="Tyre size" placeholder="225/45 R18" maxLength={24}
      onChangeText={tyre_size => change({ tyre_size })} />
    <Text style={s.hint}>These choices affect new suggestions only. Review any amounts already entered.</Text>
  </View>;
}

function Actions({ quote }: { quote: ReconSuggestions }) {
  const { busy, error, data } = quote;
  if (error) return <View style={s.row}>
    <Text accessibilityRole="alert" style={s.warning}>Couldn’t refresh estimates. You can still enter costs.</Text>
    <Btn label="Retry" small style={s.button} onPress={quote.read} />
  </View>;
  if (busy) return <Text accessibilityLiveRegion="polite" style={s.hint}>
    {data ? "Checking market prices. Continue your inspection." : "Checking recon costs…"}
  </Text>;
  if (data?.research === "pending") return <View style={s.row}>
    <Text style={s.hint}>Research is still in progress.</Text>
    <Btn label="Check results" small style={s.button} onPress={quote.read} />
  </View>;
  if (data?.research === "review") return <Text style={s.hint}>Some sources are awaiting review. Confirm provisional prices with a workshop.</Text>;
  if (data?.research === "empty") return <Text style={s.hint}>No matching market prices found. Use available dealership costs or enter a quote.</Text>;
  if (data?.research === "unavailable" && quote.marks.length) return <Text style={s.hint}>Market search unavailable. Using dealership costs where available.</Text>;
  if (data?.research !== "available") return null;
  return <View style={s.group}>
    <Text style={s.hint}>Research shares vehicle specifications and marked repairs externally. Photos and private notes stay out of this search.</Text>
    <Btn small label={data.search_required ? "Search remaining prices" : "Research this vehicle"}
      style={s.button} testID="recon-research" onPress={quote.research} />
  </View>;
}

function Estimate({ quote, line, review = false }: { quote: ReconSuggestions; line: CostLine; review?: boolean }) {
  const [details, setDetails] = useState(false);
  const dialog = useDialog();
  const title = nameOf(line.panel);
  const options = line.options ?? [];
  const hasPrice = priced(line);
  const accept = async () => {
    if (!hasPrice) return;
    if (line.indicative && !await dialog.confirm({
      title: "Use this planning allowance?",
      message: title + " · " + rand(line.amount) + ". No comparable prices support this amount. Confirm the cost with a workshop before relying on it.",
      confirmLabel: "Use allowance",
    })) return;
    quote.apply([line]);
  };
  const manual = quote.vm.reconItems.some(item => Number(item.amount.replace(/,/g, "")) > 0);
  return <View style={s.item} testID={"estimate-" + line.panel}>
    {review ? <Text style={s.title}>{title}</Text> : null}
    <View style={s.row}>
      <Text style={s.body}>{line.label}</Text>
      {hasPrice ? <Text style={s.price}>{rand(line.amount)}</Text> : null}
    </View>
    {hasPrice ? <Text style={s.hint}>{band(line.low, line.high)} · {initialCap(line.confidence)} confidence</Text> : null}
    {hasPrice && line.indicative ? <Text style={s.warning}>
      Planning allowance · No comparable prices. Confirm with a workshop.
    </Text> : hasPrice && line.guide ? <Text style={s.warning}>
      SA price guide · {line.samples} prices · Confirm local cost and VAT
    </Text> : hasPrice ? <Text style={s.hint}>{line.market
      ? (line.provisional ? "Provisional market average" : "Market average") + " · " + line.samples + " prices"
      : line.source}</Text> : null}
    {!hasPrice || details ? <View style={s.group}>
      {line.reason ? <Text style={s.hint}>{line.reason}</Text> : null}
      {hasPrice && !line.indicative ? <Text style={s.hint}>{[initialCap(line.source), line.network ? line.samples + "+ vehicles" : line.samples + (line.samples === 1 ? " price" : " prices"),
        line.as_of && dayMonthYear(line.as_of)].filter(Boolean).join(" · ")}</Text> : null}
      {options.length > 1 || (options.length && !line.operation) ? <Select title={"Work on " + title} value={options.find(o => o.key === line.operation)?.label ?? null}
        options={options.map(o => o.label)} placeholder="Choose repair" testID={"work-" + line.panel}
        onChange={label => {
          const option = options.find(o => o.label === label);
          if (option) quote.choose(line.panel, option.key);
        }} /> : null}
    </View> : null}
    {hasPrice && manual ? <Text style={s.warning}>Check this work isn’t already covered by a manual line.</Text> : null}
    {hasPrice ? <View style={s.row}>
      <Btn small kind="primary" label={line.indicative ? "Review allowance" : "Use estimate"} testID={"use-estimate-" + line.panel} style={s.button}
        accessibilityLabel={(line.indicative ? "Review allowance of " : "Use ") + rand(line.amount) + " for " + title} onPress={accept} />
      <Btn small kind="link" label={details ? "Hide details" : "How calculated"} style={s.button}
        expanded={details} onPress={() => setDetails(!details)} />
    </View> : null}
  </View>;
}

export function PanelSuggestion({ panel }: { panel: string }) {
  const quote = useContext(ReconContext);
  if (!quote?.active) return null;
  const line = quote.lines.find(item => item.panel === panel);
  const image = quote.data?.photo_available && photoSlots(panel).map(slot => quote.vm.panelPhotos?.[slot]).find(uri => uri?.startsWith("data:image/"));
  if (!line && !image) return null;
  return <View style={s.group}>
    {line ? <Estimate quote={quote} line={line} /> : null}
    {image ? <ReconPhotoHint key={panel} panel={panel} image={image} quote={quote} /> : null}
  </View>;
}

function Review({ quote }: { quote: ReconSuggestions }) {
  const prices = quote.lines.filter(priced);
  const pricedLines = prices.filter(line => !line.guide && !line.indicative);
  const hasManual = quote.vm.reconItems.some(item => Number(item.amount.replace(/,/g, "")) > 0);
  const sum = (field: "low" | "amount" | "high") => pricedLines.reduce((total, line) => total + line[field], 0);
  return <>
    {quote.lines.map(line => <Estimate key={line.panel} line={line} quote={quote} review />)}
    {prices.length > pricedLines.length ? <Text style={s.hint}>Confirm guide prices and planning allowances individually. They’re excluded from the group estimate.</Text> : null}
    {pricedLines.length > 1 && !hasManual ? <View style={s.group}>
      <Text style={s.title}>Additional recon · {rand(sum("amount"))}</Text>
      <Text style={s.hint}>Range for these {pricedLines.length} repairs · {band(sum("low"), sum("high"))}</Text>
      <Btn small kind="primary" label={"Use " + pricedLines.length + " estimates"} style={s.button}
        testID="use-recon-estimates" onPress={() => quote.apply(pricedLines)} />
    </View> : null}
  </>;
}

export function ReconSummary({ review = false }: { review?: boolean }) {
  const quote = useContext(ReconContext);
  const [open, setOpen] = useState(false);
  if (!quote) return null;
  const { data, active, marks } = quote;
  return <View style={s.card} testID="recon-suggestions">
    <View style={s.row}>
      <Text accessibilityRole="header" style={s.title}>Suggested recon</Text>
      {active ? <Btn label={open ? "Close options" : "Price options"} small kind="link" expanded={open}
        style={s.button} testID="recon-basis" onPress={() => setOpen(!open)} /> : null}
    </View>
    {!active ? <Text style={s.hint}>Choose a make and vehicle in Step 1 to see estimates.</Text> : <>
      {data?.repairer ? <Text style={s.hint}>{initialCap(data.repairer)} repairer</Text> : null}
      {open ? <Basis quote={quote} /> : null}
      {!!data?.checks?.length && <View style={s.group}>
        <Text style={s.body}>Worth checking · excluded from costs</Text>
        {data.checks.map((check, i) => <Text style={s.hint} key={i}>• {check}</Text>)}
      </View>}
      {marks.length ? <Text style={s.hint}>Estimates only count once you accept them. Edit amounts in Vehicle condition.</Text>
        : <Text style={s.hint}>Suggestions appear for marked repairs without a cost.</Text>}
      {review ? <Review quote={quote} /> : null}
      <Actions quote={quote} />
    </>}
  </View>;
}

const s = StyleSheet.create({
  card: { marginVertical: 8, backgroundColor: C.ink, borderColor: C.fog, borderWidth: 1, borderRadius: 14, gap: 10, padding: 12 },
  item: { gap: 6, borderRadius: 10, borderWidth: 1, borderColor: C.mist, padding: 10, backgroundColor: C.slate },
  title: { ...body(700), fontSize: 16, lineHeight: 22, color: C.white, flexShrink: 1 },
  price: { ...body(700), fontSize: 17, lineHeight: 22, color: C.green },
  body: { ...TYPE.textSm, color: C.white, flexShrink: 1 },
  hint: { ...TYPE.textSm, color: C.sand, flexShrink: 1 },
  warning: { ...TYPE.textSm, color: C.amber, flexShrink: 1 },
  group: { gap: 8 },
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, justifyContent: "space-between" },
  button: { minHeight: 44, maxWidth: "100%" },
});
