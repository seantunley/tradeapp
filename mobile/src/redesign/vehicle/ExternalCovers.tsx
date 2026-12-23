/** External covers on Covers received (#1478): what outside dealers agreed to pay, added before the deal is done.
 *  Listed on their own: never in the TradeAPP cover count or the highest cover (#645). */
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { dialog } from "@/src/components/feedback/dialog";
import { toast } from "@/src/components/feedback/toast";
import { Badge, blank, BuyerFields, DirectoryList, formReady, type Buyer } from "../ExternalDealers";
import { body, TYPE } from "../fonts";
import { dayMonthTime, parseRand, rand } from "../format";
import { NavIcon } from "../NavIcon";
import { phone as p } from "../Phone";
import { Sheet } from "../Sheet";
import { C, useDesk } from "../tokens";
import { Btn, Chip, Chips, Field, Labelled } from "../ui";
import { D, ds } from "./desktopStyles";
import { coverPhase, type ExternalCover } from "./useExternalCovers";
import type { VehicleScreen } from "./useVehicleScreen";

const sand = [TYPE.textSm, { color: C.sand }];
const group = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
const PENDING = ["queued", "retrying", "sent", "opened", "verified", "failed"];

const REPLIES: Record<string, string> = {
  price: "The dealer says the amount is wrong.", denied: "The dealer says they didn’t offer to cover this vehicle.",
  wrong_vehicle: "The dealer says the vehicle is incorrect.", incorrect_details: "The dealer says the details are incorrect.",
  unauthorised: "The contact can’t confirm for this dealership.",
  unexpected: "This contact stopped all requests. Check the details with the dealer.",
  locked: "Too many incorrect codes. Check the mobile number before asking again.",
};

function note(c: ExternalCover) {
  if (c.phase === "changed") return "The vehicle changed after this cover was given. Ask the dealer to confirm it again.";
  if (c.reason && REPLIES[c.reason]) return REPLIES[c.reason];
  if (c.phase === "matched") return `The dealer confirmed this cover${c.answered ? ` on ${dayMonthTime(c.answered)}` : ""}.`;
  if (c.phase === "failed") return "The email couldn’t be delivered. Check the address before asking again.";
  if (c.phase === "expired") return "The dealer didn’t reply within 48 hours.";
  if (PENDING.includes(c.phase)) return `Waiting for the dealer to confirm. The link expires ${dayMonthTime(c.expires)}.`;
  return "The dealer hasn’t been asked to confirm this cover.";
}

function Amount({ value, onChange }: { value: number | null; onChange: (n: number | null) => void }) {
  return <Labelled label="Cover amount" hint="Whole rand, as agreed with the dealer.">
    <Field testID="external-amount" prefix="R" value={value ? group(value) : ""} placeholder="Enter amount" keyboardType="number-pad"
      maxLength={15} onChangeText={v => onChange(parseRand(v))} />
  </Labelled>;
}

