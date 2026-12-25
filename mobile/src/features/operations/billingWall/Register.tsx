import React, { useMemo, useState } from "react";
import { Icon } from "../wall/Icon";
import { type Invoice, type Register, type Select, bands, conflictText, count, csv, dateLabel, exact, filterInvoices, lineDifference,
  labels, stamp, stateName } from "./model";

export const needsRegister = (key: string) => ["list", "item", "age", "held", "risk", "balances", "active",
  "person", "invoice", "day", "receipts", "conflicts"].includes(key.split("/")[0]);

function download(name: string, content: string) {
  const uri = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = uri;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(uri), 1500);
}

export function InvoiceButton({ row, name, index, open, value }: {
  row: Invoice; name: string; index: number; open: Select; value: number;
}) {
  return <button className="entry inv" onClick={() => open("invoice/" + index)}>
    <span><b>{name}</b><small>{row.number} · Due {dateLabel(row.due)}</small></span>
    <span><strong>{exact(value)}</strong><small className={row.state === "paid" ? "mint" : row.state === "partial" ? "gold" : "rose"}>
      {stateName[row.state]}</small></span><Icon name="ChevronLeft" /></button>;
}

type Props = { data: Register; page: string; open: Select; web: boolean; cycle: string };
type Entry = { name: string; search: string; date: string; value: number; cells: (string | number)[]; index: number };

// Build CSV cells and search text once per register snapshot, outside the keystroke path.
function buildRegister(data: Register, page: string, person: (id: string) => { name: string }) {
  const { invoices, people, receipts } = data;
  const [kind, key] = page.split("/");
  const conflicts = kind === "conflicts";
  const accounts = conflicts || ["active", "held", "risk", "balances"].includes(kind);
  const cash = kind === "day" || kind === "receipts";
  if (kind === "list" && invoices.some(r => r.selected && (
    (key === "settling" && r.settlement_pending == null) || (key === "checking" && r.check_pending == null) ||
    (key === "refused" && r.settlement_refused == null) || (key === "incomplete" && r.check_incomplete == null)
  ))) return null;
  const gross = kind === "list" && ["all", "incomplete", "blocked", "waiting", "refused", "settling", "checking"].includes(key);
  const amount = key === "difference" ? "Net difference excl. VAT" : kind === "item" ? "Item excl. VAT" : kind === "active" ? "Monthly fee" :
    kind === "risk" ? "Past due" : cash || key === "paid" ? "Received" : gross ? "Invoiced" : "Outstanding";
  const money = (cents: number) => (cents / 100).toFixed(2);
  const rows: Entry[] = [];
  let columns: string[];
  if (accounts) {
    columns = ["Payer", "Sites", "On hold", "Outstanding ZAR", "Past due at risk ZAR", "Monthly fee excl VAT ZAR"];
    if (conflicts) columns.push("Payer ID", "Conflict");
    people.forEach((p, index) => {
      const include = conflicts ? p.conflicts?.length : kind === "active" ? p.fee != null :
        kind === "held" ? p.held : kind === "risk" ? p.risk : p.balance;
      if (!include) return;
      const sites = p.conflicts?.some(c => c !== "duplicate_payer") ? "Unknown" : p.sites.length;
      const cells = [p.name, sites, p.held ? "Yes" : "No", money(p.balance), money(p.risk), p.fee == null ? "" : money(p.fee)];
      if (conflicts) cells.push(p.id, conflictText(p));
      rows.push({ name: p.name, search: p.name + " " + p.id, date: p.since || "", index, cells,
        value: kind === "risk" ? p.risk : kind === "active" ? p.fee || 0 : p.balance });
    });
  } else if (cash) {
    columns = ["Payer", "Invoice", "Paid on", "Amount ZAR"];
    receipts.forEach((p, index) => {
      if (key && p.day !== key) return;
      const { name } = person(p.payer);
      rows.push({ name, search: name + " " + p.number, date: p.day, index, value: p.amount,
        cells: [name, p.number, p.day, money(p.amount)] });
    });
  } else {
    columns = ["Payer", "Invoice", "Issued", "Due", "State", "Net ZAR", "VAT ZAR", "Total ZAR", "Paid ZAR", "Balance ZAR"];
    if (key === "difference") columns.push("Subtotal less lines ZAR");
    if (kind === "item") columns.push("Item", "Item excl VAT ZAR");
    const selected = new Set(filterInvoices(invoices, kind === "list" ? key : page));
    invoices.forEach((r, index) => {
      if (!selected.has(r)) return;
      const { name } = person(r.payer);
      const cells = [name, r.number, r.issued, r.due || "", stateName[r.state], money(r.net), money(r.vat),
        money(r.total), money(r.paid), money(r.balance)];
      const value = key === "difference" ? lineDifference(r) : kind === "item" ? r.lines.reduce((n, l) => n + (l[0] === key ? l[2] : 0), 0) :
        gross ? r.total : key === "paid" ? r.paid : r.balance;
      if (key === "difference") cells.push(money(value));
      if (kind === "item") cells.push(labels[key] || key, money(value));
      rows.push({ name, search: name + " " + r.number, date: r.issued, value, cells, index });
    });
  }
  for (const entry of rows) entry.search = entry.search.toLowerCase();
  return { rows, columns, amount, accounts, cash, conflicts };
}

