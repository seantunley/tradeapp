import React, { useEffect, useRef } from "react";
import { Icon } from "../wall/Icon";
import { Case, Empty } from "./Panels";
import { followUp, oldestRefusal } from "./followUp";
import { Ledger, needsRegister } from "./Register";
import {
  type Reading, type Select, type Snapshot, count, dateLabel, exact, exceptions, labels, monthLabel, outstanding,
  pendingMarks, share, stamp, units, usage,
} from "./model";

const titles: Record<string, string> = {
  issued: "Invoiced", collection: "Collection rate", outstanding: "Outstanding balances", queue: "Needs attention",
  plans: "Recurring revenue", accounts: "Payers & dealerships", mix: "Invoice breakdown", sync: "Lago sync",
  hooks: "Invoice webhooks", recon: "Reconciliation", pdf: "Invoice PDFs", marks: "Settlement sync",
  mail: "Billing emails", schedule: "Billing jobs", pending: "Pending charges", rejected: "Refused charges",
  sent: "Accepted charges", off: "Billing off", held: "Payers on hold", risk: "Upcoming holds", active: "Active payers",
  conflicts: "Billing client conflicts", balances: "Balances by payer", invoice: "Invoice details", person: "Payer details", receipts: "Manual receipts",
  all: "Cycle invoices", paid: "Paid in full", partial: "Part-paid invoices", unpaid: "Unpaid invoices",
  settling: "Payments awaiting sync", checking: "Pending invoice checks", difference: "Invoice line differences",
  refused: "Refused settlements", incomplete: "Incomplete invoice checks",
  blocked: "Blocked PDFs", waiting: "Pending PDFs",
  open: "All open invoices", age: "Invoice ageing",
};
function title(page: string) {
  const [kind, key] = page.split("/");
  if (kind === "item") return labels[key];
  if (kind === "day") return "Receipts · " + dateLabel(key);
  if (kind === "month") return monthLabel(key);
  return titles[kind === "list" ? key : kind] || "Billing";
}

