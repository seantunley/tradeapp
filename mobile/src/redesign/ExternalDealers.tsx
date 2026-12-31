/** One private contact list for Settings, recording a sale and following it up. */
import React, { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";

import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { dialog } from "@/src/components/feedback/dialog";
import { toast } from "@/src/components/feedback/toast";
import { body, heading, TYPE } from "./fonts";
import { metrics, needsAttention, type Report } from "./outsideMetrics";
import { rand, signed, dayMonthYear, dayMonthTime } from "./format";
import { C, CONTROL, HOME, useDesk } from "./tokens";
import { Sheet } from "./Sheet";
import { Page, PageHead } from "./Page";
import { Btn, Chip, Chips, Field, Labelled } from "./ui";
import { useScopeKey } from "./useScopeKey";
import Archive from "lucide-react-native/icons/archive";
import { phone as p, PhoneCard } from "./Phone";
import { NavIcon } from "./NavIcon";
import { AddContact, DirectoryEmpty, DirectoryHead, DirectorySearch, d, mint } from "./PhoneDirectory";

export type Buyer = { id: string; version: string; name: string; person: string; email: string; mobile: string; active: boolean };
type Directory = { items: Buyer[]; more: boolean; enabled: boolean };
const endpoint = "/api/external-dealers";
const placeholders = { name: "Dealership or branch", person: "First and last name", email: "buyer@dealer.example", mobile: "+27 82 000 0000" };
export type BuyerForm = Pick<Buyer, "name" | "person" | "email" | "mobile">;
export const blank: BuyerForm = { name: "", person: "", email: "", mobile: "" };
export const formReady = (form: BuyerForm) => Object.values(form).every(v => v.trim());
const labels: Record<string, string> = { matched: "Buyer confirmed", pending: "Awaiting reply", review: "Needs review",
  queued: "Queued", sent: "Email sent", opened: "Link opened", verified: "Mobile verified",
  retrying: "Retrying email", failed: "Delivery failed", unrequested: "No request", withdrawn: "Withdrawn", expired: "Expired" };

const problems: Record<string, string> = {
  price: "The amounts differ.", wrong_vehicle: "The buyer flagged the vehicle.",
  denied: "The buyer says they did not buy this vehicle.", unauthorised: "The contact cannot confirm for this dealer.",
  incorrect_details: "The buyer flagged the purchase details.",
};

export function useBuyerAccess() {
  const { user } = useAuth();
  return user?.role === "dealer" && !!(user.is_manager ?? user.is_pricing_agent);
}

function useRead<T>(url: string, delay = 0, vehicleDealershipId?: string | null) {
  const [result, setResult] = useState<{ key: string; data?: T; error?: boolean }>();
  const [counter, refresh] = useState(0);
  const scope = useScopeKey();
  // Vehicle writes already use the record's dealership. Match it for these two private reads.
  const dealership = useActingDealership() === "all" ? vehicleDealershipId : undefined;
  const key = JSON.stringify([scope, dealership, url, counter]);
  useEffect(() => {
    const controller = new AbortController();
    const generation = authGeneration();
    const timer = setTimeout(() => {
      const headers = dealership ? { "X-Dealership-Id": dealership } : undefined;
      apiFetch(url, { signal: controller.signal, generation, headers }).then(value => {
        if (!controller.signal.aborted) setResult({ key, data: value });
      }).catch(() => { if (!controller.signal.aborted) setResult({ key, error: true }); });
    }, delay);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [url, key, delay, dealership]);
  return { data: result?.key === key ? result.data : undefined, error: result?.key === key && result.error, reload: () => refresh(n => n + 1) };
}

/** An outside dealer's details and the confirmation that they may be used. Shared by the directory and external covers. */
export function BuyerFields({ form, change, permission, setPermission, use }: {
  form: BuyerForm; change: (key: keyof BuyerForm, value: string) => void;
  permission: boolean; setPermission: (v: boolean) => void; use: "sale" | "cover";
}) {
  return <>
    {([["name", "Dealership name"], ["person", "Contact person"], ["email", "Work email"], ["mobile", "Mobile number"]] as const)
      .map(([key, title]) => <Labelled key={key} label={title} labelStyle={[body(700), { color: C.white }]}>
        <Field placeholder={placeholders[key]} value={form[key]} testID={"external-" + key} onChangeText={value => change(key, value)}
          keyboardType={key === "email" ? "email-address" : key === "mobile" ? "phone-pad" : "default"}
          autoCapitalize={key === "email" ? "none" : "words"} maxLength={key === "mobile" ? 23 : key === "name" ? 100 : key === "person" ? 80 : 254} />
      </Labelled>)}
    <Text style={[s.hint, { color: C.sky }]}>Check both details with the {use === "sale" ? "buyer" : "dealer"}. They need their email and mobile to confirm a {use}.</Text>
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: permission }} style={s.row}
      testID="external-permission" onPress={() => setPermission(!permission)}>
      <Text style={s.heading}>{permission ? "☑" : "☐"}</Text><Text style={[s.hint, s.grow]}>I’m authorised to share these details for {use === "sale" ? "purchase" : "cover and purchase"} confirmations.</Text>
    </Pressable>
  </>;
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
      <Btn kind="success" label={busy ? "Saving…" : "Save dealer"} disabled={busy || !permission || !formReady(form)}
        onPress={() => void persist(false)} testID="save-external" /></>}>
    <View style={s.stack}>
    <Text style={s.hint}>Private to your dealership. Saving a contact sends no message and creates no account.</Text>
    <BuyerFields use="sale" form={form} change={(key, value) => setForm(f => ({ ...f, [key]: value }))}
      permission={permission} setPermission={setPermission} />
    {buyer ? <Btn small kind={buyer.active ? "danger" : "ghost"} label={buyer.active ? "Archive dealer" : "Restore dealer"}
      onPress={() => void persist(true)} disabled={busy || !permission} /> : null}
    </View>
  </Sheet>;
}

