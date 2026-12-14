/** One private contact list for Settings, recording a sale and following it up. */
import React, { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { dialog } from "@/src/components/feedback/dialog";
import { toast } from "@/src/components/feedback/toast";
import { body, TYPE } from "./fonts";
import { rand } from "./format";
import { C } from "./tokens";
import { Sheet } from "./Sheet";
import { Page, PageHead } from "./Page";
import { Btn, Chip, Chips, Field, Labelled } from "./ui";
import { useScopeKey } from "./useScopeKey";

export type Buyer = { id: string; version: string; name: string; person: string; email: string; mobile: string; active: boolean };
type Directory = { items: Buyer[]; more: boolean; enabled: boolean };
const endpoint = "/api/external-dealers";
const placeholders = { name: "Dealership or branch", person: "First and last name", email: "buyer@dealer.example", mobile: "+27 82 000 0000" };
const blank = { name: "", person: "", email: "", mobile: "" };
const labels: Record<string, string> = { matched: "Buyer confirmed", pending: "Awaiting reply", review: "Needs review",
  unrequested: "No request", withdrawn: "Withdrawn", expired: "Expired" };

export function useBuyerAccess() {
  const { user } = useAuth();
  return user?.role === "dealer" && !!(user.is_manager ?? user.is_pricing_agent);
}

function useRead<T>(url: string, delay = 0) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState(false);
  const [counter, refresh] = useState(0);
  const scope = useScopeKey();
  useEffect(() => {
    const controller = new AbortController();
    const generation = authGeneration();
    setData(undefined);
    setError(false);
    const timer = setTimeout(() => {
      apiFetch(url, { signal: controller.signal, generation }).then(value => {
        if (!controller.signal.aborted) setData(value);
      }).catch(() => { if (!controller.signal.aborted) setError(true); });
    }, delay);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [url, counter, scope, delay]);
  return { data, error, reload: () => refresh(n => n + 1) };
}

function Edit({ buyer, close, saved }: { buyer?: Buyer; close: () => void; saved: (b: Buyer) => void }) {
  const [form, setForm] = useState(buyer ? { name: buyer.name, person: buyer.person, email: buyer.email, mobile: buyer.mobile } : blank);
  const [permission, setPermission] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const persist = async (toggle: boolean) => {
    if (lock.current) return;
    lock.current = true;
    const generation = authGeneration();
    setBusy(true);
    try {
      if (buyer && !await dialog.confirm({ title: toggle ? buyer.active ? "Archive dealer?" : "Restore dealer?" : "Update dealer?",
        message: "Pending requests for this contact will be cancelled. Existing sales keep the original buyer details.",
        confirmLabel: "Continue" })) return;
      const result = await apiFetch(endpoint + (buyer ? "/" + buyer.id : ""), {
        generation, method: buyer ? "PUT" : "POST",
        body: JSON.stringify({ ...form, active: toggle ? !buyer?.active : buyer?.active ?? true, version: buyer?.version, permission }),
      });
      if (authGeneration() === generation) saved(result);
    } catch (e) { toast.error("Couldn’t save buyer", e); }
    finally { setBusy(false); lock.current = false; }
  };
  return <Sheet open onClose={close} title={buyer ? "Edit external dealer" : "Add external dealer"} accent={C.green}
    actions={<>
      <Btn kind="success" label={busy ? "Saving…" : "Save dealer"} disabled={busy || !permission || Object.values(form).some(v => !v.trim())}
        onPress={() => void persist(false)} testID="save-external" /></>}>
    <View style={s.stack}>
    <Text style={s.hint}>Private to your dealership. Saving a contact sends no message and creates no account.</Text>
    {([["name", "Dealership name"], ["person", "Contact person"], ["email", "Work email"], ["mobile", "Mobile number"]] as const)
      .map(([key, title]) => <Labelled key={key} label={title} labelStyle={[body(700), { color: C.white }]}>
        <Field placeholder={placeholders[key]} value={form[key]} testID={"external-" + key} onChangeText={value => setForm(f => ({ ...f, [key]: value }))}
          keyboardType={key === "email" ? "email-address" : key === "mobile" ? "phone-pad" : "default"}
          autoCapitalize={key === "email" ? "none" : "words"} maxLength={key === "mobile" ? 23 : key === "name" ? 100 : key === "person" ? 80 : 254} />
      </Labelled>)}
    <Text style={[s.hint, { color: C.sky }]}>Check both details with the buyer. They need their email and mobile to confirm a sale.</Text>
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: permission }} style={s.row}
      testID="external-permission" onPress={() => setPermission(v => !v)}>
      <Text style={s.heading}>{permission ? "☑" : "☐"}</Text><Text style={[s.hint, s.grow]}>I’m authorised to share these details for purchase confirmations.</Text>
    </Pressable>
    {buyer ? <Btn small kind={buyer.active ? "danger" : "ghost"} label={buyer.active ? "Archive dealer" : "Restore dealer"}
      onPress={() => void persist(true)} disabled={busy || !permission} /> : null}
    </View>
  </Sheet>;
}

