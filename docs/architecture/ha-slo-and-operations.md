# HA service objectives, operating runbooks and decision register

## Development hosting on 31 December 2026

The Cape Town application host and private gateway remain a shared failure domain. An operator has to restore the recovery projects. A successful 03:15 SAST daily cycle can still leave nearly a day of work outside the archive. There is no measured public failover time. Treat old standby targets as design history.

[Current architecture, verification and recovery](../modules/aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Development monitor escalation (#1672)

The [uptime workflow](../../.github/workflows/uptime.yml) treats `renew` as a maintenance warning when live services and recovery checks pass. After three unsuccessful probes it identifies certificate renewal in the existing outage issue. Any simultaneous service or recovery failure changes the liveness header to `attention` and triggers a new issue update. The return to renewal alone is also a change. Identical reports remain quiet. Only a healthy development signal and successful checks on the other configured URLs close the incident. The HTTP liveness status stays independent of overdue maintenance.

## Earlier reference and implementation details

**Added in revision 2** (review of PR #39, issue #40, HA-R8). These are **definitions and targets, not commitments**.
No figure is promised to anyone until it has been measured in drills under agreed failure assumptions (brief 9).

## When recon lookup is unavailable (#1414)

Dealers can continue entering costs manually during an external outage. Check the local estimate route first. A pending lookup holds a two-minute claim. Failed lookups cool down for five minutes. Two or more corroborating sites can supply a provisional average during review. Single prices and vehicle checks wait for an administrator decision. See [recon estimates](../modules/recon-estimates.md).

## 1. How availability is measured

### Desktop workflow diagnostics (#1166)

Use Operations → Inspect to compare a workflow with the previous completed 15 minutes on the same server. Check the sample count before interpreting a change. A missing p95 or an unmonitored service cannot establish recovery. Check incident evidence separately and confirm external reachability. The diagnostic warning and critical pairs for each server workflow can differ from the shared API pair. Changing them affects the desktop comparison only. It does not adjust availability objectives, incident confirmation, notifications or the three wall displays. See the [Operations control centre](operations-control-centre.md) for the inheritance and reset contract.

| Term | Definition |
|---|---|
| Measured service | The public API hostname and the static web hostname, probed from **outside** the hosting provider. |
| Probes (HA-R15) | Every 30 s from three regions, at least two of them outside the hosting provider's network (for example Johannesburg, the EU and the US) **[CLIENT: monitoring provider]**. Each probe runs three journeys: **web** (load the web hostname's index and its main script bundle), **API ready** (`GET /api/health/ready`), and an **authenticated read** (a token check plus a test dealer's submission list). |
| Good minute | Every journey succeeds within 2 s from a majority of regions (at least 2 of 3), on at least 99% of that minute's probes. A failure seen from only one region is a probe-path fault: it is alerted, but the minute counts as good. |
| Availability | Good minutes ÷ counted minutes, over a calendar month. |
| Excluded | Scheduled maintenance announced 48 hours ahead (capped at 4 hours a month) and minutes when the monitoring itself was down. Excluded minutes are removed from **both** the numerator and the denominator, and listed in the monthly report. |
| Outage duration | From the first bad minute to the start of **sustained** recovery: five consecutive good minutes. A brief recovery inside an outage doesn't end it. |
| Latency objective | p95 under 500 ms and p99 under 1.5 s for API requests, excluding vendor-bound endpoints (report lookups, CarTrust), which get their own objective once measured. |
| Error budget | 100% minus the availability target. At the brief's 99.99%, that is about 4.4 minutes a month, which is not achievable with one provider and one region (see [ha-target.md](ha-target.md)). An interim target is set after a month of measurement. A budget that small can't be protected by paging after several bad minutes, so paging uses burn-rate alerts (section 2). |

The authenticated probe can't keep one long-lived token. Since #714 a token lasts one idle window (an hour for a dealer),
and the hosted server refuses a token with no session family. The probe must renew its session or sign in again.

### Interpreting Market timings (#982)

Compare catalogue read counts against wait counts to see how many concurrent requests shared a read. Source reads count actual fetches. A search can also hit a cache or return a link. These durations overlap, so use the endpoint duration for the overall service objective. Missing per-instance observations after restart indicate unknown history.

## 2. Thresholds and alerts

| Signal | Warn | Page | Owner |
|---|---|---|---|
| Synthetic probe failing | 1 bad minute | 2 consecutive bad minutes | On-call engineer **[CLIENT: named]** |
| Error-budget burn (HA-R15) | 6× the sustainable rate over 6 hours and 30 minutes | 14.4× over 1 hour **and** 5 minutes | On-call engineer |
| p99 latency | over 1.5 s for 10 minutes | over 3 s for 10 minutes | On-call engineer |
| Pool saturation | over 80% for 5 minutes | acquire timeouts occurring | On-call engineer |
| Replication lag (once a replica exists) | over 5 s | over 60 s, or replica unreachable | On-call engineer |
| Job lease not renewed (HA-05a) | 2 × TTL | 4 × TTL | On-call engineer |
| Invoicing paused (`BillingPaused`) | immediately | after 24 hours | Finance owner **[CLIENT: named]** |
| Catalogue unverified | immediately | after 24 hours | Operations owner **[CLIENT: named]** |
| Backup not completed | 26 hours since the last one | 50 hours | On-call engineer |

**Escalation:** warn notifies the team channel. A page goes to on-call, then to the engineering lead after 15
minutes without acknowledgement, then to the Client contact after 60 minutes **[CLIENT: names and channels]**.

### Investigating a slow minute (14 December 2026, #112 and #129)

In the [operator diagnostics](operations-control-centre.md), compare acquisition
timeouts with overlapping physical connection attempts and query p95 on the same
instance. A spike confined to `readiness` or a scheduled scanner warrants a separate
check of the `api` workload before attributing an outage to user requests. A cancelled
connection under a checkout timeout is one incident with two observations. Stale
events and an empty window provide no availability evidence. Keep these counters out
of the external availability calculation. A failed readiness check logs which part failed
and the type of a database error (#1576).

### Sign-in latency (#962)

Separate admission and account reads from password processing, session creation, audit writes and the public profile. Phase timings use the current instance's bounded histograms and exclude time a person spends entering a second factor. Use the endpoint total for overall latency. A slow phase is a diagnostic signal and has no effect on authentication policy.

## 3. Recovery objectives and how they are measured

| Objective | Initial target (from the brief) | Measured by |
|---|---|---|
| Application failover | under 30 s | Drill: kill the primary backend; time to the first good probe through the router |
| Database recovery (provider-managed) | under 5 min | Drill on a non-production branch: from forced compute restart to `ready` |
| Disaster restore (independent copy) | to be measured | Drill: restore the latest independent backup into a fresh database; time to `ready` with data checks passing |
| RPO | under 5 s where supported | A **write canary**: every 5 s a probe writes a row with an increasing sequence number and records each acknowledged number outside the database. After a failover or restore, RPO is the time of the oldest acknowledged number missing from the copy, not the newest one present, so a recent write can't hide older missing ones. Every acknowledged number up to the cut-off must be present. **The canary measures the data path, not financial RPO (HA-R18):** after any failover or restore, the acknowledged payment, refund, invoice and charge ids are reconciled against independent evidence (bank statements, provider message ids from the outbox, e-mail delivery records, vendor order ids), and every gap is listed. **For payments, the Client decides whether 0 is required (ADR-HA-1).** |

All four are **provisional** until two consecutive drills meet them.

## 4. Runbooks to write in HA-07 (contents required)

| Runbook | Must contain |
|---|---|
| `failover.md` | The ADR-HA-1 procedure: external fencing (credentials, network, session termination), position check, endpoint switch, integrity checks (unique rules, invoice ledger, wallet against ledger, payments against invoices), reopen. Decision authority and the manual override. |
| `failback.md` | Resynchronise, the same procedure in reverse, and reconciliation of transactions acknowledged during the failover window. |
| `backup-restore.md` | The independent encrypted native backups (`pg_dump -Fc` or the provider's export), schedule and retention, and a quarterly drill restoring one with `pg_restore` into a fresh database: integrity checks, the write canary, time to `ready`. Evidence recorded each time. The Mongo-export importer is a migration tool and is not used for DR (ADR-HA-5). |
| `incident-response.md` | Severity levels, roles, communication, immediate revocation of a compromised key (ADR-HA-7), POPIA breach notification steps and deadlines, and the post-incident review. |
| `object-storage-recovery.md` | Storage versioning and replication status, restore of deleted objects, and **reconciliation between database references and stored objects**: every referenced photo or PDF exists, and orphans are listed. A database backup alone does not restore files. |

### Regional invitation readiness

[Startup](../../backend/core/startup.py) prepares password_resets alongside the other tables used by transactions. This keeps an invitation request from borrowing another database connection for table creation while it already holds a transaction connection. Check startup logs and pool wait metrics if invitation traffic stalls.

Invitation and reset emails depend on the notification layer's email provider ([#1297](https://github.com/seantunley/tradeapp/issues/1297)). The regional invitation answers 503 while email can't be sent; a failed password-reset email is logged and not retried.

## 5. Cost and budget

Each infrastructure phase states its monthly cost before approval: replicas, the standby provider, backups,
monitoring and egress **[CLIENT: budget owner]**. A drill's cost is recorded with its results.

### Restricted database startup and daily evidence

For #365 and #642 the optional restricted runtime checks its own login, grants, required objects and audit guard before accepting work. If these checks fail, halt the rollout and keep the previous compatible release serving. Use the [owner job](database-architecture.md#separating-schema-ownership-from-runtime-access) outside the API. The existing daily verifier can [compare locked development evidence](audit-and-logging.md#daily-fingerprints-in-development-641). Check the last confirmed comparison, investigate incomplete reads or writes and escalate any confirmation older than 36 hours. Investigate any mismatch against separately preserved evidence. Preserve both histories immediately after a contradiction.

This runbook addition was checked against the proposed code on 14 December 2026. Hosting configuration and recovery timing require separate evidence.

## 6. Decision register

| # | Decision | Owner | Status |
|---|---|---|---|
| D-HA-1 | Primary region, and the DR copy's region (POPIA cross-border basis, processor terms) | Client | Open |
| D-HA-2 | Backup geography and retention | Client | Open |
| D-HA-3 | RPO for financial records (0 or bounded) | Client | Open |
| D-HA-4 | Neon plan capabilities relied on (HA, replicas, PITR window, independent copy) | Client + Engineering | Open: verify against the plan |
| D-HA-5 | Standby provider and traffic manager | Client | Open |
| D-HA-6 | Monitoring provider and on-call rota | Client | Open |
| D-HA-7 | Readiness policy: "degraded, not unready" for the catalogue and paused invoicing | Reviewer | Proposed (ADR-HA-6) |
| D-HA-8 | Interim availability target after a month of measurement | Client | Open |
| D-HA-9 | New collections for jobs, outbox and tokens | Client | Open |

## Notification provider suspension (#866, stage 1)

A configuration failure on the mail server or SMS account logs one ERROR (`notifications: <provider> suspended`) and records the audit event `notifications.provider_suspended`. Messages then wait, and are not lost. To recover, correct the settings in the cockpit and run "Check connection". Uncertain deliveries are not an availability signal: an admin settles each one from the provider's own log. A message the outbox gives up on logs `notifications: <id> closed after the outbox gave up`, shows `dead` (`outbox_gave_up`) in the delivery log, and emails support once, like any dead notice (#1038).

## How to interpret Operations alarms (#1043)

The map uses a single process's API minute, latest database probe and measured outbound destinations. Five- and fifteen-minute traffic windows include the running minute. Dealer workflow comparisons end at the last minute boundary. Compare clocks and server identities before attributing a delay to a dependency. A missing or partial interval is insufficient evidence of recovery.

The Worker panel reads a separate account-scoped dataset. Successful script execution does not establish origin success. A storage SDK failure can explain a slow report without changing the existing outbound alert inputs. Neither these new counters nor a slow dashboard query change readiness, uptime targets or paging thresholds. The independent collector continues while an administrator's screen is hidden.

## Reading the NOC wall (#1050)

Use the [wall](operations-control-centre.md#noc-wall-1050) to locate a problem, then verify its scope. The API plot covers this server and includes the current partial minute. Read the headline p95 from the last completed minute. Treat rates for incomplete windows as unavailable. Workflow latency needs at least 20 samples. Review the other instances and shared history before declaring a fleet-wide incident.

The Worker panel uses its own 15 completed minutes. A missing or delayed provider reading does not change readiness. The database trend collects successive round trips on the current instance and starts again when that instance changes. The dashboard alone cannot certify an availability objective. See the [recovery checks](disaster-recovery.md#interpreting-the-wall-during-recovery-1050).

## Development traffic comparison (#1155)

The Security NOC can show 15 minutes of Worker traffic alongside the previous 15 minutes. A rise to at least twice a baseline of 20 or more requests prompts investigation. It does not change availability, page the operator, or trigger failover. Compare the same minute with sign-ins and origin failures before classifying it. A screening refusal, a limiter failure and a Worker execution error measure different outcomes.

The two Worker sources share a 60-second cache per API process. A provider interruption cannot veto application readiness. Economy mode reuses a good readiness answer for six hours, only where `APP_STAGE` is development (#1577); production asks the database as before, even if the economy flag is on. Missing intervals remain gaps. [Production activation](deployment-and-release.md) requires separate hostname verification.

## Interpreting security readings (#1053)

The security wall reports application evidence separately from sampled zone analytics. A late or denied feed cannot establish normal operation. Look at application availability, dealer workflows and origin errors separately when an HTTP DDoS signal appears. Compare identical UTC intervals, host filters and caps before drawing traffic conclusions. If a source repeatedly times out, measure the existing query plan and resource pressure before tuning. The four-second provider deadline and 4.5-second local deadline run concurrently.

See the [Security NOC implementation and activation guide](../modules/security-noc.md). Hosted verification remains open under #1057.

## Interpreting slow traffic (#1060)

Use the [collector](../../backend/routes/operations.py) for incident counts. The NOC separates products for diagnostics, while the alert evaluator counts all HTTP attempts to Kredo together, including token rejections and retries. Distinct complete five-minute blocks still govern opening and clearing a gateway incident. Successful traffic to a separate supplier host cannot clear it.

The [source grade](../../backend/core/ops_workflows.py) still uses the configured API thresholds. The map displays **Slow** when p95 crosses a warning or critical threshold while the error rate stays below its warning level. The indicator keeps the original severity. A failing configured probe or an error-driven grade on a contributing platform or webhook prevents a latency-only label. Paging thresholds and confirmation rules are unchanged.

For a small window, inspect the request count first. With 38 observations, the 37th ordered duration determines the nearest-rank p95 before histogram approximation. Compare the five route maxima with their HTTP status and SAST times. A maximum by itself cannot identify the request at p95 or distinguish time in a database from time waiting on an external service. Correlate the times with API logs and traces for that instance.

## Billing reading health (#1066)

An intentionally disabled billing module shows off. The wall distinguishes missing worker evidence from a reported failure, flags stale readings and stops automatic retry after an unavailable response. The enabled summary normally refreshes 60 seconds after a successful read. Manual economy mode and fixed registers make no repeated reads. See the [Billing NOC reference](../modules/billing-noc.md) for the detailed contract.

## Email acceptance and alerts (#1141)

The Email tile reflects the worst active send provider or failed connection check. A known recipient or message refusal counts as an answered call and contributes no provider failure. A configuration problem, throttling, a timeout or an invalid acknowledgement counts as a failure. Check the notification log for the reason and provider suspension state. The current window can turn red on a small sample. The collector evaluates each provider separately over complete five-minute blocks using the existing error threshold and gate of 20 calls or five failures. A successful check cannot clear a send incident. Idle traffic provides no recovery evidence. These are source rules from `4490e8f` plus #1141, verified with simulated requests only.

## Continuity measurement (#1158)

Record source capture, confirmed upload and successful restore independently. A daily copy older than 26 hours or a missing restore after 90 minutes is a failed reading. The Operations collector uses the existing confirmation rules for P2 incidents and a three-minute evidence cache. Track the first successful authenticated standby read and first successful primary read separately. A passed routing fixture or archive rehearsal cannot establish the full service availability objective.

See [development recovery](../modules/development-recovery.md) for configuration, verification and rollback.

## Backup alert interpretation · #1168

Backup point age and task duration have separate thresholds from web service health. Two distinct observations feed the existing incident mechanism. A stale collector is surfaced separately from a missed snapshot. The isolated restore timer is evidence for one job and excludes client cutover, data reconciliation by staff and rollback decisions. It does not establish an end-to-end recovery time commitment.

[Backup NOC implementation and activation](../modules/backup-noc.md) covers this change against the #1164 base. This is source evidence for the development PR only.

## Frontend archive incidents (#1176)

Use the Cloudflare gateway probe for public availability. Use the AWS archive report and matching verification digest for frontend recovery. The retired deployment inventory no longer supplies observations or clears an incident. If the gateway works while the archive fails, investigate the archive job before considering a rollback.

Track frontend copy failures and restore test failures separately (#1294). The collector reads both reports every 15 minutes. Two successful archive readings can resolve the copy incident while Backup still requests a test for the new release. An absent or mismatched test provides no recovery evidence for a failed restore test. During server handover, use the last observation time and shared Backup diagnostics to distinguish an earlier report from a new failure.

The recovery collector checks S3 request metrics every five minutes when a filter is configured. A successful query with no samples can occur after activation or during quiet periods. Check the filter name, last collection time and AWS reporting interval before diagnosing a failed copy. Storage samples arrive daily. The last retention scan is a separate inventory with different accounting.

Every 15 minutes the development collector reads the frontend reports. Operations accepts two distinct observations up to 30 minutes apart, allowing polling delays. Longer gaps start a new count. A drill-only warning has no effect on the health of the stored release.

## Job health across replicas (#1192)

For a local job compare success with the failure observation time, even if publication waited on another replica. For a replacement, keep the shutdown handover time as the boundary.

One healthy replica cannot clear a peer’s failure while the peer is still reporting. The job recovery check runs inside the existing Operations lifecycle transaction. A handover without a named successor can cross hosts only with a single remaining report and fresh success for each affected job. In a multi-replica rollout, ambiguous handovers stay open for operator review. A cleared billing sync reports the job outcome alone. Assess payment processing and provider uptime separately.

## Migration readiness and the serving deployment (#1103)

A failed migration prerequisite is reported in deploy logs. When the database and owner record are writable, the restricted pre-deploy check records the refusal for Operations > Database to display through the still-serving instance. Read the timestamp alongside the most recent passing deployment. A recorded success belongs to the shape and check that produced it.

## Interpreting latency at low volume (#1255)

For fewer than 20 calls the nearest-rank p95 is the maximum. `backend/routes/operations.py` counts samples over the configured critical latency using the same approximate buckets. One or two such requests in that minute stay visible in amber. With at least five requests and three slow calls, normal incident confirmation applies. From 20 requests the p95 rule applies as before. The independent server error rule remains active. Use the slowest route and workflow views to investigate a repeatedly slow low-volume endpoint even if the API as a whole has no incident.

A supplier with fewer than five calls in five minutes can still close its incident: its good calls are added up until there are five with none failed in between, over at least two readings (#1499). An API incident left by a clean shutdown closes on the replacement server's own good readings, from five minutes after the hand-over, when no other server is reporting. A background loop that missed its stop request used to leave the old server waiting until the host ended it. It is now asked again every 5 seconds (#1539).

## Operator fixes and single-process state (#96)

Kill switches take effect in the process that receives the action. A switch is also stored and read at start-up, so a restarted or replacement process keeps it. A second replica would not see a switch change until its next start. This is another reason to keep one API replica (see the per-process counters in bot protection). Manual address blocks are stored in the same way, and with shared limits on they hold on every replica at once, as releases and unlocks do (#1499). Restarts and rollbacks are done on Railway; the console only links there.

## Vercel removed (#1265)

The uptime workflow probes `UPTIME_WEB_URL` as set (the development gateway); its guard for the retired Vercel address is gone. The Operations catalogue no longer has the Vercel "Web deployment inventory" service.

## Alert centre and a switch for every push (#449, #1282)

Alert reads are signed-in GETs on `alerts` (at most 30 rows, or one count). They run once per app start, return to the front, push or panel open; nothing polls them. Every push notice writes one small row in its own transaction, so a missing `alerts` table would fail those writes: the pre-deploy migration check refuses a build until the owner job has made it. [Start-up](../../backend/core/startup.py) runs two small `update_many` calls for the old `cover_outcome` choice. The outbox ([notify_outbox](../../backend/core/notify_outbox.py)) and its retry rules are unchanged. Details: [notifications](notifications-architecture.md#alert-centre-built-449).
## Give cover make discovery (#1280)

A [make ranking](../../backend/core/make_popularity.py) failure can leave Most traded absent or stale. Inspect `make_popularity` in Operations for the last attempt, last success, error and scheduled next pass. Check database latency if the query times out. Each active process retains its previous ranking until a successful refresh. Replicas can have different refresh times. Both the catalogue and the saved choices remain usable.

## List photo and sign-in tab order (#1275, #1276)

Cars made before the change get their list photo again once: `photo_store.refresh_list_photos` runs at start-up after the photo move, for cars whose stored photos include both Front and Front Quarter, from the Front Quarter display copy already stored (no original is read). Its row in `migrations`, `list-photo-front-quarter`, is a checkpoint: after each batch it keeps the last car scanned (`after`), the cars that failed (`failed`) and the running count (`cars`). A car that fails is logged; the next start retries only the failed cars and carries on from `after`, so no car that succeeded is read or encoded again (#1277 review). `done_at` is set when none is left failing. A failure leaves that car's earlier list photo in place and is logged; nothing on the request path waits for it.

## Interpreting compact Operations reads (#1302)

An empty client_performance.rows array on a wall or client_timings=false request is intentional. It cannot establish that the service is idle or healthy. Read Performance detail for the local timing distribution and keep the instance identifier with it. Continue to verify availability independently of the optional client sample.

## Capacity before multiple API instances (#1302, proposed)

Treat one API process as the current boundary for admission, change signals and several caches. Scaling CPU and memory can help rendering or hashing. It cannot coordinate independent processes. Verify these changes in an isolated deployment before routing traffic across instances.

1. Run market reads through one logical dispatcher with shared per-site concurrency, hourly budgets, backoff, key deduplication, cancellations and a deadline. Use a short-lived, shared result cache only for permitted public fields. Keep comparison and vehicle access in the API. Load shed on loss of coordination. Never bypass a site's refusal.
2. Use a shared store for read limits, threat windows, change versions and revocation signals. Retain durable claims, fencing and idempotency for billable work in PostgreSQL. Validate one outcome after retries, worker death and completion on another instance.
3. Keep the API stateless for list pages. Use stable cursors and a compact indexed list representation, followed by authorised image reads for the visible page. Test personal ordering, redo priority, filter changes, skipped and repeated IDs, and grant revocation. Keep dashboard totals independent of the loaded page.
4. Reserve separate bounded capacity for interactive requests, hash work, PDF rendering, provider jobs and scheduled copies. Budget connections as replicas × workers × pool size plus separate workers, maintenance and operator reserve. Measure pool queue time before changing that budget.
5. Rehearse 200 visits spread across a workday, 20 arrivals together and an exceptional 200-way burst. Include slow sources, uneven dealers, cold caches, real-sized images and a worker restart. Compare p50, p95, errors, refusals, incomplete results, bytes and unit costs. A second instance must not double supplier allowances, miss a logout or expose another dealer's data.

## Readiness and service presence (#1304)

Readiness checks an expiring shared write when configured. The result is shared for two seconds within an event loop. Worker heartbeats use a separate thirty-second expiry. A healthy API can coexist with a dead outbox consumer. Alert on missing expected workers, retained reservations, aged deliveries and sustained pool waits. Only one scheduling owner is supported. Failover requires explicit fencing.

## Separating index pressure from source waits (#1306)

Track the proportion of fresh hits, older answers, expired observations, misses and read errors. A timeout in the local store is an uncertain miss. Consult existing shared status only so database saturation cannot trigger an outbound surge. Reconcile worker health with new observation timestamps.

## Read and display performance (#1444)

The remediation operator list now requests a bounded page of 50 matches. A failed text-sort eligibility check retries with the general cursor. Both paths use the existing connection pool and retain the same operator eligibility filter.

## Ownership service hours (#1449)

A closure moves waiting submissions into the scheduled count. During an open window, overdue counts active checks whose due time has passed. Compare that count to processing volume. Average time includes overnight waits, so a longer average after a weekend can coincide with zero overdue checks. See the [service calendar and checks](../modules/ownership-hours.md).

Two findings ask for a person (#1499). `ownership_order_unknown` means that an ownership order was sent and never answered, so a dealer is waiting and can't order it again. `ownership_report_unmatched` means that a paid report arrived for no known order. Each is raised once, with one email to support, and is settled under [Ownership History](../modules/ownership-hours.md#settling-an-unconfirmed-order-1499). Several unknown orders within minutes point to a supplier or network fault, not to single orders.

**Automatic closing of cars** is a daily job (#1499). When it fails, the cars it couldn't close stay open for covers past their time. The system log names each one. The next pass, or opening the outcomes list, tries them again.

## Support queue signals (#1472)

New and open tickets are overdue 24 elapsed hours after their latest visible update. Internal notes leave that deadline alone. A foreground agent checks a single server timestamp once per minute. A change prompts a refresh without overwriting the typed reply. Investigate notification failures in the existing outbox and reconcile uncertain issue submissions by number. These are support indicators and carry no contractual availability guarantee. See the [helpdesk reference](../modules/helpdesk.md).

Staff also get a push about new tickets, replies and assignments (#1562). It is a help, not the record: a device can be off, unregistered or switched off, and the queue and the email still show the ticket. Look for undelivered ones in the outbox under the channel `helpdesk_push`.

## Fewer database round trips (#1444)

When a cover is placed or its price changes, the owner's alert, push and email are committed with the cover and its audit entry. If the server stops right after its answer, the next worker still sends them. A slow push provider no longer adds to the time an agent waits, so it no longer shows in that endpoint's timings.

The [security overview](../../backend/routes/security_ops.py) reads its findings and the locked or held accounts in two statements, whatever the period chosen. The [ownership panel](../../backend/routes/operations_ownership.py) reads only cars with a waiting report or one completed today. Its list of dismissed reports is at most 20 rows, read with the unmatched ones when the panel opens and never polled (#1614). Its search still passes over every completed ownership report, so watch its time as that number reaches the thousands. The admin queue, its counts and the admin's outcome counts still read a small part of every car. They grow slowly with the number of cars, and a slow rise there is expected rather than a fault. The start-up check for ownership reports to derive again no longer reads every car, so a restart puts no lasting load on the database.

## After the UX check of 25 December 2026 (#1536)

[Inbound request counting](../../backend/core/ops_inbound.py) recognises the phone app by "TradeApp/" and the older "TradeAPP/", so its figures don't break while both versions are in use. Targets and alert rules are unchanged.

## Revision history

| Date | Change |
| --- | --- |
| 2026-12-16 | Document low-volume latency interpretation and error coverage. (#1255) |
| 2026-12-16 | Separated frontend uptime, recovery evidence and storage telemetry (#1174). |
| 2026-12-15 | Continuity measurement for development (#1158). |
| 2026-12-14 | Added interpretation of optional Market measurements (#982). Only this guidance was checked. |
| 2026-12-14 | Added interpretation of the sign-in stages (#962). Only this guidance was checked. |
| 2026-12-14 | Added the notification provider suspension signal (#866, stage 1). Only this guidance was checked. |
| 2026-12-14 | Added the signal for a message the outbox gives up on (#1038). Only this guidance was checked. |
| 2026-12-14 | Service health and analytics window boundaries (#1043). Only this change was reviewed. |
| 2026-12-14 | Reading scope, sample sufficiency and freshness on the NOC wall (#1050). Only this change was reviewed. |
| 2026-12-14 | Interpreting security readings (#1053). Review limited to this change. |
| 2026-12-14 | Latency-only source grades and incident triage (#1060). Review limited to this change. |
| 2026-12-14 | Billing reading health (#1066). Review limited to this change. |
| 2026-12-15 | Added daily evidence monitoring (#641). Review limited to this change. |
| 2026-12-15 | Postmark acceptance, message refusals, connection checks and alert thresholds (#1141). Scoped review. |
| 2026-12-15 | Added development Worker traffic interpretation (#1155). |
| 2026-12-15 | Backup alert interpretation (#1168, scoped review). |
| 2026-12-16 | Document frontend backup incident timing (#1176). |
| 2026-12-16 | Documented who may confirm a recovered job (#1192). |
| 2026-12-16 | Operator fixes are per process; one replica (#96). |
| 2026-12-16 | Uptime and catalogue without Vercel (#1265). Only this section was checked. |
| 2026-12-17 | One-time list photo refresh (#1275). Only this section was checked. |
| 2026-12-17 | The list photo run resumes from a checkpoint and retries only failed cars (#1277 review). Only this section was checked. |
| 2026-12-17 | Frontend copy and restore test incidents are tracked separately (#1294). Only this section was checked. |
| 2026-12-17 | Alert centre and a switch for every push (#449, #1282). Only this section was checked. |
| 2026-12-17 | Resend removed: emails sent at once go through the cockpit's email provider (#1297). Only this change was checked. |


## Private cost dashboard · #1169

[The collector](../../backend/core/running_costs/store.py) claims a UTC date under the owner lock before external calls, then releases it. Each supplier has a separate timeout. Claiming first limits duplicate paid requests when replicas restart. A crash can skip the rest of a day. A free reading that failed is tried again an hour later, at most twice a day, by whichever replica claims the retry first (#1465). Inspect job health, source state and the last reading time independently. Automatic prices expire after 36 hours without any check. While checks run but fail, the last good price stays for seven days and is marked as older. Token and paid supplier counts share bounded background batches (#1465). Counting happens after the supplier has answered and never delays or fails the call. Each replica adds its own batch under the owner lock, so the counts add up. The owner lock serialises month closure with daily readings and budget edits. Shutdown drains the worker before the database closes. Check application warnings for lost counters. See the [running costs reference](../modules/running-costs.md) for the data flow, controls and verification steps.

## Warning before the development copy (#1286)

The [collector](../../backend/core/backup_monitor.py) uses a durable claim for the quarter hour starting at 22:45 UTC, ahead of the 23:00 UTC copy. This is 00:45 and 01:00 SAST the following day. It also checks on first collection, after a changed owner preparation timestamp and at least every six hours while running. Unhealthy catalogue results retry after fifteen minutes. A failing daily check gets one additional confirmation five minutes later so Operations can observe two distinct failures before capture. The collector checks the owner marker at most hourly, leaving idle database compute time to sleep. A migration can take about an hour to appear here. The restricted owner-job follow-up and manual checks remain immediate. If the copy schedule changes, adjust the preflight window with it.

The reader check and the vault report have independent findings, timestamps and acknowledgements. A stale or unavailable reader check cannot mask a failed copy, degraded restore or ageing point. Only a fresh failed vault receipt with a matching job, stage and timestamp within one minute suppresses the duplicate worker finding. Monitor the heartbeat separately. A manual reading never advances it. Unknown evidence must be investigated even if a previous restore passed.
