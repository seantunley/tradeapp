/** The estimator never changes the inspection while fetching. Dealers explicitly
 * accept amounts, or enter them through the existing fields as before. */
import React, { createContext, useContext, useState } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useDialog } from "@/src/components/feedback/dialog";
import { PANELS, photoSlots } from "@/src/features/submit/options";
import { type CostLine, type ReconSuggestions, priced } from "@/src/features/submit/useReconSuggestions";
import { body, TYPE } from "../fonts";
import { dayMonthYear, rand } from "../format";
import { NavIcon } from "../NavIcon";
import { C, HOME } from "../tokens";
import { Btn, Field } from "../ui";
import { Select } from "./controls";
import { ReconPhotoHint } from "./ReconPhotoHint";

export const ReconContext = createContext<ReconSuggestions | null>(null);
const nameOf = (panel: string) => PANELS.find(([id]) => panel === id)?.[1] ?? panel;
const initialCap = (s: string) => s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ") : "";
const band = (low: number, high: number) => low === high ? rand(low) : rand(low) + " – " + rand(high);

function TyreSize({ quote }: { quote: ReconSuggestions }) {
  const [text, setText] = useState(quote.basis.tyre_size ?? "");
  const [invalid, setInvalid] = useState(false);
  const commit = () => {
    const size = text.toUpperCase().replace(/\s/g, "");
    const valid = /^(?:P|LT)?[1-4]\d{2}\/[1-9]\dZ?R[1-3]\d(?:C|LT)?(?:\d{2,3}(?:\/\d{2,3})?[A-Z])?(?:XL)?$/.test(size);
    setInvalid(!!size && !valid);
    quote.change({ tyre_size: valid ? text.trim().toUpperCase() : undefined });
  };
  return <>
    <Text style={s.body}>Tyre size (optional)</Text>
    <Field value={text} accessibilityLabel="Tyre size" placeholder="225/45 R18" maxLength={24}
      onChangeText={value => { setText(value); setInvalid(false); }} onBlur={commit} />
    {invalid ? <Text accessibilityRole="alert" style={s.warning}>Enter a full size such as 225/45 R18.</Text> : null}
  </>;
}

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
    <Text style={s.hint}>{basis.pricing === "local" ? "Only your rates, invoices and quotes." : "Looks up market prices first. Your own prices are used when none are found."}</Text>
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
    <TyreSize quote={quote} key={quote.scope} />
    <Text style={s.hint}>Existing costs stay unchanged.</Text>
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
  if (data?.research === "review") return <Text style={s.hint}>Verify provisional prices with a workshop.</Text>;
  if (data?.research === "empty") return <Text style={s.hint}>No matching market prices found. Use available dealership costs or enter a quote.</Text>;
  if (data?.research === "unavailable" && quote.marks.length) return <Text style={s.hint}>Market search unavailable. Using dealership costs where available.</Text>;
  if (data?.research !== "available") return null;
  return <View style={s.group}>
    <Text style={s.hint}>Research shares vehicle specifications and marked repairs externally. Photos and private notes stay out of this search.</Text>
    <Btn small label={data.search_required ? "Search remaining prices" : "Research this vehicle"}
      style={s.button} testID="recon-research" onPress={quote.research} />
  </View>;
}

