# Data governance and privacy engineering

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference v3.0 | 2026-12-09 | code [7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164).** Canonical audit implementation: [audit and logging](audit-and-logging.md). This reference covers lifecycle, classification, retention, data access and evidential boundaries. Legal compliance and runtime configuration not certified. [Privacy policy](../privacy-policy.md).

## 1. Data architecture and processing boundaries

```mermaid
flowchart LR
 A[Dealer and public input] --> B[API validation and identity]
 B --> C[Authorized domain processing]
 C --> D[(PostgreSQL docstore)]
 C --> E[(Sealed R2 objects)]
 C --> S[Approved supplier]
 D --> T[Trash and related manifests]
 T --> R[Restore or audited purge]
 D --> G[Sanitized audit hook]
 G --> H[(Audit events and seals)]
 C --> L[(System logs and findings)]
 D --> P[Provider retained history and backups]
 E --> P
 H --> X[External anchor and controlled exports]
```

TradeAPP has multiple data lifecycles rather than one deletion mechanism. Tenant data remains accessible only to approved roles; data returned to cover agents is a deliberately sanitized view, not tenant membership. Admin access does not make data public. Application stores and suppliers have separate deletion/retention obligations. No RLS or relational foreign-key enforcement observed in the Neon application schema; application permission checks are critical. Historical catalog inspection did not read customer records; details are private. EU object storage historically corroborated; current object inventory and provider public access remain unknown. See [database](database-architecture.md), [live catalog](neon-live-catalog-2026-12-09.md), [media](media-architecture.md), [tenancy](tenancy-architecture.md).

| Classification | Examples and source stores | Access / handling |
| --- | --- | --- |
| Public/reference | makes, vehicle_specs, brand assets, public policy | Catalogue validation; public reference is not unrestricted access to vehicle/customer records |
| Internal operations | operations_settings, separate ops schema, job/telemetry, deployment metadata | Admin/operator, redacted diagnostic outputs |
| Confidential dealer | dealerships, dealer_groups, users, submissions, drafts, stock_items, suppliers, saved_cars/searches, cover offers/declines | Tenant scopes, role/object checks, audit, limited field projection |
| Restricted identity | SA identity and bank fields on user/dealer data, licence-disc data, supplier ownership reports | Field crypto where implemented, narrow disclosure, no raw values in audit export |
| Private media | photo_blobs, submission_media, user_media, photo_uploads, stored_documents, R2 | Authorized API, grant-bound reads, encrypted R2 bytes, retention/sweep coordinated |
| Authentication/security | password hash, MFA, passkeys, challenges, resets, login failures, security events/approvals, partner keys | Hash/encryption according to credential type, expiry/session revocation, never export secrets |
| Financial and business | reward ledger/redemptions, report orders, partner_api_calls, deal details | Restricted role/scope; no complete SaaS billing currently |
| Audit evidence | audit_events/seals/checkpoint/bypass, system_logs, findings, scan state/pending | Admin only, redaction, append-only guard, HMAC/anchor where configured, explicit maintenance |

