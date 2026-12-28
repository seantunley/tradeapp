import React, { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { apiFetch } from "@/src/api";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { VIN_REGEX, isYear, fmtZar, fmtWhen, resolveState, noteFor, type LookupResponse } from "@/src/components/home/tuGuide";
import { guideMonth } from "@/src/features/vehicle/tuAnswer";
import { TYPE } from "../fonts";
import { Sheet } from "../Sheet";
import { C } from "../tokens";
import { Btn, Field, Labelled, Row, Rows } from "../ui";
import { Select } from "../submit/controls";
import { CATALOGUE } from "../submit/model";
import { loadOptions } from "../submit/useCatalogue";

export type LookupForm = { vin: string; plate: string; km?: string; year?: string };
const vinText = (v: string) => v.toUpperCase().replace(/\s/g, "").slice(0, 17);
const plateText = (v: string) => v.toUpperCase().replace(/\s/g, "").slice(0, 10);
const kmText = (v: string) => v.replace(/\D/g, "").slice(0, 7);
const yearText = (v: string) => v.replace(/\D/g, "").slice(0, 4);

/** `initial`: the form as it was, or as a scanned disc filled it. Scan disc hands the form to Home (onScan, #1231).
 *  When TransUnion can't link the VIN (MSG039), the dealer picks the car from our catalogue and it is looked up again
 *  by that M&M code, as Get Cover does (#1399, #1120). The server then goes straight to the code: the VIN's "no car"
 *  for the same VIN, plate and mileage is reused, so that is one more TransUnion call, only in that case. */
export default function TuLookupSheet({ initial, onScan, onClose }: { initial: LookupForm; onScan: (form: LookupForm) => void; onClose: () => void }) {
  const [vin, setVin] = useState(() => vinText(initial.vin));
  const [plate, setPlate] = useState(() => plateText(initial.plate));
  const [km, setKm] = useState(() => kmText(initial.km ?? ""));
  const [year, setYear] = useState(() => yearText(initial.year ?? ""));  // asked for, never worked out from the VIN: many makers' VINs don't say it (#1499)
  const [result, setResult] = useState<LookupResponse | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<PickedModel | null>(null);
  const busy = useRef(false);  // a second tap before the first re-render
  const asked = useRef(0);  // the request whose reply may still land; a restart or close moves it on (#1400 review)
  const valid = VIN_REGEX.test(vin) && plate.length >= 4 && plate.length <= 10 && km.length > 0 && isYear(year);
  const unmatched = !!result && resolveState(result) === "not_in_catalogue";
  const note = result && !unmatched && noteFor(resolveState(result));
  const name = result && [result.year, result.make, result.model, result.derivative].filter(Boolean).join(" ");

  async function submit(model?: PickedModel) {
    if (!valid || busy.current) return;
    busy.current = true;
    const mine = ++asked.current;
    setPending(true);
    setError("");
    try {
      const reply = await apiFetch("/api/kredo/tu-values", { method: "POST", body: JSON.stringify(
        { vin, reg: plate, mileage: Number(km), manufacture_year: model?.year ?? Number(year), ...(model ? { mm_code: model.code } : {}) }) });
      if (mine === asked.current) setResult(reply);
    } catch (e: any) {
      if (mine === asked.current) setError(typeof e?.data?.detail === "string" ? e.data.detail : "Couldn’t fetch values. Try again.");
    } finally {
      if (mine === asked.current) { busy.current = false; setPending(false); }
    }
  }
  const restart = () => { asked.current++; busy.current = false; setPending(false); setResult(null); setVin(""); setPlate(""); setKm(""); setYear(""); setPicked(null); setError(""); };
  const close = () => { asked.current++; onClose(); };

  return <Sheet open title="TransUnion value lookup" onClose={close} testID="tu-guide-modal"
    actions={unmatched ? <>
      <Btn label="New lookup" testID="tu-guide-new-lookup-btn" onPress={restart} disabled={pending} />
      <Btn kind="primary" label={pending ? "Looking up…" : "Look up by model"} disabled={!picked || pending}
        onPress={() => { if (picked) void submit(picked); }} testID="tu-guide-model-btn" />
    </> : result ? <>
      <Btn label="New lookup" testID="tu-guide-new-lookup-btn" onPress={restart} />
      <Btn label="Close" kind="primary" onPress={close} />
    </> : <Btn kind="primary" label={pending ? "Looking up…" : error ? "Retry lookup" : "Look up values"}
      disabled={!valid || pending} onPress={() => { void submit(); }} testID="tu-guide-fetch-btn" />}>
    {unmatched ? <View style={{ gap: 16 }}>
      <Text style={[TYPE.textMd, { color: C.amber }]}>
        TransUnion couldn’t match this VIN to a vehicle. Choose the car below to look it up by its model.
      </Text>
      {/* Stays mounted while the model lookup runs, so a failed one keeps the dealer's choices (#1400 review). */}
      <ModelPick year={Number(year)} onPick={setPicked} disabled={pending} />
      {pending && <TradeAppLoading accessibilityLabel="Looking up vehicle values" />}
      {!!error && <Text role="alert" style={[TYPE.textSm, { color: C.red }]}>{error}</Text>}
    </View> : pending ? <TradeAppLoading accessibilityLabel="Looking up vehicle values" /> : result ? <View style={{ gap: 14 }}>
      {!!name && <Text style={[TYPE.textMd, { color: C.white }]}>{name}</Text>}
      <Rows>
        <Row label="M&M code" value={result.mm_code || "—"} />
        <Row label="New list price" value={fmtZar(result.list_price) ?? "—"} />
        <Row label="TransUnion trade" value={fmtZar(result.trade) ?? "—"} />
        <Row label="TransUnion retail" value={fmtZar(result.retail) ?? "—"} />
        {guideMonth(result.guide) ? <Row label="Guide" value={guideMonth(result.guide)} testID="tu-guide-month" /> : null}
      </Rows>
      {!!note && <Text style={[TYPE.textMd, { color: C.amber }]}>{note}</Text>}
      <Text style={[TYPE.textSm, { color: C.sand }]}>{fmtWhen(result.fetched_at)}</Text>
    </View> : <View style={{ gap: 16 }}>
      <Btn icon="getCover" label="Scan disc" onPress={() => onScan({ vin, plate, ...(km ? { km } : {}), ...(year ? { year } : {}) })} testID="tu-guide-scan" />
      <Labelled label="VIN" hint="17 characters, excluding I, O and Q">
        <Field testID="tu-guide-vin-input" autoCapitalize="characters" autoCorrect={false} placeholder="17-character VIN"
          value={vin} onChangeText={v => setVin(vinText(v))} />
      </Labelled>
      <Labelled label="Registration">
        <Field testID="tu-guide-plate-input" autoCapitalize="characters" autoCorrect={false} placeholder="e.g. CA123456"
          value={plate} onChangeText={v => setPlate(plateText(v))} />
      </Labelled>
      <Labelled label="Year of production" hint="The year the car was built">
        <Field testID="tu-guide-year-input" keyboardType="number-pad" placeholder="e.g. 2019"
          value={year} onChangeText={v => setYear(yearText(v))} />
      </Labelled>
      <Labelled label="Mileage (km)" hint="The values are adjusted for the car's kilometres">
        <Field testID="tu-guide-km-input" keyboardType="number-pad" placeholder="e.g. 85000"
          value={km} onChangeText={v => setKm(kmText(v))} />
      </Labelled>
      {!!error && <Text role="alert" style={[TYPE.textSm, { color: C.red }]}>{error}</Text>}
    </View>}
  </Sheet>;
}

const FIELDS = CATALOGUE;  // year, make, model, derivative; fuel and gearbox only when the derivative needs them
type Lists = Record<string, any>;
export type PickedModel = { code: string; year: number };

/** Year, make, model and derivative from our own catalogue (the lists Get Cover uses, shared cache), starting from the
 *  year typed; `onPick` gets the chosen car's M&M code and year, or null until there is exactly one. The list gives a code only when every matching row has
 *  the same one; when the derivative has several, fuel and gearbox narrow it, and a code is never guessed (#1400 review). */
export function ModelPick({ year, onPick, disabled }: { year?: number; onPick: (model: PickedModel | null) => void; disabled?: boolean }) {
  const [vals, setVals] = useState<(string | number | null)[]>(FIELDS.map((_, i) => (i === 0 && year ? year : null)));
  const [lists, setLists] = useState<Record<string, Lists>>({});
  const [failed, setFailed] = useState<string[]>([]);  // the lists that didn't load; Try again asks again
  const [tries, setTries] = useState(0);
  const query = (n: number) => {
    const p = new URLSearchParams();
    FIELDS.slice(0, n).forEach((f, j) => { if (vals[j] != null) p.set(f.key, String(vals[j])); });
    return p.toString();
  };
  const queries = [...FIELDS.map((_, i) => query(i)), query(FIELDS.length)];  // the last one: every choice so far
  const key = queries.join("|");
  useEffect(() => {
    let live = true;
    for (const q of new Set(key.split("|"))) {
      loadOptions(q).then((r) => live && setLists((l) => (l[q] ? l : { ...l, [q]: r })))
        .catch(() => { if (live) setFailed((f) => (f.includes(q) ? f : [...f, q])); });  // silent-ok: shown below with Try again
    }
    return () => { live = false; };
  }, [key, tries]);
  const derivative = vals[3] != null ? String(vals[3]) : null;
  const code = derivative ? lists[queries[FIELDS.length]]?.derivative_mm_codes?.[derivative] ?? null : null;
  const narrow = !!derivative && !!lists[queries[4]] && !lists[queries[4]].derivative_mm_codes?.[derivative];  // several codes for it
  const settled = !!lists[queries[FIELDS.length]];
  const pickedYear = Number(vals[0]);
  useEffect(() => { onPick(code ? { code, year: pickedYear } : null); }, [code, pickedYear, onPick]);
  return <View style={{ gap: 12 }}>
    {FIELDS.map((f, i) => (i < 4 || narrow) && <Labelled key={f.key} label={f.label}>
      <Select title={f.label} value={vals[i]} disabled={disabled || (i > 0 && vals[i - 1] == null)}
        options={(i === 0 || vals[i - 1] != null ? lists[queries[i]]?.[f.list] : null) ?? []}
        onChange={(v) => setVals((old) => old.map((x, j) => (j < i ? x : j === i ? v : null)))} testID={`tu-pick-${f.key}`} />
    </Labelled>)}
    {!!derivative && settled && !code && (!narrow || vals[5] != null) && <Text role="alert" style={[TYPE.textSm, { color: C.amber }]}
      testID="tu-pick-no-code">This car has more than one TransUnion code. Load it through Get Cover to look it up.</Text>}
    {queries.some((q) => failed.includes(q)) && <View style={{ gap: 8 }}>
      <Text role="alert" style={[TYPE.textSm, { color: C.red }]}>Couldn’t load the list of cars.</Text>
      <Btn small label="Try again" onPress={() => { setFailed([]); setTries((n) => n + 1); }} testID="tu-pick-retry" />
    </View>}
  </View>;
}