function DealerCard({ buyer, history, edit }: { buyer: Buyer; history: () => void; edit: () => void }) {
  const initials = buyer.name.trim().split(/\s+/).slice(0, 2).map(n => n[0]).join("").toUpperCase();
  return <PhoneCard>
    <Pressable accessibilityRole="button" accessibilityLabel={`History for ${buyer.name}, ${buyer.person}`}
      onPress={history} style={({ pressed }) => [p.row, pressed && { opacity: 0.7 }]}>
      <View style={d.avatar}><Text style={[p.label, { color: mint }]}>{initials}</Text></View>
      <View style={[p.grow, { gap: 3 }]}>
        <Text style={d.name}>{buyer.name}</Text>
        <Text style={p.small}>{buyer.person}</Text>
      </View>
      <NavIcon name="chevron" color={HOME.hint} size={18} />
    </Pressable>
    <View style={d.foot}>
      <View style={[p.grow, { gap: 6 }]}>
        <View style={p.row}><NavIcon name="mail" color={mint} size={16} />
          <Text selectable style={[p.meta, p.grow]}>{buyer.email}</Text></View>
        <View style={p.row}><NavIcon name="phone" color={mint} size={16} />
          <Text style={p.meta}>••• {buyer.mobile.slice(-4)}</Text></View>
      </View>
      <Btn small kind="graphite" icon="edit" iconColor={mint} label="Edit" accessibilityLabel={"Edit " + buyer.name} onPress={edit} />
    </View>
  </PhoneCard>;
}

