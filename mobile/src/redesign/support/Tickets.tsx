/** Dealer support is loaded on demand. The signed-out form never looks up an account or returns a thread. */
import * as fs from "expo-file-system/legacy";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  categoryLabels, createTicket, getTicket, listTickets, requestAccessHelp, dealerStatusLabels, type Attachment, updateTicket,
  type AccessCategory, type Category, type Ticket, type TicketDetail,
} from "@/src/features/helpdesk/api";
import { Screenshot, ScreenshotPicker } from "@/src/features/helpdesk/Screenshot";
import { TicketSelect } from "@/src/features/helpdesk/TicketSelect";
import { newAttemptKey } from "@/src/utils/moneyAttempt";
import { sastLocaleString } from "@/src/utils/sast";
import { useSecurityCheck } from "../auth/securityCheck";
import { body, TYPE } from "../fonts";
import { NavIcon } from "../NavIcon";
import { C, radius } from "../tokens";
import { Btn, Callout, Field, Labelled } from "../ui";

const safe = "Leave out passwords, verification codes, ID numbers and customer details, including in screenshots.";
const date = (iso: string) => sastLocaleString(iso, "en-ZA", {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
});
const categories = Object.keys(categoryLabels) as Category[];
const access: AccessCategory[] = ["account", "password", "mfa"];

function Categories<T extends Category>({ value, options, select, busy }: {
  value: T; options: T[]; select: (key: T) => void; busy: boolean;
}) {
  return (
    <Labelled label="Category">
      <TicketSelect title="Category" value={value} options={options} label={key => categoryLabels[key]}
        onChange={select} disabled={busy} fontFamily={body(400).fontFamily}
        colors={{ inputBg: C.ink, text: C.white, borderLight: C.mist, primary: C.green }} />
    </Labelled>
  );
}

function useRequest() {
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = useCallback(async (request: () => Promise<void>) => {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError("");
    try {
      await request();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Couldn’t reach support. Please try again.");
    } finally {
      active.current = false;
      setBusy(false);
    }
  }, []);
  return { run, busy, clearError: () => setError(""), error: error ? <Text role="alert" style={s.error}>{error}</Text> : null };
}

function Message({ value, change, busy, max = 3000, placeholder }: {
  value: string; change: (value: string) => void; busy: boolean; max?: number; placeholder: string;
}) {
  return (
    <Labelled label="Message" hint={safe}>
      <Field value={value} onChangeText={change} multiline editable={!busy} maxLength={max}
        style={s.message} placeholder={placeholder} testID="ticket-message" />
    </Labelled>
  );
}

export function AccessHelp() {
  const [sent, setSent] = useState(false);
  const [category, setCategory] = useState<AccessCategory>("account");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const { busy, run, error } = useRequest();
  const check = useSecurityCheck("support_request", !sent);
  const disabled = busy || !check.ready || !email.trim().includes("@") || message.trim().length < 3;
  const submit = () => !disabled && run(async () => {
    try {
      await requestAccessHelp({ email: email.trim(), category, message: message.trim() }, check.headers);
      setSent(true);
      setEmail("");
      setMessage("");
    } finally {
      check.reset();
    }
  });
  if (sent) return <Callout tone="ok" lead="Request received">Our team will review your request. Your sign-in details haven’t changed.</Callout>;
  return (
    <View style={s.card}>
      <Text accessibilityRole="header" style={s.title}>Get help signing in</Text>
      <Text style={s.meta}>Our team will verify your identity before any account changes.</Text>
      <Categories value={category} options={access} select={setCategory} busy={busy} />
      <Labelled label="Sign-in email">
        <Field value={email} onChangeText={setEmail} keyboardType="email-address" autoComplete="email" autoCorrect={false}
          maxLength={254} editable={!busy} autoCapitalize="none" testID="ticket-email" />
      </Labelled>
      <Message value={message} change={setMessage} busy={busy} max={1000} placeholder="What happened when you tried to sign in?" />
      {check.widget}
      {error}
      <Btn kind="primary" label={busy ? "Sending…" : "Send request"} onPress={submit} disabled={disabled} testID="ticket-submit" />
    </View>
  );
}

