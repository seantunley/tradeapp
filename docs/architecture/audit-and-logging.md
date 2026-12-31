# Audit, logging and evidential integrity — engineering reference

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference v3.0 — 2026-12-09.** Code baseline [7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). The detailed implementation guide below supplements the original design narrative retained at the end; current source takes precedence over historical wording. No business rows inspected or verification job executed. Live Neon metadata in [catalog](neon-live-catalog-2026-12-09.md); [data lifecycle](data-governance.md); [operations](operations-control-centre.md).

## Give Cover vehicle details (#1454)

The [detail screen](../../mobile/src/redesign/give/useCarDetail.ts) sends a view only after receiving the matching vehicle for the current opening. A local draft has no write path. The [database test](../../backend/tests_docstore/test_cover_opening.py) enables the governance hook, checks that the detail GET creates no view, then verifies a single view row and audit entry for repeated explicit requests. A stale submission returns 409 without an offer.

## 1. Architecture and event guarantees

```mermaid
flowchart TD
 R[HTTP request] --> M[Governance ASGI context]
 M --> A[Auth dependency sets actor]
 A --> W[Domain service]
 W --> T[Docstore transaction]
 T --> D[(Business record)]
 T --> H[Audit hook]
 H --> E[(audit_events)]
 W --> N[Named business event]
 N --> E
 M --> E
 J[Job or maintenance script] --> T
 L[Python and client errors] --> B[Bounded log writer]
 B --> S[(system_logs)]
 E --> C[Seal chain and checkpoint]
 C --> V[Snapshot verifier]
 E --> SC[Commit-horizon scans]
 S --> SC
 V --> SC
 SC --> F[(audit_findings)]
 F --> O[Notification outbox]
 O --> U[Admins and extra recipients]
```