export function DirectoryList({ pick, vehicleDealershipId }: {
  pick?: (buyer: Buyer, enabled: boolean) => void; vehicleDealershipId?: string | null;
}) {
  const desk = useDesk();
  const phone = !desk && !pick;
  const [q, search] = useState("");
  const [offset, page] = useState(0);
  const [archived, archive] = useState(false);
  const switchArchive = () => { archive(!archived); page(0); search(""); };
  const [profile, show] = useState<Buyer>();
  const [editor, edit] = useState<Buyer | "new" | null>(null);
  const { data, reload, error } = useRead<Directory>(endpoint + "?archived=" + archived + "&offset=" + offset +
    "&q=" + encodeURIComponent(q.trim()), q ? 250 : 0, vehicleDealershipId);
  return <View style={s.stack}>
    {phone ? <>
      <View style={p.row}>
        <Text accessibilityRole="header" style={[p.sub, p.grow]}>{archived ? "Archived dealers" : "Saved dealers"}</Text>
        {!archived ? <AddContact onPress={() => edit("new")} /> : null}
      </View>
      <DirectorySearch label="Search dealers" testID="external-search" value={q} maxLength={80}
        change={v => { search(v); page(0); }} />
    </> : <>
    <View style={s.row}>
      <Text style={[s.heading, s.grow]}>{pick ? "Buying dealership" : archived ? "Archived dealers" : "Saved dealers"}</Text>
      {!archived ? <Btn small kind="success" label="+ Add dealer" testID="add-external" onPress={() => edit("new")} /> : null}
    </View>
    <Field accessibilityLabel="Search dealers" placeholder="Search by dealership name" value={q} maxLength={80}
      onChangeText={v => { search(v); page(0); }} />
    </>}
    {error ? <Btn label="Couldn’t load dealers · Retry" onPress={reload} /> : !data ? <Text style={s.hint}>Loading dealers…</Text> :
      phone ? data.items.length ? data.items.map(b =>
        <DealerCard key={b.id} buyer={b} history={() => show(b)} edit={() => edit(b)} />) :
        <DirectoryEmpty title={q ? "No matching dealers" : archived ? "No archived dealers" : offset ? "No more dealers" : "No saved dealers yet"}
          hint={q ? "Try a different dealership name." : archived ? "Dealers you archive will appear here." :
            offset ? "Return to the previous page." : "Save a buyer here to select them when you record an outside sale."} /> :
      !data.items.length ? <Text style={s.hint}>{q ? "No dealers match your search." : archived ? "No archived dealers." :
        "Add a dealership here to select it when recording an outside sale."}</Text> :
        <View style={s.grid}>{data.items.map(b => <View key={b.id} style={[s.card, pick ? { width: "100%" } : s.tile]}>
          <Pressable accessibilityRole="button" onPress={() => pick ? pick(b, data.enabled) : show(b)} style={s.row}>
            <View style={s.avatar}><Text style={s.link}>{b.name.trim().split(/\s+/).slice(0, 2).map(n => n[0]).join("").toUpperCase()}</Text></View>
            <View style={[s.grow, { gap: 3 }]}><Text style={s.heading}>{b.name}</Text><Text style={s.hint}>{b.person}</Text></View>
            <Text style={s.link}>{pick ? "Select" : "History"} ›</Text>
          </Pressable>
          <View style={[s.row, s.divider, { paddingTop: 8 }]}>
            <Text numberOfLines={2} style={[s.small, s.grow]}>{b.email} · ••• {b.mobile.slice(-4)}</Text>
            {!pick && <Btn small kind="link" label="Edit" accessibilityLabel={"Edit " + b.name} onPress={() => edit(b)} />}
          </View>
        </View>)}</View>}
    {profile && <Profile id={profile.id} name={profile.name} close={() => show(undefined)} />}
    {!phone || offset > 0 || data?.more ? <View style={s.row}>
      {offset > 0 ? <Btn small kind={phone ? "graphite" : "ghost"} label="Previous" onPress={() => page(offset - 20)} /> : null}
      {data?.more ? <Btn small kind={phone ? "graphite" : "ghost"} label="Next" onPress={() => page(offset + 20)} /> : null}
      {!pick && !phone ? <Btn small kind="link" label={archived ? "Show active" : "Show archived"} onPress={switchArchive} /> : null}
    </View> : null}
    {phone ? <Pressable accessibilityRole="button" testID="external-archive" onPress={switchArchive}
      style={({ pressed }) => [p.row, s.archive, pressed && { backgroundColor: HOME.base }]}>
      {archived ? <NavIcon name="back" color={mint} size={18} /> : <Archive color={mint} size={18} />}
      <Text style={[p.label, p.grow]}>{archived ? "Show active" : "Show archived"}</Text>
      <NavIcon name="chevron" color={HOME.hint} size={17} />
    </Pressable> : null}
    {editor ? <Edit buyer={editor === "new" ? undefined : editor} close={() => edit(null)} saved={buyer => {
      edit(null); search(""); page(0); reload();
      if (pick) pick(buyer, !!data?.enabled);
      else toast.success("Directory updated", "No invitation was sent.");
    }} /> : null}
  </View>;
}