function Estimate({ quote, line, review = false, wide = false }: { quote: ReconSuggestions; line: CostLine; review?: boolean; wide?: boolean }) {
  const [details, setDetails] = useState(!review);
  const dialog = useDialog();
  const title = nameOf(line.panel);
  const options = line.options ?? [];
  const hasPrice = priced(line);
  const confidence = initialCap(line.confidence);
  const tone = confidence === "High" ? C.green : confidence === "Medium" ? C.sky : C.amber;
  const status = line.indicative ? "Allowance" : line.guide ? "Guide" : line.provisional ? "Provisional" : "";
  const work = line.operation === "detail_valet" ? "Full vehicle valet" : line.label;
  const price = hasPrice ? rand(line.amount) : line.search_pending && quote.busy ? "Checking…" : "Unpriced";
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
  return <View style={review ? s.item : s.inline} testID={"estimate-" + line.panel}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: details }}
      accessibilityLabel={[title, line.label, status, price, hasPrice && confidence + " confidence"].filter(Boolean).join(", ")}
      testID={"toggle-estimate-" + line.panel} onPress={() => setDetails(!details)}
      style={({ pressed }) => [s.toggle, pressed && s.selected]}>
      <View style={[s.caption, wide && s.horizontal]}>
        <Text style={[s.title, wide && s.flex]}>{review ? title : line.label}</Text>
        {review ? <Text style={[s.hint, wide && s.flex]}>{work}</Text> : null}
      </View>
      <View style={[s.amount, wide && s.columns]}>
        <Text style={[hasPrice ? s.price : s.hint, wide && s.numeric]}>{price}</Text>
        {hasPrice ? <View style={wide && s.badgeColumn}>
          <Text style={[s.badge, { color: tone, backgroundColor: tone + "1A" }]}>{status ? status + " · " + confidence : confidence + " confidence"}</Text>
        </View> : null}
      </View>
      <NavIcon name={details ? "chevUp" : "down"} size={16} color={C.paper} />
    </Pressable>
    {details ? <View style={s.detail}>
      {hasPrice ? <Text style={s.body}>{band(line.low, line.high)} · {confidence} confidence</Text> : null}
      {hasPrice && line.indicative ? <Text style={s.warning}>
        Planning allowance · No comparable prices. Confirm with a workshop.
      </Text> : hasPrice && line.guide ? <Text style={s.warning}>
        SA price guide · {line.samples} prices · Confirm local cost and VAT
      </Text> : hasPrice && line.market ? <Text style={s.hint}>
        {(line.provisional ? "Provisional market average" : "Market average") + " · " + line.samples + " prices"}</Text> : null}
      <View style={s.group}>
        {line.reason ? <Text style={s.hint}>{line.reason}</Text> : null}
        {hasPrice && !line.indicative && !line.market ? <Text style={s.hint}>{[initialCap(line.source), line.network ? line.samples + "+ vehicles" : line.samples + (line.samples === 1 ? " price" : " prices"),
          line.as_of && dayMonthYear(line.as_of)].filter(Boolean).join(" · ")}</Text> : null}
        {hasPrice && line.market && line.as_of ? <Text style={s.hint}>{dayMonthYear(line.as_of)}</Text> : null}
        {options.length > 1 || (options.length && !line.operation) ? <Select title={"Work on " + title} value={options.find(o => o.key === line.operation)?.label ?? null}
          options={options.map(o => o.label)} placeholder="Choose repair" testID={"work-" + line.panel}
          onChange={label => {
            const option = options.find(o => o.label === label);
            if (option) quote.choose(line.panel, option.key);
          }} /> : null}
      </View>
      {hasPrice && manual ? <Text style={s.warning}>Check this work isn’t already covered by a manual line.</Text> : null}
      {hasPrice ? <View>
        <Btn small kind="primary" label={line.indicative ? "Review allowance" : "Use estimate"} testID={"use-estimate-" + line.panel} style={s.button}
          accessibilityLabel={(line.indicative ? "Review allowance of " : "Use ") + rand(line.amount) + " for " + title} onPress={accept} />
      </View> : null}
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

function Totals({ quote }: { quote: ReconSuggestions }) {
  const prices = quote.lines.filter(priced);
  if (!prices.length) return null;
  const total = prices.reduce((sum, line) => sum + line.amount, 0);
  const allowance = prices.reduce((sum, line) => sum + (line.indicative ? line.amount : 0), 0);
  const missing = quote.marks.length - prices.length;
  return <View style={s.totals} testID="suggested-totals">
    <View style={s.row}>
      <View style={s.caption}>
        <Text style={s.total} testID="suggested-amount">{rand(total)}</Text>
        <Text style={s.hint}>{prices.length} to review{missing > 0 ? " · " + missing + " unpriced" : ""}</Text>
      </View>
      <View style={s.amount}>
        <Text style={s.hint}>In valuation</Text>
        <Text style={s.included}>{rand(quote.vm.reconTotal)}</Text>
      </View>
    </View>
    {allowance ? <Text style={s.warning}>Includes {rand(allowance)} in allowances</Text> : null}
  </View>;
}

function Review({ quote }: { quote: ReconSuggestions }) {
  const wide = useWindowDimensions().width >= 1200;
  const prices = quote.lines.filter(priced);
  const pricedLines = prices.filter(line => !line.guide && !line.indicative);
  const hasManual = quote.vm.reconItems.some(item => Number(item.amount.replace(/,/g, "")) > 0);
  const sum = (field: "low" | "amount" | "high") => pricedLines.reduce((total, line) => total + line[field], 0);
  return <>
    {hasManual && prices.length ? <Text style={s.warning}>Check for overlap with manual costs.</Text> : null}
    {quote.lines.length ? <View>{quote.lines.map(line => <Estimate key={line.panel} line={line} quote={quote} review wide={wide} />)}</View> : null}
    {pricedLines.length > 1 && !hasManual ? <View style={s.group}>
      <Text style={s.title}>Apply together · {rand(sum("amount"))}</Text>
      <Text style={s.hint}>Range for these {pricedLines.length} repairs · {band(sum("low"), sum("high"))}</Text>
      {prices.length > pricedLines.length ? <Text style={s.hint}>Confirm guides and allowances separately.</Text> : null}
      <Btn small kind="primary" label={"Use " + pricedLines.length + " estimates"} style={s.button}
        testID="use-recon-estimates" onPress={() => quote.apply(pricedLines)} />
    </View> : null}
  </>;
}

export function ReconSummary({ review = false }: { review?: boolean }) {
  const quote = useContext(ReconContext);
  const [open, setOpen] = useState(false);
  const [checksOpen, setChecksOpen] = useState(false);
  if (!quote) return null;
  const { data, active, marks } = quote;
  return <View style={s.card} testID="recon-suggestions">
    <View style={s.row}>
      <View style={s.caption}>
        <Text accessibilityRole="header" style={s.title}>Suggested recon</Text>
        {active && data?.repairer ? <Text style={s.meta}>{initialCap(data.repairer)} repairer</Text> : null}
      </View>
      {active ? <Btn label={open ? "Close options" : "Price options"} small kind="link" expanded={open}
        style={s.button} testID="recon-basis" onPress={() => setOpen(!open)} /> : null}
    </View>
    {!active ? <Text style={s.hint}>Choose a make and vehicle in Step 1 to see estimates.</Text> : <>
      {review ? <Totals quote={quote} /> : null}
      {open ? <Basis quote={quote} /> : null}
      {!marks.length ? <Text style={s.hint}>Mark a repair without a cost to see suggestions.</Text>
        : !review ? <Text style={s.hint}>Open a repair to review its price. Only accepted costs count.</Text> : null}
      {review ? <Review quote={quote} /> : null}
      <Actions quote={quote} />
      {!!data?.checks?.length && <View style={s.group}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: checksOpen }} testID="recon-checks"
          style={[s.row, s.button]} onPress={() => setChecksOpen(!checksOpen)}>
          <Text style={s.body}>Worth checking ({data.checks.length}) · No cost</Text>
          <NavIcon name={checksOpen ? "chevUp" : "down"} size={16} color={C.paper} />
        </Pressable>
        {checksOpen && data.checks.map((check, i) => <Text style={s.hint} key={i}>• {check}</Text>)}
      </View>}
    </>}
  </View>;
}