function TicketList({ open, create }: { open: (id: string) => void; create: () => void }) {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [more, setMore] = useState(false);
  const [offset, setOffset] = useState(0);
  const { busy, run, error } = useRequest();
  const load = useCallback((from: number) => run(async () => {
    const page = await listTickets("all", from);
    setTickets(prev => from ? [...prev, ...page.tickets.filter(row => !prev.some(p => p.id === row.id))] : page.tickets);
    setOffset(from + page.tickets.length);
    setMore(page.more);
  }), [run]);
  useEffect(() => { void load(0); }, [load]);
  return (
    <View style={s.stack}>
      <View style={s.row}>
        <Text accessibilityRole="header" style={[s.title, s.grow]}>My tickets</Text>
        <Btn small kind="graphite" label="Refresh" icon="refresh" onPress={() => void load(0)} disabled={busy} />
        <Btn small kind="primary" label="New ticket" icon="plus" onPress={create} />
      </View>
      {tickets.map(ticket => (
        <Pressable key={ticket.id} accessibilityRole="button" style={({ pressed, hovered }) => [s.card, (pressed || hovered) && s.hover]}
          onPress={() => open(ticket.id)} testID={"open-" + ticket.id}>
          <View style={s.row}>
            <Text style={[s.label, s.grow]}>{ticket.subject}</Text>
            <Text style={s.accent}>{dealerStatusLabels[ticket.status]}</Text>
            <NavIcon name="chevron" size={16} color={C.sand} />
          </View>
          <Text selectable={false} style={s.meta}>{ticket.id} · {date(ticket.updated_at)}</Text>
        </Pressable>
      ))}
      {busy ? <Text style={s.meta}>Loading tickets…</Text> : null}
      {error}
      {!busy && !tickets.length && !error ? <Text style={s.meta}>No tickets yet. Open a new ticket to contact our support team.</Text> : null}
      {more ? <Btn small label="Older tickets" onPress={() => void load(offset)} disabled={busy} /> : null}
    </View>
  );
}

function History({ ticket }: { ticket: TicketDetail }) {
  return (
    <View style={s.stack}>
      <Text style={s.meta} selectable>{ticket.id} · {categoryLabels[ticket.category]} · {dealerStatusLabels[ticket.status]}</Text>
      {ticket.events.filter(event => !event.internal).map(event => (
        <View style={s.card} key={event.id}>
          <View style={s.row}>
            <Text style={[s.label, s.grow]}>{event.author}</Text>
            <Text style={s.meta}>{date(event.at)}</Text>
          </View>
          <Text style={s.accent}>{event.action}</Text>
          {event.message ? <Text selectable style={s.copy}>{event.message}</Text> : null}
          {event.attachment ? <Screenshot ticketId={ticket.id} id={event.id} /> : null}
        </View>
      ))}
    </View>
  );
}

type Options = { initialTicket?: string; start?: Category; reference?: string };