export function Badge({ phase, label }: { phase: string; label?: string }) {
  const color = phase === "matched" ? C.green : ["review", "failed", "changed", "dealer_changed", "archived"].includes(phase) ? C.amber :
    ["verified", "opened", "sent"].includes(phase) ? C.sky : C.sand;
  return <View style={[s.badge, { backgroundColor: color + "18" }]}>
    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} />
    <Text style={[s.small, { color }]}>{label || labels[phase] || "No request"}</Text>
  </View>;
}

function Stat({ name, value, note, color = C.white }: { name: string; value: string; note: string; color?: string }) {
  const desk = useDesk();
  return <View style={[s.card, !desk && s.metal, { flex: 1, minWidth: 130, padding: 11, gap: 4 }]}>
    <Text style={s.hint}>{name}</Text>
    <Text style={[heading(600), { fontSize: 24, color }]}>{value}</Text>
    <Text style={s.small}>{note}</Text>
  </View>;
}

function Sales({ contactId, close }: { contactId?: string; close?: () => void }) {
  const router = useRouter();
  const desk = useDesk();
  const narrow = useWindowDimensions().width < 385;
  const [expanded, expand] = useState(false);
  const [month, setMonth] = useState("");
  const [filter, setFilter] = useState("all");
  const [limit, setLimit] = useState(20);
  const [profile, show] = useState<{ id: string; name: string }>();
  const { data, error, reload } = useRead<Report>("/api/outside-sales?" +
    (contactId ? "contact_id=" + encodeURIComponent(contactId) : "month=" + month));
  if (!data) return error ? <Btn label="Retry outside sales" onPress={reload} /> : <Text style={s.hint}>Loading sales…</Text>;
  const m = metrics(data);
  const date = new Date((data.month || data.current_month) + "-01T00:00:00Z");
  const move = (n: number) => {
    date.setUTCMonth(date.getUTCMonth() + n);
    setMonth(date.toISOString().slice(0, 7)); setFilter("all"); setLimit(20);
  };
  const shown = data.items.filter(r => filter === "all" || (filter === "attention" ? needsAttention(r) : r.state === filter && !needsAttention(r)));
  const count = data.items.length;
  return <View style={s.stack}>
    {contactId ? <Text style={s.hint}>All recorded purchases · {count ? "Last sale " + dayMonthYear(data.items[0].date) : "No purchases yet"}</Text> :
      <View style={s.row}><Btn small kind={desk ? "ghost" : "graphite"} label="Previous" onPress={() => move(-1)} />
        <Text style={s.heading}>{date.toLocaleDateString("en-ZA", { month: "short", year: "numeric", timeZone: "UTC" })}</Text>
        <Btn small kind={desk ? "ghost" : "graphite"} label="Next" disabled={data.month >= data.current_month} onPress={() => move(1)} /></View>}
    {!count ? <View style={[s.card, !desk && s.metal]}><Text style={s.heading}>No outside sales</Text>
      <Text style={s.hint}>{contactId ? "Select this dealer when you record a sale to build their history." : "Choose another month or record a sale from Deal done."}</Text></View> : <>
    <View style={[s.row, { alignItems: "stretch" }]}>
      <Stat name={contactId ? "Vehicles purchased" : "Outside sales"} value={String(count)}
        note={contactId ? m.disputes + " disputed" : m.share + " of " + data.dealer_sales + " dealer sales"} />
      <Stat name="Sale value" value={rand(m.turnover)} note={"Avg " + rand(m.average)} />
      <Stat name="Confirmed" color={C.green} value={m.confirmed + " · " + m.rate} note={rand(m.confirmedValue)} />
      <Stat name="Avg vs best cover" value={m.difference == null ? "—" : signed(m.difference)}
        color={m.difference == null ? C.sand : m.difference < 0 ? C.amber : C.green}
        note={m.comparable + " comparable sales"} />
    </View>
    {!contactId && !desk && <Btn small kind="graphite" label={expanded ? "Hide breakdown" : "Buyers, reasons & applications"}
      expanded={expanded} onPress={() => expand(!expanded)} />}
    {!contactId && (desk || expanded) && <View style={[s.card, !desk && s.metal, s.row, { alignItems: "flex-start", gap: 18 }]}>
      <View style={s.column}><Text style={s.heading}>Frequent buyers</Text>
        {!m.buyers.length && <Text style={s.hint}>No linked dealers</Text>}
        {m.buyers.map(({ id, name, count: n }) => <Pressable key={id} accessibilityRole="button" style={s.row}
          onPress={() => show({ id, name: name || "Buyer history" })}>
          <Text style={[s.link, s.grow]}>{name} ›</Text><Text style={s.hint}>{n}</Text>
        </Pressable>)}
      </View>
      <View style={s.column}><Text style={s.heading}>Why sales went outside</Text>
        {!m.reasons.length && <Text style={s.hint}>No reasons recorded</Text>}
        {m.reasons.map(([reason, n]) => <View key={reason} style={s.row}>
          <Text style={[s.hint, s.grow]}>{reason}</Text><View style={s.track}><View style={{ height: 5, borderRadius: 3,
            width: `${100 * n / count}%`, backgroundColor: C.sky }} /></View><Text style={s.hint}>{n}</Text>
        </View>)}
      </View>
      <View style={s.column}><Text style={s.heading}>Dealer applications</Text>
        <Text style={s.hint}>{data.conversions} {data.conversions === 1 ? "buyer" : "buyers"} approved from this month’s sales</Text>
        <Text style={s.small}>Grouped by sale date in SAST. Stock is excluded.</Text>
      </View>
    </View>}
    <Chips>{[["all", "All " + count], ["attention", "Follow up " + m.attention], ["pending", "Waiting"], ["matched", "Confirmed"]].map(([id, name]) =>
      <Chip key={id} label={name} style={desk ? undefined : narrow ? { flexBasis: "47%", flexGrow: 1 } : { paddingHorizontal: 9, flexGrow: 1 }}
        on={filter === id} onPress={() => { setFilter(id); setLimit(20); }} />)}</Chips>
    <View style={[s.card, !desk && s.metal, { paddingVertical: 0, gap: 0 }]}>
      {!shown.length && <Text style={[s.hint, { paddingVertical: 18 }]}>No sales match this filter.</Text>}
      {shown.slice(0, limit).map((r, i) => <Pressable key={r.id} accessibilityRole="button" style={({ pressed }) =>
        [s.sale, i > 0 && s.divider, pressed && { backgroundColor: C.wash }]}
        onPress={() => { close?.(); router.push(("/vehicle/" + encodeURIComponent(r.id)) as never); }}>
        <View style={desk ? s.column : { width: "100%", gap: 5 }}>
          <View style={s.row}>
            <Text style={[s.heading, s.grow]}>{r.vehicle || "Vehicle details"}</Text>
            {!desk && <Text style={s.heading}>{rand(r.amount)} ›</Text>}
          </View>
          <Text style={s.hint}>{dayMonthYear(r.date)} · {r.buyer || "No buyer linked"}</Text>
        </View>
        <View style={[s.row, desk && { width: 320 }]}><Badge phase={r.phase} /><Text style={s.small}>{r.sale_reason}</Text></View>
        <View style={[{ gap: 3 }, desk && { width: 158, alignItems: "flex-end" }]}>
          {desk && <Text style={s.heading}>{rand(r.amount)} ›</Text>}
          {r.best != null && r.amount != null && <Text style={s.small}>{signed(r.amount - r.best)} vs best cover{!desk ? " of " + rand(r.best) : ""}</Text>}
        </View>
      </Pressable>)}
    </View>
    {shown.length > limit && <Btn label="Show more" onPress={() => setLimit(limit + 20)} />}
    </>}
    {profile && <Profile {...profile} close={() => show(undefined)} />}
  </View>;
}