| Evidence source | Guarantee and boundary |
| --- | --- |
| Docstore writes | Audit hook entries in same DB transaction for audited changes, rollback together; construction failure produces degraded stub, not full history |
| Collection drop | Always summary entry, including excluded collections |
| Named business events | Every event that names a change is in SAME_TRANSACTION and enforced by emit (#326); sign-outs, reports, exports and views are best effort, each with its reason in NO_CHANGE_TO_COMMIT_WITH |
| HTTP audit | Non-GET/HEAD/OPTIONS, GET export/document and 401/403, path starts /api; /api/client-errors excluded intentionally |
| Sensitive reads | Specific named view types, deduplication and retry; best effort after content available |
| Origin, body, cookie refusal | Counted before audit middleware; not each a full request event |
| System logs | Bounded process-local buffering, retry and loss counters; not transactional with business changes |
| Audit seals | Asynchronous tamper evidence, not synchronous prevention |
| Log scans | Detect patterns and coverage gaps; no guarantee of absolute completeness or legal compliance |

Sources [governance.py](../../backend/governance.py), [business_events.py](../../backend/core/business_events.py), [audit_integrity.py](../../backend/core/audit_integrity.py), [log_scans.py](../../backend/core/log_scans.py), [audit_reports.py](../../backend/core/audit_reports.py), [governance API](../../backend/routes/governance.py), [docstore](../../backend/docstore/).

## 2. Event schema and correlation

Physical tables are docstore collections (seq, _id, raw, doc, raw_only); audit_events/system_logs additionally txid stamped by insert trigger. Logical entry from _entry: id UUID, at UTC ISO, event collection.op, collection, op, actor_type/id/name/email/role, actor_dealership_id, request_id, method, path, ip, user_agent. Event-specific fields include entity_id, dealership_id, summary, changes, document, changed_fields, count, entity_ids, bulk_id, per_record, values_not_kept, details, error. txid physical column and seq are distinct from event time, event ID and request ID. User agent capped 300; middleware accepts incoming X-Request-ID or creates 16 hex characters; correlation is not identity or trusted authorization. Request metadata carried by contextvars mutable dict, auth and partner dependencies set actor; jobs/scripts set system actor. X-Request-ID added on response start; unhandled error before start returns 500 reference, logs exception; errors after response begins cannot replace sent response. Query redaction on audit request; body not recorded by middleware. Duration measured monotonic. Correlate request audit, data changes and logs by request_id; record history by collection/entity_id, not a cross-tenant public lookup.

### Coverage exceptions (actual source)

NOT_AUDITED = audit_events, system_logs, trash, audit_seals, audit_seal_checkpoint, audit_findings, log_scan_known_errors, log_scan_state, log_scan_pending, counters, public_valuation_ratelimit, public_valuation_ocr_ratelimit, partner_api_rate, login_failures, security_events, tu_lookup_log, auth_challenges, cartrust_callback_deliveries, catalogue_previews, market_listings, market_searches. These have separate state/evidence mechanisms; absence of ordinary write hook evidence is intentional, not proof they are untracked everywhere. Drop still always audited. ignored bookkeeping fields pdf_cache_etag, pdf_cache_url, updated_at, wallet_updated_at, last_seen_at, last_active_at, reward_redeem_lease, list_until; only these changed -> no substantive change entry. stored_documents.stored omitted (PDF bytes). Audit change hook also schedules post-commit live_changes invalidation for watched collections, users, dealerships and groups; never publish uncommitted state.

Bulk threshold >50 pairs: summary with count, first 20,000 entity IDs and changed fields. Bulk insert summary only; updates/deletes retain individual before/after entries with bulk_id unless vehicle_specs reference replacement or >20,000 records, then explicit summary-only/per_record false and values_not_kept where applicable. Single update changes field -> [old,new], excludes _id/bookkeeping; insert/delete sanitized document. Do not use audit as complete restoration source. Mixed dealership bulk not attributed to one dealer. Audit construction error stub and health.degraded_entries are detectable losses of detail.

### Privacy and sanitization

sanitize recursively redacts sensitive key matches (password, secret, token, authorization, cookie, otp, jti, api key, private key, hash, ID numbers, bank account, disc, vendor owner ID patterns). Depth >8 replaced; lists first 200 plus count; bytes only length; strings >2,000 characters first 200 plus original length. JSON-like string parsed and sanitized up to 1,000,000 characters; malformed or oversized key-bearing JSON-like text withheld. Log redaction separately masks bearer/URL/credential/contact/token-like text. This is defense in depth, not proof every sensitive value in arbitrary free text is recognized. Historical scrub SEC-03 rewrites older users/dealerships entries through audit maintenance and marks sec03_scrubbed; failures warn and remain unmarked for retry. Never send private raw logs or exports to public Git.

## 3. Named business event catalog

Generated here from the EVENTS dictionary at baseline; SAME_TRANSACTION column reflects explicit set, not inference about all call sites. Event categories/meaning preserved. Existing named events outside the dictionary may be recorded by other governance paths; this is not a complete set of all possible audit.event values.

| Event | Family | Meaning | Written in the change's transaction |
| --- | --- | --- | --- |
| cover.cancelled | Covers | A vehicle condition change cancelled a standing cover | Yes |
| cover.placed | Covers | An agent placed a cover on a car | Yes (#326) |
| cover.raised | Covers | An agent raised their cover | Yes (#326) |
| cover.reduced | Covers | An agent reduced their cover | Yes (#326) |
| cover.renewed | Covers | An agent renewed or re-saved a cover at the same price | Yes (#326) |
| cover.accepted | Covers | The owner sold the car to this cover's dealer | Yes (#326) |
| cover.declined | Covers | An agent declined to cover a car | Yes (#326) |
| submission.created | Submissions | A dealer submitted a car | Yes (#326) |
| submission.vin_mismatch | Submissions | A car was submitted although its VIN points to another make, model or year | Yes (#326) |
| submission.resubmitted | Submissions | A dealer withdrew a car, edited it and submitted it again | Yes (#326) |
| submission.deleted | Submissions | An admin moved a submission to the trash | Yes (#326) |
| submission.condition_updated | Submissions | The submitting dealership updated condition or reconditioning | Yes |
| submission.deal_recorded | Submissions | The owner recorded the car's outcome | Yes (#326) |
| stock.transferred | Stock | A car was moved into stock | Yes (#326) |
| stock.returned | Stock | A car was moved out of stock | Yes (#326) |
| stock.sold | Stock | A stock car was marked sold | Yes (#326) |
| report.ordered | Reports | A paid vehicle report was ordered | Yes (#326) |
| user.created | Users and dealers | A user account was created | Yes |
| user.changed | Users and dealers | An admin changed a user's details | Yes |
| admin.dealer_password_reset | Users and dealers | An admin reset a dealer's password | Yes |
| user.activated | Users and dealers | A user was allowed to sign in | Yes |
| user.deactivated | Users and dealers | A user was stopped from signing in | Yes |
| user.archived | Users and dealers | A user was archived | Yes |
| user.restored | Users and dealers | An archived user was restored | Yes |
| user.deleted | Users and dealers | A user was moved to the trash | Yes |
| user.moved | Users and dealers | An admin moved a user to another dealership (#1612) | Yes |
| user.permissions_changed | Users and dealers | A user's permissions or pricing-agent status changed | Yes |
| dealership.created | Users and dealers | A dealership was created | Yes |
| dealership.changed | Users and dealers | A dealership's details changed | Yes |
| account.deleted | Users and dealers | A user deleted their own account | Yes |
| account.delete_refused | Users and dealers | A wrong password when deleting an account (#1459) | Yes |
| application.accepted | Users and dealers | An admin accepted a dealer application and created its accounts | Yes |
| application.declined | Users and dealers | An admin declined a dealer application | Yes |
| application.reopened | Users and dealers | An admin reopened a declined dealer application (#1612) | Yes |
| application.info_requested | Users and dealers | An admin asked a dealer applicant for more information (#724) | Yes |
| application.info_received | Users and dealers | A dealer applicant replied with the information asked for (#724) | Yes |
| dealership.document_removed | Users and dealers | An admin removed a verification document from a dealership | Yes |
| partner.client_created | Partner API | A partner API client was created | Yes |
| partner.key_rotated | Partner API | A partner API key was replaced | Yes |
| partner.client_revoked | Partner API | A partner API client was switched off | Yes |
| partner.client_changed | Partner API | A partner API client's settings changed | Yes |
| rewards.granted | Rewards | An admin granted reward points | Yes |
| rewards.redeemed | Rewards | A dealer asked to redeem points | Yes |
| rewards.fulfilled | Rewards | An admin fulfilled a redemption | Yes |
| rewards.rejected | Rewards | An admin rejected a redemption | Yes |
| auth.password_reset_requested | Sign-in | A password reset was requested | Yes (#326) |
| auth.password_reset | Sign-in | A password was reset with an e-mailed link | Yes |
| auth.password_setup | Sign-in | A new dealer set their first password with the welcome email's link (#1130) | Yes |
| auth.logout | Sign-in | A user signed out | No: named also when nothing changes |
| audit.report_run | Audit and logs | An admin ran an audit or log report | No: a read |
| audit.exported | Audit and logs | An admin exported audit entries or log lines | No: a read |
| viewed.user_details | Views | An admin opened a user's, dealer's or dealership's details | No: a read |
| viewed.audit_trail | Views | An admin read the audit trail | No: a read |
| viewed.system_log | Views | An admin read the system log | No: a read |
| viewed.paid_report | Views | Someone opened a paid vehicle report | No: a read |

Events that nothing writes any more are in RETIRED, so old entries can still be filtered; `submission.declined` joined them when the admin's "Cannot Offer" was removed (#1614).

business_events.change() supplies transaction for required events; emit checks transaction and refuses misuse. Since #326 every event that names a change is in SAME_TRANSACTION. Only the events in NO_CHANGE_TO_COMMIT_WITH (sign-out, reports, exports, views), each listed with its reason, are written outside a transaction and follow the retry buffer; a test checks the two lists cover EVENTS. For sensitive views VIEW_REPEAT_S=600, VIEW_SEEN_MAX=10,000 per process. Hash canonical actor/event/record/filter/report identity to first 32 SHA-256 hex. Same key concurrent callers wait on write outcome, memory fast path, DB first sighting query best effort across instances; duplicate possible, never assert exactly-once. q and unknown filter text retained only length, allowlisted shaped values only. Key pseudonymous, not anonymous. Failed read/build not view; write best effort does not deny authorized access.

## 4. Cryptographic chain and maintenance

```mermaid
flowchart LR
 A[Canonical entry excluding storage _id] --> D[SHA256 entry digest]
 D --> C[Chain signature with previous chain and entry id]
 P[Previous seal] --> C
 C --> S[Signed seal incl maintenance flags]
 S --> H[Signed checkpoint]
 H --> V
 X[Optional locked development history] -.-> V
 S --> V[Repeatable-read verifier]
 A --> V
 V -.->|Verified signed advance| Y[Conditional R2 append and read-back]
```

| Seal field | Contract |
| --- | --- |
| _id/id | Audit entry id |
| entry_seq | Physical audit insertion seq |
| n | Chain running number |
| digest0 | Original canonical digest |
| digest | Current allowed digest after maintenance |
| chain | Keyed chain over previous chain, entry id and original digest |
| sealed_at | UTC time |
| kid | First 12 hex of domain-separated key hash; empty denotes plain SHA256 |
| late / overdue | Flags for late sequence or seal age |
| removed / rewritten | Signed narrow maintenance markers |
| mac | Signature over id, seq, n, digests, chain, sealed_at, flags, maintenance markers |

Canonical JSON sorted keys, compact separators, default=str; digest excludes _id. HMAC-SHA256 with current key, every previous key accepted for verification, plain SHA256 only when key id empty. Genesis 64 zeros. Domain-separated chain, seal, checkpoint and maintenance signatures. checkpoint _id=head includes n, entry_seq, chain, kid, unkeyed_through and signature. AUDIT_SEAL_KEY and each key in the comma-separated PREVIOUS list trimmed min32 chars; do not rotate away key needed to verify history. No secret values recorded.

Seal waits entries older than 30s, every 60s, batch 2000, quick lookback 5000 physical seq, hourly reconciliation full table, overdue after 600s. Each pass ends by counting entries still too new to seal, only above the same floor as its scan (#926), so the quick pass no longer reads the whole table each minute; the hourly pass (floor 0) still counts the whole table. One transaction + audit-seal advisory lock; checkpoint/head and in-memory anchor contradictions stop sealing instead of burying mismatch. Keyed chain cannot silently downgrade to plain. Late commit seals append at current n with late marker; n is not original business event order. Checkpoint and seals commit together. Verify daily, single REPEATABLE READ read-only transaction, checks digests, chain, signatures, missing/altered/forged entries, truncation, checkpoint, known key continuity, bypass correspondence, trigger/function state, overdue and supplied external anchor. Limit yields incomplete if only part checked. failed vs incomplete vs ok; missing proof not healthy. External n:chain anchor independently retained (weekly mail/logs/memory) required to detect whole DB rollback; verify with previously saved anchor, not one just read from restored DB.

**Concurrent verification (#1663).** Capture the prior in-memory seal before the first checkpoint query. Compare that observation, all retained external evidence and the signed checkpoint against the same read-only snapshot. A pass that commits while the query is in flight can advance the in-memory seal for the next check. The verifier preserves that newer evidence even if it finishes later. Test by committing a batch on another connection immediately after the checkpoint read, then verify both the earlier snapshot and the new head. An older missing seal or a conflicting independent checkpoint must still fail.

Guarded audit_events/audit_seals: trigger refuses update/delete/truncate unless narrow maintenance; truncate forbidden even then. tradeapp_audit_bypass append-only SQL table logs txid/tbl/op/at/usr/reason. Maintenance signed event binds transaction id and reason; functions tradeapp_audit_remove/redact only permitted fields/operations; redaction removal or marker, no replacement arbitrary text, no new key or array growth, immutable identity/time/type. Guard verifies function signatures/body/security definer/search_path/owner/grants and triggers. Separate owner role required for preventative immutability, app INSERT/SELECT + restricted maintenance EXECUTE; Effective deployed role privileges require private verification. Trigger installation must be verified privately; presence alone does not prove absence of privileged tampering. AUDIT_GUARD_REQUIRED false default (production warning not startup failure unless opt in). AUDIT_APP_ROLE enables owner provisioning. Actual audit key and runtime role configuration require private verification. Record actual safe health status and anchor independently before production.

## 5. Log scanning, findings and notification delivery

The after-hours rule groups successful write requests by staff account and local day, excluding sign-in, sign-out and session maintenance. A request alone cannot prove that a business record changed. The [Security NOC](../modules/security-noc.md#investigating-an-alert-1145) shows the work window, daily total, first and last times and methods from the retained sample. The Findings link keeps the original rule and opening second even when the live window advances.

```mermaid
flowchart TD
 A[Scan requested] --> L{Advisory xact lock}
 L -->|Busy| S[Report skipped]
 L -->|Acquired| H[Capture txid snapshot horizon]
 H --> R[Each rule savepoint]
 R --> Q[Read committed rows below horizon]
 Q --> W[Evaluate event-time windows and pending work]
 W --> F[Upsert stable finding]
 F --> C[Advance successful rule cursor]
 R -->|Failed| E[Rollback rule and preserve cursor]
 C --> N[Queue owed high/critical notifications]
 E --> N
 N --> D[Commit scan state and outbox]
 D --> O[Delivery status reconciliation]
```

Rules at baseline: 12 functions, some produce multiple finding types. Normal pass 300s; read limit 5000 per rule stream, fixed-window limit 20,000; window budget 20,000 rows, page 2000. Uses pg_try_advisory_xact_lock hash of log-scan:schema; horizon txid_snapshot_xmin from snapshot before own writes. Rows with txid below horizon safe from later commits beneath cursor; earliest open transaction holds newer committed rows, >600s finding. Per-rule cursor stored in log_scan_state; failed rule savepoint rollback retains old cursor, raises failure finding; behind/capped/pending work visible. txid trigger/index initialization and fallback for unstamped rows described in legacy narrative. Window rules driven by each newly read event, investigate surrounding event-time windows even late writes; pending work stored log_scan_pending, not silently discarded. First run learns prior known errors/address evidence; not equivalent to historical full external forensic scan.

| Rule function | Trigger / evidence |
| --- | --- |
| failed_signins | 5 distinct accounts/address in 15 min; 4 distinct addresses/account in hour |
| staff_signin_from_a_new_address | Admin, helpdesk or regional manager sign-in address not in learned history (#1499) |
| privilege_changes | Reviewed events (admin or helpdesk account created, helpdesk access changed, operator granted or removed, MFA reset, user permissions, admin password reset, partner create/rotation) |
| admin_actions_outside_hours | Admins, helpdesk and regional managers. AUDIT_WORK_HOURS 6-20, AUDIT_TIMEZONE Africa/Johannesburg defaults |
| trail_integrity | Verification fail/incomplete/stale (49h), production gaps and recording health. Each gap not covered by a standing finding raises its own |
| errors | Repeated signature 20/hour, error rise >=10 and 3x preceding 7-day hourly average, app errors 20/hour, new kinds |
| background_jobs | Failed/overdue jobs and incomplete scans |
| undelivered_notices | Failed/dead notification evidence |
| refusals_before_the_audit_layer | 50 refusals/pass; process-local counter deltas |
| bulk_and_destructive_changes | Bulk/delete/drop evidence |
| unusual_downloads | >=30/day and >3x preceding 14-day daily baseline (floor 1) |
| changes_outside_the_owners_dealership | Dealer update/delete to owned collections with different owner, except same current group (lookup cap 500) |

Findings category security/system/data, severity critical/high/medium/low, stable rule/key, title/detail/evidence, open until acknowledged; acknowledgement note >=3 chars, not resolution proof. Critical/high notification owed to active admins plus AUDIT_ALERT_EMAILS even if acknowledged; notice page 200, pass max 2000, max50 findings/digest; per-recipient queued/delivered/undeliverable/unknown based on outbox. No guarantee email accepted by human. Activity economy mode follows writes within ~60s, pending scan work rerun, delivery check 900s; no data read purely for routine polling when idle where scheduler supports it. Counters per process BOOT id, restart changes identity. Detect not prevent suspicious action; incident investigation must validate current/historical memberships and time window.

## 6. Failure visibility and report contracts

| Counter/buffer | Implementation |
| --- | --- |
| event_write_failures/events_written_late/events_lost/degraded_entries | Governance health counts |
| Named events retry | 2000 FIFO process-local, 30s; confirmed duplicate ID counts as written; retry/flush lock |
| Early logs | 200 before start |
| System logs | 2000 backlog, writer retry 10s, heartbeat 60s; console redacted; loss counted |
| Refusals | origin/size/cookie counts, logs throttled (economy hourly) |
| Shutdown | flush default 5s. It gives the event loop a turn before it waits for the queue, so the last line logged is written too (#1499). Process-local buffers can still be lost after a crash or when the 5s run out |

Reports: activity, access, data_handling, admin_actions, system_health; MAX_DAYS=366, TOP=50. Count successful requests apart from failed/refused; bulk/drop count records not entries, exclude per-record bulk detail from totals. Weekly Monday from local hour7, log_scan_state audit_weekly marker, missed week retried when available; anchor included. CSV export bounded 10,000 rows, pages500; keyset seq DESC, next_before cursor. Filters exact collection/entity/actor/event/dealer/request, dates inclusive since/exclusive until, ILIKE search selected fields, SQL parameters. CSV output sensitive; access authorized admin, named export event, no public caching. API admin routes: /admin/audit, /admin/audit/events, /admin/audit/integrity, POST /admin/audit/verify (limit up to 5m), /admin/audit/{collection}/{entity_id}, /admin/system-logs, exports, /admin/reports and report CSV, /admin/findings and summary/acknowledge/scan, /admin/governance/health, /admin/trash and restore/purge. Prefix /api. UI deep links record/request id; use canonical generated [API inventory](../../API_REFERENCE.md).

## 7. Release and incident verification

- Confirm audit write hook and named events on rollback, duplicate IDs, bulk boundary, excluded tables, secret redaction, malformed vendor JSON, access and actor context; test each write method.
- Run isolated PostgreSQL guard tests with owner/runtime split; verify update/delete/truncate refused, maintenance cannot change immutable fields; corrupt/omit seal/entry/checkpoint in disposable DB, check expected failed/incomplete.
- Test previous key, wrong key, downgrade, limited verify, external anchor, rollback to old snapshot, late commit and concurrent sealing.
- Test scan interrupted/failed rule, long transaction, missing txid trigger, window budget and pagination, delayed delivery, repeat findings, admin acknowledgement, per-recipient outbox reconciliation.
- During incident preserve exported anchor and relevant redacted evidence externally, verify trail, identify failing source, stop destructive maintenance, resolve without changing evidence; restore only isolated copy first. Never re-seal over a mismatch.
- Source test inventory in [testing](testing-and-quality.md); no new execution in this documentation PR. Runtime checks and restore drill remain required.

## Historical implementation narrative

The following prior detailed document is retained for context, with source-level contract above taking precedence.


One rule: **nothing fails silently.** A failure is either handled and recorded, or it is shown to someone.

Tracking issue: #294. Built in six pull requests (#301, #302, #303, #306, #309 and the screens).

## What is recorded

| Store | Holds | Kept |
| --- | --- | --- |
| `audit_events` | Every database change (who, what, before and after, when, from where), every request that changes something, every document handed out, every refusal, named business events, and views of sensitive records | Indefinitely |
| `system_logs` | Every warning and error, unhandled exceptions, the web server's own errors, and errors the phone and web app report | 90 days |
| `audit_seals` | A digest of each audit entry, chained to the one before | Indefinitely |
| `audit_findings` | What the log scans found, open until acknowledged | Indefinitely (no retention yet) |
| `trash` | Deleted records, restorable | `TRASH_RETENTION_DAYS` |

### Views of sensitive records (#283)

Reading is recorded for a short list only (owner's decision, 5 December 2026): an admin opening a user's, dealer's or dealership's details (`viewed.user_details`), reading the audit trail or a record's history (`viewed.audit_trail`), reading the system log (`viewed.system_log`), and anyone, dealers included, opening a paid vehicle report's contents or PDF (`viewed.paid_report`). Lists of users, findings, reports and exports are not views (reports and exports have their own events).

- One entry per person per thing per 10 minutes (`VIEW_REPEAT_S`): a refresh, a poll or the next page is the same view. The thing is the record, the question asked (a list's filters: different filters are a new view) and the paid reports the answer carried, by type and order (`details.reports`, for example `lightstone:<order id>`): another report on the same car is another view, and so is a PDF, the original or the certificate after the report itself.
- A view's key (`details.view_key`) is a SHA-256 digest (first 32 hex characters) of those parts as canonical JSON, so filter text can't make two views collide and no filter value is kept in it. This is pseudonymisation, not anonymisation: the parts are often guessable (a person's id, a short search) and anyone with a guess can hash it and compare. The key only finds a repeat; it is personal data like the rest of the entry.
- Cost: a repeat on the same server is answered from memory (at most `VIEW_SEEN_MAX` views, oldest dropped), with no database work. A first sighting reads the trail once, so a view another server recorded in the window isn't recorded again. That check is best effort: two servers seeing the same view at the same moment can both record it (a duplicate, never a missed view). A view counts as recorded only once its entry is written, in its own small transaction so a failure is seen. While one request writes it, others for the same view wait: written, they record nothing more; failed, they try themselves. A failed write leaves nothing remembered, so the next request records the view again (its queued copy may also land: a duplicate is possible, a missing view is not).
- A view is recorded once the content is in hand: after the record is read, and for a PDF after it is built and the caller checked again. A failed build is not a view. The write is best effort: a failed write is logged, counted and retried like any event outside a transaction, and never stops the person seeing the record.
- **What a view keeps.** Who, when, from where, the record and the reports, as for any event. Of the filters, only those on an allowlist (`VIEW_FILTERS`) whose value has the expected shape are kept as given: record ids (which must hold a letter, so an ID or phone number typed into one is not kept), names such as a collection or event, dates, and the errors-only flag. Typed search text (`q`), unknown filters and values of any other shape are kept only as their length, since they can hold a name, e-mail address or ID number. Summaries name what was opened, never the person's details.

## How a change reaches the trail

- **Data changes.** `docstore` calls the audit hook inside the same transaction as the write: a change cannot commit without its entry. This covers every write method, including a collection drop. A test runs each method and requires an entry.
- **Named events.** `core/business_events.py` lists every business action (`cover.reduced`, `cover.accepted`, ...). `emit` writes one plain line with the record, the dealership and the values that matter. Every event that names a change (`SAME_TRANSACTION`: access, credentials, accounts and reward balances since #306; covers, submissions, outcomes, stock and report orders since #326) is **guaranteed**: it is emitted inside the transaction that makes the change (`async with business_events.change():`, or `tenancy.write_guard` and the stock lock, which open the trail before their transaction), so the event and the change commit together or not at all. That is enforced when the code runs: `emit` raises for one of these events outside a transaction, or where it could only be written after the commit, and the change rolls back. A paid report's stored answer, its charge and its event commit together after the supplier has answered; the supplier is never called inside the transaction. Once the supplier has answered, its answer is never undone by its event (`emit_paid`, review of #326): the event is written in a savepoint, and if that write fails the answer still commits and the event is owed durably: its entry, with its unique id, goes into the outbox (`core/notify_outbox.py`, channel `audit_event`) in the same transaction as the answer, and the outbox worker writes it to the trail after the commit, also after a restart, marked `written_after_commit`. A repeat finds the id already on the trail, so it is written once (review 2 of #326). Only a lookup that stores nothing (an admin's VIN history with no car) falls back to the in-memory retried queue when the outbox itself can't take the row.

Limits, stated plainly (review 3 of #326):

- **Both writes fail.** If the event's insert and the outbox row both fail, the event falls back to the in-memory retried queue, and a restart before it lands loses it. The error log names it.
- **Dead rows.** An owed `audit_event` outbox row that runs out of attempts is marked dead and support is emailed, like any outbox row. An operator then writes it to the trail by hand; nothing replays dead rows on its own.
- **No exactly-once claim.** The named-event guarantee for paid answers is therefore not unconditional. Release notes must not claim it, nor exactly-once delivery from the supplier: the synchronous paid report routes keep their existing limits when the supplier or the database fails mid-order.

`business_events.change(*tables)` opens the audit table, the outbox and the tables its block names before the transaction starts. A paid route names its records and `billing_capture.tables()` (empty while billing is off), and calls `business_events.prepare` with the same list before it calls the supplier. Nothing after a paid answer then has to open a table inside a transaction, which would need a second pooled connection.

The ownership order records `dispatched_at` on its claim before the supplier is called. The 5-minute expiry releases only a claim without it, one that provably never reached the supplier. After the call: a supplier refusal (a 4xx) releases the claim; a timeout, a dropped connection or a supplier server error keeps it as `ordering` with a `reconcile` mark, because the order may have been accepted. An order the supplier accepted but whose write fails is kept as pending with a `reconcile` mark, fenced on its own claim; if the first write had in fact committed and only its answer was lost, recovery finds this order's acknowledgement already stored and writes nothing, so it has one event. Neither the 24-hour re-order nor the expiry sends a marked or sent order again: staff check it with the supplier first. Only events that name no change (`NO_CHANGE_TO_COMMIT_WITH`: sign-outs, reports, exports and views, each with its reason) are written on their own; if that write fails it is kept in memory and retried. A test fails if an event is in neither list.
- **Requests.** `GovernanceMiddleware` records every non-GET request, every refusal (401/403) and every response that hands out a document, whatever its path is called. One exception: `POST /api/client-errors` is open to anyone and built for volume, so it is not written to the trail; each report is a system log line and each refusal is counted.
- **App error reports.** The app sends its crashes, unhandled rejections and failed requests to `POST /api/client-errors` (`mobile/src/utils/reportError.ts`): the window's error events and React Native's global handler (`ErrorUtils`). On the web, the global handler skips "Requiring unknown module": Metro's on-demand import reports that miss before it loads a screen's chunk, so it is not a crash (#1238). A chunk that really fails still rejects the import, and a miss nothing catches still reaches the window's error event. The app cuts long texts to length, which can split an emoji; the server replaces the half that is left and keeps the report (#1499).
- **Errors the app catches (#323).** Every `catch` in the app that hides an error either reports it, shows it to the person, or says why hiding is right. `reportCaught(action, fallback)` reports a caught error as `unhandled` with what was being done (a link or the phone's settings that would not open, a scanned licence disc that could not be read, the service worker or web push failing to register, the required-update check failing) and returns the fallback. Where a link is opened (the authenticator set-up link, the sign-in page, a listing, a policy link, the app store), `reportCaughtWithoutDetail` sends only "Could not <action>", never the error's message or stack, because a phone's "can't open" error quotes the link, and the set-up link holds the two-step key (review of #323). The rest carry `// silent-ok: <reason>`: a failed request (already reported by `apiFetch`) with what the screen shows instead, a display preference that would not save, a share sheet the person closed, a queue's own copy of a promise whose caller gets the error. `mobile/__tests__/silentCatches.test.ts` fails on an empty `catch` block or an error-discarding `.catch` in `src/` or `app/` with none of these, as `check_silent_handlers.py` does for the server.
- **Outside the middleware.** The origin gate, the size limit and the session-cookie check refuse requests before the middleware. They are counted in `core/edge_refusals.py`.
- **Scripts and jobs.** A maintenance script runs through `governance.run_script` and writes as `script:<name>`. A background job runs through `core/job_loop.py` and writes under its own name.
- **No hook, no write (#324).** With no audit hook installed, the data layer refuses every insert, update, replace, delete and drop that would change something (`docstore.UnauditedWrite`), inside the write's transaction, so nothing lands. A script that forgets `run_script` fails instead of writing silently. The only way past is an opt-out named in the call: `docstore.allow_unaudited(reason)` for a whole process (the test suites, in `tests_docstore/conftest.py`) or `with docstore.unaudited(reason):` for one step (the owner job's own record in `migrations`, and the local benchmark's throwaway schema). A test fails if anything else uses either. The audit table's own exemption covers only inserting its entries: without a hook, an update or delete of the trail is refused like any other write. The governance stores (`audit_events`, `audit_seals`, `audit_seal_checkpoint`, `system_logs`, `trash`) can't be dropped through the data layer at all, with or without a hook or an opt-out (review of #324).

## Background jobs and economy mode

Every repeating job runs through `core/job_loop.py`, which records each pass and tells the operations cockpit the job's real next run. In economy mode (development, where the database is meant to sleep when idle, #314) no job polls on a fixed interval. Each says what it needs:

| Schedule | Jobs | In economy mode |
| --- | --- | --- |
| shared | retention sweeps, the hourly seal pass, daily verification, weekly summaries | The shared wake-up every six hours |
| activity | sealing, the log scans, the NOC alerts for Security, Billing and Running costs (#1468) | Sleep while nothing is written; run within a minute of a write, while the database is still awake from it |
| own deadline | the notice outbox, cover expiry | The next retry or the next cover falling due; a new notice wakes it at once |

So an alert is not held back for six hours: a write wakes the scan, which runs within a minute of it. Neon autosuspends according to the configured private timeout, so following a write costs about a minute of extra awake time, not five more. A pass that leaves work unfinished brings the scan back without waiting for a write: within a minute for open transactions, rules behind, or e-mails that could not be queued; within fifteen for e-mails still being delivered. With nothing left it sleeps. Outside economy mode the scan runs every five minutes.

Warnings about requests refused before the app (the origin gate, the size limit, the session-cookie check) reach the system log at most once a minute, and at most once an hour in economy mode, so bots on a public development address can't keep the database awake. The counts are kept either way (governance health).

## The trail is append-only against mistakes, and tamper-evident

`core/audit_integrity.py`. **Evident, not preventive**, with the deployment as it is: the application's database role owns the audit tables and holds UPDATE and DELETE on them, so it can change the trail. What the code guarantees is that such a change is recorded and found. Preventing it needs the separate owner role in #325, under which the application's role holds only INSERT and SELECT. A test builds that role model on a real database and shows the database itself refusing UPDATE, DELETE and TRUNCATE, with the maintenance setting open. Until #325 is applied, trail health lists it as a production gap.

Each layer, and what it does not stop:

1. **A database trigger** refuses UPDATE, DELETE and TRUNCATE on the audit table and the seals. It stops a bug, a stray script or an accidental statement. It does not stop a deliberate one by whoever owns the tables: they can drop the trigger. Every verification reads the triggers actually in place (table, events, enabled, function body) and reports a missing or disabled one.
2. **Maintenance** is the one door, for redaction and retention. The door is a setting the trigger reads, and any database session can set it. So the trigger keeps its own record: every statement it lets through adds a row to `tradeapp_audit_bypass`, a table that cannot be changed at all. `maintenance(db, reason)` writes a signed `audit.maintenance` event with its transaction id and reason. Verification matches the two, and reports a change that was let through unless an event is signed for the same transaction with the same reason. Once a seal key is in use, a plain (unkeyed) signature, which anyone can compute, is accepted only from the sealed history before the key. TRUNCATE is refused even in maintenance. The two changes go through narrow database functions, `tradeapp_audit_remove` and `tradeapp_audit_redact` (owner's decision on #325, 5 December 2026). Each runs only inside maintenance and checks what it is given: the record of maintenance is never touched; a redaction may change only fields that can hold personal details (`changes`, `document`, `details`, `summary`, `actor_name`, `actor_email`, `ip`, `user_agent`), never what happened, who did it, when or to what. It may only remove values or replace them with the one marker `[REDACTED]`, at any depth, never write new text, add a key or grow an array (not even with null or the marker; the check fails closed) (the app hides a partly masked value whole). The entry is compared as the app reads it, NULs included, so a NUL slipped into who did it is refused. A seal may only be marked removed or rewritten, with exactly `at` (within a day) and this maintenance's own reason, and signed again, never re-chained. Under the separate owner role the functions are owned by it (`SECURITY DEFINER`) and the app's role is granted only EXECUTE (`AUDIT_APP_ROLE`), so it needs no UPDATE or DELETE on the trail. `check_guard` checks each function exactly: one per name (no overload), its arguments and result, its body, `SECURITY DEFINER`, `search_path = pg_catalog, pg_temp`, an owner that is the audit table's owner, and that nobody but the owner and the app's role may call it (never PUBLIC). `install_guard` puts a tampered function back: overloads dropped, the owner restored, other callers revoked.

   **The maintenance setting is not authorization.** Any session, the app's role included, can set it and call the functions. The setting and the functions make the door narrow and recorded: a change is limited in what it can be, written to the bypass record, and must match a signed `audit.maintenance` event. Against someone using the app's role on purpose, the proof is the seals signed with `AUDIT_SEAL_KEY` (held outside the database) and the anchor kept outside TradeAPP. Verifying both stays mandatory.
3. **Seals.** A job seals each entry about a minute after it is written: a digest, chained to the seal before, with a running number, and signed over everything in the seal that can change. A signed checkpoint holds the newest seal. An hourly pass over the whole table seals entries that committed too late for the minute-by-minute pass.
4. **Verification** runs daily over every seal, on one snapshot of the database (so sealing or maintenance running beside it cannot produce a false result), and reports `failed`, `incomplete` or `ok`. It finds: an altered entry; a missing one; a broken chain; a forged digest or "removed" mark; seals cut from the end; all seals gone; a change with no signed maintenance event; a missing trigger. It is `incomplete`, not `ok`, when entries are overdue for a seal.

**The seal key.** With `AUDIT_SEAL_KEY` set, signatures are HMAC-SHA256 with a secret the server holds and the database does not: rewriting the trail then needs both. Without it they are plain SHA-256, which catches an accident but could be recomputed by someone with database access; trail health says which. Set it before the first deploy and keep it only in the hosting platform's secrets.

**The anchor.** No check inside a database can find a rollback of everything at once to an earlier, consistent state. So the newest seal is kept outside it, as `<number>:<chain value>`: in each server's memory (updated only after a sealing pass commits, and never replaced by a different chain at the same number), in the daily log line (as its own field, so the console's masking of long tokens does not hide it), and in the weekly e-mail. Trail health has "Verify against an anchor": paste one saved earlier, and it fails if the chain no longer contains it.

**Before production.** These are gates, not optional hardening. Trail health lists whichever are still open. In production the gaps found together are one standing finding, a gap found later raises its own, and a finding closes when none of its gaps is reported any more (#1499):

1. `AUDIT_SEAL_KEY` set. Without it, verification in production is `incomplete`, never `ok`.
2. A separate owner role, verified grants and the expected guards (#325, #642).

Production warns and does not refuse to start while a gap is open (owner's decision on #325, 5 December 2026). `AUDIT_GUARD_REQUIRED=true` remains for a deployment that wants start-up to fail if the trigger cannot be installed; it is off by default and not a gap.

**Deployment procedure.** The [owner preparation and runtime checks](database-architecture.md#separating-schema-ownership-from-runtime-access) install and inspect the two maintenance functions and a third, `tradeapp_audit_advance(text)`. This last function can advance only the single head to the newest seal, within the seal transaction. It rejects a repeated or lower number and a return to an unsigned head. The application verifies the signature separately. With `DB_SCHEMA_MODE=runtime`, failed checks prevent startup and the serving process cannot install or repair guards. The default compatibility mode retains the startup warning policy.

### Signing an existing trail and retaining evidence

Before commissioning, pause writes, let existing events age, reconcile the full trail and compare the head against a previously trusted copy. Resolve any missing entries or unsealed maintenance events before continuing. Generate at least 32 random bytes per environment, encode as hex or base64 and set `AUDIT_SEAL_KEY` only in the private API secret store. Replace all signing processes together. The next new seal binds the unsigned prefix through `unkeyed_through`. An unsigned checkpoint with the key configured still reports incomplete in production. Never abandon a required historical key. To change the key, add the current value to the comma-separated list in `AUDIT_SEAL_KEY_PREVIOUS`, set the new one, and leave every earlier key in the list: seals are never signed again (#1499). A key must not contain a comma. Confirm a full signed daily verification before closing #640.

#### Daily fingerprints in development (#641)

The existing [daily verification job](../../backend/core/audit_integrity.py) runs on process start and every 24 hours, subject to the shared wake-up schedule. It reads the [R2 history](../../backend/core/audit_r2.py) on a worker thread before opening the read-only verification transaction. The same scan checks every retained seal number and digest. The database connection is released before publication. There is no object traffic on sign-in or business writes.

The [comparison contract](../../backend/core/audit_anchor.py) permits one new object only for a fully verified, signed advance. An unchanged head needs no new object. Before the first advance the trusted history consists of the approved seed objects. Every subsequent generation contains all previous fingerprints and one new line. Its name under `development/v1/history/` combines a five-digit generation number and the SHA-256 of its predecessor's complete bytes. Concurrent writers target the same key with `If-None-Match: *`. A conflict or lost response leaves the check incomplete. The next pass reads the winner before attempting another write.

Each read lists all pages, validates the fixed seeds against their independent pin and reads the latest cumulative history. It reconstructs all prior generation names from that history. Earlier generations are retained for recovery without downloading each old body daily. The only ignored key in the prefix is the retention test object. Gaps, forks, duplicate numbers, malformed data and more than 32,000 total records stop publication. After an append a second read must match the old history plus the new head exactly. Reads and transferred bytes grow linearly with the number of advances. Cumulative retained bytes grow quadratically. Monitor usage and plan migration before the record cap.

**Before activation**

1. Approve a separate private EU bucket. Confirm public access is disabled, a 90-day lock covers the entire bucket, and lifecycle rules preserve every generation. Use a separate object read/write identity scoped to that bucket. Keep bucket administration outside the application. An object credential can delete unlocked objects, so the independent retention check matters.
2. Independently validate one to sixteen trusted checkpoints. Each file `development/v1/<number>.txt` contains the decimal number, a colon, the lowercase 64-character digest and one LF. Pin the SHA-256 of their concatenated bytes in numeric order using the trusted copy. Never derive trust from an empty bucket or the database being checked.
3. Install all five [private settings](configuration-register.md) together in the development API with `APP_STAGE=development`. The hosted environment name must also be `development`. Leave the signing key, media settings and production untouched. All five blank retains local verification. Any partial configuration reports incomplete.
4. Check the first comparison, a new signed advance, its independent read-back and a later scheduled comparison before closing #641. Confirm that the application cannot overwrite a retained test object. Test mismatch and missing storage alerts in an isolated fixture only.

**Retention and recovery**

The adapter uses a deliberately mismatched ETag on the unchanged bytes of each seed before the first advance, then on the latest cumulative object. Only the [documented lock response](https://developers.cloudflare.com/r2/buckets/bucket-locks/) (409, `ObjectLockedByBucketPolicy`) proves current protection. This check cannot measure the policy duration. Check the duration and scope independently. If the newest lock expires during inactivity, investigate and re-establish protection under operator control. The application never resets the history.

A contradictory fingerprint is a critical `trail_tampered` finding. Missing evidence or unconfirmed retention raises a high `trail_unverified` finding through the existing scan. A local manual pass cannot clear a failed scheduled comparison. Confirmation becomes stale after 36 hours. Preserve both histories on any mismatch. To stop synchronisation remove the five settings as a group, retain the signing keys, pin and objects, and resume independent manual comparison. Keep automatic publishing disabled on recovery copies.

[Targeted tests](../../backend/tests_docstore/test_audit_r2.py) exercise the registered job, PostgreSQL comparison and findings with simulated object storage. Live credential scope, policy and successful scheduled publication require private deployment evidence.

## When recording itself fails

| Failure | What happens |
| --- | --- |
| A named event cannot be written outside a transaction | Counted, kept in memory (up to 2,000), written again every 30 seconds. It leaves the queue only when its write is confirmed, so a cancelled retry loses nothing |
| A named event is recorded inside a transaction | It commits with the change. If the transaction rolls back, the event goes with it |
| An audit entry cannot be built | The business write succeeds; a stub with `error` is stored; counted |
| Postgres refuses one entry or log line for what is in it (half an emoji, a value it cannot store) | Stored with its text mended; if that is refused too, a short entry with the same id, time and actor says that it could not be stored in full. The entries behind it go on. Only if even that fails is it counted as lost (#1499) |
| A system log line cannot be stored | Kept (up to 2,000) and retried every 10 seconds; printed to the console, masked; the writer job shows as failing with its backlog; lines lost over the cap are counted |
| The app cannot send an error report | Kept in the app's memory (up to 20) and sent again on a timer, when the browser is back online, and after any request succeeds; what is given up is counted and reported |
| A log line arrives before the system log has started | Buffered (200) and written at start |
| A background job stops or fails a pass | The operations cockpit shows it failed or overdue |
| A catch-all error handler hides an error | CI fails unless it re-raises or logs on every path, or carries `# silent-ok: <reason>` with a real reason |
| A `catch` in the app hides an error | A test fails unless it reports the error (`reportCaught`), shows it, or carries `silent-ok: <reason>` (#323) |
| A script writes with no audit hook installed | The write is refused and rolls back, unless the opt-out is named in the call (#324) |
| Anything tries to drop a governance store | Refused, whether or not a hook is installed or an opt-out is named (review of #324) |
| A paid answer's event cannot be written | The answer is kept; its event is owed in the outbox, committed with the answer, and written to the trail once after the commit, also after a restart (review of #326) |
| An accepted ownership order cannot be stored | It is kept as pending with a `reconcile` mark and an error is logged; if even that fails, the claim keeps its `dispatched_at` and is never released. It is never re-ordered on its own (review of #326) |
| An ownership order's outcome is unknown after it was sent | Kept as `ordering` with a `reconcile` mark for staff; never released or sent again. A supplier refusal (4xx) releases it (review 2 of #326) |
| An owed paid event and its outbox row both fail, or the row goes dead | In memory only (lost on a restart), or dead and emailed to support for an operator to replay by hand (review 3 of #326) |
| An automatic re-order is accepted but storing it fails | The guid is logged at once, then kept under the dispatch's token with a finding and an email, the recovery retried as a whole, also after a cancellation; never sent again. A lost commit answer is recognised as stored (reviews 3 and 4 of #326) |
| A link the app opens fails | Reported as "Could not <action>", without the link, the error's text or its stack (review of #323) |

`GET /api/admin/governance/health` shows every counter. The log scans raise a finding when one grows.

## Log scans

`core/log_scans.py` runs twelve rules every five minutes, in three kinds: security, system failures and data handling. A finding stays open until an admin acknowledges it with a note. Thresholds are constants at the top of the file.

- **One pass at a time, in one transaction.** A database lock lets one pass run across all servers; a second (another server, or "Scan now") is skipped and says so. Findings, the e-mails queued for them and each rule's place commit together.
- **Each rule keeps its own place** in each stream of events it reads, and the place is in the order transactions **committed**, not the order their times say. The audit trail and the system log record the inserting transaction on every row (a `txid` column a trigger fills on every insert, whatever the writer sends). A pass reads only rows from transactions that had finished when it began. So a row is never passed over because it committed late: a slow transaction, a database outage, or an audit event written later by the retry queue with its original time is read by the first pass after it commits. Each row is read once, so nothing is counted twice. The place moves only when the rule ran and its findings were stored. If there is more than one pass reads, it carries on next pass and is reported as behind.
- **A transaction left open** holds back every row committed after it (held, not lost). One open for more than ten minutes is itself a finding.
- **Rules over a window of time** (failed sign-ins within 15 minutes, the same error within an hour, an error rise, app error bursts, downloads within a day) are driven by the same reading, not by the clock. Each newly read event is checked in every window that contains it, against the events around it in time, whenever they committed. So a burst is found however late its events commit, and whether or not scans were running when it happened. The events around are read per key (an address, an account, an error signature) and per stretch of time, page by page, with no cap, so unrelated events can't crowd a window out. A pass has a budget of rows for this; stretches it doesn't reach are saved as pending work (`log_scan_pending`, in the rule's own savepoint) and read first by the next pass, which comes within one interval. Until they are read, coverage shows them and is not complete. The Findings tab shows a scan that was not complete.
- **The `txid` column** is added to an existing table without rewriting it, under a five-second lock timeout. If that fails (a long transaction in the way, or a role that does not own the table, as under #325), the app keeps working, the failure is logged, and the scans report the rules that can't run; the next start tries again. Its index is built concurrently, in the background, so writes carry on. While the column or its trigger is missing or disabled, the reader refuses to read (the rules fail and their places stay put), and rows written meanwhile have no transaction id: they are read by row number once stamping is back, so none is passed over. Removing the trigger needs the table's owner, which the app role won't be under #325.
- **E-mail.** Every critical or high finding is owed to every active admin (and `AUDIT_ALERT_EMAILS`) until it has been queued for them, oldest first, whether or not it has been acknowledged. Each recipient's delivery is kept on the finding and follows the outbox: queued, delivered, undeliverable, or unknown if the outbox row is gone.
- **The same thing is not raised again** (#934). A missing seal key on its own is one standing finding, however often the trail is verified; any other gap in a verification raises its own.
- **Standing findings follow their gaps** (#1499). A gap that no standing finding covers raises its own finding and e-mail, also when an older one was acknowledged. When none of a finding's gaps is reported any more, the scan closes it with a note and a `finding.cleared` entry. A gap that is back within a day reopens its finding without another e-mail; back later, it is told again. A server that started less than 15 minutes ago and hasn't yet compared the trail with its outside copy isn't a gap.
- Notices that fail for the same reason on the same channel are one finding a day, which holds the day's number of notices and the last 20 of their ids. Restarting the server adds none: a clean-up opens maintenance only when there is an entry to change, and entries about users and dealerships are marked as redacted when they are written.
- **Counters in a server's memory** (lost events, refusals before the audit layer) are compared with that server's own previous reading, so a restart or a second server cannot hide new failures.
- **A failed health check says what failed** (#1576). `/api/operations/ready` logs which check failed under `readiness`, and the type of a database error as a warning; the request log leaves that path out. A server that is shutting down for a release logs nothing. In findings, a failed request is "The API", no longer "The audit trail".
- **What makes two errors the same** (#1575). The scope and the message, with numbers, ids and VINs taken out. A VIN's letters used to stay in, so one failure was reported as new for each make of car.
- **Findings say who did what to whom** (#1149). A finding's title and detail name the admin, the person and the dealership in a sentence, with the time in SAST ("TradeAPP Admin reset Jaco Smith's password at Northcliff Motors"). The event name, record ids, request path, code location and raw message are kept on a separate `technical` line, which the Findings tab shows under the sentence. Names are read by the background scan (one small projected read per person or dealership, cached for the pass), never when the cockpit lists findings. Sign-in renewals, sign-ins and sign-outs (`NOT_CHANGES`) are not counted as changes outside working hours. Findings stored before this carry no `wording` mark and are reworded once, up to 200 a pass: access changes from their audit entry (read by its indexed id, only the fields used), errors and out-of-hours findings from what the finding itself kept. A known error repeated in a window is described over that window and never called new. An admin's out-of-hours finding carries the day's changes (up to 50, all counted) across passes, and a repeat updates the title with its detail and evidence. Finding e-mails carry names and detail only to active admins; any other `AUDIT_ALERT_EMAILS` address gets severity, kind and a pointer to the cockpit.

## Reports

`core/audit_reports.py`: activity, sign-in and access, data handling, admin actions (admins, helpdesk and regional managers, #1499) and system health, for any period up to a year, as tables and CSV. Each column says what it counts: requests carried out are counted apart from requests refused or failed, and deletions count records, not audit entries (a bulk delete is one summary entry for many records; its per-record entries are not counted again). A weekly summary is e-mailed from Monday morning; a server that was down on Monday sends it when it is back. It carries the trail's anchor.

## The admin screen

`mobile/src/features/governance/` (route `/governance`, "Audit and logs" in the admin sidebar, with the count of open findings beside it): Findings, Audit trail, System log, Reports, Trail health and Trash.

A typed date that isn't a real day is marked, with how to write it, and nothing is loaded or exported until it is a real day or blank (#1499). Before, it counted as no date and the list covered all time.

Security NOC handoff (#1154). The administrator link to Findings can include a rule name and a ten-digit opening second. The register uses the existing rule filter with all statuses. A time badge highlights each matching second, which can include multiple accounts. Check the original evidence before acting. The URL carries no account or finding identifier. Clear the filter to return to the wider register. The server still checks administrator access.

Deep links: `/governance?tab=audit&collection=submissions&entity_id=<id>` opens a record's history; `?tab=audit&request_id=<id>` everything one request did; `?tab=system&request_id=<id>` its log lines.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `SYSTEM_LOG_RETENTION_DAYS` | 90 | How long system log lines are kept |
| `AUDIT_WORK_HOURS` | 6-20 | Local hours admins normally work |
| `AUDIT_TIMEZONE` | Africa/Johannesburg | The time zone for those hours and the weekly summary |
| `AUDIT_ALERT_EMAILS` | (empty) | Extra addresses for finding e-mails, besides every active admin |
| `AUDIT_SEAL_KEY` | (empty) | Signing secret generated from at least 32 random bytes and held in the hosting platform's secrets |
| `AUDIT_SEAL_KEY_PREVIOUS` | (empty) | Every earlier key, comma-separated, so existing seals still verify. Add to it, never remove from it (#1499) |
| `AUDIT_R2_*` | (empty) | Five development-only settings for [daily fingerprints](#daily-fingerprints-in-development-641) |
| `AUDIT_GUARD_REQUIRED` | false | `true`: start-up fails if the append-only trigger cannot be installed |
| `AUDIT_APP_ROLE` | (empty) | The restricted application login with execute rights on retention, redaction and checkpoint advance |

## Not built

- Scans for money and pricing (not chosen).
- A retention period for findings.
- Development R2 publication needs private deployment verification (#641). Production storage and independent monitoring remain separate decisions.


## Deal log entries for condition changes (#873)

The [condition route](../../backend/routes/submission_condition.py) records one required
`cover.cancelled` event per active cover, with its original amount, submission ID, reason,
editor and inspection revision. The [deal log](../../backend/core/deal_log.py) uses this event for
one closure line per cover. The named event keeps the price even if the same agent later quotes
again. Managers see the covering dealer, amount, reason, actor and local time under the existing
log permissions. Failure to write any required event rolls back the edit, all closures and queued
notifications. A cancelled confirmation writes no closure event.

## Work the system does during a request (#1499)

Some of the system's work runs because a person happens to open a screen. The automatic close of a car without an outcome is one: a daily job does it for every car (#1499), and the pages that show outcomes do it for their own cars in between. `system_actor(name, in_request=True)` in [governance.py](../../backend/governance.py) records such work under the job's name and leaves out that person's request, address and device. Only the wrapped work is affected: the rest of the request keeps its own actor. Entries written before this keep the actor they were sealed with, and the [deal log](../../backend/core/deal_log.py) recognises them by the automatic close in the same request.

## Condition added after a deal (#1533)

Completing a car loaded unseen records one required `submission.condition_updated` event with `loaded_unseen: true`, the person, and the inspection fields and recon lines before and after ([condition route](../../backend/routes/submission_condition.py)). If it can't be written, nothing is saved, no photo is claimed and no dealer is told. The notices are entered in the outbox in the same transaction.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 3.0 | Added source-level event schema, registry, coverage exceptions, seal/scan contracts, failure/verification diagrams and observed gaps |
| 2026-12-12 | 3.1 | Described which findings are raised once only (#934); only that point was re-verified |
| 2026-12-14 | 3.2 | In review for #325, #640, #641 and #642. Checked the signing transition, restricted checkpoint and scheduled comparison code only. |
| 2026-12-14 | 3.3 | Deal log entries for condition changes (#873). Checked this change only. |
| 2026-12-15 | 3.4 | Documented daily R2 comparison, lock checks, recovery and limits (#641). Review limited to this change. |
| 2026-12-15 | 3.5 | Findings name who did what to whom, with a technical line; e-mail names to admins only; whole-day out-of-hours findings (#1149). Checked this change only. |
| 2026-12-15 | 3.6 | Clarified what an after-hours request proves (#1145). |
| 2026-12-15 | 3.7 | Documented the filtered Findings view from the Security NOC (#1154). |
| 2026-12-16 | 3.8 | App error reports, and no false crash before an on-demand web screen loads (#1238). Only that paragraph was checked. |
| 2026-12-16 | 3.9 | The quick seal pass counts entries waiting to age only above its lookback floor (#926). Only the sealing paragraph was checked. |
| 2026-12-16 | 3.10 | A write with no audit hook is refused unless the opt-out is named (#324). Only the scripts paragraph and the failure table were checked. |
| 2026-12-16 | 3.11 | Every event that names a change commits with it (#326); the event table gains its three missing rows and says why each other event is written on its own. Checked against `core/business_events.py`. |
| 2026-12-16 | 3.12 | Errors the app catches are reported, shown or explained, with a test for new ones (#323). Only that paragraph and the failure table were checked. |
| 2026-12-16 | 3.13 | Review of #323, #324 and #326: governance stores can't be dropped without a hook; a paid answer is kept when its event fails; an accepted ownership order that can't be stored is kept to reconcile; opened links are reported without detail. Only those paragraphs and the failure table were checked. |
| 2026-12-16 | 3.14 | Review 2 of #326: an owed paid event is kept in the outbox, written once; ownership orders record `dispatched_at` before sending and a sent order is never released on its own; recovery from a lost commit answer writes nothing more. Only the named-events paragraphs and the failure table were checked. |
| 2026-12-16 | 3.15 | Review 3 of #326: change() opens every table its block writes, billing included, before the transaction, and paid routes before the supplier call; the limits of the owed-event guarantee are stated; the automatic re-order keeps an accepted guid when storing it fails. Only those paragraphs and the failure table were checked. |
| 2026-12-16 | 3.16 | Review 4 of #326: the automatic re-order's recovery of an accepted guid is logged at once, retried as a whole and survives a cancellation. Only the failure table was checked. |
| 2026-12-16 | 3.17 | Added `application.info_requested` and `application.info_received` to the event table (#724). Only those rows were checked. |