function AddCover({ x, close }: { x: VehicleScreen; close: () => void }) {
  const desk = useDesk();
  const e = x.external;
  const [amount, setAmount] = useState<number | null>(null);
  const [saved, setSaved] = useState(false);
  const [buyer, pick] = useState<Buyer | null>(null);
  const [form, setForm] = useState(blank);
  const [permission, setPermission] = useState(false);
  const ready = !!amount && !e.saving && (saved ? !!buyer : permission && formReady(form));
  const submit = async (send: boolean) => {
    if (!ready || !amount) return;
    const ok = await e.add({ amount, send, ...(saved && buyer ? { contact_id: buyer.id, contact_version: buyer.version }
      : { contact: { ...form, permission } }) });
    if (!ok) return;
    toast.success("External cover added", send ? "The dealer will be asked to confirm it." : "No request was sent.");
    close();
  };
  return <Sheet open onClose={close} title="Add external cover" accent={C.green} icon="giveCover" testID="add-external-cover-sheet"
    actions={<>
      {e.enabled ? <Btn block={!desk} label="Save only" disabled={!ready} onPress={() => void submit(false)} testID="external-cover-save" /> : null}
      <Btn block={!desk} kind="success" label={e.saving ? "Saving…" : e.enabled ? "Save & ask to confirm" : "Save cover"} disabled={!ready}
        onPress={() => void submit(e.enabled)} testID="external-cover-submit" />
    </>}>
    <View style={{ gap: 12 }}>
      <Text style={[TYPE.textMd, { color: C.sand }]}>{x.title}</Text>
      <Amount value={amount} onChange={setAmount} />
      <Chips>
        <Chip label="New dealer" on={!saved} onPress={() => setSaved(false)} testID="external-cover-new" />
        <Chip label="Saved dealers" on={saved} onPress={() => setSaved(true)} testID="external-cover-saved" />
      </Chips>
      {saved ? buyer ? <View style={s.picked}>
        <View style={{ flex: 1, minWidth: 0 }}><Text style={[TYPE.textMd, { color: C.white }]}>{buyer.name}</Text>
          <Text style={sand}>{buyer.person} · {buyer.email}</Text></View>
        <Btn small label="Change" onPress={() => pick(null)} />
      </View> : <DirectoryList vehicleDealershipId={x.sub?.dealership_id} pick={b => pick(b)} /> : <>
        <Text style={sand}>The dealer is also kept in your External dealers list, private to your dealership.</Text>
        <BuyerFields use="cover" form={form} change={(key, value) => setForm(f => ({ ...f, [key]: value }))}
          permission={permission} setPermission={setPermission} />
      </>}
      <Text style={sand}>{e.enabled ? "We email the dealer a private link. They verify their mobile, see the vehicle and this amount, and confirm that they will cover it. The link expires in 48 hours."
        : "Confirmation requests are unavailable at the moment. You can save the cover and ask for confirmation later."}</Text>
    </View>
  </Sheet>;
}

function Details({ c, x, close }: { c: ExternalCover; x: VehicleScreen; close: () => void }) {
  const desk = useDesk();
  const e = x.external;
  const [amount, setAmount] = useState<number | null>(c.amount);
  const [editing, setEditing] = useState(false);
  const archived = !c.buyer;
  const canAsk = e.open && e.enabled && !archived && c.phase !== "matched" && c.reason !== "unexpected";
  const askAgain = e.enabled && !archived && c.reason !== "unexpected";
  const save = async (send: boolean) => { if (amount && await e.change(c, { action: "amount", amount, send })) close(); };
  const ask = async () => {
    const ok = await dialog.confirm({ title: "Ask the dealer to confirm?", confirmLabel: "Send request",
      message: `${c.dealer} · ${c.buyer?.email} · SMS to ${c.buyer?.mobile}.${PENDING.includes(c.phase) ? " The previous link will stop working." : ""}` });
    if (ok && await e.change(c, { action: "send" })) close();
  };
  const remove = async () => {
    const ok = await dialog.confirm({ title: "Remove this external cover?", destructive: true, confirmLabel: "Remove",
      message: "Any open request stops working. The dealer stays in your External dealers list." });
    if (ok && await e.change(c, { action: "remove" })) close();
  };
  const can = !!amount && amount !== c.amount && !e.saving;
  return <Sheet open onClose={close} title="External cover" accent={C.green} icon="giveCover" testID="external-cover-sheet"
    actions={!e.open ? <Btn block={!desk} label="Close" onPress={close} /> : editing ? <>
      <Btn block={!desk} label="Cancel" onPress={() => { setEditing(false); setAmount(c.amount); }} />
      {askAgain ? <Btn block={!desk} label="Save only" disabled={!can} onPress={() => void save(false)} /> : null}
      <Btn block={!desk} kind="success" label={askAgain ? "Save & ask to confirm" : "Save amount"} disabled={!can}
        onPress={() => void save(askAgain)} testID="external-cover-save-amount" />
    </> : <>
      <Btn block={!desk} kind="danger" label="Remove" disabled={e.saving} onPress={() => void remove()} testID="external-cover-remove" />
      {!archived ? <Btn block={!desk} label="Change amount" disabled={e.saving} onPress={() => setEditing(true)} testID="external-cover-amount" /> : null}
      {canAsk ? <Btn block={!desk} kind="success" label={PENDING.includes(c.phase) ? "Send a new link" : "Ask to confirm"} disabled={e.saving}
        onPress={() => void ask()} testID="external-cover-send" /> : null}
    </>}>
    <View style={{ gap: 12 }}>
      <View style={s.row}>
        <Text style={[body(700), { fontSize: 19, lineHeight: 25, color: C.white, flexShrink: 1 }]}>{c.dealer}</Text>
        <Badge phase={c.phase} label={coverPhase(c.phase)} />
      </View>
      {editing ? <Amount value={amount} onChange={setAmount} /> : <Text style={[body(700), { fontSize: 24, lineHeight: 30, color: C.green }]}>{rand(c.amount)}</Text>}
      <Text style={[TYPE.textMd, { color: C.white }]}>{editing ? "A new amount cancels the current request and any earlier reply." : note(c)}</Text>
      <Text selectable style={sand}>{c.person} · {c.email} · {c.mobile}</Text>
      {archived ? <Text style={sand}>This dealer is archived in your External dealers list.</Text> : null}
      {e.open ? <Text style={sand}>To sell to this dealer, choose Deal Done and pick them from the list.</Text> : null}
    </View>
  </Sheet>;
}