function Profile({ id, name, close }: { id: string; name: string; close: () => void }) {
  return <Sheet open title={name} onClose={close} width={820}><Sales contactId={id} close={close} /></Sheet>;
}

export function ExternalDealers() {
  const access = useBuyerAccess();
  const scope = useScopeKey();
  const acting = useActingDealership();
  const { view } = useLocalSearchParams<{ view?: string }>();
  const [report, setReport] = useState(view === "sales");
  const desk = useDesk();
  return <Page testID="external-dealers" style={!desk && p.page}>
    {desk ? <PageHead title="External dealers" sub="Private buyers and sales outside TradeApp." /> :
      <DirectoryHead title="External dealers" hint="Private to your dealership." privateList />}
    {!access || acting === "all" ? <Text style={s.hint}>{access ? "Select one dealership first." : "Manager access required."}</Text> : <>
      {desk ? <Chips><Chip label="Directory" on={!report} onPress={() => setReport(false)} />
        <Chip label="Outside sales" on={report} onPress={() => setReport(true)} /></Chips> :
        <View accessibilityRole="tablist" accessibilityLabel="External dealers" style={s.segments}>
          {(["Dealer list", "Sales history"] as const).map((name, i) => {
            const active = report === (i === 1);
            const color = active ? CONTROL.selectedText : CONTROL.text;
            return <Pressable key={name} accessibilityRole="tab" accessibilityLabel={name} accessibilityState={{ selected: active }}
              onPress={() => setReport(i === 1)} style={[p.row, p.grow, s.segment, active && s.active]}>
              <NavIcon name={i ? "history" : "user"} color={color} size={17} />
              <Text style={[p.label, { color, fontSize: 14, flexShrink: 1 }]}>{name}</Text>
            </Pressable>;
          })}
        </View>}
      {report ? <Sales key={scope} /> : <DirectoryList key={scope} />}
    </>}
  </Page>;
}

