import React, { useRef, useState } from "react";
import { Text, View } from "react-native";
import { apiFetch } from "@/src/api";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { VIN_REGEX, fmtZar, fmtWhen, resolveState, noteFor, type LookupResponse } from "@/src/components/home/tuGuide";
import { TYPE } from "../fonts";
import { Sheet } from "../Sheet";
import { C } from "../tokens";
import { Btn, Field, Labelled, Row, Rows } from "../ui";

export type LookupForm = { vin: string; plate: string };
const vinText = (v: string) => v.toUpperCase().replace(/\s/g, "").slice(0, 17);
const plateText = (v: string) => v.toUpperCase().replace(/\s/g, "").slice(0, 10);

/** `initial`: the form as it was, or as a scanned disc filled it. Scan disc hands the form to Home (onScan, #1231). */
export default function TuLookupSheet({ initial, onScan, onClose }: { initial: LookupForm; onScan: (form: LookupForm) => void; onClose: () => void }) {
  const [vin, setVin] = useState(() => vinText(initial.vin));
  const [plate, setPlate] = useState(() => plateText(initial.plate));
  const [result, setResult] = useState<LookupResponse | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const valid = VIN_REGEX.test(vin) && plate.length >= 4 && plate.length <= 10;
  const note = result && noteFor(resolveState(result));
  const name = result && [result.year, result.make, result.model, result.derivative].filter(Boolean).join(" ");

  async function submit() {
    if (!valid || busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      const reply = await apiFetch("/api/kredo/tu-values", { method: "POST", body: JSON.stringify({ vin, reg: plate }) });
      setResult(reply);
    } catch (e: any) {
      setError(typeof e?.data?.detail === "string" ? e.data.detail : "Couldn’t fetch values. Try again.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return <Sheet open title="TransUnion value lookup" onClose={onClose} testID="tu-guide-modal"
    actions={result ? <>
      <Btn label="New lookup" testID="tu-guide-new-lookup-btn" onPress={() => { setResult(null); setVin(""); setPlate(""); }} />
      <Btn label="Close" kind="primary" onPress={onClose} />
    </> : <Btn kind="primary" label={pending ? "Looking up…" : error ? "Retry lookup" : "Look up values"}
      disabled={!valid || pending} onPress={() => { void submit(); }} testID="tu-guide-fetch-btn" />}>
    {result ? <View style={{ gap: 14 }}>
      {!!name && <Text style={[TYPE.textMd, { color: C.white }]}>{name}</Text>}
      <Rows>
        <Row label="M&M code" value={result.mm_code || "—"} />
        <Row label="New list price" value={fmtZar(result.list_price) ?? "—"} />
        <Row label="Trade value" value={fmtZar(result.trade) ?? "—"} />
        <Row label="Retail value" value={fmtZar(result.retail) ?? "—"} />
      </Rows>
      {!!note && <Text style={[TYPE.textMd, { color: C.amber }]}>{note}</Text>}
      <Text style={[TYPE.textSm, { color: C.sand }]}>{fmtWhen(result.fetched_at)}</Text>
    </View> : pending ? <TradeAppLoading accessibilityLabel="Looking up vehicle values" /> : <View style={{ gap: 16 }}>
      <Btn icon="getCover" label="Scan disc" onPress={() => onScan({ vin, plate })} testID="tu-guide-scan" />
      <Labelled label="VIN" hint="17 characters, excluding I, O and Q">
        <Field testID="tu-guide-vin-input" autoCapitalize="characters" autoCorrect={false} placeholder="17-character VIN"
          value={vin} onChangeText={v => setVin(vinText(v))} />
      </Labelled>
      <Labelled label="Registration">
        <Field testID="tu-guide-plate-input" autoCapitalize="characters" autoCorrect={false} placeholder="e.g. CA123456"
          value={plate} onChangeText={v => setPlate(plateText(v))} />
      </Labelled>
      {!!error && <Text role="alert" style={[TYPE.textSm, { color: C.red }]}>{error}</Text>}
    </View>}
  </Sheet>;
}
