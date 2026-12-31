# Background processing and asynchronous work

## Development hosting on 31 December 2026

The Cape Town API owns the scheduler. Market and notification processes run independently and publish heartbeat evidence through Valkey. The notification worker checks the AWS marker when selecting, claiming and scheduling outbox work. Local scans, owed audit events, rewards and outside purchases use the same queue. Recipient checks apply at delivery. Never apply the marker to imported jobs. The former Railway application processes are offline. The source configuration archive and public voice trial have separate lifecycles.

[Current architecture, verification and recovery](../modules/aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Earlier reference and implementation details

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## On-demand recon research (#1414)

After opt-in a changed finding or explicit choice can trigger a search for prices missing from eligible invoice history, provincial comparisons and cached research. The dealership guard serialises claims. A worker runs outside the transaction with a 95-second deadline and a two-minute claim. Status polls check live claim IDs within one dealership and return a boolean. A fresh estimate follows completion. Matching saved rates and verified quotes skip research. Expired work can be requested again. See [recon estimates](../modules/recon-estimates.md).

## Execution and durability

```mermaid
flowchart TD
  A[Business change] --> D[(Committed data)]
  D --> O[Durable notification outbox]
  O --> J[Job execution]
  J --> P[Provider]
  P -->|Success| S[Delivery recorded]
  P -->|Failure| R[Retry or visible failure]
  R --> J
  J --> L[Job health and logs]
```

The repo has shared job_loop, notify_outbox, ops_outbox and ops_jobs modules, plus log scans and weekly summaries. The existing audit document records that repeating jobs run through job_loop and report passes. Distinguish durable queued work from in-memory retries; an attempted notification is not delivery. Verify each job's lock/claim, retry, dedupe, concurrency and crash semantics before adding replicas.

For each job record trigger, owner, input/output, persistence, idempotency key, retry cap and backoff, failure escalation, recovery command and cost. Proposed verification: process restart between claim and completion, duplicate worker, provider timeout and exhaustion, poison item and queue backlog. Sources: [job loop](../../backend/core/job_loop.py), [outbox](../../backend/core/notify_outbox.py), [ops outbox](../../backend/core/ops_outbox.py), [audit](audit-and-logging.md). Live worker count and queue state not verified.


## 2. Durable notification queue protocol
[notify_outbox](../../backend/core/notify_outbox.py) record: _id=id=event key, channel, to, payload, status, attempts, next_at, lease_token, lease_until, created_at. enqueue uses savepoint and unique key; duplicate is no-op; after_commit nudges worker. Caller must enqueue inside the business transaction for atomicity; kick is only best-effort.
```mermaid
stateDiagram-v2
 [*] --> pending: enqueue
 pending --> pending: lease claim
 pending --> sent: provider success and fenced mark
 pending --> pending: retry with backoff
 pending --> failed: permanent refusal
 pending --> dead: retry limit
```
Batch 20, lease 120 s, send timeout 30 s, max 10 attempts, normal sweep 15 s. Backoff starts 30 s, doubles to 1 h. Deferred feature pause does not count as failure. Delivery at least once, not exactly once; provider may accept then process dies before mark. Retry may narrow push recipient payload. No recipients/unconfigured provider can count as done, not proof delivery. Dead row retained and support emailed once; no dedicated admin dead-row list at baseline.

## 3. Scheduling and operations queue
job_loop.run_tracked records attempt/success/error/next run; logs failure and continues. shared schedule in economy mode wakes every 6 h, activity schedule follows writes within 60 s, always retains interval; next_wait may calculate deadline; event can wake. Source core/economy.py, core/job_loop.py, core/ops_jobs.py. Operations alerts use separate SQL outbox with claim token, batch 10, deadline 15 s, max 12 attempts; replay is explicit and idempotency namespace stable. It is independent from business notifications only if OPS_DATABASE_URL configured.

| Work family | Source | Failure/recovery |
| --- | --- | --- |
| Notification delivery | core/notify_outbox.py | Retry/dead state, reconcile provider outcome |
| Audit/log scans | governance, core/log_scans.py, audit_integrity.py | Track backlog, seal and findings; preserve evidence |
| Automatic close of cars without an outcome (`outcome_expiry`) | core/deals.py `start` | Every 24 hours (#1499). Each car is checked again under its own lock; one that fails is left for the next pass and fails the job in Operations |
| Weekly summary | weekly_summary.py | Idempotent notices; verify time boundaries. A car closed as Loaded by mistake, and the covers on it, are not counted (#1616) |
| Catalogue/startup migration | core/startup.py | Version marker, readiness, no silent destructive reseed |
| Session family clean-up | core/session_family.py `begin` | Not a job: a person's old sign-ins (a day past their end) are removed inside their next sign-in, so nothing wakes the database for it |
| Media/PDF cleanup | photo_store.py, stored_documents.py | Sweep locks, retained references, trash |
| Supplier retry | routes/cartrust.py | Delivery lease and fenced status |
| Operations alerts | core/ops_outbox.py | Due SQL index, claim/replay, independent store |

Variables APP_ECONOMY_MODE, SUPPORT_EMAIL, provider credentials, OPS_DATABASE_URL, OPS_ALERT_WEBHOOK_URL/TOKEN, retention settings in register. For each added job document exact trigger/interval, claim scope, durable vs process-local state, dedupe, retries, next run, failure visibility and shutdown behavior. Test crash after claim, after provider success before mark, concurrent workers, exhausted retry and restart. One replica currently; don't infer all jobs are replica-safe.


## 4. Durable notification outbox: physical record and worker state machine

Source [notify_outbox.py](../../backend/core/notify_outbox.py), [job_loop.py](../../backend/core/job_loop.py), [economy.py](../../backend/core/economy.py). The collection notify_outbox is in the observed application schema. Do not confuse durable notification delivery with transient asyncio tasks.

| Field | Purpose |
| --- | --- |
| _id / id | Same caller-supplied event key; physical uniqueness on _id |
| channel | Registered sender name (push/email plus registered business senders) |
| to / payload | Delivery target and content; potentially sensitive, do not dump |
| status | pending, sent, failed, dead |
| attempts | Counted at claim; deferrals give attempt back |
| next_at | UTC ISO scheduled due time |
| lease_token / lease_until | Compare-and-set ownership and expiration |
| created_at | UTC creation time |
| sent_at / failed_at / dead_at | Terminal transition timestamp |
| last_error | Failure/defer diagnostic, truncated for exceptions; protect private content |

```mermaid
stateDiagram-v2
 [*] --> pending: Same business transaction
 pending --> leased: Due and lease CAS
 leased --> sent: Sender true
 leased --> pending: Retry or timeout plus backoff
 leased --> pending: Defer and refund attempt
 leased --> failed: Permanent refusal
 leased --> dead: Attempts exhausted
 leased --> pending: Lease expires after crash
 sent --> [*]
 failed --> [*]
 dead --> [*]
```

Enqueue inserts within a nested docstore transaction/savepoint. Duplicate event key -> false, caller transaction survives. after_commit(_nudge) wakes worker only on commit. kick() adds an opportunistic drain; periodic sweep is durable fallback. A pass reads pending due rows with missing/expired lease, sorts next_at, max batch 20. Each claim compares old token and pending status and assigns fresh token/120s lease, increments attempts. Sender called outside transaction, wait_for 30s. Final write guarded by lease token. Attempts up to 10; backoff 30 × 2^(attempt-1) capped at 3600s. Failed marks permanently refused; dead sends support one direct best-effort notice, logs if support notification itself fails; no dead-notice admin list in inspected implementation. Defer defaults 3600s, gives back attempt; retry may narrow push payload to only failed devices. No target/no device may count as done, so sent is not necessarily human receipt. A provider accepted message followed by crash or timeout can duplicate delivery. Do not market exactly-once. Crash during repeated claims can consume attempts; inspect stuck rows and reconcile before manual replay.

### Ops alert outbox (separate SQL schema)

[ops_outbox.py](../../backend/core/ops_outbox.py) operates on ops.alert_events, not notify_outbox. Lifecycle event created with incident transition; dispatch picks earliest outstanding event per incident and orders across incidents by severity/id. SELECT FOR UPDATE SKIP LOCKED claim, token, next_attempt lease 60s and attempts increment; dead-letter expired attempts >=12. Max batch 10, HTTP client timeout 3s, no redirects, 15s whole dispatch deadline, 2s pool acquisition. Send Authorization Bearer and Idempotency-Key with ID built from ops.meta namespace, event row ID and created_at microseconds. Payload: id, event, incident, service, severity, message, instance, sequence, occurred_at, replayed. 2xx means receiver accepted; downstream idempotency still required. Successful and failed updates token-fenced, untried batch members release claim and refund count. Backoff same 30s exponential cap 3600s. Replay dead rows oldest first resets attempts, marks replayed_at; receiver must apply increasing sequence not blindly overwrite current state with replay. While no webhook is set, the collector's retention pass removes undelivered events older than two days (#1499); with one set, an event that can't be delivered is still retried, then kept as dead. health returns pending/dead counts and oldest age in seconds. No native ops schema ordinary tables observed in inspected main Neon database; actual ops database configuration remains unverified.

### Repeating job scheduler

job_loop.run_tracked records start/finish via ops_jobs, attributes writes to named system actor, catches normal exceptions and logs, then continues; cancellation terminates via finally. Each job declares shared/activity/always scheduling, optional next_wait and wake event. In economy mode shared wake boundaries 00:00, 06:00, 12:00, 18:00 UTC with early window 60s; routine daily jobs still daily (interval rounds to shared boundary), activity jobs wake following writes with settle min(60s, ordinary interval), always jobs retain own schedule. A custom deadline wins; its failure is recorded as job failure rather than healthy. Outbox next_wait looks at earliest pending row, max(EVERY_S=15s,due), capped by shared wake. Idle economy mode reduces unnecessary DB wake; actual APP_ECONOMY_MODE withheld. Economy pool min0, idle 60s, connection budget 10s, diagnostic budget default cold 15s; does not change APP_ENV/security.

### Measuring work between scheduled passes (14 December 2026, #112)

`job_loop.run_tracked` sets the task's database workload across both the pass and its
next-deadline calculation and restores it on exit. The meter recognises `log_scan`,
`audit_seal`, `audit_seal_reconcile` and `audit_verify`. Other scheduled jobs share the
`background` group. Compare recent connection attempts with the recorded next run
and last attempt before changing a schedule. A new connection can follow idle socket
expiry even while the database stays awake. Collecting these timings schedules no job.

### Daily audit comparison

The [daily verification job](audit-and-logging.md#daily-fingerprints-in-development-641) selects EU R2 only when audit storage settings are present in development. It reads retained evidence on a worker thread, checks every fingerprint in the existing scan and releases the database connection before publishing a signed advance. The next run recovers from uncertain writes by reading the full history. No separate timer or request-path call is added.

### Restart and failure validation

| Failure injection (isolated DB/mock provider) | Required result |
| --- | --- |
| Business transaction rollback | Neither mutation nor outbox survives |
| Same event enqueued twice | One row, caller transaction not poisoned |
| Worker crashes before send | Expired lease eligible for new claim |
| Worker dies after accepted send | Possible duplicate; stable ID when receiver supports it |
| Provider timeout/permanent refusal | Backoff or terminal failed, not false delivery |
| Deferral because module disabled | No attempt consumed |
| Concurrent workers | Only current lease token marks state |
| Dead ops event replay | Receiver respects stable id/sequence and replay marker |
| Next deadline lookup fails | Job visibly failing and retries ordinary interval |
| Economy idle and new work | Work wake correctly; no unnecessary periodic DB reads |
| Shutdown with pending jobs | Persistent work survives; transient work identified separately |

Boot/shutdown ordering and registered jobs in [server.py](../../backend/server.py); do not assume each in-memory job is durable or multi-instance leader-elected. `governance.flush` at shutdown also waits for log lines that are still on their way to the queue (#1499). Lines logged after it reach only the console. The server, the notification worker and the market worker stop their loops through `stop` in [job_loop.py](../../backend/core/job_loop.py) (#1539). In Python 3.11 `asyncio.wait_for` can drop a cancel that arrives together with its result, and the loop around it then carries on, so a shutdown that asked once could wait for ever. `stop` asks again every 5 seconds and logs the names of the tasks still running. A task whose clean-up takes longer than that is interrupted. Add a job's trigger, persistence, lock, retry, failure visibility, replay and recovery evidence to this reference in the same PR.

## Dedicated module contracts

[AI job and claim lifecycle](ai-processing-architecture.md); [Rewards outbox and ledger](rewards-architecture.md). See these source-depth references for module-specific configuration, state, APIs, concurrency and acceptance conditions.

## Notification layer on the outbox (#866, stage 1)

`backend/notifications/dispatch.py` registers the `notify.v1` outbox channel when the package is imported (server.py imports it with the admin routes, so every worker has it). Each queued row has a matching `notification_deliveries` row, written in the same transaction by `notifications.notify()`.

- **Waiting, not failing.** A message waits on `Defer` (15 minutes, no attempt counted) in four cases: dispatch is paused, an optional event's channel is off, the provider is suspended, or the provider is not configured. Saving settings or a passing check sets those rows' `next_at` to now and kicks the outbox.
- **Configuration errors suspend.** A wrong password, a TLS failure or a refused sender sets the provider's health to `needs_attention`. It logs one ERROR and one audit event, and makes everything else wait. Nothing is retried against the server until a check passes.
- **Held, not retried.** The handler commits `sending` before the adapter runs. Some outcomes may mean the provider has the message: an `uncertain` result, the outbox's 30 s deadline cancelling the send, an unexpected error, or a row found still `sending` by the next claim. Each is recorded `uncertain`, and the outbox row ends `failed` with `held: ...`. Only a failure proved to come before the point of no return goes back to `queued` with backoff.
- **One attempt count (#1038).** The outbox keeps the only count. While a sender runs, `notify_outbox.attempt()` gives the claimed attempt number (a context variable set in `_deliver`), and the delivery records that number when it moves to `sending`. A try that stops before `sending` still counts once, in both. When the outbox marks a row `dead`, it first calls the channel's `ON_DEAD` hook. For `notify.v1` that closes the delivery: a waiting one becomes `dead` (`outbox_gave_up`), and one caught mid-send is held `uncertain`. A failing hook is logged, and support is still emailed.
- **Retention.** `notification_delivery_purge` runs daily (job loop, shared schedule) and deletes delivery rows past `purge_at` (180 days) with one indexed range delete.
- **Feed ending (#1130).** `feed_ending_email` runs hourly on the shared schedule. While the layer is off it returns without reading anything. Otherwise it reads the open cars still in the live feed (only the fields the feed rule needs), keeps those whose feed ends within 24 hours, drops those already emailed for that end (one read of delivery ids), counts their active covers in one read, and queues one `feed_ending` email per car to its dealer. A car whose feed restarts gets one email for its new end. It reads in pages of 500, at most 20,000 cars a pass, and the next pass carries on where a full one stopped. Each email expires at the car's feed end and is checked again just before it is sent (`feed_ending.still_due`), so one that waited past a sale, relist or the end itself is skipped; the active-cover count it shows is read at that moment too.
- **Due work.** `notify_outbox.next_at` now has a `QUERY_INDEXES` B-tree, so the sweep's sorted due read no longer depends on the GIN index.

## Regional invitation storage at startup

[Startup](../../backend/core/startup.py) prepares password_resets before the service accepts invitation transactions. The request commits the new account and a one-time setup token together. Email dispatch follows commit and adds no recurring worker.

The outbox's older email rows (saved-search matches, weekly summaries, billing notices, the dead-notice alert to support) send through `send_email_now` and the provider chosen in the cockpit ([#1297](https://github.com/seantunley/tradeapp/issues/1297)). They get the provider's outcome in the outbox's terms (`send_email_queued`). Not sent (email off, paused or not set up, settings unreadable, a known non-submission, or a configuration error, which also suspends the provider and alerts once): retried, and dead after the tenth attempt. The nine waits before it add up to 11,010 s, about three hours, so an email never goes out days late. Refused: failed. An unknown outcome, the 30 s worker deadline or an unexpected error once the provider call has started: held as failed ("held: ..."), never sent again.

## Independent scheduler observations (#1192)

The Operations collector samples the existing job registry. Two distinct failing readings open an incident for the job. Two healthy readings and a later successful pass allow it to close. A gap in a job’s results resets its count. Other jobs keep their own counts. This changes neither the worker schedule nor its retry behaviour. For example, an overdue scan remains visible even when billing recovers.

## Legacy dealer link at startup (#363)

[Startup](../../backend/core/startup.py) links each legacy dealer with no dealership through `core/dealerships._ensure_dealership_for_user`, which re-seals the dealer's bound ID numbers in the same write. If one of them fails verification, that dealer is skipped: no dealership is created, the user id (never the value) is logged, and startup carries on with the next dealer. The dealer stays unlinked until staff repair the record; their own request gets a 409 asking them to contact support.

## Background photo uploads after a refusal (#1023)

A background photo upload refused with 429 or 503 and a `Retry-After` (or apiFetch's cooldown from one) stored nothing, so the app sends it again once that time has passed, at most twice, and only for a wait of 60 seconds or less. A session change or a photo the form let go stops the retry. Any other failure, including a lost answer, is never sent again; Submit sends the photo itself as before. No polling and no extra requests while the server is refusing.

## Vercel removed (#1265)

The running-cost refresh no longer reads Vercel's billing export: one less supplier call per daily refresh. The Operations console no longer polls a release list on the Infrastructure view.

## Alert centre and a switch for every push (#449, #1282)

A push notice queued with [notify_outbox](../../backend/core/notify_outbox.py) `enqueue(..., "push", ...)` also writes the dealer's alert ([alerts](../../backend/core/alerts.py)) in the same savepoint, keyed by the outbox key, so a duplicate enqueue adds neither. [send_push and send_push_gated](../../backend/core/notifications.py) record the alert before reading the switch; the [saved-search](../../backend/core/saved_searches.py) scan records once per car (`search:<car>`, where the car is its first version however often it is edited, #1499), whatever the dealer's switch says, and the sender records nothing, so its retries add nothing. Every push names the dealership its news is about (`dealership_id`) for the alert. The `_push` sender is unchanged: it filters by `payload.pref`, now set on every push but the rewards notices. [Start-up](../../backend/core/startup.py) copies a dealer's old `cover_outcome` email choice (off) to `cover_accepted` and `cover_lost` with two `update_many` calls that only fill unset switches, so later starts change nothing. Details: [notifications](notifications-architecture.md#alert-centre-built-449).
## Give cover make discovery (#1280)

[The make popularity worker](../../backend/core/make_popularity.py) registers as `make_popularity` through the [tracked job loop](../../backend/core/job_loop.py). Each active API process starts its first pass immediately in the background. After each attempt the loop waits 24 hours in normal mode or uses the shared daily wake in economy mode. The aggregate query has a 15-second timeout. A failed pass keeps the previous order and reports the failure to Operations. Login and catalogue requests never wait for the aggregate.

## List photo and sign-in tab order (#1275, #1276)

Cars made before the change get their list photo again once: `photo_store.refresh_list_photos` runs at start-up after the photo move, for cars whose stored photos include both Front and Front Quarter, from the Front Quarter display copy already stored (no original is read). Its row in `migrations`, `list-photo-front-quarter`, is a checkpoint: after each batch it keeps the last car scanned (`after`), the cars that failed (`failed`) and the running count (`cars`). A car that fails is logged; the next start retries only the failed cars and carries on from `after`, so no car that succeeded is read or encoded again (#1277 review). `done_at` is set when none is left failing. A car whose photo move failed until after the run was recorded gets its list photo made again by the move itself, on the start where the move succeeds (#1277 review). It runs in the existing start-up photo task, 20 cars a batch, off the request path.

## Draining notifications during bursts (#1302)

In a running server, the post-commit signal and the explicit delivery request wake the same tracked worker. Its event clears before each pass. A full batch asks for another pass immediately. The ordered cursor requests only the due batch and the idle check requests one time. Database leases still arbitrate across workers. A process without a registered worker retains immediate dispatch. Track age of the oldest pending notice, especially when a provider responds slowly. The test harness waits for outstanding fallback tasks before dropping its private schema.

## Push text on the phone (#1399)

When the outbox delivers a push, [push_direct](../../backend/push_direct.py) now sends a fixed label for what happened (never the event's own title, which may hold a dealer's text) and, if its link names a car, "On {reference}. Tap to see it." instead of one generic line (owner, 20 Dec 2026). That costs one projected read of the car's `reference` per push event, inside the same delivery pass; retries and backoff are unchanged. The message itself (who, how much) is still only stored as the push event.

A person's devices are sent to side by side, up to 20 at once, and all of them share 20 seconds of the 30 that the whole notice has (#1499). A device that hasn't answered by then is tried again on its own, and what was delivered is kept, so one slow provider no longer repeats the notice on a phone that already has it.

A notice's destination is checked again before it is sent. The fingerprint it was queued with may have been made with any key still listed in `FIELD_ENCRYPTION_KEY`, so a key change doesn't stop what was already queued (#1499).

## Worker separation and drain (#1304)

`TRADEAPP_SCHEDULES=replica` keeps request handling and governance but skips primary scheduled jobs. One owner handles periodic checks, retention and the collector. The external notification process drains the existing leased outbox and stops taking new claims on termination. Market search leases expire after 30 seconds and a late writer loses publication rights. Monitor each service separately.

## Push delivery after remote sign-out (#1444)

The [registration path](../../backend/push_direct.py) records the session handle when available. Signing out another device removes that family’s registrations before the transaction commits. Workers that select recipients after commit no longer see those rows. Delivery already handed to a provider cannot be recalled. Registrations made before session binding need a fresh registration for targeted cleanup.

## Ownership service hours (#1449)

The worker keeps the phase and next due time on each open hold. When hours change it revisits future work as well as due checks. A late callback can complete the request while the service is closed. The push outbox rechecks whether a cover remains open before attempting delivery again. See the [service calendar and checks](../modules/ownership-hours.md).

## Helpdesk notices (#1472)

The ticket transaction queues a helpdesk_email row per recipient. Staff devices get one helpdesk_push row per event, delivered with the other pushes and never held up by a slow email (#1562). Only visible support updates from another user generate dealer push alerts. The worker rechecks the role or dealership before sending. A public requester gets a generic status only. If no recipient can take a staff alert at queue time, the support mailbox receives its reference. When upgrading, run a compatible notification worker before accepting tickets. Inspect failed or held outbox rows before attempting a manual resend. See the [helpdesk reference](../modules/helpdesk.md).

## Job readings after a restart, and hourly retries (#1465)

[Job readings](../../backend/core/ops_jobs.py) live in the API process. A daily job used to read "unknown" from a deploy until its next run, up to a day later. A job with its own stored record of the last good run can now hand it back at start-up with `ops_jobs.restored`. Only the billing sync does so, from `billing_state`, and only when that run covers the latest 15:00 SAST slot. The call does nothing once the process has a reading of its own. The restored time is older than any incident handed over by the previous server, so it cannot close one.

The [running-costs pass](../../backend/core/running_costs/store.py) still claims each UTC date once. If a free reading failed, the book also stores when to try those services again: one hour later, at most twice a day. A server that finds the retry already taken does nothing. AWS Cost Explorer charges for each request and is never retried. The loop picks its next wake-up from its own copy of that time, so choosing it reads nothing from the database.

## Saved searches after an edit (#1499)

An edited car queues `saved-search-scan:<new version>` in the transaction that saves it, as a new car does. The scan skips a dealer who was alerted about an earlier version, or gave a cover on one, and points the alert they have at the current version. Its message rows are keyed by the car's first version, so a retry or a later edit adds none.

A message still waiting when its car is edited is sent about the current version: the sender follows `replaced_by_id`. While the edit is being saved it raises `Retry` and goes out with the next attempt. Before this change such a message was dropped.

One scan per edit reads the saved searches with alerts on once, on the worker, as for a new car. No timer or job is added.

## The car's own province (#1558)

The saved-search scan compares a search's province with the car's own first, and with its dealership's when the car has none. The scan already reads both records, so it makes no extra read. No job or timer is added.

## NOC alert jobs (#1468)

Two jobs compare the NOC panels with what administrators were last told. See [the rules](../modules/noc-status.md).

- `noc_alerts` reads Security, Billing and Running costs. It has the `activity` schedule, at most every five minutes, so in economy mode it runs only after a write, while the database is still awake from it.
- `noc_watch` reads Operations and Backups every 30 seconds. Its schedule is `always`, because it reads the operations store alone, which economy mode doesn't put to sleep. It starts only when `OPS_DATABASE_URL` is set.

A pass writes nothing while the open red problems stay the same. When one starts, grows, shrinks or ends, the decision is repeated under a transaction lock. The new state is saved and any message is queued in the same transaction, so two servers during a release can't both send one. The first pass after a start also reads which devices to ring if the business database is down later. Those devices are rung side by side too, up to 20 at once and within 20 seconds in all, each once: with the database down nothing can be queued to try again (#1499).

## Fewer database round trips (#1444)

[enqueue](../../backend/core/notify_outbox.py) still opens one savepoint, which keeps the caller's transaction alive when the event key already exists. The outbox row and the alert both join that savepoint instead of opening their own.

A new, raised, reduced or re-priced cover queues the owner's push in the cover's own transaction, and the alert is stored with it. The outbox worker reads the owner's switches and calls the push provider after the answer, and tries again if the provider fails. The key names the cover and its version, so a repeated request tells the owner once.

## A second saved-search scan with the first report (#1499)

A car is loaded before it has a Trust Report, so a saved search for cars with one could never match at the first scan. [Storing](../../backend/core/stored_documents.py) the owner's first Trust Report for a car now queues one more `saved_search_scan` row in the same transaction, keyed `saved-search-scan:<car>:report`. The key is the same for every edition of the report, so a car gets at most one such scan. It reads only the searches that ask for a report, and a dealer already alerted to the car isn't alerted again. Nothing polls for reports. The scan happens only where stored PDFs are on (`STORED_DOCUMENTS_ENABLED`).

[The scan](../../backend/core/saved_searches.py) sends nothing for a car whose dealership is switched off, and checks that again just before each message goes. It works out the condition word from the average of the scores in the same way as the Give Cover filter.

## The daily close of cars without an outcome (#1499)

`outcome_expiry` ([deals.py](../../backend/core/deals.py)) runs at each server start and every 24 hours after that. PostgreSQL picks the cars out on the light copy and returns only their ids. Each car is then closed in its own transaction, as the system actor `outcome-expiry`. The lists of outcomes still run the same close for their own cars. Two servers, or a page and the job, can run at once: the second finds the car already closed. The job fails, and Operations shows **Automatic closing of cars**, when the cars can't be read or any of them can't be closed. The others are closed first.

With 10,000 cars from 300 dealerships the read took 90 to 161 ms and returned 162 bytes for 25 cars. The pass that closed those 25 took 1.7 seconds, and the next one 90 ms. It grows with the cars that are priced and unanswered.

## Cars kept under their draft's key (#1499)

A server from before this change could keep a car under the key as its form sent it. Its Saved draft names another key, so a dealer
who sent the car again from there could load it twice. `submission_builder.keep_by_draft` changes such a car to its draft's key.

- **When.** Once per database, in the background after the server starts, and again ten minutes later for a car that the server
  being replaced still took. Then the row `submit-keys-by-draft` in `migrations` records it, and later starts read only that row.
  A server that stops before that starts over, which is safe.
- **Until then.** A new car sent from a draft that isn't found under the draft's key is also looked for under its form's key,
  among that dealer's own cars (`submission_builder.kept_as_sent`). So a car that the server being replaced took is known at
  once. When the row is there, each server reads it once and never looks again.
- **No new car until the older server has stopped.** The server being replaced may still be working on the first try when the
  second one arrives, and would save it under the other key afterwards. The hosting gives it 45 seconds to finish in
  development. So for 90 seconds after this server gets its first real request, it answers a new car with 503, the seconds left
  in `Retry-After` and a plain message (`submission_builder.outgoing_left`). Nothing is prepared or paid for, and the form stays
  as it is. A car already saved is still answered at once. After that everything the older server saved is there to be found.
  The hosting's readiness checks don't count as a request (`request_admission.first_request_at`). It also happens when no
  car is there yet, because the first one may still be on its way in. Once the row is there it never happens again. A restart in the first ten minutes repeats it. The hosting's overlap and draining time together must stay under
  90 seconds ([release steps](deployment-and-release.md#releasing-the-submission-keys-1499)).
- **After going back to an older server.** Delete that row before the newer version goes live again, so that the change runs again.
- **Which cars.** Only those with `idempotency_details`, because older keys never belonged to a draft. A car already loaded twice
  stays as it is, and so does its double.
- **What stays the same.** Its advert text and other results remain current, so nothing is paid for again. Each car is changed on
  its locked row.
- **Cost.** One read of the ids to change, 200 at a time, then one short transaction per car. It asks no supplier. Measured on 10,000 cars from 300 dealerships: 0.8 s when no car needs it and 6 s for 300 cars. The extra look for a new car takes about
  70 ms for the busiest dealer (486 cars). A new car from a draft pays it once, and only until the row is there.

## After the UX check of 25 December 2026 (#1536)

Messages these jobs send (undelivered notices, saved-search alerts, the weekly summary and push titles) spell the brand "TradeApp". Schedules, keys and retries are unchanged, so a job queued before the change still sends once.

## When a WhatsApp alert can't be sent (#1613)

The scan and the sender are unchanged: a WhatsApp alert is skipped when WhatsApp isn't set up or the dealer has no usable mobile number. [`whatsapp_off`](../../backend/core/saved_searches.py) now holds that check for both the sender and the saved-search list, so the app never offers a channel that sends nothing. It reads the settings and the signed-in user already loaded: no extra read and no call to WhatsApp.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Engineering configuration, implementation and operational verification expanded |
| 2026-12-09 | 3.0 | Expanded source-level contracts, exact configuration, failure and validation details |
| 2026-12-09 | 3.1 | Cross-referenced dedicated module contracts |
| 2026-12-13 | 3.2 | Added how old session rows are removed without a job (#714). Only that row was checked. |
| 2026-12-14 | 3.3 | Added the scheduled comparison contract for #641. Only this job was checked. |
| 2026-12-14 | 3.4 | Added the notification layer's outbox handler and purge job (#866, stage 1). Only this section was checked. |
| 2026-12-13 | 3.5 | Regional invitation storage at startup (#748). |
| 2026-12-14 | 3.6 | One attempt count for the outbox and the delivery log, and the `ON_DEAD` hook that closes a delivery when the outbox gives up (#1038). Only this section was checked. |
| 2026-12-15 | 3.7 | Described scheduled evidence comparison (#641). Review limited to this change. |
| 2026-12-16 | 3.8 | Separated job evidence and recovery from other tasks (#1192). |
| 2026-12-16 | 3.9 | Legacy dealer link at startup skips a dealer whose stored ID number fails verification (#363 review). |
| 2026-12-16 | 3.10 | Background photo uploads retry after a definite refusal (#1023). Only that section was checked. |
| 2026-12-16 | 3.11 | Vercel cost and release reads removed (#1265). Only this section was checked. |
| 2026-12-17 | 3.12 | One-time list photo refresh at start-up (#1275). Only this section was checked. |
| 2026-12-17 | 3.13 | The photo move makes the list photo again for a car moved after the run (#1277 review). Only this section was checked. |
| 2026-12-17 | 3.14 | The list photo run resumes from a checkpoint and retries only failed cars (#1277 review). Only this section was checked. |
| 2026-12-17 | 3.15 | Outside-sale invitations are claimed before their send and never sent twice (#991, #1277 review). Only the external dealer section was checked. |
| 2026-12-17 | 3.16 | Alert centre and a switch for every push (#449, #1282). Only this section was checked. |
| 2026-12-17 | 3.17 | Resend removed: emails sent at once go through the cockpit's email provider (#1297). Only this change was checked. |

## External dealer confirmations (#991)

The outside_purchase outbox channel carries a submission ID and a random request ID. The worker rechecks the active sale and destination before deriving the link signature. It sends through the provider an admin chose in Notifications, directly, so the link never waits in the queue. It first resolves the settings, from one read covering email and SMS, and the buyer's address; a failed read or a channel that can't send holds the invitation with no claim. Only then, right before the provider call, it claims the invitation on the sale record (`sending_at`). A refusal is final. Only a send the provider proved it never took releases the claim and retries through the outbox. A claim found on a later try means an earlier one was cut off after it may have reached the provider (a crash, the outbox's 30 s deadline, or a failed status write), so it counts as sent and the email is never sent twice (#1277 review). SMS runs after a user gesture and a committed quota claim, outside the database lock.

The daily access_request_retention job also deletes outside_limits rows whose newest attempt has left the rolling 24-hour window. This runs after the access request transaction and leaves email suppressions intact.

See the [outside sales reference](../modules/outside-sales.md) for the state transitions, controls and test evidence.