type Status = { phase?: string; sale_reason?: string; buyer?: Buyer; state: string; enabled: boolean; revision?: string; request_id?: string;
  reason?: string; delivery?: string; expires?: string };
export function BuyerStatus({ id, vehicleDealershipId, choose, reopen }: {
  vehicleDealershipId: string | null | undefined;
  id: string; choose: (revision?: string, reason?: string) => void; reopen: (revision?: string) => Promise<boolean>;
}) {
  const url = "/api/submissions/" + id + "/outside-confirmation";
  const { data, error, reload } = useRead<Status>(url, 0, vehicleDealershipId);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  if (!data) return error ? <Btn small label="Retry buyer status" onPress={reload} /> : null;
  const b = data.buyer;
  const change = async (action: "send" | "withdraw" | "remove") => {
    if (lock.current || !b) return;
    if (action === "remove" && data.state === "pending")
      return toast.info("Withdraw the request first", "Then you can remove this buyer.");
    if (action === "remove" && ["matched", "review"].includes(data.state))
      return toast.info("This buyer already replied", "Choose Change outcome and record the sale again without them.");
    const generation = authGeneration();
    lock.current = true;
    setBusy(true);
    try {
      const ok = await dialog.confirm(action === "remove" ? { title: "Remove this buyer?", confirmLabel: "Remove", destructive: true,
        message: b.name + " stays in your External dealers. The sale keeps its price and reason." } : { title: action === "send" ? "Send a private request?" : "Withdraw request?",
        message: action === "send" ? b.name + " · " + b.email + " · SMS to " + b.mobile + ". Any previous link will stop working." :
          "The current link will stop working. Your sale stays recorded.", confirmLabel: action === "send" ? "Send request" : "Withdraw" });
      if (!ok) return;
      await apiFetch(url, { generation, method: "POST", body: JSON.stringify({ action, revision: data.revision, request_id: data.request_id }) });
    } catch (e) { toast.error(action === "remove" ? "Couldn’t remove the buyer" : "Couldn’t update request", e); }
    finally { lock.current = false; setBusy(false); reload(); }
  };
  return <View style={[s.card, { flexShrink: 1 }]}>
    <View style={s.row}><Text style={[s.heading, s.grow]}>{b?.name || "Outside TradeApp"}</Text><Badge phase={data.phase ?? data.state} /></View>
    {data.sale_reason && <Text style={s.small}>{data.sale_reason}</Text>}
    {data.reason === "unexpected" && <Text style={s.hint}>This contact stopped requests. Check the buyer details.</Text>}
    {data.reason === "locked" && <Text style={s.hint}>Too many incorrect codes. Verify the contact before sending again.</Text>}
    {data.delivery === "failed" && <Text style={s.hint}>Delivery failed. Check the email address before replacing the link.</Text>}
    {data.state === "review" && <Text style={s.hint}>{problems[data.reason ?? ""] || "The buyer reported a problem."} Check the sale with the buyer.</Text>}
    {data.state === "pending" ? <Text style={s.hint}>{b?.email} · expires {dayMonthTime(data.expires)} SAST</Text> : null}
    <View style={s.row}>
      {data.enabled && b && data.reason !== "unexpected" && !["review", "matched"].includes(data.state) ?
        <Btn small disabled={busy} label={data.state === "pending" ? "Replace link" : "Send request"} onPress={() => void change("send")} /> : null}
      {data.state === "pending" ? <Btn small disabled={busy} label="Withdraw" onPress={() => void change("withdraw")} /> : null}
      <Btn small disabled={busy} label={b ? "Correct sale" : "Add buyer"} onPress={() => choose(data.revision, data.sale_reason)} />
      {b ? <Btn small disabled={busy} label="Remove buyer" testID="remove-buyer" onPress={() => void change("remove")} /> : null}
      <Btn small kind="link" label="Change outcome" testID="change-outcome" disabled={busy} onPress={async () => {
        const generation = authGeneration();
        if (await dialog.confirm({ title: "Reopen this sale?", message: "The current link will stop working. The previous response stays in the record.",
          confirmLabel: "Reopen sale", destructive: true }) && generation === authGeneration() && !await reopen(data.revision)) reload();
      }} />
      <Btn small kind="link" label="Refresh" onPress={reload} />
    </View>
  </View>;
}