type Row = [string, string | number, string?];
function Rows({ name, rows, open }: { name: string; rows: Row[]; open: Select }) {
  return <div className="block"><h3>{name}</h3>{rows.map(([label, v, key]) => key ?
    <button className="line" key={label} onClick={() => open(key)}><span>{label}</span><b>{v ?? 0}<Icon name="ChevronLeft" /></b></button> :
    <div className="line" key={label}><span>{label}</span><b>{v ?? 0}</b></div>)}</div>;
}
function Insights({ d, page, open, choose }: { d: Reading; page: string; open: Select; choose: (n: number) => void }) {
  const inv = d.invoices, a = d.debt, p = d.plans, b = d.backlog, j = d.jobs;
  const block = (name: string, rows: Row[]) => <Rows open={open} name={name} rows={rows} />;
  const note = (message: string) => <div className="hint sky"><Icon name="Info" /><span>{message}</span></div>;
  const link = (key: string, text: string) => <button className="btn accent" onClick={() => open(key)}>{text}</button>;
  const amount = (name: string, v: string) => <div className="amount"><small>{name}</small><strong>{v}</strong></div>;
  if (page === "queue") {
    const alerts = exceptions(d);
    return <>
      {alerts.length ? <div className="cases">{alerts.map(row => <Case row={row} open={open} key={row[0]} />)}</div> :
        <Empty title="No flagged exceptions" note="Review service status below for coverage." />}
      {block("Live checks", [["Sync", j.sync.health, "sync"], ["Billing jobs", j.checks.health, "schedule"],
        ["Unsent usage", b.pending, "pending"], ["Settlement backlog", pendingMarks(d), "marks"]])}
    </>;
  }
  if (page.startsWith("month/")) {
    const m = d.history.find(r => r.month === page.slice(6));
    if (!m) return null;
    const ago = (+d.today.slice(0, 4) - +m.month.slice(0, 4)) * 12 + +d.today.slice(5, 7) - +m.month.slice(5);
    return <>{amount("Invoiced · incl. VAT", exact(m.gross))}
      {block("Cycle to date", [["Invoices", m.count], ["Collected", exact(m.collected)], ["Still due", exact(m.gross - m.collected)],
        ["Collection rate", share(m.collected, m.gross)]])}
      {note("Current payments are grouped by the original invoice month. These figures can change after the month closes.")}
      {m.month === d.cycle ? link("list/all", "Browse invoices") : ago <= 11 &&
        <button className="btn" onClick={() => choose(ago)}>Show this cycle</button>}</>;
  }
  if (page === "issued" || page === "collection") return <>
    {amount("Collected · incl. VAT", exact(inv.collected))}
    {block("Invoice cycle · " + monthLabel(d.cycle), [
      ["Invoiced", exact(inv.gross), "list/all"], ["Net charges", exact(inv.net), "mix"], ["VAT", exact(inv.vat)],
      ["Average invoice", inv.count ? exact(Math.round(inv.gross / inv.count)) : "—"],
      ["Collected by value", share(inv.collected, inv.gross)], ["In full", exact(inv.paid_received), "list/paid"],
      ["Part payments", exact(inv.partial_received), "list/partial"],
      ["Balance on part payments", exact(inv.partial_due), "list/partial"], ["Unpaid", exact(inv.unpaid_due), "list/unpaid"],
    ])}
    {d.base && note("The change is measured against " + dateLabel(d.base.day) + ". " + (d.base.collected == null ?
      "Some payments that month have no date, so collections can’t be compared." : exact(d.base.collected) + " of that cycle was in by then."))}
    {note("The ring counts money received, including part payments and invoices confirmed paid in Lago. The daily chart uses dated manual receipts from any invoice cycle.")}
    {link("receipts", "Open calendar receipts")}
  </>;
  if (page === "outstanding") return <>
    {amount("All open ZAR invoices · incl. VAT", exact(a.total))}
    {block("As of " + dateLabel(d.today), [["All open invoices", a.open, "list/open"],
      ["Selected cycle still due", exact((inv.gross || 0) - (inv.collected || 0))],
      ["Other cycles", exact(a.total - (inv.gross || 0) + (inv.collected || 0))],
      ["Not past due", exact(a.buckets.current.amount), "age/current"], ["Past due", exact(outstanding(d))],
      ["Unknown due date", exact(a.buckets.unknown.amount), "age/unknown"], ["Payers on hold", a.held, "held"],
      ["Known affected dealerships", a.sites], ["Overdue without hold", exact(a.risk_due), "risk"], ["Earliest hold date", dateLabel(a.next_check)]])}
    {note("Hold eligibility starts 14 days after the due date. An active group hold can cover several dealerships.")}
    {link("balances", "Review payer balances")}
  </>;
  if (page === "plans" || page === "accounts") return <>
    {amount("Monthly recurring fees · excl. VAT", exact(p.mrr))}
    {block("Current subscription base", [["Annualised fees", exact(p.mrr * 12)], ["Active payers", p.active, "active"],
      ["Group payers", p.groups], ["Dealership payers", p.active - p.groups], ["Dealerships covered", p.sites],
      ["Average per payer", p.active ? exact(Math.round(p.mrr / p.active)) : "—"],
      ["Price overrides", p.custom], ["Payers awaiting setup", p.pending], ["Client changes waiting", p.changes],
      ["On hold", a.held, "held"]])}
    {!!d.anomalies && link("conflicts", "Review billing client conflicts · " + count(d.anomalies))}
    {block("Latest client dates in " + monthLabel(d.cycle), [["Started", p.started], ["Stopped", p.stopped]])}
    {note("Current plan prices include overrides. Group billing counts one payer. Actual invoices can include partial months. Only the last start and stop dates are retained, so historical churn is unavailable.")}
  </>;
  if (page === "mix") return <>
    {amount("Net invoiced · excl. VAT", exact(inv.net))}
    {block("Items · " + count(units(d)) + " reports", d.mix.map(r =>
      [labels[r.code] + " × " + count(r.units), exact(r.amount), r.code === "other" ? undefined : "item/" + r.code]))}
    {block("Invoice totals", [["Incomplete checks", d.checks.incomplete, "list/incomplete"],
      ["Subtotal less listed items", exact(d.unallocated), "list/difference"], ["VAT", exact(inv.vat)], ["Total", exact(inv.gross), "list/all"]])}
    {note("Amounts come from issued invoice lines. Bars compare each amount with the largest item. Missing lines and adjustments can leave an unallocated balance.")}
  </>;
  if (["sync", "sent", "pending", "rejected"].includes(page)) {
    const field = page === "pending" || page === "sent" || page === "rejected" ? page : "total";
    return <>
      {amount(monthLabel(d.cycle) + " captures · " + field, count(usage(d, field)))}
      {block("By report · selected month", d.charges.map(c => [labels[c.code] || "Other", c[field]]))}
      {field === "total" && !!usage(d, "credits") && block("Never sent to Lago", [["Paid with credits", usage(d, "credits")]])}
      {block("Current queue · all months", [["Sync worker", j.sync.health, "schedule"],
        ["Running now", j.sync.running ? "Yes" : "No"], ["Next sync · SAST", stamp(j.sync.next)],
        ["Last successful run", stamp(j.sync.last)], ["Sending paused by errors", j.circuit_open ? "Yes" : "No"],
        ["Waiting", b.pending, page === "pending" ? undefined : "pending"], ["Oldest waiting", stamp(b.oldest)],
        ["Refused", b.rejected, page === "rejected" ? undefined : "rejected"], ["Oldest refused capture", oldestRefusal(d)],
        ["Below retry limit", Math.max(0, b.rejected - b.exhausted)], ["Retries exhausted", b.exhausted]])}
      {note("A successful sync run is local worker evidence. The wall makes no provider calls. Captures are units awaiting invoicing and have no stored final price.")}
    </>;
  }
  if (page === "hooks") return <>
    {amount("Distinct recorded deliveries", d.hooks.available ? count(d.hooks.received) : "Unavailable")}
    {block("Webhook activity", [["Signing and destination settings", j.webhook_ready ? "Present" : "Incomplete"],
      ["Latest in cycle", stamp(d.hooks.latest)], ["Invoice created", d.hooks.available ? d.hooks.created : "—"],
      ["Payment status updates", d.hooks.available ? d.hooks.changes : "—"]])}
    {note("The delivery register records one entry per accepted signature and delivery key. It does not count repeats or discarded signatures.")}</>;
  if (page === "marks") return <>
    {block("Paid invoices · " + monthLabel(d.cycle), [["Confirmed locally", inv.paid, "list/paid"],
      ["Payment sent to Lago", d.marks.done], ["Confirmed through Lago", d.marks.external],
      ["Awaiting sync", pendingMarks(d), "list/settling"], ["Refused", d.marks.refused, "list/refused"], ["Part paid", inv.partial, "list/partial"]])}
    {note("Only full payments are sent to Lago. Part payments reduce the balance in TradeApp.")}</>;
  if (page === "pdf") return <>
    {block("Invoice files", [["Seller details", j.seller_ready ? "Present" : "Missing"],
      ["Sealed", d.pdf.sealed], ["Waiting", d.pdf.waiting, "list/waiting"], ["Blocked", d.pdf.blocked, "list/blocked"],
      ["Incomplete checks", d.checks.incomplete, "list/incomplete"]])}
    {note("A seal timestamp confirms generation. The display never opens a PDF or verifies stored file contents.")}
    {link("list/all", "View invoices")}</>;
  if (page === "recon") return <>
    {block("Selected invoice cycle", [["Checked", d.checks.done], ["Waiting", d.checks.pending, "list/checking"],
      ["Incomplete", d.checks.incomplete, "list/incomplete"], ["Carry-overs sent this month", b.carried]])}
    {block("Current carry-over queue", [["Waiting", b.late], ["Refused", b.late_failed]])}
    {note("A late charge can be sent to the next invoice. A successful send alone does not confirm that it appears on that invoice.")}</>;
  if (page === "mail") return <>
    {block("Billing outbox", [["Sent in selected month", d.mail.sent], ["Reminders queued this month", d.mail.reminders],
      ["Waiting · all months", d.mail.pending], ["Failed · last 30 days", d.mail.failed], ["Failed earlier", d.mail.failed_older]])}
    {note("Sent means accepted by the sender. Delivery to a mailbox is unconfirmed.")}</>;
  return <>
    {block("Current server · SAST", [["Sync worker", j.sync.health], ["Last successful sync", stamp(j.sync.last)],
      ["Next sync", stamp(j.sync.next)], ["Invoice jobs", j.checks.health], ["Last successful run", stamp(j.checks.last)],
      ["Next check", stamp(j.checks.next)]])}
    {block("Standard monthly schedule", [["Issue invoices", "1st"], ["Due and first reminder", "7th"],
      ["Second reminder", "14th"], ["Hold eligibility", "21st"], ["Daily checks from", "08:00 SAST"]])}
    {note("The last successful sync is kept across restarts. Other worker times reset. Actual hold dates use each invoice’s due date.")}</>;
}

