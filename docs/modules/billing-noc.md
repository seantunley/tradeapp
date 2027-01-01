# Billing NOC

## Development hosting on 31 December 2026

While [billing is enabled](../../backend/billing/config.py), AWS development monitors six Cape Town Lago containers and the signed webhook path. During a planned pause, the Billing panel stays off and the uptime check ignores stopped or missing Lago containers. Archive and restore checks still apply. The test organisation is separate from the public AVA trial. A container heartbeat alone cannot prove invoice processing. Inspect the existing payer mapping, sync result, daily checks and webhook evidence. A missing live job reading stays unknown. No real payments are enabled. The installed community edition currently rolls its monthly period at 02:00 SAST on the first day.

[Current architecture, verification and recovery](aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Earlier reference and implementation details

## Identity and scope

TradeAPP Engineering owns `billing-noc`. This reference covers #1066 against main `1e012a43b394f35965484a59c12a85c3350c83a6`. It merged in #1068. It documents the code and synthetic checks only. No hosted settings or balances were inspected.

Administrators select **Billing NOC** in the Operations header. Closing the wall returns to the previous Operations tab. The first question is whether billing is running. If it is, the wall separates invoices for one issue month, cash receipts recorded during that month and balances still open today. Choose a cycle, inspect an exception and follow a payer to the affected invoices. Payment entry, changes to fees and decisions to hold or reinstate a payer stay in Billing.

## Architecture

```mermaid
flowchart TD
  A["BillingHost"] --> B["Operations admin check"]
  B -->|Denied| C["Refuse request"]
  B -->|Allowed| D{"Billing enabled?"}
  D -->|Off| E["Return date and off state"]
  D -->|On| F["Read one ledger snapshot"]
  F -->|Timeout or bad totals| G["Return 503"]
  F -->|Reconciled| H["Add local job readings"]
  H --> I{"Details requested?"}
  I -->|No| J["Aggregate wall"]
  I -->|Yes| K["Fixed register"]
```

The host calls the existing authenticated API. `BillingSurface` renders the result in the app's DOM view. The surface can request a bounded month, pause, refresh, open or close details and return to Operations. It receives no session token, database or provider credentials. The endpoint belongs to Operations so that its disabled response still exists when the billing routes are absent.

## Implementation

The billing wall shows VIN reports for vin_report charges, separate from Trust Report fees. When reconciling a row with the underlying fee, use its item code. The Accident & claims and Service history rows retain their own codes and amounts.

- `mobile/src/features/operations/OperationsScreen.tsx` lazy-loads `billingWall/BillingHost.tsx` and pauses the parent snapshot. `noc/useInsight.ts` associates a result with the signed-in user and exact path, cancels obsolete reads and defers background work.
- `billingWall/Panels.tsx` renders the six figures, paired bars or daily receipts, collection ring, exceptions, fee mix, usage and PDF pipeline, ageing and service strip. `Inspector.tsx` explains the scope and opens the appropriate list. `Register.tsx` holds the search, sort, 50-row display increments and CSV selection. `model.ts` applies the same membership rules to amounts and lists.
- `backend/routes/operations_insights.py` owns the HTTP boundary. `backend/core/billing_wall.py` contains `snapshot`, `summarise` and the allocation rules. `backend/core/billing_wall_store.py` projects fixed document fields under a read-only, repeatable-read transaction. Job status is sampled on the responding process after the database read.

## Data model

| Reading | Existing source and rule |
| --- | --- |
| Invoiced | Open and paid ZAR `billing_invoices` by `issuing_date`. The displayed gross includes VAT. Voids are excluded. All monetary calculations use integer cents. |
| Collected | A paid invoice contributes its full total even if a provider confirmation has no local receipt. An open invoice contributes only `paid_cents`. Collection rate divides that value by gross. A zero denominator displays a dash. The ring separates collected money from the remaining balances on part-paid and unpaid invoices. |
| History | Six issue months ending in the chosen month, using settlement information available now. A finished month is compared with the full month before it. The running month is compared with the previous month as it stood on the same day (see [Fair comparisons and recovery](#fair-comparisons-and-recovery-1465)). |
| Daily receipts | `billing_payments.paid_on` joined to eligible invoices from any issue month. The view never assigns a cash date to an external status update. Daily receipts and collected invoice value must never be added together. |
| Outstanding | Open balances across every cycle. Due today or later, 1–7, 8–30, 31–60, 61+ days overdue and missing or invalid dates are separate groups. The buckets sum to the current debt. |
| Exposure | `billing_holds` identifies actual holds and trigger invoice IDs. Count distinct linked dealerships once. Overdue balances without an active payer hold are at risk. Eligibility is due date plus `SUSPEND_AFTER_DUE_DAYS`. It predicts no action. An unpaid credit bundle never causes a hold, so it is not at risk, has no hold date and counts as not past due, whatever its due date (#1499). It stays in the outstanding total, and the register says "Never, a credit bundle" for its hold date. |
| Recurring fees | Active `billing_clients`, `dealer_groups.dealership_ids` and `billing_settings` plan. One group payer or one payer per branch according to payer mode. A specific subscription override wins, including zero. Fees exclude VAT. The annual figure is twelve times current fees. |
| Report volume | Sum stored invoice line units for recognised report codes. Subscriptions and other fees are separate. Sum net amounts per code. Show any difference from the stored subtotal. |
| Pipeline | `billing_charges` by capture timestamp and current state, with the pending, refused, retry and carry-over backlog across months. Charges paid with credits never go to Lago: they are counted on their own (`credits`), outside the total and its accepted share, and a refused charge that is being carried to the next invoice counts as carried over, not as refused (#1499). One an admin marked as invoiced by hand is settled, so it leaves the total and the refused and carry-over counts. PDF, reconciliation and settlement marks follow the invoice cycle. |
| Services | `billing_webhook_deliveries` counts recorded deliveries in the month. A missing first-delivery table is unavailable. `notify_outbox` is restricted to billing keys. Sent and reminder counts follow the month. Unsent notices span months. Failed notices count for 30 days, with older ones shown separately. The local workers supply health and run times. |

## API and events

`GET /api/operations/billing/wall?months_ago=0&details=false` requires `require_admin`. The cycle offset accepts integers 0 to 11 relative to the current SAST month. Both success and unavailable responses use `Cache-Control: private, no-store`.

| Result | Meaning |
| --- | --- |
| 200 with `enabled=false` | Only the feature state and SAST date. No ledger read, provider request, worker start or periodic retry. |
| 200 with `enabled=true` | Cycle, history, current debt, plans, mix, daily totals, job and queue counters. |
| 200 with `details=true` and billing on | A fresh reading including `register.people`, `register.invoices` and `register.receipts`. This reading stays fixed during investigation. Closing the register requests a fresh aggregate. |
| 401 or 403 | Authentication or administrator check failed. |
| 422 | Invalid query. |
| 503 | Unavailable storage, failed reconciliation, exceeded limits or timeout. No partial financial response. |

There are no mutation routes, extra webhook subscriptions, scheduled tasks or persisted snapshots for this display.

## Configuration

`billing.config.enabled()` applies the current billing switch and provider configuration. No new variable is required. The existing frontend economy switch `EXPO_PUBLIC_APP_ECONOMY_MODE` disables automatic refresh. This work leaves development billing off. Hosted billing activation and outbound email remain separate work under #927.

## Security and privacy

The scheduled response excludes payer names, IDs, invoice numbers and individual receipts. The register contains business names, payer keys, branch names, invoice references, fee amounts, dates, line codes and state. Bank data, payment references, contact details, taxpayer identifiers, document bytes, error text, signatures and raw webhook bodies are excluded. Closing details discards the register from the rendered state. Use the aggregate wall on a shared display and open registers on a private screen.

A web CSV contains every matching row, including rows beyond the first 50. Fields are quoted, control characters replaced and spreadsheet formula prefixes neutralised. Downloads stay on the operator's device and must be handled as financial records. The native view offers no file export.

## Performance and scale

On an enabled wall in normal mode, one summary request follows a successful reading after 60 seconds. Manual mode, a paused wall, a register and billing off stop the timer. A failed reading is retried on the next 60 second tick. Hidden readers defer the request. Refresh and register opening are deliberate reads. The host records size and latency only if the existing in-memory read meter is enabled.

Projections use one pooled business database connection, a 1.5 second statement timeout and a 5.5 second request work budget. Result sets have a 4,000 row limit each. Group membership totals are capped at 4,000. Details allow up to 20,000 projected invoice lines. Aggregations can inspect more underlying rows. Check query plans at realistic ledger volumes before increasing the limits. The separate Operations database does not receive any financial data from this feature.

## Reliability and failure

Treat an unavailable reading as unknown. Check access, refresh once, inspect the API and database, then reconcile the selected invoice count, total and amount collected against Billing. Missing required tables, an invalid open payment or a cycle mismatch prevent display. On a 503 the server logs a warning with the exception class only. The response stays generic. The first missing webhook register alone leaves the rest visible. A failed read hides the last register and keeps the last summary on screen, marked **Refresh failed** with its reading time. A retained reading is labelled stale after two minutes, or five minutes in manual mode. A deliberately paused view is marked paused.

## Monitoring and operations

1. Review the SAST reading time, selected cycle and worker status. An off wall needs no incident during a planned pause.
2. Open **Needs attention** for all flagged groups. Review a hold, open its payer, then inspect the trigger invoice and other open debt. Compare group membership before taking action in Billing.
   The **Billing client conflict** alert counts distinct affected payers. Only the on-demand register identifies them. Check for duplicate clients, a missing group or a hold whose group has disappeared. An active group takes precedence over an old standalone client. Each duplicate fee is excluded. Missing groups contribute no fee or inferred dealership count. Existing holds, invoice balances and receipts stay visible. The register can search and export the affected payer IDs and reasons. No data is repaired automatically.
3. Switch between **Usage** and **PDFs**. Compare captures with pending or rejected counts, then review reconciliation and payment confirmation separately. A sealed timestamp records generation only.
4. Check the webhook and mail panels. Configuration and worker health alone cannot prove that a specific invoice reached a recipient. Recheck the source records before retrying any external activity.

## Billing sync incidents in Operations (#1192)

The Lago health endpoint shows whether the API responds. The billing job reports whether a sync pass completed. A 404 can describe a missing resource, so compare the recorded error time with the latest successful sync, pending and rejected charges and relevant request logs. Check the response for the operation that failed before resubmitting anything. A lookup followed by a successful create can be normal.

**Previous server** identifies a historical failure awaiting replacement evidence. **Recovery unconfirmed** means the stored incident is still open. Check for a newer successful billing run and two healthy observations. Another job with no reading cannot hold billing open. See [job handover and recovery](../architecture/operations-control-centre.md#background-job-incidents-and-recovery-1192) before retiring a server. Closing an incident never retries a charge or changes an invoice.

## Deployment and recovery

Deploy the compatible API before the UI. There is no data migration, new service, index or schema version. When rolling back, restore the previous UI first. On recovery compare a known open, part-paid and externally settled invoice with the restored records. Confirm a held group and the age buckets, then refresh the service strip. Reopening the wall cannot send a charge, recreate a receipt or lift a hold.

## Testing

- `backend/tests_docstore/test_billing_wall.py` covers disabled access to storage, ageing boundaries, partial receipts, external settlements, group and branch prices, holds and reconciliation. The PostgreSQL case exercises the actual route, authorisation, data minimisation, unavailable state and cache headers.
- `mobile/__tests__/billingWall.test.tsx` covers polling, registration of detail reads, clearing on close, manual mode, retry, cycle filtering, time and CSV safety.
- The [desktop and laptop comparison](../design/billing-1066/wall.jpg) and [phone comparison](../design/billing-1066/phone.jpg) show the prototype on the left and the isolated React surface on the right. Synthetic data and prototype image, type and icon assets were used. These checks do not demonstrate hosted billing or a native device session.

## Known limitations and decisions

Only the latest client start and stop dates are retained. Historical churn, historic subscription balances and supplier margins have no reliable time series here. Only invoice totals and their collected amounts receive history lines. The cycle selector replaces the sample scenario selector. The exception count and local job status replace simulated service activity. The UI displays usage in units until invoices establish actual charges. All hold and subscription readings represent current state even when viewing an older invoice cycle.

### Exception investigation (#1148)

Open Settlement sync → Refused to match paid invoices against the provider before retrying. A refused update does not create a new debt. Invoice PDFs links to blocked and waiting files. Incomplete checks on Invoice breakdown, Invoice PDFs or Reconciliation open the same filtered register. Check invoice dates and charges against the issued period. These lists total the gross invoice value for the selected cycle. Outstanding balances still include older open invoices.

Only the requested register adds `settlement_refused` and `check_incomplete` to selected invoices. Both flags use existing query results. If an older API omits either flag, the corresponding list reports missing evidence. No raw processing error is exposed. The worker panel uses the existing server snapshot for current health, next run and all-month backlog. Compare the oldest pending charge after the next successful run.

### Checking a correction (#1154)

Start with the scope at the top of the detail panel. Compare the selected month’s captures with the all-month queue and the oldest refused capture in SAST. A quiet month can still have a backlog from a previous period. Check whether automatic retries remain, compare with the payer and charge at Lago, then confirm the original charge appears once. The oldest capture is the time of the original event. It does not establish when a refusal occurred.

Open **Awaiting sync** for fully paid invoices waiting to update Lago. Compare the original receipt and provider records before recording a payment. **Reconciliation → Waiting** isolates pending invoice checks. The breakdown links to individual signed differences between the pre-tax subtotal and listed items in cents. Opposing differences can cancel in the total. Positive and negative differences remain visible in the register and its CSV. Check adjustments against the issued bill.

A register is fixed at the displayed read time. **Recheck wall** drops that register and reloads the summary. Reopen the list for a fresh comparison. A paused or stale view warns the operator. Check sender history separately when delivery evidence is unavailable. No step runs a job, retries a charge or changes a hold.

The existing queue query also calculates the minimum capture timestamp for refused charges. Only selected invoices in the on-demand register add `settlement_pending` and `check_pending`. Older responses with missing flags show an evidence warning. No new database round trip, provider request or polling interval is introduced.

## Check the current cycle (#1286)

The desktop **Check now** action reads the current local ledger summary and worker evidence. It checks sync and account workers, circuit state, seller and webhook configuration, rejected and exhausted charges, conflicts and failed outbound mail. Historical cycles and paused readings cannot initiate a live check. A disabled service or absent worker reading remains unconfirmed.

Open **Exceptions** for affected records, **Sync queue** for the last success and retry counts or **Mail** for delivery status. Resolve the underlying configuration or incident through the established operator process and recheck. This action cannot submit a charge, deliver an invoice or establish that an external provider is reachable. See the [diagnostics service](../../backend/core/noc_diagnostics.py).

## Distinguish access impact from invoice risk (#1289)

The [performance strip](../../mobile/src/features/operations/billingWall/BillingSurface.tsx) shows waiting captures, held sites and payers approaching a hold. Select a measure to inspect its scope. Use the last successful worker times, oldest queued or refused capture and last webhook to see whether work is progressing. The refusal backlog spans months. A worker success cannot prove acceptance by Lago.

The [response plan](../../mobile/src/features/operations/billingWall/evidence.ts) directs operators to the relevant queue, job, configuration evidence or outbox. Check linked dealership access after payment and confirm each refused charge was accepted once before considering the issue resolved. History, disabled billing and paused walls cannot start a current check. Navigation preserves existing register permissions. The strip adds no provider polling, retry or payment action.

## Reading the backlog (#1302)

The backlog aggregate also checks whether the optional webhook register exists. This saves a round trip even before the first delivery. An absent table still produces the initial empty state. Verify empty, rejected and pending rows alongside the first webhook.

## Reading the ledger in fewer trips (#1444)

Reads that don't depend on each other now travel as one statement ([store](../../backend/core/billing_wall_store.py)). The history, open invoices, item mix and receipts are one. The plan, clients and holds are one. The charges, backlog and mail are one. The wall takes 9 round trips instead of 16. The 1.5 second limit applies to each statement, so it now covers a whole group. The 4,000 row limit still applies to each result in it.

The backlog reads only charges that were not sent, or were sent late, through the index on the charges. It no longer reads every charge ever made. With two years of made-up billing for 300 payers and 60,000 charges on a local PostgreSQL, the reads took about 73 ms instead of 130 ms, with the same figures. Payments, invoices and the mail outbox are still read in full, so those parts grow with the ledger.

## Read and display performance (#1444)

The register builds CSV cells and lower-case search text once per snapshot and page. Changing the sort order sorts a copy. Typing filters that order and recomputes the total. Export includes every matching row even when the screen shows only the first 50.

## Snapshot freshness (#1444)

The [billing wall](../../mobile/src/features/operations/billingWall/BillingSurface.tsx) tracks the time when a reading becomes stale. The clock can tick without rebuilding all billing panels. New readings and changes between manual and automatic updates recalculate the deadline. The billing records and alert thresholds are unchanged.

## Fair comparisons and recovery (#1465)

**Speed.** The receipts query used to search the payments again for every invoice, so its cost grew with invoices times payments. It now adds up the payments once, then joins. Measured on a local PostgreSQL with synthetic data, not on Neon. `main` is `9235ec5`.

| Ledger | Response before | Response after | Database time | Blocks touched |
| --- | ---: | ---: | --- | --- |
| 1,920 invoices | 453 ms | 78 ms | 415 → 59 ms | 153,315 → 19,499 |
| 3,840 invoices | 1.5 s, with some 503 responses at the 1.5 second limit | 89 ms | over the limit → 68 ms | 164,947 → 22,045 |

**Same day last month.** On the 22nd, the running month is compared with what the previous issue month showed on its own 22nd. Local receipts use `paid_on` and external settlements use `paid_at`. A settlement with no date cannot be placed on a day, so the collected comparison then reads **No prior base** instead of a wrong percentage.

**Failed mail.** A failed notice raises the alert for 30 days. Older failures stay in the outbox and in the mail panel's own row, so one old failure cannot hold the alert on for good.

**After a restart.** The sync worker restores the time of its last good pass from the stored sync state. Until the next pass at 15:00 SAST the panel shows that time instead of an unknown worker. A restored time says when the last pass succeeded. It does not prove that the next one will.

**After a failed read.** The wall keeps its last figures, names the time they were read and tries again every 60 seconds. It used to blank until someone pressed Retry. Refresh still reads at once. The cost of the retry is one request a minute while the wall is open and visible.

**Fit.** With the performance strip closed, the wall fits the window from 1280 × 720 to 2560 × 1440. The service strip was cut off by 39 to 58 pixels at every size measured except 1440 × 900.

## Colour and alerts on the NOC overview (#1468)

The [NOC overview](noc-status.md) shows Billing as red, amber or green from the same rules as this panel's exception list. The server repeats those rules in `core/noc_status.py`, so a change to `exceptions` in `billingWall/model.ts` needs the same change there. Client conflicts, a failed sync or daily check, accounts on hold and refused payments are red and send an alert. The alert gives counts, never amounts. After a restart, a job that has not run yet does not count as recovered. The overview shows it in amber, as this panel shows it as "Unverified".

`/operations?panel=billing` opens this panel directly. The close button now says **Back** and returns to the overview or to the Operations tab, whichever it was opened from.

## After the UX check of 25 December 2026 (#1536)

The board's labels spell the brand "TradeApp". The board fills the window, and the cockpit frame steps aside while it is open.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-14 | 1.0 | Billing wall, calculations, monitoring and recovery for #1066. In review. |
| 2026-12-14 | 1.1 | Flag stale billing records, preserve known balances and record the 503 exception class (#1068). |
| 2026-12-15 | 1.2 | Updated the Billing NOC shortcut and return path (#1082). |
| 2026-12-15 | 1.3 | Linked exceptions to invoice records and worker evidence (#1148). |
| 2026-12-15 | 1.4 | Added scope, invoice differences, pending work and safe verification steps (#1154). |
| 2026-12-17 | 1.5 | Distinguished dealership holds from invoice risk and added checks for queue progress and reconciliation (#1289, [PR #1291](https://github.com/seantunley/tradeapp/pull/1291)). |