const s = StyleSheet.create({
  metal: { backgroundColor: HOME.panel, borderColor: HOME.edge, borderRadius: 14 },
  segments: { ...p.row, gap: 4, padding: 4, borderWidth: 1, borderColor: HOME.edge, borderRadius: 14, backgroundColor: C.ink },
  segment: { minHeight: 44, borderRadius: CONTROL.radius, gap: 7, paddingHorizontal: 4, justifyContent: "center", borderWidth: 1, borderColor: CONTROL.edge, backgroundColor: CONTROL.surface },
  active: { backgroundColor: CONTROL.selected, borderColor: CONTROL.selected },
  archive: { minHeight: 52, paddingHorizontal: 14, borderWidth: 1, borderColor: HOME.edge, borderRadius: 13, backgroundColor: HOME.panel },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  tile: { flexGrow: 1, flexBasis: 330, maxWidth: "100%" },
  column: { flexGrow: 1, flexBasis: 205, gap: 7, maxWidth: "100%" },
  avatar: { height: 38, width: 38, alignItems: "center", justifyContent: "center", borderRadius: 12, backgroundColor: C.greenTint },
  small: { ...body(500), fontSize: 13, lineHeight: 18, color: C.sand },
  badge: { flexDirection: "row", gap: 7, alignItems: "center", borderRadius: 7, paddingHorizontal: 9, paddingVertical: 5 },
  sale: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 12, paddingVertical: 14, justifyContent: "space-between" },
  divider: { borderTopWidth: 1, borderTopColor: C.mist },
  track: { height: 5, borderRadius: 3, width: 56, backgroundColor: C.mist },
  grow: { flex: 1, minWidth: 0 },
  stack: { gap: 12 },
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10, justifyContent: "space-between" },
  card: { backgroundColor: C.ink, borderRadius: 12, padding: 14, borderWidth: 1, borderColor: C.mist, gap: 7 },
  heading: { ...body(700), fontSize: 16, color: C.white },
  hint: { ...TYPE.textSm, color: C.sand },
  link: { ...body(600), fontSize: 14, color: C.green },
});