Dealer applications (#724): accepting one copies only the fields in the [onboarding mapping](../modules/dealer-onboarding.md) into the new dealership and dealer account. Registered name, business type, tax number, registered address, regions, extra branches and consent answers stay in the sealed application and leave with it at the 180-day purge. The generated password is returned once to the admin and never stored or logged in clear. A decline reason is admin-written text kept on the application until the same purge; the applicant is not told automatically.

Dealer application documents (#728): optional verification files are sealed in the private R2 `applications` namespace; the application row keeps only a short list. Images are re-encoded (metadata dropped) and active PDFs refused. A discarded draft's files go at once and a declined or undecided application's at its 180-day purge. Accepted dealerships keep theirs on the dealership's file until an admin removes one (owner, 15 December 2026), recorded as `dealership.document_removed`; every admin read is recorded as `onboarding.document_viewed`. The daily retention job deletes any file no application or dealership names.

Dealer application questions and the applicant's emails (#724, #727): an admin's question and the applicant's answer are sealed on the application (`info_requests`) and go with it at the 180-day purge; files added to an answer follow the application's document rules. An open draft keeps the address its applicant asked to be emailed at sealed (`contact_email_enc`) only until it is sent or discarded. For the daily limits each email sent is logged on the application with its time, a keyed fingerprint of the address and the caller's IP (`email_send_log`, at most five a day); when the application is purged, entries from the last 24 hours move to a row holding nothing else, deleted a day after its last entry. One-time links and codes are never stored: only their hashes, made when the email goes out; the links carry their secret in the URL fragment, which no server log sees. The receipt carries only the AP- reference. `email_verified_fp` is a keyed fingerprint showing the address was confirmed.

This is classification by purpose, not a claim every field encrypted. Use [security](security-architecture.md) and [configuration](configuration-register.md) for key separation and requirements. Encryption/pseudonymization not anonymization. Logs and pseudonymous view keys remain personal data; restrict exports and retention.

## 2. Governance capture and accountability

[governance.py](../../backend/governance.py) supplies same-transaction write audit for covered changes, excludes specified housekeeping collections/bookkeeping fields, sanitizes before/after and named details, tracks request context and actor (user, partner, named job or maintenance script). Request middleware audits writes, refusals and document deliveries, not every GET; sensitive views are explicitly recorded after authorized content ready and deduplicated per actor/view for 600s. All audit coverage exceptions, event schemas, sealing, scan algorithm and settings described in [audit and logging](audit-and-logging.md). Do not claim universal audit coverage: bulk inserts summarized; large bulk/vehicle catalogue exceptions, degraded stubs, best-effort outside-transaction events, bounded log buffers. An entry the database refuses for what is in it is stored with its text mended, or as a short entry that says so, and no longer holds up the ones behind it (#1499). Capture proof before marking control effective. Early origin/body/cookie refusals counted separately. Findings indicate signals; acknowledgement not evidence of remediation. Findings name the actor, the affected person and dealership in words, with ids on a separate technical line (#1149): those names and emails already sit on the admin-only audit trail, so no new personal data is collected and findings stay admin only. Finding e-mails carry names and detail only to active admins; an AUDIT_ALERT_EMAILS address that is not one gets severity, kind and a pointer to the cockpit.

Role boundaries: only admins for governance routes, audit export, reports, findings, trash; recent-step-up requirements apply where actual route declares them, not assumed for every admin action. API filters/pagination and private response policy detailed in audit reference. Direct SQL maintenance outside docstore may bypass application write hook; audit tables have triggers, not every business table. External supplier requests may create provider records beyond our deletion control.

### Governance screen loading (#989)

On web the governance route requests its screen module when opened. Route parameters are still read by the screen, so a link to the audit trail retains its destination. The loader keeps component code only. A failed import offers retry without displaying previous records. Admin checks and the server's access rules continue to protect each read and export.

### Manual and scheduled verification (#641)

The [Security NOC audit panel](../modules/security-noc.md#audit-integrity-1144) reads a bounded projection of the scheduled check. It receives seal numbers, counts, outcomes and timestamps. Digests, signing material, storage keys, raw errors and the unfiltered verification record stay off the wall. Comparison attempts reset on restart and a verified R2 listing restores up to five upload times.

When independent storage is configured, the [health panel](../../mobile/src/features/governance/HealthPanel.tsx) explains the difference between **Verify now** and the scheduled comparison, including while the first comparison is pending. The manual result appears immediately. A local success cannot clear an incomplete or failed comparison. A local failure still updates the badge.

For each verification the process records the last seal it already knows before the first read fixes the database snapshot (#1663). A later commit can advance the process while verification reads the earlier snapshot. The next check must include the newer observation. Finishing the earlier check cannot move the remembered seal backwards. A missing or conflicting earlier observation still fails the check. The finding remains available for investigation.

### Audit scan evidence (14 December 2026, #926)

For after-hours findings, [the scanner](../../backend/core/log_scans.py) keeps the work window, daily count, first and last times and a sample of methods and paths. The shared wall receives area labels from a fixed vocabulary and process-specific aliases. Original actions remain in the restricted findings register. Replay omits evidence that changed after the opening event. The list of known errors (`log_scan_known_errors`) stores each error's signature. New signatures leave out the whole VIN, not only its digits (#1575); the log line itself still quotes it, for admins only.

`audit_integrity.seal` times the candidate fetch after the transaction lock and head
checks. `lookback` includes up to 5,000 preceding sequence numbers and new entries.
`reconcile` starts at sequence zero. Both use the same ordered anti-join and batch
limit. The meter counts returned candidates before digesting and committing. Only the
chain, signed checkpoint and verification establish what was sealed. The meter retains
no row contents, IDs, digests, signatures or query text.

The count of entries still too new to seal, taken at the end of each pass, reads only above
the same sequence floor as that pass's scan (16 December 2026, #926). The quick pass can't
seal anything below its floor, so counting there only read the whole audit table each
minute. The hourly `reconcile` pass (floor zero) still counts every entry. The count is a
number on the job's status and holds no row contents.

[The disposable replay](../../backend/tests_docstore/test_audit_scan_cost.py) keeps two
inserts uncommitted through a busy pass. A 256-sequence shortcut misses one entry that
the normal window subsequently seals. The older entry still requires reconciliation.
The test collects warm plan type, duration and shared block counts in the test schema.
This comparison supplies no reason to shorten coverage or add a production index.

### Independently retained audit evidence

The [development evidence integration](audit-and-logging.md#daily-fingerprints-in-development-641) exports only seal numbers and chain digests to a dedicated locked EU bucket. Each advance creates a cumulative copy. A 90-day protection period starts on each object and does not automatically erase older copies. Keep access, policy changes and recovery under separate custody. Never include customer details, audit payloads, signing keys or media credentials.

## 3. Trash — recoverable deletion versus purge

[backend/trash.py](../../backend/trash.py) is the current recoverable deletion mechanism. Default TRASH_RETENTION_DAYS=0 (indefinite until explicit purge); Railway name present, actual value withheld. Not a backup or general DSAR implementation. Related docs explicitly supplied by caller, not relational cascades; submissions/users automatically include submission_media/user_media. Housekeeping push tokens/rate windows/counters, reversible toggles and catalogue replacement not trash path by design. An advert booking that another dealership replaces while it is running goes to the trash with its picture, as Clear does (#1614). Withdrawing a recon approval deletes the copy shared with other dealerships without the trash: the reviewed item keeps the evidence and can be approved again.

```mermaid
sequenceDiagram
 participant A as Admin/domain route
 participant T as Trash transaction
 participant D as Live collections
 participant M as Photo sweep lock
 participant E as Audit
 A->>T: move_to_trash filter and related records
 T->>D: Lock matching primary and related rows
 T->>M: Acquire sweep lock if media holders
 T->>T: Insert complete bundle
 T->>D: Delete originals
 T->>E: Record trash.moved
 T-->>A: Commit and return summary
```

| Trash document field | Meaning |
| --- | --- |
| id | Unique trash entry UUID |
| collection/entity_id | Primary record location and identity |
| label/reason | Operator-readable reason (potentially personal, protect) |
| dealership_id | Scope attribution |
| deleted_at | UTC ISO time |
| deleted_by | Actor type/id/name/email |
| request_id | Request correlation |
| counts | Count per bundled collection |
| bundle | Exact original documents per collection including internal _id |

Move: lock all matching rows via find_locked, append auto media manifests and explicit related rows, then hold sweep lock for photo/PDF holders; transfer references under same lock so GC cannot see half moved. Insert full bundle, delete originals, audit trash.moved with counts in same transaction; rollback leaves live state. Summary excludes bundle/_id. Admin preview route is sensitive, sanitized preview not public restore data.

Restore: lock trash row, hold sweep lock if media references, check original IDs absent, insert full docs with original IDs; DuplicateKeyError -> RestoreConflict and entire transaction rollback; unique fields (email etc) also conflict. An advertising slot has no unique index, so a restore takes that slot's lock and refuses when the slot holds another advert (#1499). For stored_documents acquire TOTAL_LOCK, prune per submission and check total footprint; overcapacity restoration logs error, new copies not stored until room, rather than refusing restore. Delete trash entry and record trash.restored in transaction. Concurrent restore/purge waits on locked trash row; second sees absent.

Purge: lock trash row, delete it and record trash.purged with reason/counts atomically. Does not by itself establish physical object deletion, backup expiry or supplier removal; unreferenced media reclaimed according to sweep/ref rules. Daily retention loop only while days >0, selects deleted_at older cutoff, purges under named job, counts remaining backlog, retries next day after error; economy schedule may align shared wake. No hidden legal-hold capability asserted. Before purge assess record obligations, related media, retention, proof and approved authority.

```mermaid
stateDiagram-v2
 [*] --> Live
 Live --> Trash: Move with bundle and audit
 Trash --> Live: Restore original IDs
 Trash --> Trash: Conflict or failed restore rolls back
 Trash --> Purged: Explicit reason or configured age
 Purged --> Residual: Backup or unreferenced object
 Residual --> Expired: Separate retention and sweep
```

### Restoring a dealer group (#1499)

A restored group takes its dealerships back, so billing is brought in line in the same transaction, as when a dealership joins a group. A dealership billed on its own that the group now pays for has its own billing stopped. The group's own billing stays stopped until an admin starts it. The answer says what changed. If that can't be done (the group's prices are higher), the restore is refused and the entry stays in the trash. The Trash tab shows the sentences after the restore.

### Validation before restore (14 December 2026, #358 and #364)

`trash.restore` locks the entry and prepares its records before inserting anything. Identity numbers and financial account numbers are sealed under their original record and dealership. Report callbacks are reduced to the accepted metadata and protected content. An unreadable value cancels the transaction and keeps the entire original bundle for investigation. An authorised restore preserves identifiers, relationships, contact details, vehicle data and file references. The protected bytes can change.

Audit copies redact sealed envelopes and encrypted fields, including queued credential revocations. Existing audit history is left intact. A successful database verification gives no evidence about historical exports, logs or retained backups. These copies need a separate inventory, recovery test and owner-approved retention decision. This change does not schedule deletion or alter retention periods.

## 4. Retention and deletion register

| Data | Source policy/default | Evidence or gap |
| --- | --- | --- |
| audit_events, audit_seals, checkpoint | Indefinite ordinary retention | Narrow signed maintenance path, not routine deletion |
| audit_findings | No retention implemented in inspected narrative | Open until acknowledged; governance policy decision required |
| system_logs | SYSTEM_LOG_RETENTION_DAYS=90 | Deployed value redacted |
| trash | TRASH_RETENTION_DAYS=0 | Explicit purge or age sweep |
| access requests | 180-day route policy | Verify actual eligible states and deletion coverage |
| Temporary upload references | PHOTO_UPLOAD_HOURS=24 default | Unclaimed sweep; manifests/trash retain live refs |
| Catalogue preview | 30 min staged preview | Separate cleanup job |
| Stored documents | Version/size caps, not a legal retention period | 5 versions/kind/audience and other caps; see reporting |
| Auth factors/challenges/reset | Expiry/revocation according to type | See security/API; not same as data deletion |
| Ops history/incidents | 7d history; resolved90d | separate ops store not verified deployed |
| Ops alert events | sent30d/dead90d; 2 days for unsent ones while no webhook is set (#1499) | no proof runtime configured |
| Market reference/listing data | Supplier/service rules | Consent/purpose/retention terms review needed |
| Neon history | Private provider setting | Retained history is not an independent backup |
| R2 | EU bucket corroborated | Lifecycle, lock, public access and independent backup unverified |
| Vendor copies / exports | Contract/operator policy | Inventory and actual deletion evidence required |

### Proposed retention by category (target, not adopted, #364)

**Today:** nothing below is built. Live records stay until someone deletes them, the trash keeps them indefinitely (owner, 11 December 2026) and only the periods in the register above run. The owner reviewed this proposal on 16 December 2026 and chose to keep everything for now: nothing is deleted on a schedule, and the table stays a proposal to revisit before production. A row becomes a rule only once the owner approves it. The legal periods are a starting point for a privacy adviser to confirm: five years for tax records (Tax Administration Act, SARS) and seven for company accounting records (Companies Act).

| Category | Proposed period | Then |
| --- | --- | --- |
| Cars: record, covers, outcome, photos, stored PDFs and supplier reports | 5 years after the car is archived | Deleted with its photos, files and reports; a retention deletion is a purge, not a move to the trash |
| Raw supplier callbacks that match no car | 90 days | Deleted; matched ones keep only the accepted content (#358) |
| Billing: invoices, payments, charges | 7 years after the tax period | Deleted |
| Dealer and user accounts | While active; 5 years after closure | Identity numbers, contact details and documents deleted; the name stays on the audit trail |
| Applications and access requests | 180 days (decided) | As today |
| Trash | Indefinite (decided) | As today; retention deletions above bypass it |
| System logs | 90 days (current default) | As today |
| Audit trail | Indefinite (decided design) | As today |
| Backups and provider history | The provider window as set | A restore re-applies deletions before traffic reopens |
| CSV exports | Not stored by TradeAPP | The downloading admin's responsibility |

Review actual values and operator retention approval. Retention clock may be UTC, local schedule or event age depending on subsystem. Do not conflate physical cleanup with access removal. A restore from backup can revive purged data; apply deletion ledger or reviewed remediation before reopening traffic.

## 5. Sensitive fields and export governance

Sensitive key redaction covers credential and ID/bank/disc variants; structured JSON inside strings sanitized, oversized/unparseable key-bearing content withheld. Values truncated/depth/list bounds; audit evidence is not backup. Field encryption and R2 sealing protect confidentiality, separate key escrow from data. Audit integrity maintenance redaction is constrained to permitted fields and marker/removal, signed txid reason, bypass evidence and updated seal signature, not arbitrary history editing. SEC-03 history scrub addresses older user/dealership entries, not arbitrary subject erasure. Entries about users and dealerships are redacted before they are written and marked `sec03_scrubbed` at once, so the scrub changes only entries without that mark (#934). A retention clean-up that finds nothing to delete records no maintenance. Verify actual runtime key material configured (names only in hosting), key rotation and old ciphertext recovery. Access controls must apply to exports, PDFs, temporary grants, logs, photo URLs and supplier responses; CSV restricted to authorized recipients, audit export event and private no-store. Never put live names, IDs, credentials, tokens, unredacted logs or private data samples in public repo.

## 6. Data subject requests and cross-border review (operating procedure proposal)

```mermaid
flowchart TD
 R[Request received] --> I[Verify identity and authority]
 I --> S[Scope DB, object, report and supplier records]
 S --> P{Approved legal retention or restriction}
 P -->|Retain or restrict| H[Record rationale and restricted access]
 P -->|Correct, export or erase| A[Approved operations and supplier request]
 A --> V[Verify effective result]
 H --> V
 V --> E[Record response and evidence]
 E --> B[Backup restore reapplication plan]
```

No automated DSAR system verified. Proposed accountable privacy lead register: request type, verified requester, purpose, relevant data categories and systems, lawful-basis/legal review, supplier transfer, approved retention exceptions, correction/deletion/export action, date, reviewer and evidence. Do not store unnecessary identity proof in ticket. For deletion inspect primary/related records, trash, media refs, report versions, auth/session state, audit redaction limits, logs, backups and suppliers; verify after completion. Explain restricted retained records rather than promise all data physically erased.

Cross-border register: Railway Amsterdam observed, Neon Frankfurt AWS, R2 EU destination; Cloudflare serves the web app and its edge may process requests globally (Vercel retired 16 December 2026, #1265); external provider and subprocessors not individually verified. Assess POPIA section 72, processor contracts, transfer safeguards, security, data subject rights and retention with qualified privacy/legal owner; no certification. Actual key, connection, operator scope and supplier contracts require private review. Public doc contains only names/defaults and nonsecret provider metadata.

## 7. Acceptance and operational evidence

For each new field or integration record purpose, ownership, permitted readers/writers, storage, encryption/redaction, retention/restore, supplier transfer and tests. Test cross-tenant read/write, private report grants, false/malformed token, admin permission and disclosure, trash rollback/concurrent conflict, sweep locking and PDF capacity, data restored after retention, audit stub/secret handling, export privacy. Production readiness: confirm actual retention settings, separate audit owner and seal key, external anchor, verified independent backups and recovery, privacy register and operator procedures. Relevant tests are indexed in [testing](testing-and-quality.md); no new test run or live purge/restore performed.

## Dedicated module contracts

[Public seller consent and deletion](public-valuation-architecture.md); [Voucher and referral privacy](rewards-architecture.md); [Scan data and telemetry](licence-disc-scanning-architecture.md). See these source-depth references for module-specific configuration, state, APIs, concurrency and acceptance conditions.

## Condition change records and recipients (#873)

Each cancelled cover has a separate required event with the cover and vehicle IDs, original
price, inspection revision and editor. Managers can read the vehicle log under its existing
dealership scope. The confirmation discloses only the number of active covers and a fingerprint
of their versions. Notices use the individual covering account's email and device routing.
The [handler](../../backend/core/condition_covers.py) skips missing or inactive users and
accounts that no longer act for the recorded dealership. A group manager who covered for a branch
still does, and is told (#1499).

An edited vehicle (#1117) is withdrawn and loaded again as a new version. Its confirmed covers are cancelled with the reason
"vehicle details changed". Each cancellation event is kept on the withdrawn record and names the new version's ID. The
notices link to the new version and carry no other personal data than the condition notices.

## Days in the live feed (#1063)

`feed_days` describes the car, not a person. It follows the car record: the same access, trash, retention and audit trail.

## Welcome set-up and applicant emails (#1130)

An accepted dealer's account carries `password_setup` (a pending flag and a fingerprint of the unknown first password) until the dealer chooses a password, an admin resets it, or a reset link is used. Set-up grants sit in `password_resets` with the other grants and their retention. Using one records `auth.password_setup` in the same transaction as the password change. A decline note reads the address from the declined application only while that application is inside its 180-day retention. The delivery log keeps only the masked address, under its existing 180-day purge.

Reset, sign-in lock and invitation emails are sent at once through the cockpit's email provider ([#1297](https://github.com/seantunley/tradeapp/issues/1297)). They leave no delivery-log row; the provider receives the address and the message, as for every other email.

An admin can change the sign-in email of a help desk user or a regional manager, and send a regional manager's invitation again (#1611). The named audit events, `regional_manager.email_changed`, `regional_manager.invited_again` and the help desk change, hold no address. The audit hook's own entry for the changed account keeps the old and new address, as it does for any account change. The [help desk finding](../../backend/core/log_scans.py) says that the sign-in email was changed, also without it. A cancelled link stays in `password_resets`, marked used and cancelled, under the same retention as the others.

Cover and feed emails (#1130 part C) carry what the matching push already shows the same dealer: the car's year, make and model, the cover amount and, for the car's owner, the covering dealer's first name and dealership (covers are not blind to the owner). They never carry a VIN, registration, identity number, a customer's details or a report link. The queued row holds those display values until it is sent, and the delivery log keeps only the event, masked address and status. Each email names the dealership it is about and goes only to a dealer who still reaches it, checked when queued and again when sent, so a dealer who moved to another dealership gets none. The dealer's own switches in `notification_preferences` (including the new `feed_ending`) stop the email at queueing and again at sending.

## Open findings indicator (#1199)

The admin sidebar needs only the number of open findings. Its [summary request](../../backend/routes/governance.py) skips reading individual categories, scan counters and the saved coverage document when badge=1. Acknowledging a finding removes it from the next count. The findings panel still obtains the full evidence after a scan or acknowledgement. To investigate a stale number, compare the full summary with the badge after navigation settles. The count alone gives no indication of scan completeness.

## Refused requests without sign-in (#311)

`GovernanceMiddleware` records API writes, document downloads and 401/403 refusals as an `api.request` row. Routine POST reads at `/api/vehicle-page`, `/api/stats/deal-outcomes/page`, `/api/cover/deadlines`, `/api/trading-desk/deadlines`, `/api/recon/estimate` and `/api/recon/status` use read semantics. Paid research and photo requests retain write auditing. The handler flags History export batches for the request trail and leaves search terms out of the audit event. A request with no signed-in user that is refused (any 4xx) now gets at most one row per address, method and status a minute (`_first_anonymous_refusal` in `governance.py`). Repeats in that minute are counted, and one system log warning (`say_anonymous_refusals`) gives the count once, naming the minute in SAST and separating repeats of a recorded address, method and status from refusals over the limit. It is said when the next minute's first refusal arrives, by a single timer at the end of any minute that counted something (so a burst followed by silence is still said, and idle minutes set no timer), and at shutdown (`flush`, which since #1499 waits until this last line is written too). So a script hammering sign-in, forgot password or an open form can no longer grow the append-only trail without limit. The audit trail keeps the first path for each recorded address, method and status. Later refusals in that minute with the same address, method and status, on any path, share that row and appear only in the repeat count. Read the counts that way: one row can stand for many paths. The Security NOC ([security_wall.py](../../backend/core/security_wall.py)) reads only the 401 and 403 rows among these refusals and shows the area of that first path; other refusals, such as a 429, are in the trail but not in its denials feed. Events that qualify for the request trail keep separate rows for signed-in users, successful changes and server errors (5xx). The counter is per process (the API runs one worker) and holds at most 10,000 distinct address, method and status combinations a minute. Past that, every further refusal from a new combination is only counted, in the over-the-limit figure, and gets no row. Tests: `test_governance.py::test_anonymous_refusals_get_one_row_a_minute` and `::test_anonymous_refusal_count_is_said_when_the_minute_goes_quiet`.

When the system log writer is told to stop at the moment a log line arrives, it now stops and the line stays in the queue (#1539). Before, it could miss the request and leave the shutdown waiting. Test: `test_stop_background_work.py`.

## VIN match warning (#1044)

A car saved with a mismatch carries `vin_mismatch`: the differing fields, whether the warning was skipped, `check_unavailable` when the app's last check couldn't answer (so it isn't known whether a warning was shown), the user's ID and the time. It is on the record and in the audit trail as `submission.vin_mismatch`, written in the transaction that saves the car. The event holds the years, makes or models that differ, not the VIN. The covering-dealer view is an allowlist and leaves the field out; a test checks this. It is kept as long as the car's record and its audit entry are. The check itself is a diagnostic: if its optional model read fails, nothing is recorded for the model and the car is saved.

## Give cover preferences (#1159)

Each cover agent's choices and learning switch live in a separate per-user row. The personalised Waiting route reads that row after normal cover-agent and dealership checks. Preference values are excluded from audit entries. Reset replaces the choices with an empty selection and turns learning off on save. Account deletion moves the row to the same trash entry as the account, so restore and permanent purge cover both. Learning reads existing operational activity in the current dealership scope. Its aggregate cache expires after 45 seconds and creates no durable activity profile. See [Give cover preferences](../modules/cover-picks.md).

## Retired business events (#638)

`core/business_events.RETIRED` keeps `submission.priced`, `submission.repriced` and `cover.expired`: nothing emits them any more (TradeAPP no longer prices cars, #331; covers no longer expire, #454), but entries recorded before stay findable. The audit trail's action filter lists them after the live events in their group, marked "(retired)". A test checks that no retired event is emitted or listed as live.

## Billing estimate retention (#1255)

The [audit hook](../../backend/governance.py) excludes the disposable `entries` payload only on the `balance-estimates-v1` row of `billing_state`. Creating that cache with just its identifiers and payload or refreshing the payload creates no audit event. A change to a separate field on that row still records that field. Counter, schedule and claim rows keep their normal history: about five changes a day. The two job locks (`lease` and `dunning-lease`) are left out, because each is renewed at every step and a job can run up to 96 times a day while Lago is behind. The rule is the same with billing on or off: until #1498, switching billing on left the whole table out. The [PostgreSQL test](../../backend/tests_docstore/test_balance_snapshot_audit.py) verifies the writes as well as the audit entries.

## Every change event is guaranteed (#326)

`core/business_events.SAME_TRANSACTION` now holds every event that names a change: covers, submissions, outcomes, stock and report orders join access, credentials, accounts and balances. Seven events name no change and stay best effort, each with its reason in `NO_CHANGE_TO_COMMIT_WITH`: sign-out, report runs, exports and the four sensitive views. A test fails if an event is in neither list. The audit evidence for a business action can no longer be lost by a restart between the change and its named line.

## Vercel removed (#1265)

The web app's host is Cloudflare. The privacy policy (app, prototype copy and `docs/privacy-policy.md`) no longer lists Vercel as a processor and names web hosting under Cloudflare. The running-cost store ignores a Vercel reading or override saved before the removal.

## Alert centre and a switch for every push (#449, #1282)

`alerts` keeps, for each dealer, the title, message and app link of every push they were sent, for 90 days (expiry on `created_at`, run in process as for `push_events`). It holds only what the push already showed that dealer, such as car names and cover amounts; no contact details or identifiers. Only the recipient reads or changes their rows, and only while they reach the dealership the alert is about (`dealership_id`). A dealer's switch stops the push and the email, not the alert (owner, 17 Dec 2026). The condition-change notice ([condition covers](../../backend/core/condition_covers.py)) is unchanged apart from carrying the `cover_lost` switch. Details: [notifications](notifications-architecture.md#alert-centre-built-449).

## Short-lived public market observations (#1306)

The worker writes only the public projection after winning publication. It removes query strings, photos, notes and seller fields. Match decisions, dealership, requester, private derivative and submission references stay outside the reusable observation. As with existing market observations, routine cache writes are excluded from business change auditing. Permission and access checks remain mandatory. Rows older than a day enter bounded deletion.

## Sign-in audit consistency (#1444)

The [sign-in transaction](../../backend/routes/auth.py) records auth.login with the locked account before it can issue a session. A failure rolls back the family. [Remote logout](../../backend/routes/devices.py) commits the target revocation, push cleanup and auth.device_signed_out together. Audit details identify the target by an opaque handle. Session credentials remain outside the event.

## Permanent deletion and visitor addresses (#1459)

Deleting a record from the trash for good needs an administrator, a reason and that administrator's own passkey or authenticator code from the last 10 minutes. Restoring it needs only the administrator. Rate limit rows now hold an IPv6 visitor's network instead of the full address. The audit trail still keeps the full address. Leads of the public valuation module are kept while the module is switched off, and nothing serves them.

## Read timing (#1444)

The [request pipeline](../../backend/server.py) keeps the existing governance and threat middleware, refusal accounting and response protections. Only successful, explicitly selected read checkouts can overlap a connection reset. Writes, commit callbacks and audit records stay on their existing paths. Pool reset errors are logged by exception class without query text or parameters.

## Session invalidation (#1444)

The existing [change hook](../../backend/governance.py) schedules local profile removal after a committed family revocation, deletion, reassignment or deadline reduction. Rollback leaves the profile intact. Rotation can retain the earlier, stricter deadline. The callback does not replace any audit entry or change its transaction.

## Dependency advisory exceptions (#1453)

[The exceptions file](../../.github/audit-exceptions.json) holds three entries, each until 31 January 2027. One is Pillow's `ImageMath` advisory: no fix is released and the server never uses `ImageMath`. Two are `domutils` advisories (#1489): the icon-drawing library can't take the fixed version yet and the app never calls the affected functions. The `zod` entry is removed. Each entry still names the advisory, package, reason, scope, owner and expiry, and the gates fail on any expired entry.

## Audit entries in the statement they describe (#1444)

The [audit hook](../../backend/governance.py) builds the same entries as before. [docstore](../../backend/docstore/__init__.py) stores them in the same SQL statement as the change, so neither can exist without the other. An update written only when the record is still the version that was read records exactly that version as the old value. If nothing changed, no entry is stored.

A change to more than 50 records is written in parts inside one transaction. It is still one act in the trail: one summary with the count and the ids, and one entry per record tied to it by `bulk_id`. A bulk insert that meets a duplicate keeps one summary of what was stored. A named event joins the transaction of its change without a savepoint, because its failure already rolls the change back. [test_trail_complete.py](../../backend/tests_docstore/test_trail_complete.py) covers the bulk cases.

## Automatic closes and removed accounts (#1499)

A car that closes by itself is recorded as the system's work (`outcome-expiry`), whether the daily job or a screen closed it (#1499), without the name, address or device of the person whose screen set it off ([governance.py](../../backend/governance.py) `system_actor`). Earlier audit entries aren't rewritten; the dealer's deal log shows them as TradeAPP's.

Deleting or archiving a dealer's account closes that dealer's open covers in the same transaction, with the reason `account removed`. The cover record stays with the car, as before. The notice to the car's owner gives the amount and the car, and no name or contact detail of the removed dealer.

## Condition added after a deal (#1533)

Completing a car loaded unseen stores the same vehicle details as an ordinary submission: condition, service history, recon and their photos. No personal data is added. They become visible to every dealer who can already open the car, through the existing cover view, which leaves out private notes to the detailer. The notice to covering dealers names the car only.

## After the UX check of 25 December 2026 (#1536)

New log findings, reports and business events spell the brand "TradeApp"; stored rows keep the wording they were written with. Rule names, categories and retention are unchanged. The cockpit's audit screens show dates in one style.

## Where a car was loaded (#1563)

`loaded_location` can say where a person was, so it is personal data. It is kept on the car record with the same trash and retention, and is shown to admins only. A draft holds it too, until the draft is sent or deleted: [move_to_trash](../../backend/trash.py) leaves it out, because the trash keeps drafts indefinitely. The permanent audit trail never copies it from either record (`AUDIT_OMIT_FIELDS` in [governance](../../backend/governance.py)). The dealer is told on Submit's vehicle step, and the device asks for permission. The [privacy policy](../privacy-policy.md) names it in section 3.2, gives its purpose in section 4 (checking the province given for a vehicle; owner, 28 December 2026) and lists the permission in section 12. Admins make that check by eye; the app doesn't compare the two.

## Moving a person, and declined applications (#1612)

When an admin moves a person to another dealership ([tenancy](tenancy-architecture.md#moving-a-person-to-another-dealership-1612)), their valuations, stock and reports stay with the old dealership and they stop reading them. Their saved drafts go to the trash under the old dealership, where an admin can restore or purge them. The ID number is sealed again for the new dealership inside the same transaction and is never shown or logged.

Declined applications are now listed for admins, with the reason, until their existing 180-day purge. Reopening one does not extend it. Correcting an applicant's email or dealership name replaces the value on the application, and the audit entry names the fields only.

## Ava permissions and private inspection media (#1639)

Voice and camera use the inspection credential on the server. The dealer opts in to a video-capable session before connection and separately starts sharing. The ordinary voice path negotiates no camera. A single send-only H.264 video section uses WebRTC with DTLS-SRTP. The phone sends media to the provider directly. The API holds a separate authenticated supervision connection. The provider processes the media and its own data-handling terms apply. TradeApp requests `store: false`. This is not a guarantee of provider-side zero retention.

The reservation belongs to the inspector, selected dealership and sign-in family. A legacy token without a family uses a fingerprint of that token. The API rechecks the original account and dealership before releasing the answer and every 15 seconds during a connected session. Startup requires a successful check. An established call closes on loss of access, disabling a negotiated camera or two consecutive transient failures. Each check has a three-second deadline. The browser stops local capture when the page is hidden or the signed-in user changes. Consent, track start and track stop are application controls. The API cannot inspect frames on the direct media path or guarantee instantaneous closure during a network partition.

Only an explicitly shared live camera track goes to the voice provider through WebRTC. TradeApp retains no live camera frames. The normal photo upload flow stays separate. A private audio clip can contain spoken advice and its own bounded topic index. The index follows the original clip through draft, submission and removal. An authorised listener may search that clip locally. [Audit sanitisation](../../backend/governance.py) redacts the nested `topics_v1` field and the hashes used for private corrections and session tickets. The administrator sees aggregate counts and estimated duration, with no playback permission granted by the dashboard.

Only ordinary changes to the fixed live reservations (ava-live-00 through ava-live-7f in ai_usage) and daily counters (ava-day-YYYY-MM-DD in operations_settings) skip row auditing. Quotas, preference changes, corrections, platform settings, requests and collection drops retain their audit policy.

Platform switches govern access to new work. Disabling indexing suppresses topic retrieval on the next playback request. It does not erase bookmarks already stored, revoke audio already downloaded or change the original recording's access rules.

[AVA platform settings](../../backend/routes/ava.py) require a fresh security operator check inside the settings transaction. The named `ava.settings` event captures the reason, previous and new value, switch and revision. A failed event rolls back the switch. Dealer-approved suggestions stay scoped to the inspector and dealership. The ordinary document audit captures the approved part change while masking the vocabulary fingerprints. Daily activity counters can be incomplete and cannot prove that a particular dealer performed an action. Recording bookmarks share the clip’s access boundary and remain approximate navigation aids.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-16 | #1255 | Limit the estimate exception to one cache payload. |
| 2026-12-09 | 1.0–2.0 | Initial lifecycle and inventory |
| 2026-12-09 | 3.0 | Source-level trash transaction and reference lifecycle, classification, retention, audit boundaries and privacy operation contracts |
| 2026-12-09 | 3.1 | Cross-referenced dedicated module contracts |
| 2026-12-12 | 3.2 | Described when audit entries are marked as redacted (#934); only that paragraph was re-verified |
| 2026-12-14 | 3.3 | Added evidence handling for #641. Review limited to the optional comparison contract. |
| 2026-12-14 | 3.4 | Governance screen loading (#989). Reviewed the changed contract only. |
| 2026-12-14 | 3.5 | Condition change records and recipients (#873). Checked this change only. |
| 2026-12-14 | 3.6 | Classified feed_days (#1063). Only this change was reviewed. |
| 2026-12-15 | 3.7 | Covers cancelled when a vehicle is edited as a new version (#1117). Only this change was reviewed. |
| 2026-12-15 | 3.8 | Recorded fingerprint transfer and retention (#641). Review limited to this change. |
| 2026-12-15 | 3.9 | Clarified the verification badge and manual check result (#641). |
| 2026-12-15 | 3.10 | Welcome set-up marker and applicant emails (#1130). Only this change was reviewed. |
| 2026-12-15 | 3.11 | Cover and feed emails: what they carry and the switches that stop them (#1130). Only this paragraph was reviewed. |
| 2026-12-15 | 3.12 | Findings name people and dealerships in words, admin only; finding e-mails carry names only to active admins (#1149). Only this change was reviewed. |
| 2026-12-15 | 3.13 | Documented the administrator wall projection and evidence lifetime (#1144). |
| 2026-12-15 | 3.14 | Documented after-hours evidence minimisation (#1145). |
| 2026-12-16 | 3.15 | Separate the open count from scan evidence (#1199). |
| 2026-12-16 | 3.16 | Refused requests without sign-in: one trail row per address, method and status a minute (#311). Only this section was checked. |
| 2026-12-16 | 3.17 | The minute's refusal count is said at the minute's end and at shutdown, naming the minute, repeats apart from overflow (#311 review). Only this section was checked. |
| 2026-12-16 | 3.18 | The limit counts address, method and status combinations, not addresses; one row can stand for several paths, and the security wall sees only the first (#311 review note). Only this section was checked. |
| 2026-12-16 | 3.19 | Added “VIN match warning (#1044)”. Only this section was checked. |
| 2026-12-16 | 3.20 | `check_unavailable` on the VIN mismatch record (#1044 review). Only this section was checked. |
| 2026-12-16 | 3.21 | The trail keeps the first path; the Security NOC shows its area for 401 and 403 refusals only (#311 review note). Only this section was checked. |
| 2026-12-16 | 3.22 | The business data list no longer names deal profit details (#833). Only this section was checked. |
| 2026-12-16 | 3.23 | The seal pass's waiting count reads only above its own scan floor; the hourly pass still counts everything (#926). Only this paragraph was checked. |
| 2026-12-16 | 3.24 | Proposed retention by category, kept as a proposal: the owner chose to keep everything for now (#364). Only that section was checked. |
| 2026-12-16 | 3.25 | Retired business events kept in the action filter (#638). Only that section was checked. |
| 2026-12-16 | 3.26 | Every change event commits with its change; the rest are listed with reasons (#326). Only this section was checked. |
| 2026-12-16 | 3.27 | Vercel removed from the processors and cost store (#1265). Only this section was checked. |
| 2026-12-16 | 3.28 | Dealer application questions, answers and the applicant's one-time links and code (#724, #727). Only that paragraph was checked. |
| 2026-12-17 | 3.29 | Alert centre and a switch for every push (#449, #1282). Only this section was checked. |
| 2026-12-17 | 3.30 | Resend removed: emails sent at once go through the cockpit's email provider (#1297). Only this change was checked. |

## External dealer confirmations (#991)

The outside_contacts and outside_sales audit projections omit encrypted personal details, destination fingerprints, access material and binding hashes. The sales row retains the seller amount and current response state. An unmatched buyer amount never enters a document. Outside limits contain keyed identifiers and timestamps. An email suppression is stored separately from the contact so editing the directory cannot bypass it.

External covers (#1478) are rows of the same outside_sales collection with the same sealing and audit omissions. The amount is the selling dealership's own record and is shown to the outside dealer only after the SMS code. When a manager includes external covers in the internal Dealer File (#1635), the outside dealers' names, the person's name, the status and the price are printed in it and kept in that stored PDF, under the same access as the covers it already lists. Phone numbers and email addresses are never printed.

See the [outside sales reference](../modules/outside-sales.md) for the state transitions, controls and test evidence.

### Private TradeApp Cover Certificate (#1379)

Each authorised certificate download emits `document.cover_certificate_downloaded` with the cover ID, submission ID, dealership, amount, cover timestamp and fingerprint through the business event trail. The PDF itself is never included in audit payloads. Certificates are generated on demand and not persisted; owner documents retain the existing stored-document insert audit. The certificate delivery path writes its download event in a transaction before returning bytes.
