# Billing on Lago

Issue #862. Built in seven PRs, all merged to `main` on 12 December 2026:

| PR | What it adds | Status |
|---|---|---|
| #865 | The tax invoice PDF layout | Merged (`bf60fe94`) |
| #870 | Prices, clients and payers, charge capture, the sync to Lago | Merged (`c318e94e`) |
| #878 | Invoices from Lago, manual payments, reminders, holds, billing emails | Merged (`e43f32c5`) |
| #893 | The sealed tax invoice PDF, stored and sent | Merged (`5ead45f1`) |
| #888 | Dealer screens: Billing in Profile, the on-hold state | Merged (`445f40b8`) |
| #890 | Admin screens: Billing in the cockpit | Merged (`0aade102`) |
| #908 | This document and the rule change in `CLAUDE.md` | Merged (`55946026`) |

**Off in development since 26 December 2026, on the owner's decision (#927).** Billing is **off** unless `BILLING_ENABLED=true` and both Lago settings are valid; while it is off, the app behaves exactly as before. It was first switched on for the hosted development server on 12 December 2026 and is switched on there only for tests, most recently from 23 to 26 December. While it is off, the Lago services and their backup job are stopped and their volumes keep the data. There is no production environment yet.

- **Checked that day against the live Lago (v1.57.0), with a throwaway client that was removed afterwards:** prices, starting a client, one charged report, a price change, stopping the client, the final invoice (pro-rata subscription and 15% VAT), its sealed PDF, and a payment marked in Lago. The same run was made from a developer's machine with a test database, not through the hosted screens.
- **Checked on the hosted server:** the billing routes answer, an unsigned delivery is refused (401), TradeAPP's webhook is registered in Lago, and a real signed delivery from Lago through Cloudflare was accepted (200).
- **Test details on invoices:** the seller is "TradeAPP TEST, not a real invoice", with made-up VAT, registration and bank numbers. The real details are needed before production.
- **Emails:** billing emails go through the notification layer's email provider, Postmark on development (live from 17 December 2026). A queued billing email is tried 10 times, then given up on.
- **What starts a charge:** nothing is charged before an admin starts a client. Starting a client activates its subscription at the configured monthly price, even if all report items are off. Usage charges apply only to enabled billable items. For a zero-cost test, check the effective subscription price, including client overrides, before starting. To get an invoice without waiting for the 1st, stop the client: Lago invoices the days used at once.

## 1. What the owner decided (11 December 2026)

