import React, { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { apiFetch } from "@/src/api";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { VIN_REGEX, fmtZar, fmtWhen, resolveState, noteFor, type LookupResponse } from "@/src/components/home/tuGuide";
import { TYPE } from "../fonts";
import { Sheet } from "../Sheet";
import { C } from "../tokens";
import { Btn, Field, Labelled, Row, Rows } from "../ui";
import { Select } from "../submit/controls";
import { CATALOGUE } from "../submit/model";
import { loadOptions } from "../submit/useCatalogue";

export type LookupForm = { vin: string; plate: string; km?: string };
const vinText = (v: string) => v.toUpperCase().replace(/\s/g, "").slice(0, 17);
const plateText = (v: string) => v.toUpperCase().replace(/\s/g, "").slice(0, 10);
const kmText = (v: string) => v.replace(/\D/g, "").slice(0, 7);

/** `initial`: the form as it was, or as a scanned disc filled it. Scan disc hands the form to Home (onScan, #1231).
 *  When TransUnion can't link the VIN (MSG039), the dealer picks the car from our catalogue and it is looked up again
 *  by that M&M code, as Get Cover does (#1399, #1120). The server then goes straight to the code: the VIN's "no car"
 *  for the same VIN, plate and mileage is reused, so that is one more TransUnion call, only in that case. */
export default function TuLookupSheet({ initial, onScan, onClose }: { initial: LookupForm; onScan: (form: LookupForm) => void; onClose: () => void }) {
  const [vin, setVin] = useState(() => vinText(initial.vin));
  const [plate, setPlate] = useState(() => plateText(initial.plate));
  const [km, setKm] = useState(() => kmText(initial.km ?? ""));
  const [result, setResult] = useState<LookupResponse | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [mm, setMm] = useState<string | null>(null);
  const busy = useRef(false);
  const valid = VIN_REGEX.test(vin) && plate.length >= 4 && plate.length <= 10 && km.length > 0;
  const unmatched = !!result && resolveState(result) === "not_in_catalogue";
  const note = result && !unmatched && noteFor(resolveState(result));
  const name = result && [result.year, result.make, result.model, result.derivative].filter(Boolean).join(" ");

  async function submit(code?: string) {
    if (!valid || busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      const reply = await apiFetch("/api/kredo/tu-values", { method: "POST", body: JSON.stringify(
        { vin, reg: plate, mileage: Number(km), ...(code ? { mm_code: code } : {}) }) });
      setResult(reply);
      setMm(null);
    } catch (e: any) {
      setError(typeof e?.data?.detail === "string" ? e.data.detail : "Couldn’t fetch values. Try again.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  const restart = () => { setResult(null); setVin(""); setPlate(""); setKm(""); setMm(null); setError(""); };

  return <Sheet open title="TransUnion value lookup" onClose={onClose} testID="tu-guide-modal"
    actions={unmatched ? <>
      <Btn label="New lookup" testID="tu-guide-new-lookup-btn" onPress={restart} />
      <Btn kind="primary" label={pending ? "Looking up…" : "Look up by model"} disabled={!mm || pending}
        onPress={() => { if (mm) void submit(mm); }} testID="tu-guide-model-btn" />
    </> : result ? <>
      <Btn label="New lookup" testID="tu-guide-new-lookup-btn" onPress={restart} />
      <Btn label="Close" kind="primary" onPress={onClose} />
    </> : <Btn kind="primary" label={pending ? "Looking up…" : error ? "Retry lookup" : "Look up values"}
      disabled={!valid || pending} onPress={() => { void submit(); }} testID="tu-guide-fetch-btn" />}>
    {pending ? <TradeAppLoading accessibilityLabel="Looking up vehicle values" /> : unmatched ? <View style={{ gap: 16 }}>
      <Text style={[TYPE.textMd, { color: C.amber }]}>
        TransUnion couldn’t match this VIN to a vehicle. Choose the car below to look it up by its model.
      </Text>
      <ModelPick onCode={setMm} />
      {!!error && <Text role="alert" style={[TYPE.textSm, { color: C.red }]}>{error}</Text>}
    </View> : result ? <View style={{ gap: 14 }}>
      {!!name && <Text style={[TYPE.textMd, { color: C.white }]}>{name}</Text>}
      <Rows>
        <Row label="M&M code" value={result.mm_code || "—"} />
        <Row label="New list price" value={fmtZar(result.list_price) ?? "—"} />
        <Row label="Trade value" value={fmtZar(result.trade) ?? "—"} />
        <Row label="Retail value" value={fmtZar(result.retail) ?? "—"} />
      </Rows>
      {!!note && <Text style={[TYPE.textMd, { color: C.amber }]}>{note}</Text>}
      <Text style={[TYPE.textSm, { color: C.sand }]}>{fmtWhen(result.fetched_at)}</Text>
    </View> : <View style={{ gap: 16 }}>
      <Btn icon="getCover" label="Scan disc" onPress={() => onScan({ vin, plate, ...(km ? { km } : {}) })} testID="tu-guide-scan" />
      <Labelled label="VIN" hint="17 characters, excluding I, O and Q">
        <Field testID="tu-guide-vin-input" autoCapitalize="characters" autoCorrect={false} placeholder="17-character VIN"
          value={vin} onChangeText={v => setVin(vinText(v))} />
      </Labelled>
      <Labelled label="Registration">
        <Field testID="tu-guide-plate-input" autoCapitalize="characters" autoCorrect={false} placeholder="e.g. CA123456"
          value={plate} onChangeText={v => setPlate(plateText(v))} />
      </Labelled>
      <Labelled label="Mileage (km)" hint="The values are adjusted for the car's kilometres">
        <Field testID="tu-guide-km-input" keyboardType="number-pad" placeholder="e.g. 85000"
          value={km} onChangeText={v => setKm(kmText(v))} />
      </Labelled>
      {!!error && <Text role="alert" style={[TYPE.textSm, { color: C.red }]}>{error}</Text>}
    </View>}
  </Sheet>;
}

const FIELDS = CATALOGUE.slice(0, 4);  // year of production, make, model, derivative
type Lists = Record<string, any>;

/** Year, make, model and derivative from our own catalogue (the lists Get Cover uses, shared cache); `onCode` gets the
 *  chosen derivative's M&M code, or null until one is chosen. */
function ModelPick({ onCode }: { onCode: (mm: string | null) => void }) {
  const [vals, setVals] = useState<(string | number | null)[]>([null, null, null, null]);
  const [lists, setLists] = useState<Record<string, Lists>>({});
  const queries = FIELDS.map((_, i) => {
    const p = new URLSearchParams();
    FIELDS.slice(0, i).forEach((f, j) => { if (vals[j] != null) p.set(f.key, String(vals[j])); });
    return p.toString();
  });
  const key = queries.join("|");
  useEffect(() => {
    let live = true;
    for (const q of new Set(key.split("|"))) {
      loadOptions(q).then((r) => live && setLists((l) => (l[q] ? l : { ...l, [q]: r }))).catch(() => {});  // silent-ok: apiFetch reports a failed request; the list loads again when the choices change
    }
    return () => { live = false; };
  }, [key]);
  const code = vals[3] != null ? lists[queries[3]]?.derivative_mm_codes?.[String(vals[3])] ?? null : null;
  useEffect(() => { onCode(code); }, [code, onCode]);
  return <View style={{ gap: 12 }}>
    {FIELDS.map((f, i) => <Labelled key={f.key} label={f.label}>
      <Select title={f.label} value={vals[i]} disabled={i > 0 && vals[i - 1] == null}
        options={(i === 0 || vals[i - 1] != null ? lists[queries[i]]?.[f.list] : null) ?? []}
        onChange={(v) => setVals((old) => old.map((x, j) => (j < i ? x : j === i ? v : null)))} testID={`tu-pick-${f.key}`} />
    </Labelled>)}
  </View>;
}