export function ExternalCovers({ x }: { x: VehicleScreen }) {
  const desk = useDesk();
  const e = x.external;
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = e.items.find(c => c.id === openId);
  if (!e.manager || (!e.open && !e.items.length && !e.error)) return null;
  return <View style={desk ? s.block : null} testID="external-covers">
    <View style={[s.head, !desk && !e.items.length && [p.edge, { paddingVertical: 6 }]]}>
      <Text accessibilityRole="header" style={desk ? [ds.text, body(700)] : p.sub}>External covers{e.items.length ? ` (${e.items.length})` : ""}</Text>
      {e.open ? <Btn small kind="graphite" icon="plus" iconColor={C.green} label="Add external cover" onPress={() => setAdding(true)} testID="add-external-cover" /> : null}
    </View>
    {e.items.map(c => <Pressable key={c.id} accessibilityRole="button" onPress={() => setOpenId(c.id)} testID={`external-cover-${c.id}`}
      accessibilityLabel={`External cover from ${c.dealer}, ${rand(c.amount)}, ${c.bought ? "bought" : coverPhase(c.phase)}`}
      style={({ pressed }) => [desk ? s.deskRow : [p.edge, s.phoneRow], pressed && { opacity: 0.7 }]}>
      <View style={{ flex: 1, minWidth: 0, gap: desk ? 0 : 3 }}>
        <Text style={desk ? ds.td : p.label}>{c.dealer}</Text>
        <Text style={desk ? ds.small : p.meta}>{c.person}</Text>
        {!desk ? <View style={s.badge}><Badge phase={c.bought ? "matched" : c.phase} label={c.bought ? "Bought" : coverPhase(c.phase)} /></View> : null}
      </View>
      {desk ? <Badge phase={c.bought ? "matched" : c.phase} label={c.bought ? "Bought" : coverPhase(c.phase)} /> : null}
      <Text style={desk ? [ds.td, body(700), s.amount] : p.sub}>{rand(c.amount)}</Text>
      <NavIcon name="chevron" size={17} color={desk ? D.text : C.sand} />
    </Pressable>)}
    {e.error ? <Btn small kind="link" label="Couldn’t load external covers · Retry" onPress={e.reload} /> : null}
    {adding ? <AddCover x={x} close={() => setAdding(false)} /> : null}
    {open ? <Details key={open.id + open.revision} c={open} x={x} close={() => setOpenId(null)} /> : null}
  </View>;
}

const s = StyleSheet.create({
  block: { borderTopWidth: 1, borderColor: D.border, marginTop: 10, paddingTop: 8 },
  head: { flexDirection: "row", flexWrap: "wrap", paddingBottom: 6, alignItems: "center", justifyContent: "space-between", gap: 8 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 },
  deskRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 46, paddingVertical: 4, paddingHorizontal: 4, borderTopWidth: 1, borderColor: D.border },
  phoneRow: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 64, paddingVertical: 10 },
  amount: { minWidth: 88, textAlign: "right" },
  badge: { alignSelf: "flex-start", marginTop: 2 },
  picked: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingVertical: 8, paddingHorizontal: 14, borderWidth: 1.5,
    borderRadius: 14, borderColor: C.green, backgroundColor: C.greenTint },
});