export function DealerTickets({ initialTicket, start, reference }: Options) {
  const [view, setView] = useState(initialTicket ? "thread" : start ? "create" : "list");
  const [ticket, setTicket] = useState<TicketDetail | null>(null);
  const [category, setCategory] = useState<Category>(start ?? "general");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [screenshot, setScreenshot] = useState<Attachment | null>(null);
  useEffect(() => () => {
    if (screenshot && !screenshot.blob) {
      void fs.deleteAsync(screenshot.uri, { idempotent: true })
        .catch(() => console.warn("Could not remove the resized support screenshot from cache."));
    }
  }, [screenshot]);
  const [processing, setProcessing] = useState(false);
  const { busy, run, error, clearError } = useRequest();
  const [target, setTarget] = useState(initialTicket);
  const read = useCallback((id: string) => run(async () => setTicket(await getTicket(id))), [run]);
  useEffect(() => { if (target) void read(target); }, [target, read]);
  const blocked = busy || processing;
  const creating = view === "create";
  const reopen = ticket?.status === "closed" || ticket?.status === "resolved";
  const disabled = blocked || message.trim().length < 3 || (creating ? subject.trim().length < 3 : !ticket);
  // One key per draft, sent again until the ticket is open, so a lost answer never becomes a second ticket.
  const attempt = useRef({ draft: "", key: "" });
  const send = () => !disabled && run(async () => {
    const text = { message: message.trim(), ...(screenshot ? { screenshot } : {}) };
    const draft = JSON.stringify([category, subject.trim(), text]);
    if (attempt.current.draft !== draft) attempt.current = { draft, key: newAttemptKey() };
    const next = ticket
      ? await updateTicket(ticket.id, { version: ticket.version, ...text, ...(reopen ? { reopen: true } : {}) })
      : await createTicket({ category, subject: subject.trim(), ...text }, attempt.current.key);
    attempt.current = { draft: "", key: "" };
    setMessage("");
    setScreenshot(null);
    setSubject("");
    setTicket(next);
    setView("thread");
  });
  if (view === "list") return (
    <TicketList create={() => { setCategory("general"); setView("create"); }}
      open={id => { setTarget(id); setView("thread"); }} />
  );
  const reset = () => {
    clearError();
    setTarget(undefined);
    setTicket(null);
    setMessage("");
    setScreenshot(null);
    setSubject("");
    setView("list");
  };
  const hint = category === "bug" ? "What steps caused the problem? What did you expect instead?" :
    category === "feature" ? "What would you like to do, and how would it help?" : "Describe the problem and what you’ve tried.";
  return (
    <View style={s.stack}>
      <View style={s.row}>
        <Btn small kind="graphite" label="My tickets" icon="back" disabled={blocked} onPress={reset} />
        {!creating && (target || ticket) ? <Btn small label="Refresh" icon="refresh" disabled={blocked}
          onPress={() => void read(ticket?.id ?? target!)} /> : null}
      </View>
      <Text accessibilityRole="header" style={s.title}>{creating ? "New ticket" : ticket?.subject ?? "Support ticket"}</Text>
      {ticket ? <History ticket={ticket} /> : null}
      {creating || ticket ? (
        <View style={s.card}>
          {creating ? <>
            <Categories value={category} options={categories} select={setCategory} busy={busy} />
            <Labelled label="Subject">
              <Field value={subject} maxLength={120} onChangeText={setSubject} editable={!busy}
                placeholder="A short summary" testID="ticket-subject" />
            </Labelled>
            {reference ? <Btn small label={"Add " + reference + " to message"} disabled={busy || message.includes(reference) || message.length + reference.length + 1 > 3000}
              onPress={() => setMessage((message + " " + reference).trim())} /> : null}
          </> : <Text style={s.label}>{reopen ? "Still need help? Tell us why." : "Reply to support"}</Text>}
          <Message value={message} change={setMessage} busy={busy} placeholder={creating ? hint : "Write a reply"} />
          <ScreenshotPicker value={screenshot} onChange={setScreenshot} disabled={busy} onProcessing={setProcessing} />
          {error}
          <Btn kind="primary" disabled={disabled} testID="ticket-submit" onPress={send}
            label={busy ? "Please wait…" : creating ? "Send ticket" : reopen ? "Reopen ticket" : "Send reply"} />
        </View>
      ) : error ?? <Text style={s.meta}>Loading ticket…</Text>}
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  grow: { flexGrow: 1, flexShrink: 1, minWidth: 100 },
  stack: { gap: 12 },
  card: { gap: 12, borderWidth: 1, borderRadius: radius.block, borderColor: C.mist, backgroundColor: C.head, padding: 14 },
  hover: { backgroundColor: C.slate },
  message: { minHeight: 110, paddingTop: 12, textAlignVertical: "top" },
  title: { ...body(700), color: C.white, fontSize: 20, lineHeight: 26 },
  copy: { ...TYPE.textMd, color: C.paper },
  meta: { ...TYPE.textSm, color: C.sand },
  accent: { ...TYPE.textSm, ...body(600), color: C.green },
  label: { ...TYPE.textSm, ...body(600), color: C.white },
  error: { ...TYPE.textSm, color: C.red },
});