export function Ledger({ data, page, open, web, cycle }: Props) {
  const [query, search] = useState("");
  const [limit, more] = useState(50);
  const [order, sort] = useState(0);
  const [failed, fail] = useState(false);
  const { invoices, people, receipts } = data;
  const [kind, key] = page.split("/");
  const row = invoices[Number(key)], payer = people[Number(key)];
  const names = useMemo(() => new Map(people.map((p, i) => [p.id, { name: p.name, i }])), [people]);
  const person = useMemo(() => (id: string) => names.get(id) || { name: id, i: -1 }, [names]);
  const register = useMemo(() => kind === "invoice" || kind === "person" ? null : buildRegister(data, page, person),
    [data, page, kind, person]);
  const sorted = useMemo(() => (register?.rows.slice() ?? []).sort((a, b) =>
    order === 1 ? a.name.localeCompare(b.name) : order === 2 ? a.date.localeCompare(b.date) : b.value - a.value),
    [register, order]);
  const term = query.trim().toLowerCase();
  const visible = useMemo(() => term ? sorted.filter(r => r.search.includes(term)) : sorted, [sorted, term]);
  const total = useMemo(() => visible.reduce((sum, r) => sum + r.value, 0), [visible]);
  if (kind === "invoice" && row) return <>
    <div className="amount"><small>{row.number}</small><strong>{exact(row.total)}</strong>
      <small>{stateName[row.state]} · Issued {dateLabel(row.issued)}</small></div>
    <button className="entry" onClick={() => open("person/" + person(row.payer).i)}>
      <span><b>{person(row.payer).name}</b><small>View payer and linked dealerships</small></span><Icon name="ChevronLeft" /></button>
    {row.settlement_refused && <p className="rose">Paid locally. Lago refused the settlement update. Match the receipt against this invoice in Lago before retrying.</p>}
    {row.settlement_pending && <p className="gold">Paid locally. Check the next settlement sync before recording another payment.</p>}
    {row.check_pending && <p className="gold">Charges are waiting for reconciliation. Check the next invoice job.</p>}
    {row.balance > 0 && row.age === "unknown" && <p className="gold">Due date unavailable. Confirm the invoice terms before assessing a hold.</p>}
    {row.pdf === "blocked" && <p className="rose">PDF generation blocked. Match the period, invoice lines and seller details before retrying.</p>}
    {row.check_incomplete && <p className="gold">Reconciliation incomplete. Check the invoice period and charge lines.</p>}
    {row.trigger && <p className="rose">This invoice triggered the active hold.</p>}
    <h3>Invoice lines · excl. VAT</h3>
    {row.lines.map(([code, n, amount], i) => <div className="line" key={i}><span>{labels[code] || "Other fees"} × {count(n)}</span><b>{exact(amount)}</b></div>)}
    {lineDifference(row) !== 0 && <div className="line"><span>Subtotal less listed items</span><b className="gold">{exact(lineDifference(row))}</b></div>}
    <div className="line"><span>Subtotal</span><b>{exact(row.net)}</b></div>
    <div className="line"><span>VAT</span><b>{exact(row.vat)}</b></div>
    <div className="line"><span>Collected</span><b className="mint">{exact(row.paid)}</b></div>
    <div className="line"><span>Balance</span><b>{exact(row.balance)}</b></div>
    <div className="line"><span>Due</span><b>{dateLabel(row.due)}</b></div>
    {row.balance > 0 && <div className="line"><span>Hold eligibility</span><b>{row.credit ? "Never, a credit bundle" : dateLabel(row.hold_on)}</b></div>}
    <div className="line"><span>Invoice PDF</span><b>{row.pdf}</b></div>
  </>;
  if (kind === "person" && payer) return <>
    <div className="amount"><small>{payer.name}</small><strong className={payer.held ? "rose" : "text"}>{exact(payer.balance)}</strong>
      <small>Outstanding · {payer.id.startsWith("grp-") ? "Group" : "Dealership"} payer</small></div>
    {!!payer.conflicts?.length && <div className="block"><h3 className="rose">Billing client conflict</h3>
      <div className="line"><span>Payer ID</span><b>{payer.id}</b></div>
      <p className="hold-info">{conflictText(payer)}</p>
    </div>}
    <div className="line"><span>Monthly fee · excl. VAT</span>
      <b>{payer.fee != null ? exact(payer.fee) : payer.conflicts?.length ? "Excluded" : "Inactive"}</b></div>
    <div className="line"><span>Access</span><b>{payer.held ? "Held since " + stamp(payer.since) : "No billing hold"}</b></div>
    {payer.held && <p className="hint gold">Check the hold and any other overdue invoices before taking action in Billing.</p>}
    <h3>Selected cycle and open invoices</h3>
    {invoices.map((inv, i) => inv.payer === payer.id && <InvoiceButton key={i} row={inv} index={i}
      name={inv.trigger ? "Hold trigger" : inv.selected ? "Cycle invoice" : "Other balance"}
      open={open} value={inv.balance || inv.total} />)}
    <h3>Linked dealerships · {payer.conflicts?.some(c => c !== "duplicate_payer") ? "Unknown" : payer.sites.length}</h3>
    {payer.sites.map((site, i) => <div className="line" key={i}><span>{site}</span></div>)}
  </>;
  if (!register) return <p role="alert">This register lacks the selected check. Refresh the billing data to inspect affected invoices.</p>;
  const { accounts, conflicts, cash, amount, columns } = register;
  return <>
    <div className="amount"><small>{amount}{kind === "age" ? " · " + bands.find(b => b[0] === key)?.[1] : ""}</small>
      <strong>{exact(total)}</strong><small>{count(visible.length)} matching {visible.length === 1 ? "record" : "records"}</small></div>
    <label className="search"><Icon name="Search" /><input type="search" autoComplete="off" placeholder={accounts ? "Find a payer" : "Find a payer or invoice"}
      aria-label="Search register" value={query} onChange={e => { search(e.target.value); more(50); }} /></label>
    <div className="actions"><button className="btn" onClick={() => sort((order + 1) % (accounts ? 2 : 3))}>
      {["Highest first", "Payer A–Z", "Oldest first"][order]}</button>
      {web && <button className="btn" disabled={!visible.length} onClick={() => {
        try {
          download("TradeApp-" + cycle + "-" + kind + ".csv", csv([columns, ...visible.map(r => r.cells)]));
        } catch { fail(true); }
      }}>Export CSV</button>}</div>
    {failed && <p role="alert">Download unavailable in this browser.</p>}
    {visible.slice(0, limit).map(({ name, index, value }) => {
      if (!accounts && !cash) return <InvoiceButton key={index} name={name} row={invoices[index]} open={open} index={index} value={value} />;
      const r = receipts[index], p = people[index];
      return <button key={index} className="entry inv" onClick={() => open("person/" + (cash ? person(r.payer).i : index))}>
        <span><b>{name}</b><small>{cash ? r.number + " · " + dateLabel(r.day) :
          conflicts || p.conflicts?.length ? conflictText(p) :
          p.sites.length + (p.sites.length === 1 ? " dealership" : " dealerships")}</small>
          {conflicts && name !== p.id && <small>{p.id}</small>}</span>
        <span><strong>{exact(value)}</strong><small>{cash ? "Receipt" : p.held ? "On hold" : p.risk ? "Overdue" : "View payer"}</small></span>
        <Icon name="ChevronLeft" /></button>;
    })}
    {limit < visible.length && <button className="btn accent" onClick={() => more(limit + 50)}>Show more</button>}
    {!visible.length && <p className="nothing">No matching records</p>}
  </>;
}
