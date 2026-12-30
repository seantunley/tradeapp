import React, { useCallback, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import Lock from "lucide-react-native/icons/lock";
import { apiFetch } from "@/src/api";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { sastLocaleString } from "@/src/utils/sast";
import { Badge, Button, Card, useAdminUi } from "../admin-shell/ui";
import { categoryLabels, getTicket, statusLabels, updateTicket, type Category, type Priority, type Status, type TicketDetail } from "./api";
import { Screenshot } from "./Screenshot";
import { IssueActions } from "./IssueActions";
import { TicketSelect } from "./TicketSelect";

type Agent = { id: string; name: string };
type Save = (action: () => Promise<TicketDetail>) => Promise<void>;
/** What is typed on a ticket and not saved yet: the reply, the private note, the choices and a manager's issue. */
export type Draft = { internal?: boolean; message?: string; note?: string; priority?: Priority; category?: Category; status?: Status; title?: string; description?: string };
type Props = { opened: { id: string }; drafts: Map<string, Draft>; manager: boolean; userId: string; latest?: number; onClose: () => void; onChange: () => void };
const priorities: Priority[] = ["low", "normal", "high", "urgent"];
const categories = Object.keys(categoryLabels) as Category[];
const engineering: Category[] = ["bug", "feature"];
const statuses: ("auto" | Status)[] = ["auto", "open", "waiting", "resolved", "closed"];

export function DeskTicket({ opened, drafts, manager, userId, latest, onClose, onChange }: Props) {
  const { c } = useAdminUi();
  const [ticket, setTicket] = useState<TicketDetail>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saves, setSaves] = useState(0); // a saved change empties the forms; reading the ticket again never does
  const waiting = useRef(false);
  const { id } = opened;
  const [draft, setDraft] = useState<Draft>(() => drafts.get(id) ?? {});
  const edit = (part: Draft) => { const next = { ...draft, ...part }; drafts.set(id, next); setDraft(next); };
  const read = useCallback(() => getTicket(opened.id), [opened]);
  const loading = useLoadOnOpen(read, {
    apply: next => { setTicket(now => now && now.version > next.version ? now : next); setError(""); }, fail: () => setError("Couldn’t load this ticket."),
  });
  const run = async (action: () => Promise<TicketDetail>, saved: boolean) => {
    if (waiting.current) return;
    waiting.current = true;
    setSaving(true);
    setError("");
    try {
      setTicket(await action());
      if (saved) { drafts.delete(id); setDraft({}); setSaves(n => n + 1); }
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t update this ticket. Refresh to check its status.");
    } finally {
      setSaving(false);
      waiting.current = false;
    }
  };
  const save: Save = action => run(action, true);
  const reload = () => void run(read, false);
  const stale = !loading && !!ticket && !!latest && latest > ticket.version;
  const busy = loading || saving;
  return <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 18, gap: 16 }} keyboardShouldPersistTaps="handled">
    <View style={[s.line, { justifyContent: "space-between" }]}>
      <Button icon={ArrowLeft} label="Queue" onPress={onClose} disabled={busy} />
      <Button label="Reload ticket" onPress={reload} disabled={busy} />
    </View>
    {loading && <Text style={{ color: c.textSecondary }}>Loading conversation…</Text>}
    {ticket && <>
      <View style={{ gap: 8 }}>
        <View style={s.line}>
          <Badge label={statusLabels[ticket.status]} tone="info" />
          <Text selectable style={{ color: c.textSecondary }}>{id}</Text>
          <Text style={{ color: c.textSecondary }}>{categoryLabels[ticket.category]} · {ticket.priority} priority</Text>
          {ticket.overdue && <Badge label="Overdue" tone="warn" />}
        </View>
        <Text selectable accessibilityRole="header" style={{ fontSize: 23, fontWeight: "700", color: c.text }}>{ticket.subject}</Text>
        <Text selectable style={{ color: c.text }}>{[ticket.dealer, ticket.requester, ticket.email].filter(Boolean).join(" · ")}</Text>
        {ticket.public && <Text style={{ color: c.warn }}>
          Unverified contact. Only a general status update goes to this address. Messages stay with support.
        </Text>}
        {["account", "password", "mfa"].includes(ticket.category) && <Text style={{ color: c.warn }}>
          Verify identity through the approved account recovery process. Never ask for passwords or codes in a ticket.
        </Text>}
      </View>
      <Card title={ticket.assignee ? "Assigned to " + ticket.assignee : "Unassigned"}>
        {manager ? <Assignment key={ticket.version} ticket={ticket} save={save} disabled={busy || stale} /> :
          !ticket.assignee_id ? <Button label="Assign to me" disabled={busy || stale}
            onPress={() => void save(() => updateTicket(id, { version: ticket.version, assignee_id: userId }))} /> : null}
      </Card>
      <Card title="Activity">
        {ticket.events.map(e => <View key={e.id} style={[s.entry, { borderTopColor: c.border,
          backgroundColor: e.internal ? c.warnBg : "transparent" }]}>
          <View style={s.line}>
            {e.internal && <Lock size={14} color={c.warn} />}
            <Text style={{ color: e.internal ? c.warn : c.primary, fontWeight: "600" }}>{e.action}</Text>
            <Text style={{ color: c.textSecondary, fontSize: 13 }}>{e.author} · {sastLocaleString(e.at, "en-ZA")}</Text>
          </View>
          {!!e.message && <Text selectable style={{ color: c.text, fontSize: 15, lineHeight: 22 }}>{e.message}</Text>}
          {e.attachment && <Screenshot ticketId={id} id={e.id} />}
        </View>)}
      </Card>
      {stale && <View style={{ gap: 8 }}>
        <Text accessibilityRole="alert" style={{ color: c.warn }}>This ticket has changed. Reload to read the latest activity. What you typed stays.</Text>
        <Button label="Reload latest" onPress={reload} disabled={busy} />
      </View>}
      {(manager || !ticket.assignee_id || ticket.assignee_id === userId) &&
        <Composer ticket={ticket} draft={draft} edit={edit} save={save} disabled={busy || stale} />}
      {engineering.includes(ticket.category) && !ticket.public &&
        <IssueActions key={["issue", saves, ticket.issue_number, ticket.issue_state].join("-")} manager={manager} ticket={ticket}
          draft={draft} edit={edit} disabled={busy || stale} save={save} />}
    </>}
    {!!error && <Text accessibilityRole="alert" style={{ color: c.danger }}>{error}</Text>}
    {!!error && !stale && <Button label="Reload latest" onPress={reload} disabled={busy} />}
  </ScrollView>;
}