type Props = {
  asOf: string; held: boolean; stale: boolean; refresh: () => void;
  data: Snapshot; page: string; open: Select; back?: () => void; close: () => void; web: boolean; choose: (n: number) => void;
};
export function Inspector({ data, page, open, back, close, web, choose, asOf, held, stale, refresh }: Props) {
  const plan = data.enabled ? followUp(page, data) : null;
  const ref = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute("open", "");
    return () => dialog.close?.();
  }, []);
  useEffect(() => { if (body.current) body.current.scrollTop = 0; }, [page]);
  return <dialog id="drawer" ref={ref} aria-labelledby="billing-title"
    onCancel={e => { e.preventDefault(); close(); }} onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div id="inside">
      <div className="dtop">
        {back && <button aria-label="Back" className="square" onClick={back}><Icon name="ChevronLeft" /></button>}
        <div><small>{data.enabled ? monthLabel(data.cycle) + " · " : ""}Read only</small>
          <h2 id="billing-title">{data.enabled ? title(page) : "Billing off"}</h2></div>
        <button className="square" aria-label="Close details" id="close" onClick={close}><Icon name="X" /></button>
      </div>
      <div className="scroll" ref={body}>
        {data.enabled && (held || stale) && <p role="status" className="gold">{held ? "Refresh paused" : "Reading is stale"} · {asOf} SAST. Get a fresh reading before acting.</p>}
        {plan && <section className="follow-up" aria-label="How to investigate">
          <b>{plan.scope}</b><p>{plan.action}</p>
          <p><strong>Confirm recovery</strong> {plan.verify}</p>
        </section>}
        {!data.enabled ? <Empty title="Billing is inactive" off note="No billing records were read. This display cannot enable billing, charge a dealership or place an account on hold." /> :
          needsRegister(page) ? data.register && <Ledger key={page} data={data.register} page={page} open={open} web={web} cycle={data.cycle} /> :
          <Insights d={data} page={page} open={open} choose={choose} />}
      </div>
      <div className="panelFoot"><span>ZAR · SAST · {data.enabled && data.register ? "Fixed at " : "Read at "}{asOf}</span>
        {data.enabled && !held && <button className="btn" onClick={data.register ? close : refresh}>
          <Icon name="RefreshCw" />{data.register ? "Recheck wall" : "Refresh"}
        </button>}
      </div>
    </div>
  </dialog>;
}