export function DirectoryList({ pick }: { pick?: (buyer: Buyer, enabled: boolean) => void }) {
  const [q, search] = useState("");
  const [offset, page] = useState(0);
  const [archived, archive] = useState(false);
  const [editor, edit] = useState<Buyer | "new" | null>(null);
  const { data, reload, error } = useRead<Directory>(endpoint + "?archived=" + archived + "&offset=" + offset + "&q=" + encodeURIComponent(q.trim()), q ? 250 : 0);
  return <View style={s.stack}>
    <View style={s.row}>
      <Text style={[s.heading, s.grow]}>{pick ? "Buying dealership" : archived ? "Archived dealers" : "Saved dealers"}</Text>
      {!archived ? <Btn small kind="success" label="+ Add dealer" testID="add-external" onPress={() => edit("new")} /> : null}
    </View>
    <Field accessibilityLabel="Search dealers" placeholder="Search by dealership name" value={q} maxLength={80}
      onChangeText={v => { search(v); page(0); }} />
    {error ? <Btn label="Couldn’t load dealers · Retry" onPress={reload} /> : !data ? <Text style={s.hint}>Loading dealers…</Text> :
      !data.items.length ? <Text style={s.hint}>{q ? "No dealers match your search." : archived ? "No archived dealers." :
        "Add a dealership here to select it when recording an outside sale."}</Text> :
        data.items.map(b => <Pressable key={b.id} style={s.card} accessibilityRole="button" onPress={() => pick ? pick(b, data.enabled) : edit(b)}>
          <View style={s.row}><Text style={[s.heading, s.grow]}>{b.name}</Text><Text style={s.link}>{pick ? "Select" : "Edit"} ›</Text></View>
          <Text style={s.hint}>{b.person} · {b.email} · ••• {b.mobile.slice(-4)}</Text>
        </Pressable>)}
    <View style={s.row}>
      {offset > 0 ? <Btn small label="Previous" onPress={() => page(offset - 20)} /> : null}
      {data?.more ? <Btn small label="Next" onPress={() => page(offset + 20)} /> : null}
      {!pick ? <Btn small kind="link" label={archived ? "Show active" : "Show archived"} onPress={() => {
        archive(!archived); page(0); search("");
      }} /> : null}
    </View>
    {editor ? <Edit buyer={editor === "new" ? undefined : editor} close={() => edit(null)} saved={buyer => {
      edit(null); search(""); page(0); reload();
      if (pick) pick(buyer, !!data?.enabled);
      else toast.success("Directory updated", "No invitation was sent.");
    }} /> : null}
  </View>;
}

type Sale = { id: string; vehicle: string; buyer?: string; amount?: number; best?: number; state: string; date: string };
function Sales() {
  const router = useRouter();
  const [month, setMonth] = useState("");
  const { data, error, reload } = useRead<{ month: string; items: Sale[] }>("/api/outside-sales?month=" + month);
  if (!data) return error ? <Btn label="Retry outside sales" onPress={reload} /> : <Text style={s.hint}>Loading sales…</Text>;
  const matched = data.items.filter(r => r.state === "matched");
  const sum = (rows: Sale[]) => rand(rows.reduce((n, row) => n + (row.amount ?? 0), 0));
  const move = (n: number) => {
    const d = new Date(data.month + "-01T00:00:00Z");
    d.setUTCMonth(d.getUTCMonth() + n);
    setMonth(d.toISOString().slice(0, 7));
  };
  return <View style={s.stack}>
    <View style={s.row}><Btn small label="Previous" onPress={() => move(-1)} /><Text style={s.heading}>{data.month}</Text>
      <Btn small label="Next" disabled={data.month >= new Date(Date.now() + 7200000).toISOString().slice(0, 7)} onPress={() => move(1)} /></View>
    <View style={s.card}><Text style={s.heading}>{data.items.length} outside sales · {sum(data.items)}</Text>
      <Text style={s.link}>{matched.length} buyer confirmed · {sum(matched)}</Text>
      <Text style={s.hint}>By sale date, SAST. Confirmation means the contact entered the same amount.</Text></View>
    {data.items.map(row => <Pressable key={row.id} accessibilityRole="button" style={s.card} onPress={() => router.push(("/vehicle/" + row.id) as never)}>
      <View style={s.row}><Text style={[s.heading, s.grow]}>{row.vehicle}</Text><Text style={s.heading}>{rand(row.amount)}</Text></View>
      <Text style={s.hint}>{row.buyer || "No buyer recorded"} · {labels[row.state]} ›</Text>
      {row.best != null && row.amount != null ? <Text style={s.hint}>Highest open cover {rand(row.best)} · Difference {rand(row.amount - row.best)}</Text> : null}
    </Pressable>)}
  </View>;
}