function Assignment({ ticket, save, disabled }: { ticket: TicketDetail; save: Save; disabled: boolean }) {
  const { c } = useAdminUi();
  const [show, setShow] = useState(false);
  const [agents, setAgents] = useState<Map<string, string>>();
  const [selected, setSelected] = useState("");
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const choose = async () => {
    setError(false);
    setLoading(true);
    try {
      const data: { agents: Agent[] } = await apiFetch("/api/helpdesk/agents");
      const names = new Map([["", "Unassign"]]);
      if (ticket.assignee_id) names.set(ticket.assignee_id, ticket.assignee || "Current agent");
      for (const a of data.agents) names.set(a.id, a.name);
      setAgents(names);
      setSelected(ticket.assignee_id || "");
      setShow(true);
    } catch {
      setError(true);
    } finally { setLoading(false); }
  };
  return <View style={s.line}>
    <Button label={show ? "Cancel" : "Choose agent"} loading={loading} disabled={disabled} onPress={() => show ? setShow(false) : void choose()} />
    {show && agents && <>
      <View style={s.field}>
        <TicketSelect title="Assign ticket" colors={c} disabled={disabled} value={selected}
          options={Array.from(agents.keys())} label={id => agents.get(id)!}
          onChange={setSelected} />
      </View>
      <Button label="Save assignment" disabled={disabled || selected === (ticket.assignee_id || "")}
        onPress={() => {
          setShow(false);
          void save(() => updateTicket(ticket.id, { version: ticket.version, assignee_id: selected }));
        }} />
    </>}
    {error && <Text style={{ color: c.danger }}>Couldn’t load the team.</Text>}
  </View>;
}