| Topic | Decision |
|---|---|
| Subscription | One monthly subscription per payer, amount set by an admin. Pro-rata by day when a client starts or stops mid-month. |
| Billable items | One item per report (owner, 23 December 2026, #1479): ownership history, accident and claims history, service history, spec data (factory options and VIN decodes, code `vin_report`), finance history, tyres and recall analysis, and the Trust Report fee (code `trust_report`). Flexible: each item can be switched on or off and has an admin's rand price and credit price. |
| Credits | Prepaid credits per payer (owner, 23 December 2026, #1479). Bought as an admin's bundles on a tax invoice, and added only when the invoice is paid. Used first, automatically, when an item's credit price is above 0 and the balance covers all of it; never part-paid, never for the subscription, never expiring. Section 12. |
| Trust Report | Charged once per car: the first full Trust Report built for the car's own dealership. Later downloads, the other versions, and the covering dealers' copy are free. |
| Who pays | Set per client: a dealer group pays for all its dealerships, or each dealership pays for itself. A dealership in no group pays for itself. |
| Prices | Set in the admin cockpit, per item and for the subscription, with per-client prices if needed. No price is fixed in code. |
| VAT | 15%, tax invoices with TradeAPP's and the client's VAT numbers. |
| Terms | Issued on the 1st, due on the 7th. Reminders on the 7th and the 14th. On hold 14 days after the due date (the 21st). |
| On hold | Users can sign in and view everything, their invoices included, and still record an outcome or My Offer and decline a cover. They can't submit or change cars, order reports, give cover, or download reports and PDFs. |
| Invoices in the app | Dealership and group managers only. |
| Invoice PDF | Built by TradeAPP from Lago's figures, in TradeAPP's design, digitally sealed. |
| Emails | The client's billing email and the dealership's managers; the owner gets payments, overdue accounts and a daily summary. Sent now through the current email sender, and moved onto the communication layer (#866) when it is built. |
| Late charges | A charge Lago could not put on its month's invoice, also one it refused, goes on the next invoice. |
| Part payments | Tracked in TradeAPP; Lago is marked paid once the invoice is settled. |
| Lago hosting | Railway, development and testing only for now. Backups and failover come with production. |
| Later | Xero bank-feed matching, payment gateways. |

## 2. How it fits together

```mermaid
flowchart LR
    app["TradeAPP app · web and phone"] --> api["TradeAPP API (Railway)"]
    api -- "charge row, same write as the delivery" --> db[("Postgres · billing_* tables")]
    db --> sync["Sync loop (one server, lease)"]
    sync -- "customers, plans, usage events" --> lago["Lago (own Railway project)"]
    lago -- "signed invoice webhooks via Cloudflare" --> api
    api --> jobs["Billing jobs loop (one server, lease)"]
    jobs -- "mark paid" --> lago
    jobs --> pdf["Tax invoice PDF · sealed, stored in R2"]
    jobs --> mail["Email outbox"]
```

**Lago** holds each payer's plan, subscription and prices, adds up the month's usage, works out pro-rata and VAT, numbers the invoice, and issues it. **TradeAPP** records what is billable, sends it to Lago, keeps a small copy of each invoice, draws the PDF, takes payments, sends the emails, and decides who is on hold. The app never talks to Lago.

## 3. Charges

The billing wall labels the vin_report fee category VIN reports to distinguish it from the separate Trust Report charge. Reconcile against the original item code, since accident_report and service_report still have separate lines. The navigation change creates no new item or price.

`billing/capture.py`. When a billable action succeeds, the route writes one `billing_charges` row, keyed so the same action is one charge however often it is recorded:

| Action | Key | Where it is recorded |
|---|---|---|
| A history report, factory-options report or VIN decode delivered to a dealer | `report:<order id>` | The write that marks the order delivered, in the same transaction (`routes/vehicle_reports.py`, `routes/vin_reports.py`, `routes/kredo_vin_history.py`). An accident history asked for again within a day is the stored one, with no charge (#1509) |
| The ownership report | `report:<order id>` | The supplier's callback, when it holds a report that is not an authoritative "no record found" (`routes/cartrust.py`) |
| The first Trust Report for a car's own dealership | `trust:<car id>`, the same for every version of an edited car (see below) | `routes/submission_pdfs.py` |
| The finance history section, item `finance_history` | `finance:<car id>` | Target: the Trust Report pick list of #1479 (in progress) calls `capture.record`. Today nothing records it. |
| The tyres and recall analysis section, item `tyres_recall` | `tyres:<car id>` | Target: the Trust Report pick list of #1479 (in progress). Today nothing records it. |

The profit analysis PDF, removed in #833, was never a charge. `routes/submission_pdfs.py` captures a charge only from the Trust Report editions.

No row is written for an admin's order, a failed order, an item that is switched off, or a dealership whose client has not been started. Which item a report is comes from its order type (`items.REPORT_ITEM`); anything not listed is a spec data report (`vin_report`).

**Credits first (#1479).** When the item's credit price is above 0 and the payer's balance covers all of it, the charge row is written with status `credits`, `paid_with: "credits"` and the number of credits, and the balance is reduced in the same transaction (section 12). Such a row never goes to Lago and never appears on a rand invoice. Otherwise the row is written as before, `pending`, and billed in rands. The signatures of `capture.record`, `capture.report` and `capture.trust_report`, and their answer (true when a new charge was written), are unchanged.

## 4. Sending to Lago

`billing/sync.py`, `billing/provision.py`, `billing/client.py`. A background loop, under a lease so only one server runs each pass:

1. The catalogue: VAT and one billable metric per item, when a rand price changed or was never sent, or an item has no metric yet (the two items added by #1479). A credit price change alone sends nothing: credits never reach Lago.
2. Each started client's payers: a Lago customer, its own plan (`tradeapp_monthly__<payer id>`, holding that payer's prices) and a subscription (`sub-<payer id>`, calendar months, in arrears). Payers have their own plans because Lago's plan overrides need a paid Lago licence. Each customer is set to SAST, but Lago honours a customer's time zone only with a licence: without one, as on development (checked 16 December 2026, #1206), Lago bills UTC calendar months, so a month ends at 02:00 SAST on the 1st and the pro-rata days are UTC days. Usage between 00:00 and 02:00 SAST on the 1st therefore lands on the previous month's invoice; the owner accepted this on 16 December 2026 (no licence, no shifting of dates). TradeAPP reads the zone off each period Lago sends (a calendar period ends on the last second of a day in Lago's zone), so it follows Lago either way.
3. Once a day, reconciliation: refused charges are tried again (up to 5 times), and the last 2 days' sent charges are sent again; Lago ignores repeats.
4. Pending charges, in batches of 100, as usage events whose transaction id is the charge key. Charges paid with credits are never pending, so they are never sent, reconciled or counted by the month-end check.
5. Subscriptions of stopped clients, and of payers a client no longer bills through (who pays changed), are ended only once none of their charges is pending, refused with retries left or on its way to the next invoice (section 5); until then their charges keep being sent. Lago invoices the days used. Before asking Lago to end one, the client adds an ending to `ended.<payer id>`, a list kept for good, so the Balances tab (section 11) can wait for that subscription's final invoice. Each ending is `{asked, at}`: `asked` is written before Lago is asked, so a failed request never loses it, and `at` is Lago's own termination time from its answer once the request works. It adds one ending per lifecycle: a lifecycle starts when the payer is set up in Lago again (`started.<payer id>`), so a retried ending adds nothing and a stop after a restart adds a second one.

A payer that another started client bills through now (a dealership joined or left a group whose dealerships each pay) is never ended: its one subscription is left to that client. A client that an admin stops, starts or edits while a pass is running stays marked for the next pass, so the change is not lost (#1499).

**The customer's details (#1499).** The address, VAT number and email are always sent, as null when empty. Lago keeps the value of a field that is left out and empties one sent as null (read in the v1.57.0 source, `Customers::UpsertFromApiService`), so a detail an admin cleared is cleared there too. Changing them under Billing, or a dealership's own name, address, VAT number or accounts contact under Accounts, marks the client for the next pass. A group's new name and an address a dealer changes in their profile don't: Lago gets those with the client's next change. The tax invoice is drawn from TradeAPP's own records either way.

**A client stopped before its first pass (#1499).** Lago never knew its payer, so its charges have nowhere to go. The next pass takes them out of the queue and they go the way of a charge whose subscription has ended (section 5): the owner is told to invoice them by hand. If the client was started again first, they go on its next invoice, once. Setting the client up only to bill them would also charge a subscription, for a client that may have been started by mistake.

**When it runs (#1253, owner, 16 Dec 2026):**
- **Once a day at 15:00 SAST** (`SYNC_HOUR_UTC`). The day's charges and admin changes (prices, clients started or stopped) stay pending until then.
- **Sync now** on the admin Billing page runs a pass at once, on any day, even while Lago is failing.
- **On the last day of a UTC month,** the day Lago closes and bills the month (section 4, point 2), each charge or change wakes the loop as it happens, so it reaches that month's invoice. A charge that still misses its invoice is caught by the month-end check (section 5) and billed on the next one. The check carries every missing charge, however many, 500 at a time: first those Lago refused or never got, over the whole month, then the newest of the others. The invoice stays to be checked until all of them are marked. Each page is one transaction under the invoice's lock: it first makes sure the check is still open and counts the charges again. Two servers checking the same invoice at once therefore never carry a charge that the invoice already bills. A charge already carried from an earlier month and missing again is not sent a third time: the owner is told to invoice it by hand.
- **A pass that stops at its limit** (`MAX_PAGES` batches of 100) is followed at once by another, so the rest are not left until tomorrow.
- **A restart or deploy** runs a pass at once only in three cases:
  - the latest 15:00 slot has no finished pass since it, for example because the server was down then or Lago was failing;
  - the last pass stopped at its limit with charges left;
  - it is a month's last day.

  Each finished pass records its start time, and whether it stopped at its limit, in one write to `billing_state` ("schedule"). A pass that drains the backlog clears that flag. Otherwise the loop waits for the next 15:00, so a deploy never sends the day's charges early.
- **After a failed pass,** it tries again after 1 hour, doubling to at most 4 hours (`retry_wait`). Economy mode doesn't stretch this, because its six-hour wake-ups could push a retry past the day. Charges don't wake a failing loop, not even one that arrived during the failed pass. Sync now still runs a pass at once.
- **Reconciliation** (point 3) is due after 20 hours, so passes a day apart never skip a day.

After a restart that doesn't start a pass, the consoles show the last finished pass from that record, and the next 15:00 as the next run (#1465). They used to show an unknown worker until then. The Billing page's sync card and Balances' "Last sync to Lago" start from the same record (#1499); they said "Not run yet" until the next run.

If Lago can't be reached, the pass stops, nothing is raised into the app, and every charge stays pending. The admin cockpit shows the connection as "Normal" or "Paused: Lago not answering".

### When a dealer group changes (#1499)

`billing/groups.py`. A dealership is billed by its group's client, or by its own when it is in no group. So creating, changing, deleting or restoring a group can change who bills it. Billing now changes in the same transaction as the group, and the answer names each effect for the admin (`billing`, a list of plain sentences):

| What happens | Billing |
|---|---|
| A dealership billed on its own joins a group that pays as one, or a group that isn't billed | Its own billing stops, with a final invoice |
| It joins a started group whose dealerships each pay | It stays the payer. Its subscription goes on under the group's client, never ended or started again. Refused (409) when the group's prices are higher, until the admin evens them out or stops its billing |
| A dealership that isn't billed joins a started group | It is billed with the group from then on, by the group or for itself, as the group is set |
| It leaves a started group whose dealerships each pay | It stays the payer, billed directly at the group's prices |
| It leaves a group that pays as one | The group goes on. Nothing is started for the dealership: only an admin starts billing |
| A group that pays as one is deleted | Its billing stops, with a final invoice. Its client keeps the group's name, address and dealerships for that invoice; the owner is told to send it, as nobody can open it in the app |
| A group whose dealerships each pay is deleted | As for each dealership leaving it: those already billed go on, billed directly |
| A group is restored from the trash | As for a dealership joining it. A group that was billed stays stopped until an admin starts it |

A started client can always be stopped. One that no longer applies (its dealership is in a group now, or its group is gone, from before this rule or while billing was off) is listed first under Clients and payers and can only be stopped. A group can't be started while one of its dealerships is still billed on its own. Tax invoices, notices and the Lago customer use the payer's own name, address, VAT number and billing email, whoever it is billed through now. A group's billing address is typed under Clients and payers, with its billing email and VAT number, and kept on the group (`address_lines`, and `address` as one line, as a dealership has them). An issued invoice's PDF never changes. A group that pays as one and has no address says so there, and again before billing starts; it isn't refused, as a dealership without one isn't either. Changing a group checks that a dealership is active only when it is added, so a group with a switched-off dealership can still be renamed or changed.

## 5. Invoices, payments and holds

`billing/webhooks.py`, `billing/invoices.py`, `billing/dunning.py`, `billing/suspension.py`, `billing/api.py`.

- **Invoices arrive** by Lago's webhook at `/api/billing/lago/webhook`, through Cloudflare. Each delivery is checked against its HMAC signature (`LAGO_WEBHOOK_HMAC_KEY`) and processed once. TradeAPP keeps one small `billing_invoices` row per invoice: number, payer, period, lines, subtotal, VAT, total, due date, state and paid amount. A webhook that leaves a field out (the payment-status one has no billing period) leaves the stored value as it was. Lago retries each delivery on its own, so a payment update can arrive before `invoice.created`: that invoice waits as "incomplete" (no month-end check, no PDF) until `invoice.created` fills in what it lacks, keeping the newer state, or the jobs loop reads the invoice from Lago once (`GET /invoices/:id`). Only Lago answering that it has no such invoice (404) lets it be checked without a period; a key or permission refusal keeps it incomplete, shows on the admin Billing page and is tried again next pass. Periods are stored as Lago's times. The tax invoice and the screens show them as the dates Lago billed, in Lago's own zone (`invoices.dated`), so a UTC December period ends on 31 December, not on 1 January (#1207). The screens read only these rows, never Lago.
- **Month-end check.** Free Lago bills an event only into a period that is still open. After each invoice, TradeAPP counts its own charges for that payer and period against the invoice, also the ones Lago refused (#1499; they used to be left out, and were lost once their month was invoiced). Any missing are sent again as new events dated now, so the next invoice carries them, and the owner is told. Each goes once: a charge marked as late is no longer retried under its own date. Lago takes an event for an ended subscription without billing it, so nothing is sent for a payer whose subscription has ended: the owner is told to invoice it by hand. Once that is done, an admin marks it on the client's row in Balances (section 11). A stopped client's subscription is ended only after its late charges have gone.
- **Payments.** An admin records amount, date and reference. Paid in full, the invoice is marked paid and any hold for it is lifted at once; the jobs loop then marks it paid in Lago. An overdue invoice voided in Lago lifts the hold in the same way (#1499). A payer's invoices are looked at one settlement at a time, so when its last two are settled at the same moment the second one lifts the hold. Either way the hold stays while another invoice of the payer is past its hold date, unless an admin has waived that one or it was reopened since the last daily run. A hold an admin set is never lifted by a payment or a void. An invoice for nothing, which Lago issues already paid, sends no payment email. Part payments are kept in TradeAPP only, because Lago's payments API needs a licence. Xero matching will record payments the same way later.
- **A payment recorded by mistake is reversed** by an admin, with a reason (#1615, `invoices.reverse_payment`). In one transaction, under the invoice's lock:
  - The payment leaves `billing_payments` and is kept on its invoice (`reversed_payments`: the payment, when, by whom and why), so everything that adds payments up is right without knowing about reversals. The same payment can be recorded again. Each recording has its own id, so a reversal asked for on a screen from before then finds nothing and leaves the new one alone.
  - When it is what paid the invoice in full, the invoice is open again and the jobs loop tells Lago (`payment_status: "pending"`, read in Lago v1.57.0's source, not yet run against the deployed one). An invoice Lago itself reported paid stays paid. If Lago refuses, the owner is told to correct it there by hand, unless a new payment has overtaken it.
  - **When "paid" from Lago counts again** (`invoices._settle`). Lago's messages come late, out of order, and while it is being asked, and its times are whole seconds. So a "paid" message on a reopened invoice counts only when Lago is known to have shown the invoice unpaid after the reversed payment, and earlier than that message:
    - The jobs loop reads Lago's copy before it changes it, and keeps that copy's time (`lago_from`). Any later "unpaid", from its answer or from a message in any order, is kept as `lago_unpaid_at`. That covers the reversal and the owner's correction by hand.
    - Every message on a reopened invoice moves a counter (`lago_rev`). An answer from Lago is used only if the counter hasn't moved since it was asked. Otherwise, and when equal or missing times settle nothing, the invoice is marked `verify` and Lago is asked again (`dunning.verify`).
    - The reversal is sent to Lago once, with no retry by the client either (`attempts=1`). `lago_from` is written just before it, also when Lago's copy had no time, so a lost answer or a stopped worker still counts as sent. From then on Lago is only read, because "paid" there may be a new payment that a second "unpaid" would undo. If the copy can't be read, it is read again on the next pass, and the admin sees the error. If it shows paid, the payment counts when Lago's own "unpaid" message has proved it is new; otherwise the owner is asked to look.
  - The credits a credit invoice added are taken back, as many as the balance still has. Those already used stay used; paying the invoice again adds only what was taken back, and reversing that payment takes back no more than it added, whatever other credits the client has by then.
  - No hold and no reminder comes at once, only from the next scheduled 08:00 run (`chase_from`), if the invoice is still unpaid: the admin is usually about to record the right payment. That holds for a client with several overdue invoices too, whichever payment lifted the hold. When an admin lifts a hold, every invoice already past its hold date is marked as waived, and those never cause a hold again.
  - Before the admin confirms, the screen says what this reversal will do (`invoices.if_reversed`, the same rule the reversal follows): whether the invoice is owed again, whether credits go back, and whether a hold can follow.
  - The client is told that the payment was recorded by mistake and what is due now, without the reason. The owner is told with it.
  - It changes nothing a client was charged for: reports and fees stay as they were billed.
- **Daily jobs, from 08:00 SAST:** the reminder on the due date and 7 days later, the hold 14 days after the due date, and the owner's summary. Each step happens once per invoice, so a lifted hold is not put back the next day. Each invoice is read again just before its step, under the locks a payment or a void takes (the invoice, then the payer), so one settled while the job runs gets no reminder and no hold, and one settled during its hold lifts it (#1499). After a part payment these emails, and the owner's copies, add what has been received and what is still due (#1499). Credit invoices (section 12) get no reminder, never cause a hold, and are left out of the admin's overdue list and the summary's overdue lines.
- **Holds** are one `billing_holds` row per payer. An admin puts any payer on hold, or takes it off, from its client under Clients and payers (`on_hold` on each client: its payers that are held) or from Overdue and holds. The hold of a deleted group or dealership can be lifted too (#1615). A group payer's hold covers all its dealerships. The check runs where every signed-in request already passes (`core/auth.py`), only for the blocked kinds of request, and reads at most once per dealership a minute.

## 6. Tax invoice PDF

`billing/invoice_docs.py`, `pdf_documents/tax_invoice.py`. The jobs loop builds each new invoice's PDF once, 20 per pass, off the request path, seals it like the Trust Report (`core/pdf_seal.py`), and stores it through `core/storage.py` (private R2, or the database without R2) in its own `billing_invoice_pdfs` table. The invoice row only gets `pdf_at`. Then the client's "invoice issued" email goes out. An invoice whose numbers don't add up is never drawn: it is marked with the reason, and the owner is told. Without `BILLING_SELLER` no tax invoice is built; the owner is told once and the invoices wait.

## 7. Screens

- **Dealer** (`mobile/src/redesign/billing/`): Billing in Profile for managers, with each invoice, its lines and payments, what is still due, how to pay, and "Download invoice". A held account sees a hold notice on Home and in Profile saying why and how to pay. A Credits panel (#1479) shows the balance, the bundles on offer with "Request invoice" (confirmed first), requests still being prepared, the credit invoices (each opens like any invoice, with Download), and the last 8 movements. It is hidden when the payer isn't billed or nothing is on offer.
- **Admin** (`mobile/src/features/admin-billing/`): Billing in the cockpit, with Prices (now with a credit price per item), Clients and payers, Balances (what each client owes now, section 11), Invoices (filters, one invoice with its PDF, recording and reversing payments), Overdue and holds (suspend and reinstate), and Credits (#1479: the bundle editor, each payer's balance with an adjustment and its reason, and credit invoices not yet issued or refused by Lago), plus the Lago sync status and "Sync now".
  - Start billing waits until the client's changes are saved, so it never starts with the old payer or prices. Stopping keeps what is typed.
  - Saved prices and bundles are shown from the save's own answer, without a second read.
  - A read that fails says so and offers Try again. Figures kept from the last good read are marked as possibly out of date. One filter's invoices are never listed under another, and a client list that failed is never shown as "No payers yet" (#1499).
  - Invoices, holds and waiting credit requests carry a group payer's name, so a deleted group's show its name, not its id (#1499).

## 8. Settings

All in the host's variables (`backend/.env.example` lists them):

| Setting | What it is |
|---|---|
| `BILLING_ENABLED` | `true` to switch billing on |
| `LAGO_API_URL`, `LAGO_API_KEY` | Lago's https address and API key (secret) |
| `LAGO_WEBHOOK_HMAC_KEY` | Lago's webhook signing key (secret); without it every delivery is refused |
| `BILLING_WEBHOOK_URL` | The public address Lago sends invoices to |
| `BILLING_ADMIN_EMAIL` | Where the owner's billing emails go |
| `BILLING_PAYMENT_DETAILS` | How to pay, shown on screens and emails |
| `BILLING_SELLER` | TradeAPP's legal name, VAT number, registration number and address, for the tax invoice |

## 9. Speed, cost and reliability

- **No Lago call on a dealer's request.** Capture is one indexed lookup and one insert inside the request's own transaction; everything else runs in the background.
- **Idle costs nothing extra.**
  - The sync runs once a day at 15:00 SAST, or when an admin presses Sync now. On a month's last day it also runs on each charge (#1253).
  - The jobs loop runs once a day, sooner only while Lago still has to be told something. A webhook or an admin's payment wakes it. A credit request whose payer Lago doesn't know yet doesn't count: the sync wakes the loop when it has set that payer up (#1499). It used to run every 15 minutes until then.
  - In between, the database can sleep.
- **Small reads.** Invoice lists leave out lines; PDFs live in their own table and in R2; prices, payers and holds are cached per server for 60 seconds and cleared at once when an admin changes them.
- **Nothing lost, nothing doubled.** Charges, webhook deliveries, emails and daily steps are each keyed; Lago outages only delay sending.
- **Lago itself** runs in its own Railway project (API, worker, clock, web screen, Postgres, Redis), about USD 14 a month idle. Development only: production needs Lago's database backups to R2, a restore drill and health alerts before real billing starts.

## 10. Lago webhook monitoring (#1050)

While billing is enabled, the [receiver](../../backend/billing/webhooks.py) marks acknowledged repeats on request state after the transaction finishes. The [NOC meter](../../backend/core/ops_inbound.py) counts each registered POST attempt once, including HTTP refusals and server errors. An acknowledged duplicate contributes one request and one repeat. The existing signature check, unique delivery record and invoice transaction determine whether an event applies. The NOC cannot enable the route, replay an event or change an invoice. Lago marks a verified signature before parsing JSON. Malformed signed content affects delivery health. Requests rejected before signature verification stay visible in the 4xx total only for diagnostics.

## Operations view of billing (#1066)

The wall uses issue month for invoice totals and settlement, receipt date for manual payments and all open cycles for ageing and exposure. An externally paid invoice contributes its full amount once. Active group and branch payers use current fees, including zero overrides. No price, payment, worker, hold or activation setting changes. The display has an independent, read-only Operations status route while billing is off. When an active group and an older standalone record overlap, the group takes precedence for the recurring fee. Missing groups and overlapping payers are flagged for inspection. See the [Billing NOC reference](../modules/billing-noc.md) for the detailed contract.

## 11. Balances (#1188)

`billing/balances.py`, `GET /api/admin/billing/balances` (admins only, `no-store`), shown as the Balances tab in the cockpit's Billing. One row per payer:
- every payer Lago knows (a started client's payers, and a stopped client's payers whose last charges are still being sent);
- a started client's payers the sync hasn't set up in Lago yet;
- payers whose subscription has ended (the client stopped, or who pays changed), until the final invoice that covers the ending arrives, however long that takes;
- every payer with a charge not yet in Lago, or one to invoice by hand;
- every payer with an open invoice.

No list is capped, so no payer is dropped.

- **Unpaid** is the still-due amount on that payer's open invoices, from `billing_invoices`. **Overdue** is the part whose due date has passed (SAST).
- **This month so far** is an *estimate* of the next invoice, from what Lago has received:
  - Lago v1.57.0's current usage (`GET /customers/:id/current_usage`) gives the period and the usage charges with VAT, but not the plan's own monthly fee.
  - So TradeAPP adds the subscription to date the way Lago bills a calendar month. It takes the monthly price of the plan Lago holds for the payer (`GET /plans/:code`), so a price change that hasn't reached Lago yet is not counted early. It multiplies that by the period's days so far, divides by the days in that month, and adds 15% VAT.
  - Days and months are Lago's own, in the zone Lago bills in (UTC on development; see section 4).
  - Only a reply for the period that contains now, within one calendar month, counts. An earlier, later or longer period is never called this month, so last month's figure can't be added on top of last month's invoice.
  - Every field is checked before a reply is used or kept: the currency is rands; the amounts are present whole cents in range; the units are finite numbers; the charges are a list of objects.
  - Opening a row shows these lines.
- **Never a silent zero.** Some months can't be known:
  - Lago failed for that payer, refused it, or sent something unreadable or for another period;
  - TradeAPP bills the payer but Lago isn't running its subscription;
  - its subscription ended and the final invoice is still on the way.

  Each case is shown by name. That row's total is unknown (null, shown as "R x + unknown"), and the totals at the top say how many clients they leave out. One payer's bad answer never stops the others.
- **Final invoice.** The sync records one ending per subscription lifecycle on the client before it asks Lago for it, then Lago's own termination time once Lago confirms it (section 4), with or without usage. Each ending waits for its own non-void *subscription* invoice whose period runs over that confirmed time; one invoice answers one ending.
  - Only the confirmed time is matched, to the second. A request that fails on the 31st and works on the 2nd is confirmed at the 2nd: the ordinary month's invoice runs over the first attempt but isn't the final one.
  - An ending Lago never confirmed (by the retry it answered that it had no such subscription, for example after an answer lost on the way) is never answered by an invoice, so that payer stays "Final invoice on its way" and incomplete until someone checks it by hand. This is rare and errs on the side of showing an unknown. An issue date, a void invoice, another kind of invoice or a later period is no evidence, and there is no time limit.
  - A payer Lago no longer runs shows "Final invoice on its way" while any of its endings is unanswered.
  - A payer billed again (stopped and restarted, or who pays switched back) keeps its earlier missing final invoices: the row says how many, its total is unknown and the totals at the top count them.
  - Coverage starts with the recorded endings. A stopped client's payer that Lago no longer runs but has no recorded ending uses the stop time, or stays unknown. Endings from before this record existed, of payers that have left the client's set-up, can't be rebuilt from the data and are not shown.
- **No subscription.** "No running subscription" is used only when Lago's error code for current usage says so (`customer_not_found`, `no_active_subscription`), and only when nothing says an invoice is still to come.
- **Charges not yet in Lago** (pending or refused) are counted per payer and listed. The estimate leaves them out, so such a row is marked incomplete and its total shows "+ unsent charges".
- **To invoice by hand (#1499).** The charges Lago can't bill any more (section 5) are listed on the row (`by_hand`: id, item name, date; at most 500). **Invoiced by hand** asks for the invoice number or a note and sends `POST /api/admin/billing/payers/{payer}/charges/by-hand` with `{ids, reference}`.
  - The charges get `late.state: "by_hand"`, with who, when and the reference in `by_hand`. A refused one also gets the status `by_hand`; one that had reached Lago too late stays `sent`. They leave the refused, waiting and late counts here, on the sync card and on the Billing NOC. An audit event (`billing.charges_by_hand`) commits with the change.
  - All of the list or none: 409 when any charge is another payer's, already marked, or still going to be sent. So one that is pending, refused with its month still open, or on its way to the next invoice can't be marked.
  - No invoice, payment or Lago record changes.
- **Also shown:** a price change still waiting to reach Lago, and the last sync time.
- **Total** is unpaid plus this month so far, when the month is known and no final invoice is missing.
- **Speed and cost.** Lago is TradeAPP's own server, so a read has no supplier cost.
  - Each checked estimate can be reused for up to five minutes, including after a restart. A new UTC or SAST day or a re-provisioned subscription requires another read.
  - "Read Lago again" reads fresh figures, at most once every 10 seconds.
  - One read of Lago runs at a time on the server, for at most 5 payers at once. A failed answer is never kept as a balance: that payer is asked again only after 30 seconds, so an outage isn't read over and over. Expired answers are cleared.
  - The database reads are small projected ones: clients (with their recorded endings), prices, open invoices, unsent charges, the subscription invoices of ended payers, and payer names.

## 12. Credits (#1479)

`billing/credits.py`, with its use in `billing/capture.py`, its invoices in `billing/dunning.py` and `billing/invoices.py`, and its routes in `billing/api.py` and `billing/routes.py`. Decided by the owner on 23 December 2026.

**Who holds them.** Credits belong to the payer (`clients.payer_for`): the dealer group or the dealership, as set per client. They pay reports and the Trust Report fee, never the subscription, and never expire.

**When who pays changes (#1499).** Credits stay with their payer and never move by themselves. When that payer no longer pays for any of its dealerships (who pays was switched, the dealership joined a group that pays as one, or the group was deleted), nothing can use them. `clients.replaced` works that out from the groups and who pays, on each read, so nothing extra is stored:
- the answer to the change names the credits and who pays now;
- the Credits tab marks the balance and offers **Move**, to who pays now for the same dealerships and nowhere else. The admin chooses the number, and the payer when there are several.

A move takes the credits from one payer and adds them to the other in one transaction, never below zero. Sent again with the same key, it moves nothing and returns the first answer. A client that is only stopped keeps its credits for when it starts again, and a dealership that leaves a group that goes on paying leaves the group's credits there.

**Records.**

| Table | One row per | Holds |
|---|---|---|
| `billing_credits` | payer | `id` (the payer), `balance`, `updated_at` |
| `billing_credit_ledger` | movement | `_id` is the movement's idempotency key: `use:<charge key>`, `purchase:<invoice id>`, `adjust:<key made by the admin's form>`, or `move:<key>:out` and `move:<key>:in` for the two sides of a move. Also `kind` (use, purchase, adjust; a move is an adjust, with `moved_to` or `moved_from`), `delta`, the `balance` after it, `item`, `ref`, `by`, `at`, and an adjustment's `reason` |
| `billing_credit_requests` | manager's request | A copy of the bundle asked for (name, credits, rand price), who asked and when, and its state: requested, issuing, invoiced, paid, refused with Lago's error, or cancelled (who and when) |

The admin's bundles (name, credits, rand price excluding VAT, on or off; at most 20) are one `billing_settings` row, `credit_bundles`. No new index: the balance and the ledger rows are read by their keys, and a payer's history by `payer` through the table's standard document index, newest 20.

**Paying with credits.** In `capture.record`, when the item's credit price (cached with the item prices) is above 0 and the payer's balance covers all of it, the charge row (`status: "credits"`, `paid_with: "credits"`, `credits: <n>`) and the decrement are written in one transaction. The decrement is one conditional update (`balance >= n`). Docstore locks the row and checks the condition again under the lock, so two charges at once can never take a balance below zero; the one that loses is charged in rands instead. A delivery that fails after its charge rolls the credits back with it. The ledger row `use:<charge key>` is written in the same transaction.

**Buying credits.**
1. A manager picks a bundle in Profile, Billing. The server records a request: at most 3 waiting or unpaid credit invoices per payer. The app sends an `Idempotency-Key` and repeats it until it gets an answer. The request's id is made from the payer, the bundle, the user and that key, so asking again after a lost answer returns the first request, never a second invoice (#1499). An app that sends no key works as before.
2. The billing jobs loop (under its lease, off the request path, 20 requests a pass) turns each request into a Lago one-off invoice. It uses one fee on the add-on `tradeapp_credits` with VAT (`vat_za`) and the request id as the purchase order number. So the invoice is numbered in the same series as every other invoice, and kept, drawn, sealed and emailed by the existing invoice code. A payer the sync hasn't set up in Lago yet waits. Each pass takes the requests that have waited longest since their last try, so ones that can't go ahead never hold up the rest.
3. Lago's one-off invoice call has no idempotency key, so it is made once (no automatic retry). If the answer is lost, the next pass finds the invoice by its purchase order number among the payer's 50 newest invoices. Before a request is tied to an invoice, created or found, the invoice is checked against it: a one-off invoice for the same payer with the request's order number, in rands, with one fee on `tradeapp_credits`, one unit, at the bundle's price before VAT. The check uses the invoice already in hand, so it costs no extra call.
4. An invoice Lago refuses is marked refused with its error, and the owner is told. So is a request whose invoice fails that check: it is never tied to the request and adds no credits, even when it is paid, and the owner's email names what differs.
5. The Credits tab offers **Cancel** on a request that has not been sent to Lago yet, or that Lago refused (#1499, #1615). It is refused (409) once the request was sent to Lago without a refusal, as an invoice may exist there. A cancel and the jobs loop change the same row under its lock, so only one of them wins. No invoice is made, no credits are added and the manager isn't told.
6. Credits are added only when the invoice is paid in full, by an admin's recorded payment or by Lago reporting it paid, and once (`purchase:<invoice id>`). If the payment arrives before the request is tied to its invoice (step 3's lost answer), the credits are added as they are tied. Webhooks, recorded payments and that step take the same lock on the invoice, so either order gives the same balance. The invoice keeps who settled it (`paid_by`: the admin, or `lago`), so the ledger names the same person in either order; no invoice list returns it.

**Never a hold.** Nothing is granted before payment, so an unpaid credit invoice has no reminders, never causes a hold, and is left out of the admin's overdue list and the owner's summary of overdue invoices. It still appears in the manager's invoice list (with Download) and in Balances' unpaid total.

**Adjustments.** An admin adds or takes away credits with a reason (at least 3 characters). The form makes a key when it opens, so a double press is one adjustment. A balance never goes below zero. Each adjustment is on the ledger and on the audit trail.

**Run against the deployed Lago v1.57.0** on 23 December 2026, with a throwaway payer and stand-in suppliers: a bundle request, its tax invoice and PDF, the payment, reports paid with credits and then in rands, and the closing invoice.
- Lago refuses an add-on priced at 0 (422, `value_is_out_of_range`), so no credit invoice could be issued. `tradeapp_credits` is created at 1 cent, which is never charged: every credit invoice gives its bundle's price as `unit_amount_cents`.
- `POST /api/v1/add_ons` and the one-off `POST /api/v1/invoices` work without a licence, and the invoice carries the 15% VAT.

**Read in Lago v1.57.0's source only:**
- `POST /api/v1/invoices` (one-off invoices) and `POST /api/v1/add_ons` need no licence.
- The one-off call accepts `external_customer_id`, `currency`, `purchase_order_number` and fees with `add_on_code`, `units`, `unit_amount_cents`, `invoice_display_name` and `tax_codes`.
- Lago sends `invoice.one_off_created`.
- `GET /invoices?external_customer_id=` was read in the source; its ordering and the purchase order number in the list were not checked against a live server.

**Endpoints.**

| Route | Who | Answer |
|---|---|---|
| `GET /api/admin/billing/credits` | admins | `{bundles, balances: [{payer, balance, updated_at}], requests}`: the waiting and refused requests, each with `cancellable` and a group's `payer_name`. A balance its payer can no longer use also has `name` and `move_to: [{payer, name}]` |
| `PUT /api/admin/billing/credits/bundles` | admins | `{bundles}` in, the saved list back; a new bundle gets an id |
| `POST /api/admin/billing/credits/{payer}/adjust` | admins | `{credits, reason, key}` in, `{payer, balance}` back. 400 below zero or for 0 credits, 409 for a key already used, 404 for an unknown payer |
| `POST /api/admin/billing/credits/{payer}/move` | admins | `{to, credits, key}` in, `{payer, balance, to, to_balance}` back. 409 when `to` isn't who pays now, 400 for more than the balance |
| `POST /api/admin/billing/credits/requests/{id}/cancel` | admins | `{ok}`. 409 when the request can still be invoiced or may already have an invoice, 404 for an unknown one |
| `PATCH /api/admin/billing/clients/{id}` | admins | Now answers `{ok, notes}`: the credits a change of who pays leaves behind. Takes a group's `address_lines`; 400 for a dealership's |
| `PUT /api/admin/billing/items` | admins | Now also takes `credit_price` (whole credits, 0 to 100 000) per item |
| `GET /api/billing/credits` | managers | `{available, balance, bundles, history, requests}`. Only bundles that are on; `available` false when the user's payer isn't billed |
| `POST /api/billing/credits/requests` | managers | `{bundle_id}` in, with an optional `Idempotency-Key` header, `{request}` back. 404 for a bundle that is off, 409 when not billed or 3 credit invoices are already waiting |

**Speed and cost.**
- Capture adds one cached price lookup, and, only when the item has a credit price, one small balance read; a credit-paid charge adds one row update and one ledger insert in the same transaction.
- No Lago call is made on a request: a manager's request is one insert, and Lago is called by the jobs loop, once per request.
- A manager's credits read is the balance row, the bundles row, the last 20 ledger rows and the waiting requests, all projected; it is read when Billing opens and after a request, never polled.
- Credit-paid charges send nothing to Lago.
- The admin's Credits read adds a few small reads (groups, who pays, dealership ids and names) only while a payer has a balance, to find credits left behind.

## Source ownership for billing capture (#909)

Source checked at [`6256543a`](https://github.com/seantunley/tradeapp/commit/6256543a) on 16 December 2026. This is the canonical billing contract for the routes that call billing capture. Supplier report routes own fulfilment and disclosure, [reporting](reporting-architecture.md#current-trust-report-editions-909) owns the edition and access rules, and billing owns the charge key, eligibility and outbox. The three owner Trust Report editions use the same `trust:<car id>` key after a successful document response is prepared. The covering dealer's route omits that capture. This check covers the repository call paths and leaves deployment evidence at its recorded date.

## Ownership re-order: no second charge (#1114)

The ownership report is charged once, with its first completion, as in the table above. The system's one automatic re-order of a car's report without an ownership section (`routes/cartrust_reorder.py`) adds no charge. Its callbacks, and any late callback of the first order, are matched to the same report by either order's client GUID and take the existing path for a report that is already completed, which never calls billing capture. The re-order is placed as the dealer who ordered the report, only after that dealer, their access to the car and the car's VIN are checked again, and it is counted against `KREDO_AUTO_REORDER_PER_HOUR`.

## The app asks for the account only while billing is on (#924)

`GET /api/app-config` says `features.billing`. A manager's app reads `GET /api/billing/account` (on focus and on returning to the front) only once that answer has arrived and does not say false. An older server, or settings that can't be read, leave the switch unknown, and the account is asked for as before, so a failed settings read never hides the on-hold notice. Balances are never kept between users. Where billing is off this saves one small request per manager screen change.

## Balances after a restart (#1255)

`GET /api/admin/billing/balances?defer=true` returns invoice figures immediately after local reads. A missing estimate is `loading`, with `month_known=false`, a null row total and an incomplete summary. While `refreshing` is true, the tab rechecks after 1.5, 3, 4.5 and 6 seconds, stopping on completion, error, manual refresh or unmount. The original blocking read remains available. `fresh=true` keeps the ten-second guard and waits for the result.

`backend/billing/balances.py` stores one bounded snapshot (`balance-estimates-v1` in `billing_state`, up to 512 KiB of entries). It includes checked period, currency, charge lines, tax, monthly price and original read time. The key binds the Lago configuration and payer plan to the sync timestamp and both UTC and SAST days. Restore rechecks the period, units, amounts and remaining lifetime. A missing or invalid entry triggers a live read. Errors and absent subscriptions do not enter the snapshot. An admin read or a completed sync with sent usage can start a batch. Unpaid invoices and unsent charges always come from local records. An estimate covers only usage Lago has received.

### Subscription prices and usage after sync (#1255)

A successful sync accumulates the payers of accepted and duplicate events across its batches. A reconciliation batch with a recovered event includes each non-rejected payer because only the number recovered is known. After releasing the billing lease, the worker queues these payers once for a usage refresh. A failed read leaves the amount unknown and cannot change the charge ledger or the sync outcome. No extra timer runs. The queue is process-local and the next normal read rechecks expired estimates if the process stops.

The five-minute estimate and the plan fee have separate lifetimes. A checked fee can be reused for up to an hour in the same process, with the same payer, provider, day and subscription sync timestamp. This saves the second request for each payer on repeat usage reads. A manual refresh rechecks both subject to the existing ten-second guard. After a price change made directly in Lago, use **Read Lago again**. Once read, an estimate can remain visible for its usual five minutes.

For an operational check, compare the same number of payers before and after a change. Count usage requests separately from plan lookups and compare response times after idle and again while warm. A successful health check alone only confirms availability.

## Estimate cache and audit storage (#1255)

The five-minute estimate snapshot is derived data. Saving it can replace up to 512 KiB of cache content. Its initial save and later payload updates leave the values in the cache alone, avoiding permanent copies in `audit_events`. Changes to the billing schedule, sync counters, notice claims, prices, clients, invoices, payments, holds and credits are on the audit trail, with billing on or off. Left out are the two job locks in `billing_state` (`lease` and `dunning-lease`, renewed at every step), the charge rows (`billing_charges`, each its own permanent record) and Lago's deliveries (`billing_webhook_deliveries`). Until #1498, switching billing on took all of `billing_state` off the trail. See [the retention rule](data-governance.md) and [the save test](../../backend/tests_docstore/test_balance_snapshot_audit.py).

## Report charges and their named event (#326)

For VIN reports, vehicle reports and the accident and claim history lookup, the stored answer, its charge (`billing_capture.atomic`) and the `report.ordered` event now commit in one transaction (`business_events.change()` around the billing block). The supplier is still called before it, never inside. A charge is still recorded only for what the dealer received, once. If only the event can't be written, the delivery and its charge still commit, because a rollback would lose what the supplier was paid for and a retry would pay again; the event is owed through the outbox in the same transaction and written to the trail after the commit, once (`business_events.emit_paid`, #326 review). The ownership report records its event with the stored order. Every billing table a capture touches (`billing_capture.tables()`) is opened before that transaction and before the supplier is called, so a cold table never needs a second connection inside it (#326 review 3).

## Billing email presentation

The billing queue still stores invoice wording and payment instructions as escaped paragraphs. At dispatch the shared email layout adds the logo and signs both versions as The TradeApp Team. Older queued notices ending with the standalone TradeAPP paragraph receive just one signature. Recipients, due dates, account holds and deduplication keys are unchanged.

## Billing checks during faster reads (#1302)

A small VIN order reply changes the fields read after delivery. The transaction still writes the full answer, charge and paid event, using the saved dealership ID. Replay still uses the original request ID and cannot create another purchase. The covering report optimisation leaves the owner billing decision and audience boundary in the route. A photo cache hit has no effect on charge eligibility.

## Preserving order boundaries (#1304)

Shared market dispatch handles public comparisons only. Chargeable report orders remain on the authenticated order flow. A saturated render pool can defer opening a completed file. Retry the authorised document read against the existing order and reconcile the original charge before considering any new purchase.

## Ownership re-order cost control (#1370)
A completed report is available while ownership enrichment continues. A single free-to-dealer automatic re-order is permitted only after fresh local PDF/callback verification finds a missing ownership section. Unknown, unreadable and explicit no-record evidence never authorise a supplier charge. Local retry backoff is capped by the original 30-minute order deadline; ambiguous supplier acceptance is reconciled, not retried. Existing quota and billing guards remain in place.

## Private TradeApp Cover Certificate (#1379)

Cover Certificate generation uses the existing allowlisted report inputs and cached supplier results. It does not initiate a supplier order or capture a new Trust Report charge; the owner's existing billing rules remain unchanged.

Certificates are rendered on demand, with no persisted PDF versions and no additional supplier order or billing capture. The owner's stored Trust Report and its once-per-car charge remain unchanged.

## Owner report billing after a combined media read (#1444)

Each owner edition reads its media descriptors, submitter and dealership together during preparation and again at the final check. This read never captures a charge. The existing trust_report capture runs only after the PDF has passed the current access and fingerprint checks. The first eligible edition still bills once per car. A failed build, stale fingerprint or denied request produces no new capture.

## Orders whose plate comes from the disc photo (#1459)

Reading the plate from the stored disc photo adds no charge for the dealer. The report is charged on delivery, as in the table above. An order that finds no plate, or a disc with another car's VIN, is refused before the supplier is called, so neither side pays for a report. TradeAPP can pay for one text read of the photo. A photo that gave no plate is not read again while the same API process runs.

An order whose saved barcode text shows another car's VIN is refused the same way, before any paid read or supplier call (#1493).

## Ownership service hours (#1449)

Reopening a queued check or reading a scheduled status creates no billable order. A missing ownership section can still trigger one automatic replacement on a vehicle submission, subject to the hourly limit. That cost stays with the platform. Standalone VIN purchases use a single wait and never generate a replacement purchase. See the [service calendar and checks](../modules/ownership-hours.md).

## Charges for the Trust Report's picks (#1479)

The Trust Report's pick list ([routes](reporting-architecture.md#the-trust-reports-picked-reports-1479)) records two new items. The item codes, their prices and their switches come from the billing module's item list.

| Item | Key | Recorded when |
| --- | --- | --- |
| `finance_history` | `finance:<car>` | A bank or finance house is on record for a car whose ownership order includes finance: at the callback, when a later delivery or derivation brings the first one, or when finance is added to a delivered order. Nothing is recorded while none is on record, as for a clean accident report (owner, 23 December 2026). |
| `tyres_recall` | `tyres:<car>` | The picked tyres and recall job is marked done, in the same transaction, or the pick reuses both existing results. |

Both items are recorded through `capture.record`, only while billing is on and never for an admin, which is the same guard as `capture.report`.

Accident, ownership, service and spec are still charged by `capture.report` at their own delivery. The ownership report is charged only when its order's `sections` include ownership, so a finance-only order is charged as finance history. Orders from before this change carry no `sections` and are charged as the ownership report, as before.

Reusing a report the Trust Report already includes charges nothing. The Trust Report fee is unchanged: once per car at the first build.

## The same VIN report twice in a day (#1510)

A second order for the same report on the same VIN, by the same person at the same dealership within a day, returns the first order. It is one order with one charge, so neither TradeAPP nor the dealer pays twice for a double press or a retry. A different report, VIN, person or dealership is its own order. An order that failed because the supplier couldn't answer is tried again, and a "no records" answer is given again without a charge.

## Fewer database round trips (#1444)

The [client list](../../backend/billing/routes.py) reads the groups, the dealerships and the billing records in one statement, with the same order and limits. The [item prices](../../backend/billing/items.py) and the subscription price are read together. The billing status reads its last reconciliation and its charge counts at the same time, on two connections when two are free. Charges, holds, prices and the Trust Report's once-per-car rule are unchanged. The Trust Report [pick list](../../backend/routes/submission_pdfs.py) reads the car and its reports in one statement.

The admin's [invoice list](../../backend/billing/api.py) sorts in PostgreSQL and reads only the newest invoices up to its limit, so its cost no longer grows with every invoice ever issued. Overdue invoices, holds and balances have no fixed limit on the number of payers ([dunning](../../backend/billing/dunning.py)): a payer past an old limit could have been left out without anyone being told. The billing wall groups its reads as described in [its own page](../modules/billing-noc.md#reading-the-ledger-in-fewer-trips-1444).

## One charge for an order that was repeated, interrupted or moved (#1499)

- **An edited car.** While the VIN is unchanged, the bought reports and their orders move to the new version ([report_carry.py](../../backend/core/report_carry.py)). `report_car_id` keeps the ID of the version they were first bought on. `charge_id` uses it in the `trust:`, `finance:` and `tyres:` keys, so an edit never charges them again. With another VIN nothing moves, and the new version's reports are new purchases.
- **An interrupted order.** A factory options or service history order on a car, or any VIN Reports order except ownership, that was cut off keeps its order ID when the next request takes it over, so its `report:<order id>` key can be charged once. An answer that was paid for and couldn't be stored is kept uncharged, and is charged when it is delivered.
- **An ownership order without an answer** is charged when its report arrives, under our own reference, and never if none comes. A report that staff attach to its order takes the same path. A dealer who orders again after 24 hours is charged for the report that is delivered. TradeAPP may then have paid the supplier twice.
- **A VIN Reports order asked for again** within a day, under any key, is the order already there: no supplier call and no charge. After the day a new press is a new purchase, but a key that was already answered with the earlier order still returns that one.
- **Accident and claims.** A repeated order returns the stored answer, with no supplier call and no charge. Only a refresh that names the answer it replaces, a day old or more, is a new purchase. An answer that couldn't be stored on the car is kept uncharged on the car's order, and is charged under that order's ID when the next request delivers it. A refresh's key ends in the time the supplier answered, so delivering it later can't charge it twice.

## After the UX check of 25 December 2026 (#1536)

New invoice files are named `TradeApp_Tax_Invoice_<number>.pdf`, and invoices, notices and billing screens spell the brand "TradeApp". Amounts, numbering, charges and holds are unchanged. An invoice already sealed keeps the spelling it was issued with.

## Moving a person changes no charge (#1612)

A charge is recorded for the dealership a report was ordered at. Moving a person to another dealership ([tenancy](tenancy-architecture.md#moving-a-person-to-another-dealership-1612)) leaves those orders, and so their charges, with the old one. What the person orders afterwards is for the new one.

## Revision history

| Date | Change | Scope |
| --- | --- | --- |
| 2026-12-16 | #1255 | Document which estimate writes create no audit entry. |
| 2026-12-16 | #1255 | Explain deferred estimates, separate plan caching, post-sync refresh, restart expiry and incomplete totals. |
| 2026-12-16 | #1114 | Ownership re-order: the callback matches both orders of a car; no second charge. Review limited to this change. |
| 2026-12-16 | #909 | Verified shared report and Trust Report billing entry points. |
| 2026-12-14 | #1050 | Receipt and repeat counters only. |
| 2026-12-14 | #1050 | Lago rejection classification. |
| 2026-12-14 | #1066 | Operations view of billing. Review limited to this change. |
| 2026-12-16 | #1188 | Balances: what each client owes now (section 11) and the Balances tab (section 7). |
| 2026-12-16 | #1188 | Balances review round 1: never a silent zero, Lago's plan price and period, the cache by day and set-up, every payer included (section 11). |
| 2026-12-16 | #1188 | Balances review round 2: only today's period, every field checked, the final invoice matched by period, payers with unsent charges listed (section 11). |
| 2026-12-16 | #1188 | Balances review round 3: the sync records each ending (section 4); the final invoice is a subscription invoice over that ending, with no time limit; one calendar month; a cooldown after a failed read (section 11). |
| 2026-12-16 | #1188 | Balances review round 4: one ending per subscription lifecycle (section 4); each ending needs its own final invoice, also after a restart; legacy coverage noted (section 11). |
| 2026-12-16 | #1188 | Balances review round 5: each ending keeps Lago's confirmed termination time (section 4), and only that time is matched to the final invoice (section 11). |
| 2026-12-16 | #1206, #1207 | Lago without a licence bills UTC months: the zone is read off each period (section 4); invoices and the screens show the dates Lago billed (section 5); Balances counts Lago's own days (section 11). |
| 2026-12-16 | #833 | Noted that the removed profit analysis PDF was never a charge. Only this paragraph was checked. |
| 2026-12-16 | #1253 | The sync to Lago runs once a day at 15:00 SAST, plus Sync now, and on each charge only on a UTC month's last day; the hourly backstop is gone (sections 4 and 9). Only these two places were checked. |
| 2026-12-16 | #1254 review | A restart runs a pass only if the day's slot was missed (recorded in `billing_state`); retries aren't stretched by economy mode, and a charge queued during a failed pass doesn't skip the wait (section 4). Only section 4 was checked. |
| 2026-12-16 | #1254 review 2 | A pass that stops at its limit records that with its finish time, so a restart before the follow-on pass still sends the rest (section 4). Only that bullet was checked. |
| 2026-12-16 | #924 | The app skips the account read when the server says billing is off (#924). Only that section was checked. |
| 2026-12-16 | #326 | Report delivery, charge and named event commit together (#326). Only this section was checked. |
| 2026-12-16 | #326 review | A delivery and its charge are kept when only their event fails; the event is owed through the outbox. Only this section was checked. |
| 2026-12-16 | #326 review 3 | Billing tables are opened before the paid-report transaction and before the supplier call. Only this section was checked. |
| 2026-12-17 | #1297: billing emails go through the notification layer's email provider (Postmark) | The Emails bullet |

