import React, { useState } from "react";
import { Text, View } from "react-native";
import { apiFetch } from "@/src/api";
import { type Correction, destinations, moveItem } from "@/src/features/submit/avaLearning";
import { inspectionPartName } from "@/src/features/submit/guidedInspection";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { TYPE } from "../fonts";
import { C } from "../tokens";
import { Btn } from "../ui";
import { Check, Select } from "./controls";

type Props = { items: Correction[]; vm: SubmitVehicleVM; generation: number };
const path = "/api/inspection/learning";
type Saved = { revision: number; count: number; matches: (string | null)[] };

export function AvaCorrections({ items, vm, generation }: Props) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(0);
  const [chosen, setChosen] = useState<string | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [reuse, setReuse] = useState(false);
  const [message, setMessage] = useState("");
  const item = items[selected];
  const match = saved?.matches[selected] ?? null;
  const target = chosen ?? match;
  const available = target && moveItem(vm.markedPanels, vm.panelPhotos, item, target) !== vm.markedPanels;

  // No work during speech, on Finish, or on a routine form edit.
  async function load() {
    setBusy(true);
    setConfirm(false);
    setReuse(false);
    setMessage("");
    setChosen(null);
    try {
      setSaved(await apiFetch(path + "/suggestions", { method: "POST", generation, body: JSON.stringify({ items }) }));
    } catch {
      setSaved(null);
      setMessage("Couldn’t load your saved corrections. Close and reopen to try again.");
    } finally { setBusy(false); }
  }

  async function remember(action: "save" | "forget" | "clear") {
    if (busy || !saved) return;
    setBusy(true);
    setConfirm(false);
    setMessage("");
    const value = action === "save" ? target : null;
    const change = action === "clear" ? { clear: true } : { item, target: value };
    try {
      const result = await apiFetch(path, { method: "PUT", generation,
        body: JSON.stringify({ revision: saved.revision, ...change }) });
      setSaved({ ...result, matches: saved.matches.map((m, i) => action === "clear" || i === selected ? value : m) });
      setChosen(null);
      setMessage(action === "save" ? "Suggestion saved for next time." : "Saved suggestions updated.");
    } catch {
      setSaved(null);
      setMessage("Couldn’t confirm that change. Close and reopen to check your saved corrections.");
    } finally { setBusy(false); }
  }

  return <View style={{ gap: 8 }}>
    <Btn small label={open ? "Close corrections" : "Correct an Ava item"} expanded={open} disabled={busy}
      testID="ava-corrections" onPress={() => { setOpen(!open); if (!open) void load(); }} />
    {open ? <>
      {items.length > 1 ? <Select title="Ava item" options={items.map((_, i) => i)} value={selected}
        formatter={i => items[i].other + " · " + inspectionPartName(items[i].panel)} disabled={busy}
        onChange={i => { setSelected(i); setChosen(null); setConfirm(false); setReuse(false); setMessage(""); }} /> :
        <Text style={[TYPE.textMd, { color: C.white }]}>{item.other} · {inspectionPartName(item.panel)}</Text>}
      {match ? <Text style={[TYPE.textMd, { color: C.green }]}>Saved suggestion · {inspectionPartName(match)}</Text> : null}
      <Select title="Correct part" value={target} options={destinations} onChange={v => {
        setChosen(v); setConfirm(false); setReuse(false); setMessage("");
      }} formatter={inspectionPartName} placeholder="Choose the correct part" disabled={busy} />
      {saved && !busy && target && target !== match && available ?
        <Check label="Suggest this part next time I use these words at this dealership"
          on={reuse} onPress={() => setReuse(!reuse)} /> : null}
      {available && target ? <Btn small kind="primary" label={"Move to " + inspectionPartName(target)} disabled={busy}
        onPress={() => {
          vm.setMarkedPanels(current => moveItem(current, vm.panelPhotos, item, target));
          setMessage("Check the updated item in the form below.");
          if (reuse && target !== match) void remember("save");
          setReuse(false);
          setConfirm(false);
        }} /> : null}
      {target && !available && !message && !busy ? <Text style={[TYPE.textMd, { color: C.sand }]}>
        Check the form below. Only unchanged items without photos can move to an empty part.
      </Text> : null}
      {saved ? <>
        <Text style={[TYPE.textMd, { color: C.sand }]}>Suggestions are private to you at this dealership. Prices stay with the vehicle.</Text>
        {match ? <Btn small label="Forget this suggestion" disabled={busy} onPress={() => void remember("forget")} /> : null}
        {saved.count ? <Btn small kind="link" disabled={busy} label={confirm ? "Confirm removal of all suggestions" :
          "Forget all saved suggestions (" + saved.count + ")"} onPress={() => confirm ? void remember("clear") : setConfirm(true)} /> : null}
      </> : null}
      {busy || message ? <Text accessibilityLiveRegion="polite" style={[TYPE.textMd, { color: C.white }]}>
        {busy ? "Checking saved suggestions…" : message}
      </Text> : null}
    </> : null}
  </View>;
}
