import { count, dateLabel, exact, monthLabel, pendingMarks, stamp, usage, type Reading } from "./model";

export type FollowUp = { scope: string; action: string; verify: string };
export function followUp(page: string, d: Reading): FollowUp | null {
  const { jobs: j, debt, marks, checks, pdf, mail, backlog: b } = d;
  const plan = (scope: string, action: string, verify: string) => ({ scope, action, verify });
  const month = monthLabel(d.cycle);
  if (page === "conflicts" && d.anomalies) return plan(count(d.anomalies) + " payer records need review",
    "Open each payer and check the group membership against the active billing agreement before changing a fee.",
    "Confirm each dealership has one intended payer and the excluded fee is accounted for.");
  if (page === "held" && debt.held) return plan(count(debt.held) + " payers on hold · " + exact(debt.held_due) + " outstanding",
    "Open the payer, check the invoice that triggered the hold and compare other overdue balances with receipts.",
    "After the next invoice check, verify access for every linked dealership. A partial payment can leave a hold in place.");
  if (page === "risk" && debt.at_risk) return plan(exact(debt.risk_due) + " past due · earliest eligibility " + dateLabel(debt.next_check),
    "Check due dates and recent payments with each payer before the next hold check. The date is an eligibility date only.",
    "Confirm each settled invoice drops out of the overdue balance and the expected dealerships retain access.");
  if ((page === "outstanding" || page === "age/unknown") && debt.buckets.unknown.count)
    return plan(count(debt.buckets.unknown.count) + " open invoices without a usable due date",
      "Compare each original invoice with the agreed payment terms. Leave hold decisions to the billing owner.",
      "Check the corrected dates and ageing totals. The balance should remain unchanged by a date correction alone.");
  if (b.rejected && (page === "rejected" || (page === "sync" && !j.circuit_open && j.sync.health === "healthy"))) {
    const inMonth = usage(d, "rejected");
    return plan(count(b.rejected) + " refused across all months · " + count(inMonth) + " captured in " + month,
      count(b.exhausted) + " have no automatic retries left. Match the charge and payer with Lago before retrying. " +
      (b.rejected > inMonth ? "The selected month excludes some refusals. Check the oldest capture below." : "Check the affected report types below."),
      "Recheck after the next sync. Confirm the original charge appears once and the refused count falls.");
  }
  if (["sync", "pending"].includes(page) && (b.pending || j.sync.health !== "healthy" || j.circuit_open))
    return plan(count(b.pending) + " charges waiting across all months",
      j.circuit_open ? "Sending is paused after repeated failures. Check the sync worker and Lago availability. Leave queued items in place."
        : "Compare the oldest waiting charge with the last successful sync. Check the payer setup if the same charge remains.",
      "Confirm a later successful sync and check that the oldest waiting charge cleared.");
  if (page === "schedule" && (j.sync.health !== "healthy" || j.checks.health !== "healthy"))
    return plan("Current server · scheduled work",
      "Check the failed or unverified job below. Confirm it is scheduled and check whether a run is already active before intervening.",
      "Look for a later successful run and check the affected queue or invoice. A restart can reset job times.");
  if (page === "hooks" && j.webhook_ready && !d.hooks.available)
    return plan("Delivery history is unavailable",
      "Check the sender’s records and ask the billing owner to restore access to the delivery history. Leave queued updates in place.",
      "Confirm a delivery appears in the register and matches the invoice before requesting a repeat.");
  if (page === "hooks" && (!j.webhook_ready || !d.hooks.received))
    return plan(j.webhook_ready ? "No confirmed delivery in " + month : "Invoice updates need setup",
      j.webhook_ready ? "Check whether the sender actually issued an update in this month. Compare sender history before requesting another delivery."
        : "Ask the billing owner to verify the destination and signing settings. Keep signature validation on.",
      "Match the next accepted delivery to the updated invoice. A quiet month alone does not show a fault.");
  if (page === "marks" && (marks.refused || pendingMarks(d))) return plan(month + " · paid locally",
    marks.refused ? "Open Refused and match the invoice and receipt with Lago. A failed update does not create a new debt." +
      (pendingMarks(d) ? " Check Awaiting sync separately for payments still in progress." : "")
      : "Open Awaiting sync. Check the last invoice job before recording any further payment.",
    "Confirm both systems show the same payment once and the invoice leaves the exception list.");
  if (page === "pdf" && (pdf.blocked || pdf.waiting || !j.seller_ready)) return plan(month + " · invoice files",
    !j.seller_ready ? "Ask the billing owner to complete the seller details first."
      : "Check the affected invoices for a missing period or item details. Confirm no job is still generating the file.",
    "Confirm a new seal and open the issued PDF in Billing to check the contents.");
  if (page === "recon" && (b.late || b.late_failed || checks.pending || checks.incomplete))
    return plan("Invoice checks for " + month + " · carry-overs across all months",
      "Check the invoice period and the last job. Compare any refused late charges with the next invoice before correcting them.",
      "Confirm each charge appears once on the intended invoice and the outstanding checks clear.");
  if (page === "mix" && (checks.incomplete || d.unallocated))
    return plan(month + " · " + exact(d.unallocated) + " subtotal difference",
      "Open incomplete checks or the line difference. Compare the invoice period, item amounts and any adjustments.",
      "Verify each difference explains a documented adjustment or has cleared. Offsetting differences can cancel in the total.");
  if (page === "mail" && (mail.failed || mail.pending)) return plan("Billing messages across all months",
    "Compare the billing outbox with the sender’s record. Check for existing retries before resending.",
    "Confirm the intended message reached the recipient. Sender acceptance alone cannot confirm receipt.");
  return null;
}

export const oldestRefusal = (d: Reading) => d.backlog.oldest_rejected
  ? stamp(d.backlog.oldest_rejected) : d.backlog.rejected ? "Unavailable" : "None";