const s = StyleSheet.create({
  card: { marginVertical: 8, backgroundColor: HOME.panel, borderColor: HOME.edge, borderWidth: 1, borderRadius: 16, gap: 8, padding: 12 },
  totals: { gap: 6, paddingBottom: 8 },
  total: { ...TYPE.displayMd, lineHeight: 50, color: C.green },
  included: { ...TYPE.displaySm, lineHeight: 32, color: C.white },
  item: { borderTopWidth: 1, borderColor: HOME.edge },
  inline: { backgroundColor: C.slate, paddingHorizontal: 10, borderRadius: 10 },
  toggle: { flexDirection: "row", alignItems: "center", minHeight: 64, paddingVertical: 10, gap: 10 },
  selected: { backgroundColor: C.wash },
  caption: { flex: 1, minWidth: 0, gap: 2 },
  flex: { flex: 1 },
  amount: { alignItems: "flex-end", gap: 3, maxWidth: "48%" },
  horizontal: { flexDirection: "row", alignItems: "center", gap: 16, flexWrap: "wrap" },
  columns: { flexDirection: "row", alignItems: "center", gap: 12, width: 246 },
  numeric: { width: 108, textAlign: "right" },
  badgeColumn: { flex: 1, alignItems: "flex-end" },
  badge: { ...TYPE.textXs, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 1 },
  meta: { ...TYPE.textXs, color: C.sand },
  detail: { paddingVertical: 12, gap: 8 },
  title: { ...body(700), fontSize: 16, lineHeight: 22, color: C.white, flexShrink: 1 },
  price: { ...body(700), fontSize: 16, lineHeight: 22, fontVariant: ["tabular-nums"], color: C.white },
  body: { ...TYPE.textSm, color: C.white, flexShrink: 1 },
  hint: { ...TYPE.textSm, color: C.sand, flexShrink: 1 },
  warning: { ...TYPE.textSm, color: C.amber, flexShrink: 1 },
  group: { gap: 8 },
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, justifyContent: "space-between" },
  button: { minHeight: 44, maxWidth: "100%" },
});