export function ExternalDealers() {
  const access = useBuyerAccess();
  const scope = useScopeKey();
  const acting = useActingDealership();
  const [report, setReport] = useState(false);
  return <Page testID="external-dealers">
    <PageHead title="External dealers" sub="Private buyers and sales outside TradeApp." />
    {!access || acting === "all" ? <Text style={s.hint}>{access ? "Select one dealership first." : "Manager access required."}</Text> : <>
      <Chips><Chip label="Directory" on={!report} onPress={() => setReport(false)} />
        <Chip label="Outside sales" on={report} onPress={() => setReport(true)} /></Chips>
      {report ? <Sales key={scope} /> : <DirectoryList key={scope} />}
    </>}
  </Page>;
}

type Status = { buyer?: Buyer; state: string; enabled: boolean; revision?: string; request_id?: string;
  reason?: string; delivery?: string; expires?: string };
export function BuyerStatus({ id, choose }: { id: string; choose: () => void }) {
  const url = "/api/submissions/" + id + "/outside-confirmation";
  const { data, error, reload } = useRead<Status>(url);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  if (!data) return error ? <Btn small label="Retry buyer status" onPress={reload} /> : null;
  const b = data.buyer;
  const change = async (action: "send" | "withdraw") => {
    if (lock.current || !b) return;
    const generation = authGeneration();
    lock.current = true;
    setBusy(true);
    try {
      const ok = await dialog.confirm({ title: action === "send" ? "Send a private request?" : "Withdraw request?",
        message: action === "send" ? b.name + " · " + b.email + " · SMS to " + b.mobile + ". Any previous link will stop working." :
          "The current link will stop working. Your sale stays recorded.", confirmLabel: action === "send" ? "Send request" : "Withdraw" });
      if (!ok) return;
      await apiFetch(url, { generation, method: "POST", body: JSON.stringify({ action, revision: data.revision, request_id: data.request_id }) });
    } catch (e) { toast.error("Couldn’t update request", e); }
    finally { lock.current = false; setBusy(false); reload(); }
  };
  return <View style={[s.card, { flexShrink: 1 }]}>
    <Text style={s.heading}>{b?.name || "Outside TradeApp"} · {labels[data.state]}</Text>
    {data.state === "review" ? <Text style={s.hint}>{data.reason === "price" ? "The amounts differ." : "The buyer reported a problem."} Check the sale with the buyer.</Text> : null}
    {data.state === "pending" ? <Text style={s.hint}>Email {data.delivery} · {b?.email} · expires {data.expires?.slice(0, 10)}</Text> : null}
    <View style={s.row}>
      {data.enabled && b && !["review", "matched"].includes(data.state) ?
        <Btn small disabled={busy} label={data.state === "pending" ? "Replace link" : "Send request"} onPress={() => void change("send")} /> : null}
      {data.state === "pending" ? <Btn small disabled={busy} label="Withdraw" onPress={() => void change("withdraw")} /> : null}
      {data.state !== "matched" ? <Btn small disabled={busy} label="Review buyer" onPress={choose} /> : null}
      <Btn small kind="link" label="Refresh" onPress={reload} />
    </View>
  </View>;
}

const s = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  stack: { gap: 12 },
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10, justifyContent: "space-between" },
  card: { backgroundColor: C.ink, borderRadius: 12, padding: 14, borderWidth: 1, borderColor: C.mist, gap: 7 },
  heading: { ...body(700), fontSize: 16, color: C.white },
  hint: { ...TYPE.textSm, color: C.sand },
  link: { ...body(600), fontSize: 14, color: C.green },
});
