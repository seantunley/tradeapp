import React, { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { reconRand } from "../../format";
import { phone as p } from "../../Phone";
import { Sheet } from "../../Sheet";
import { Select } from "../../submit/controls";
import { C, useDesk } from "../../tokens";
import { Btn, Field, Labelled } from "../../ui";
import { type Draft, type Editor, type Invoices, type Rates, initialForm, input, needsVehicle, workName, workshops } from "./contract";

const sources = { dealer: "Dealership rate", supplier: "Verified supplier quote" };
const repairers = { independent: "Independent", approved: "Manufacturer-approved" };
const paints = { standard: "Standard", metallic: "Metallic", pearl: "Pearl" };
const parts = { original: "Original", alternative: "Alternative" };
const message = (status?: number, detail?: string) => {
  if (status === 409 && detail === "This rate is already recorded.") return "This rate is already recorded. Edit the existing rate instead.";
  if (status === 409 && detail === "Remove an outdated rate before adding another.") return detail;
  if (status === 409 && detail === "Record a completed deal before adding invoices.") return detail;
  if (status === 409) return "This record has changed. Reload and check the latest details.";
  if (status === 403 || status === 404) return "This record is no longer available. Reopen your dealership.";
  if (status === 422 || status === 400) return "Check the repair, supplier and amounts before saving.";
  return "Save could not be confirmed. Reload to check before trying again.";
};

type Props = {
  edit: Editor; path: string; generation: number; cancel: () => void;
  saved: (data: Rates | Invoices, removed: boolean) => void; reload: () => void;
};

export function CostEditor({ edit, path, generation, saved, cancel, reload }: Props) {
  const [form, set] = useState(() => initialForm(edit));
  const [checked, check] = useState(false);
  const [busy, wait] = useState(false);
  const [removing, remove] = useState(false);
  const [failure, fail] = useState("");
  const flight = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const desk = useDesk();
  const book = edit.book;
  const line = "line" in edit ? edit.line : undefined;
  const rate = "line" in edit ? undefined : edit.rate;
  const [more, expand] = useState(!!(rate?.make || rate?.province || rate?.year || form.tyre_size || form.parts || form.paint));
  const { errors, payload } = input(edit, form);
  const invalid = Object.keys(errors).length > 0;
  const title = line ? line.actual ? "Edit invoice" : "Record invoice" : rate ? "Edit rate" : "Add rate";
  const close = () => { if (!flight.current) cancel(); };
  const submit = async () => {
    if (flight.current || generation !== authGeneration() || !alive.current) return;
    if (!removing && invalid) { check(true); return; }
    flight.current = true;
    wait(true);
    fail("");
    const row = "line" in edit
      ? "/" + edit.line.index + (removing ? "?revision=" + edit.line.actual?.revision + "&condition_revision=" + edit.book.condition_revision : "")
      : rate ? "/" + encodeURIComponent(rate.id) + (removing ? "?revision=" + rate.revision : "") : "";
    try {
      const result = await apiFetch(path + row, {
        generation, method: removing ? "DELETE" : row ? "PUT" : "POST",
        body: removing ? undefined : JSON.stringify(payload),
      });
      if (alive.current && generation === authGeneration()) saved(result, removing);
    } catch (error: any) {
      if (alive.current && generation === authGeneration()) fail(message(error?.status, error?.message));
    } finally {
      flight.current = false;
      if (alive.current) wait(false);
    }
  };

  function field(key: keyof Draft, label: string, limit: number, type?: "money" | "year", hint?: string) {
    return <Labelled label={label} error={checked ? errors[key] : undefined} hint={hint} style={{ flexGrow: 1, flexBasis: 154 }}>
      <Field value={form[key]} testID={"cost-" + key} prefix={type === "money" ? "R" : undefined}
        keyboardType={type ? "number-pad" : "default"} maxLength={limit} editable={!busy}
        placeholder={key === "as_of" ? "YYYY-MM-DD" : key === "tyre_size" ? "225/45 R18" : undefined}
        onChangeText={value => set({ ...form, [key]: value })} />
    </Labelled>;
  }
  function pick(key: keyof Draft, label: string, choices: Record<string, string>, empty?: string) {
    const items = Object.entries(choices);
    const shown = empty ? [["", empty], ...items] : items;
    return <Labelled label={label} error={checked ? errors[key] : undefined} style={{ flexGrow: 1, flexBasis: 210 }}>
      <Select title={label} testID={"cost-" + key} disabled={busy} placeholder="Choose…"
        options={shown.map(([, name]) => name)} value={shown.find(([id]) => id === form[key])?.[1] ?? null}
        onChange={name => {
          const value = shown.find(([, item]) => item === name)?.[0] ?? "";
          const next = { ...form, [key]: value };
          if (key === "panel" && value && !book.panel_operations[value]?.includes(form.operation)) next.operation = "";
          set(next);
        }} />
    </Labelled>;
  }
  const supplierNames = new Set<string>();
  const supplierChoices = Object.fromEntries(workshops(edit).map(s => {
    let name = s.name;
    for (let n = 2; supplierNames.has(name) || name === "No supplier selected"; n++) name = s.name + " (" + n + ")";
    supplierNames.add(name);
    return [s.id, name];
  }));
  const needCar = !line && needsVehicle(form);
  const needTyre = !line && form.operation === "tyre_replace";
  const expanded = more || !!(checked && (errors.year || (!needCar && (errors.model || errors.make)) || (!needTyre && errors.tyre_size)));
  const ops = form.panel ? Object.fromEntries(Object.entries(book.operations)
    .filter(([key]) => book.panel_operations[form.panel]?.includes(key))) : book.operations;
  const rowStyle = { flexDirection: "row", flexWrap: "wrap", gap: 12 } as const;
  return <Sheet open title={title} onClose={close} testID="cost-editor" accent={C.green} width={640} actions={
    <View style={{ gap: 8, width: "100%" }}>
      {failure ? <View style={p.row}>
        <Text role="alert" style={[p.small, p.grow, { color: C.amber }]}>{failure}</Text>
        <Btn label="Reload" small onPress={reload} />
      </View> : null}
      {checked && invalid && !removing ? <Text role="alert" style={[p.small, { color: C.amber }]}>Check the highlighted fields.</Text> : null}
      <View style={[p.row, { justifyContent: "flex-end" }]}>
        <Btn label={removing ? "Keep" : "Cancel"} onPress={removing ? () => remove(false) : close} disabled={busy} small />
        <Btn label={busy ? "Saving…" : removing ? "Remove" : line ? "Save invoice" : "Save rate"}
          onPress={() => { void submit(); }} disabled={busy} kind={removing ? "danger" : "primary"}
          testID="cost-save" style={!desk && p.grow} small />
      </View>
    </View>
  }>
    {removing ? <Text style={p.label}>Remove this {line ? "invoice entry from the report" : "rate from future estimates"}? The vehicle’s recorded estimate stays the same.</Text> :
    <View style={{ gap: 14 }}>
      {line ? <View style={{ gap: 3 }}>
        <Text style={p.label}>{workName(line)}</Text>
        <Text style={p.small}>Estimated {reconRand(line.estimate)} · Enter only this repair’s share of the invoice.</Text>
      </View> : <View style={rowStyle}>{pick("source", "Price source", sources)}</View>}
      {"rates" in book ? <View style={rowStyle}>{pick("panel", needCar ? "Part or area *" : "Part or area",
        Object.fromEntries(Object.entries(book.panels).filter(([id]) => book.panel_operations[id]?.length)), "All matching parts")}</View> : null}
      <View style={rowStyle}>
        {pick("operation", "Repair *", ops)}
        {pick("repairer", "Repairer *", repairers)}
      </View>
      <View style={rowStyle}>
        {line ? field("amount", "Invoice cost *", 13, "money") : <>
          {field("low", "Price or minimum *", 13, "money")}
          {field("high", "Maximum", 13, "money", "Leave blank for a fixed price.")}
        </>}
      </View>
      <Text style={p.meta}>Use whole rand including VAT.</Text>
      {line || form.source === "supplier" ? <View style={rowStyle}>
        {pick("supplier_id", line ? "Supplier" : "Supplier *", supplierChoices, line ? "No supplier selected" : undefined)}
        {!line && !book.suppliers.length ? <Text style={p.small}>Add a supplier in Recon suppliers first.</Text> : null}
      </View> : null}
      <View style={rowStyle}>
        {field("reference", line ? "Invoice number *" : form.source === "supplier" ? "Quote reference *" : "Rate reference", line ? 60 : 80)}
        {field("as_of", line ? "Invoice date *" : "Price date *", 10, undefined, "YYYY-MM-DD")}
      </View>
      {needTyre ? <View style={rowStyle}>{field("tyre_size", "Tyre size *", 24)}</View> : null}
      {needCar ? <View style={rowStyle}>{field("make", "Make *", 80)}{field("model", "Vehicle range *", 120)}</View> : null}
      <Btn label={line ? "Repair details" : "Vehicle and repair details"} expanded={expanded} small
        icon={expanded ? "chevUp" : "down"} onPress={() => expand(!expanded)} disabled={busy} />
      {expanded ? <>
        {"rates" in book ? <>
          <Text style={p.meta}>Leave a field empty to apply the rate to all matching vehicles.</Text>
          {!needCar ? <View style={rowStyle}>{field("make", "Make", 80)}{field("model", "Vehicle range", 120)}</View> : null}
          <View style={rowStyle}>{field("derivative", "Derivative", 160)}{field("year", "Year", 4, "year")}</View>
          <View style={rowStyle}>{pick("province", "Province", Object.fromEntries(book.provinces.map(v => [v, v])), "All provinces")}</View>
        </> : null}
        <View style={rowStyle}>
          {pick("paint", "Paint", paints, "Unspecified")}
          {pick("parts", "Parts", parts, "Unspecified")}
        </View>
        {!needTyre ? <View style={rowStyle}>{field("tyre_size", "Tyre size", 24)}</View> : null}
      </> : null}
      {rate || line?.actual ? <Btn kind="danger" small label={rate ? "Remove rate" : "Remove invoice entry"} testID="cost-remove"
        disabled={busy} onPress={() => { remove(true); fail(""); }} /> : null}
    </View>}
  </Sheet>;
}