function Composer({ ticket, draft, edit, save, disabled }: { ticket: TicketDetail; draft: Draft; edit: (part: Draft) => void; save: Save; disabled: boolean }) {
  const { c } = useAdminUi();
  const { internal = false, message = "", note = "", status } = draft;
  const priority = draft.priority ?? ticket.priority ?? "normal"; // unset until picked, so it follows the ticket when that is read again
  const category = draft.category ?? ticket.category;
  const attached = !!ticket.issue_number || ticket.issue_state === "pending"; // an engineering issue needs a bug or a feature
  const text = (internal ? note : message).trim();
  const change = (status && status !== ticket.status) || priority !== ticket.priority || category !== ticket.category;
  const ending = status === "resolved" || status === "closed";
  const ready = text || (!internal && !ending && change);
  const submit = () => save(() => updateTicket(ticket.id, {
    version: ticket.version,
    ...(internal ? { internal: true, message: text } : {
      ...(text ? { message: text } : {}),
      ...(status ? { status } : {}),
      ...(priority !== ticket.priority ? { priority } : {}),
      ...(category !== ticket.category ? { category } : {}),
    }),
  }));
  return <Card title={internal ? "Private note" : "Update ticket"}>
    <View style={{ gap: 12 }}>
      <View style={s.line}>
        <Button label={ticket.public ? "Status update" : "Dealer reply"} variant={!internal ? "primary" : "secondary"} onPress={() => edit({ internal: false })} />
        <Button label="Internal note" icon={Lock} variant={internal ? "primary" : "secondary"} onPress={() => edit({ internal: true })} />
      </View>
      <Text style={{ color: internal ? c.warn : c.textSecondary }}>
        {internal ? "Only the support team can read this note." : ticket.public ? "Only the status is emailed. Do not include account details." :
          "The dealer can read your reply. Sending a reply sets the status to Awaiting dealer unless you select another status."}
      </Text>
      <TextInput key={String(internal)} multiline accessibilityLabel={internal ? "Private message" : "Ticket message"}
        maxLength={3000} editable={!disabled} value={internal ? note : message} onChangeText={text => edit(internal ? { note: text } : { message: text })}
        placeholder={internal ? "Add context for the team" : ending ? "Describe the resolution" : "Write an update…"}
        placeholderTextColor={c.textSecondary} style={[s.input, { color: c.text, backgroundColor: c.inputBg, borderColor: internal ? c.warn : c.borderLight }]} />
      {!internal && <>
        <View style={s.line}>
          <View style={s.field}>
            <Text style={{ color: c.textSecondary }}>Priority</Text>
            <TicketSelect title="Priority" colors={c} disabled={disabled} value={priority} options={priorities}
              label={p => p[0].toUpperCase() + p.slice(1)} onChange={p => edit({ priority: p })} />
          </View>
          <View style={s.field}>
            <Text style={{ color: c.textSecondary }}>Category</Text>
            <TicketSelect title="Category" colors={c} disabled={disabled} value={category} options={attached ? engineering : categories}
              label={k => categoryLabels[k]} onChange={k => edit({ category: k })} />
          </View>
          <View style={s.field}>
            <Text style={{ color: c.textSecondary }}>Set status</Text>
            <TicketSelect title="Set status" colors={c} disabled={disabled} value={status ?? "auto"} options={statuses}
              label={v => v === "auto" ? "Automatic" : statusLabels[v]} onChange={v => edit({ status: v === "auto" ? undefined : v })} />
          </View>
        </View>
        {attached && <Text style={{ color: c.textSecondary }}>An engineering issue is attached. A manager must remove the link before any other category.</Text>}
        {ending && !text && <Text style={{ color: c.warn }}>Describe the outcome before resolving or closing.</Text>}
      </>}
      <Button label={internal ? "Save private note" : ticket.public || !text ? "Save update" : "Send reply"}
        variant="primary" disabled={disabled || !ready} onPress={() => void submit()} />
    </View>
  </Card>;
}

const s = StyleSheet.create({
  field: { flexGrow: 1, flexBasis: 180, minWidth: 0, gap: 6 },
  line: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  input: { minHeight: 100, textAlignVertical: "top", fontSize: 15, padding: 12, borderRadius: 10, borderWidth: 1 },
  entry: { gap: 6, borderTopWidth: 1, paddingVertical: 14, paddingHorizontal: 6 },
});
