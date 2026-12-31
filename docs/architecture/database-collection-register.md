# Database collection register — source-derived inventory

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**v3.0 | 2026-12-09 | main 7f4dd8cc**. This register records names explicitly prepared in startup TX_COLLECTIONS, not a dump of live tables. Some optional or legacy collections may not exist. Add collections as code and live inventory evolve.

| Domain | Startup-prepared collections |
| --- | --- |
| Identity and tenant | users, dealerships, dealer_groups, access_requests, user_mfa, passkeys, session_families, login_failures, login_lock_notices |
| Trading | submissions, cover_offers, submission_drafts, saved_cars, saved_searches |
| Vehicle data | vehicle_specs, catalogue_previews, catalogue_versions, market_estimate_history, market_listings |
| Report integrations | report_orders, vin_report_orders, cartrust_callback_deliveries, cartrust_unmatched_callbacks |
| Media | photo_blobs, photo_uploads, r2_copies, stored_documents, submission_media, user_media, advertising_slots |
| Rewards | reward_ledger, reward_redemptions |
| AI | ai_result_claims, ai_usage, report_ai_jobs |
| Security and audit | audit_events, audit_seal_checkpoint, log_scan_pending, security_approvals, security_events, system_logs, trash |
| Notifications and scan | notify_outbox, scan_event_quota, scan_events, scan_links, support_feedback_quota |
| Operational | migrations, operations_settings, partner_api_clients |

Additional names observed in index/writer code: stock_items, cover_declines, counters, suppliers, partner_api_calls, public_submissions, push_tokens, password_resets, market_searches. Not exhaustive. Physical schema per [database architecture](database-architecture.md), source [startup](../../backend/core/startup.py) and [transaction inventory test](../../backend/tests_docstore/tx_inventory.py).

## Billing credit collections (#1479)

`billing_credits` holds one row per payer: `id` (the payer), `balance` and `updated_at`. `billing_credit_ledger` holds one row per movement (purchase, use, admin adjustment). Its `_id` is the movement's idempotency key, and each row has the change and the balance after it, so a balance can be rebuilt from the ledger. `billing_credit_requests` holds a manager's request for a credit invoice, with a copy of the bundle asked for and its state, and who cancelled it and when. A `billing_charges` row an admin marked as invoiced by hand has `by_hand` (who, when, reference) (#1499). All three, and `billing_charges`, are in TX_COLLECTIONS. So is `billing_clients` (#1499): a change to a dealership or a group marks its billing record in the same transaction. It was already in the start-up allowlist, so the set of tables did not change. The admin's bundles are a row of the existing `billing_settings`. See [billing](billing.md#12-credits-1479).

## Recon collections (#1414)

`recon_costs` contains private rates, revisioned invoice lines and manager-controlled benchmark participation. `recon_research` stores scoped evidence, optional allowances, checks and photo hints. Separate published records contain only approved public price data and expiry metadata. Reads enforce expiry before cleanup. See [recon estimates](../modules/recon-estimates.md).

## Inspection preferences (#1634)

The [inspection settings service](../../backend/services/inspection_preferences.py) updates optional `users.ava_preferences` fields for the authenticated account. Mode, address, nickname, language, pace and detail are independent of recordings. Each patch sets only selected fields. Changing away from nickname clears that field. The first acknowledged fresh session per South African date conditionally replaces `users.ava_last_start` (ISO date). Neither field is indexed. Existing accounts need no backfill. Reverting the feature leaves the fields unused.

## Inspection recording references (#1450)

`photo_uploads` holds a `recording-` prefixed ID and nested recording entry containing the original blob reference, uploader, dealership, mode and creation time. A draft checkpoint binds `recording_dealership_id` and stores the entry under `submission_drafts.media[].recording` and keeps only its opaque ID in form data. Submission moves the claimed entries to `submission_media.recordings`. Resubmission can inherit recordings from the previous vehicle record. Claims lock draft and upload rows, check ownership and freshness and coordinate with the sweep lock in the write transaction. A stale claim returns 409. An eligible owner detail read projects the recordings manifest by vehicle ID. List reads avoid the audio blobs.

## Dealer valuation checkpoints (#1385)

[Draft saves](../../backend/routes/drafts.py) use the existing `submission_drafts` collection. A new checkpoint checks both live drafts and `trash` under a lock for its dealer-scoped create key. A retry can claim only the untouched first revision. An update matches the prior save time and the dealer ID. The optional `generated_label` flag distinguishes automatically refreshed labels from custom ones. No new collection or backfill is required. A car's `idempotency_key` in `submissions` is always its draft's, `draft-<id>`, also when it was sent before the draft was saved (#1499). Cars that an older server kept under the key as it was sent are changed to their draft's key once, in the background after the server starts. The marker is `submit-keys-by-draft` in `migrations`, with the number of cars changed in `cars` and the number found twice in `twice`. Until that row is there, a new car sent from a draft is also compared with the same dealer's cars under older keys. The unique index on `idempotency_key` stays as it is.

## Give cover preferences (#1159)

`cover_preferences` holds one row per user, keyed by `_id`. Only the personalised Waiting read and preference save use it in normal operation. The startup preparation and runtime allowlists include the collection. The owner migration prepares its table and grants before release. The worklist learns from existing `cover_vehicle_views`, `cover_offers` and `submissions`, and excludes the agent's `cover_declines` before the cap. Account trash and restore carry the preference row with the account.

## Database objects that are not collections

| Object | Purpose |
| --- | --- |
| `ops.ops_actions_ack` (#1043) | Partial index on `ops.actions (incident_id, id DESC)` for `action = 'acknowledge'` in the independent Operations database. The [schema script](../../backend/operations_schema.sql) creates it explicitly. Application startup and collection retention are unchanged. |
| Schema `docstore_internal` | Holds functions shared by every collection table, outside the application schema, so dropping or moving that schema never removes them |
| Function `docstore_internal.raw_only_v3` | Sets `raw_only` on every insert and update (#858). Earlier versions (`raw_only_v1`, `raw_only_v2`) can remain after an upgrade; no table uses them once its trigger has moved |
| Trigger `docstore_raw_only` | One on each collection table, enabled ALWAYS; calls the function above |
| Query indexes, named `<table>__s_<field>` and `<table>__o_<field>` | Two on each field listed in [query_indexes.py](../../backend/query_indexes.py), built in the background after start-up, for sorting, date ranges and long lists of values. The newest is `submission_id` on `cover_offers`, which every car list uses to read its cars' covers (#933). The owner job compares each with the code before recording it as prepared (#1103): `_e_<name>` objects on `_expected_<n>` table copies exist only inside its rolled-back transaction |
| `cover_offers__agent_history` and `cover_offers__agent_legacy` (#856, 14 December 2026) | Agent page order and a partial index of unusual sort values. Car lookup uses the existing unique string ID expression on `submissions`. No new collection or retention rule. |
| Column `submissions.light` and its indexes `submissions__l_...` and `submissions__light` (#1459) | A generated copy of `doc` without its 16 large fields, for lists, counts and look-ups. Nothing writes to it. The indexes on `doc` stay for older builds until a later release removes them |
| Comment on each `raw_only` column, `backfilled <trigger> <function>` | Says the table's flags are complete, so reads may use them. Missing on a table that refuses the start-up job, such as `audit_events` with old rows; reads of it check the full text (#937) |

The rule itself is in [database architecture](database-architecture.md).

### Collection setup and measurements (14 December 2026, #129)

`Collection._conn_pool` reports the first-use checkout under `table_acquire`. A wait
that reaches its deadline before obtaining that connection leaves table creation
pending for another attempt. The meter uses process memory and fixed workload names.
It adds no collection, index, column or per-collection label. Audit scan row totals
refer to returned candidates from `audit_events` after excluding matches in
`audit_seals`. They cannot substitute for reading `audit_seal_checkpoint`.

## Source-only register boundary

The owner migration uses the explicit [runtime collection list](../../backend/docstore/runtime.py) for both startup and lazy collections. In restricted mode an unlisted collection fails on first use. Add each new name before rollout and prepare it under the schema owner. The grant list treats `audit_events`, `audit_seals`, `audit_seal_checkpoint` and the SQL-only `tradeapp_audit_bypass` as append-only for the application. The checkpoint's one row advances through an owner function. No blanket grant reaches unrelated tables.

The startup and writer inventory above is not the observed physical catalog. Compare actual tables, indexes, triggers and grants in private operator evidence; no live catalog is published. See [database architecture](database-architecture.md).

## Session families (#714)

`session_families` holds one row per sign-in, written by [session_family.py](../../backend/core/session_family.py): whose it is, the
current token's id and the one before it, how the person signed in, when the session ends and whether it was ended early.
It holds no token. Start-up creates the table, and `user_id` has query indexes. A person's rows are removed at their next
sign-in once they are a day past their end.

## Vehicle condition records (#965, #1012, #1033)

Drafts can retain numbered description reminders in `marked_panels[].other` and `marked_panels[].note` (#1556). A submit, resubmit or condition edit rejects a remaining reminder before writing to `submissions`. The reminder number only identifies wording to correct within one dictation. It is never a permanent item key.

Detailing uses `submissions.marked_panels` with `detail_*` keys, optional `note`, `recon_zar` and the existing `other` description. Derived `reconditioning_items` are matched by `body_panel`. There is no new collection or independent subtotal stored.

`marked_panels[].other` stores a single-line description. `marked_panels[].tread_mm` is optional on tyres. A wheel can have two linked costs, for example `left_front_tyre` and `left_front_rim`, each with independent evidence. The server derives `Tyres`, `Rims` or `Mechanical` from the part ID.

Drafts keep the estimated cost in `marked_panels[].recon_zar`. Submissions also materialise each priced panel as a recon item keyed by `body_panel`. The original `panel_photo_ids` reference the existing media slots independently of recon costs. The feature adds no collection or retention rule.

`submission_media.panel_photos.slots` holds immutable evidence entries, each with an original and a display reference. New entries include `capture.user_id`, `capture.at` and `capture.take_on`. Legacy photos keep the original part ID as the slot and have no capture stamp. The submission retains `panel_photo_ids` only. The existing blob sweep follows all slot references.

`PATCH /api/submissions/{id}/condition` updates `submissions.mechanical_condition`, `cosmetic_condition`, `interior_condition` and `history_condition` with `overall_condition`, and the weighted `condition` number that follows from them (#1037). Retention and access are unchanged.

## Regional access and directory reads

Existing users hold reporting_group_id, reporting_mode, managed_dealership_ids, managed_provinces and an integer scope_version. Group removal increments that version for affected accounts. [Directory queries](../../backend/core/regional.py) read dealer_groups and dealerships. No separate membership collection is introduced.

## Dealer management centre

The [directory](../../backend/routes/regional_managers.py) reads pending records in access_requests and counts archived users separately from archived dealerships. The index builder adds submission lookups by dealer_id and dealership_id and ledger lookups by user_id. List responses use named fields.

## Regional invitations and account settings

[Provisioning](../../backend/routes/regional_managers.py) writes scope_version zero and invitation_pending on the new users row. The password_resets entry marks the invitation. Password setup clears the pending flag. Session revocation and audit writes use the existing collections.

The invitation email reads `notification_settings` for the email provider chosen in the cockpit ([#1297](https://github.com/seantunley/tradeapp/issues/1297)); so does every other email sent at once. It writes no row of its own: the password_resets entry is the invitation's record.

## Regional reporting indexes

The [query index builder](../../backend/query_indexes.py) adds a valuation date lookup and a dealership plus date lookup on submissions. Both use created_at with submitted_at as a fallback. They add no new collection or stored copy of a vehicle. The backend applies live membership before counting outcomes.

## Vehicle catalogue rows (#1019)

`vehicle_specs` holds one row per make, model, derivative and model year: passenger cars and light commercials of the last 20 model years (`MAX_AGE_YEARS` in [import_kredo_flatfile.py](../../backend/scripts/import_kredo_flatfile.py)). The bundled file has 53,999 rows, from 2006; a database keeps the list it already has until an admin loads a new one.

## Notification records (#866, stage 1)

`stock_items` is prepared at start-up in TX_COLLECTIONS since #1117's review: the stock routes and the vehicle edit write it inside transactions that hold the car's lock. It was already in the start-up allowlist, so the set of tables did not change.

`outvin_vin_cache` and `partner_api_rate` are prepared at start-up in TX_COLLECTIONS too (#1459): a partner lookup reads the first and writes its claim to the second inside one short transaction that holds the VIN's lock. Both were already in the start-up allowlist, so the set of tables did not change. The same goes for `catalogue_settings` (#1499): a catalogue change reads and writes its one row inside a transaction. And for `billing_state` (#1615): its `dun:hold:<invoice id>` row says the daily run held the payer for that invoice, reversing a payment removes it, and an admin's lift marks it `waived`, which keeps it for good.

`notification_settings` and `notification_deliveries` are prepared at start-up (TX_COLLECTIONS) and belong with "Notifications and scan". Besides its one settings row, `notification_settings` keeps one small row per notification template an admin has edited (`template:<event>:<channel>`, #1130), read by id only. Their contracts are in [database architecture](database-architecture.md) and [notifications](notifications-architecture.md).

## Condition and cover fields (#873)

In `submissions`, `cover_revision` tracks the last change affecting a cover, and
`cover_relisted_at` restarts the feed following a confirmed cancellation. The original
`created_at` remains the age and reporting anchor. In `cover_offers`, status `cancelled`
stores `cancelled_at` and `cancelled_reason`. A fresh cover moves that evidence into the
previous price's history. The independent audit event retains the closure after renewal.

When a dealer's account is deleted or archived (#1499), an open cover becomes `closed` with `closed_reason` `account removed`. A
cover that an outcome had settled keeps its status and gets `account_removed: true`, which keeps it closed if that outcome is
undone. Both are fields inside the stored document: no table, column or index changed.

## Recon photos in photo_uploads (#1029)

`photo_uploads` now also holds photos the dealer added to a reconditioning line and has not submitted yet. The fields, the owner and dealership on each row, and the 24-hour expiry are unchanged. The [submission](../../backend/routes/submissions.py) removes the rows it uses, and `submission_media` then names their bytes.

## The car's own province (#1558)

In `submissions`, `province` is the one the dealer picked for the car, or null for its dealership's. It describes where the car is offered from, not a person, and follows the car record. `dealerships.province` stays the dealership's own, set by an administrator. Repair-cost estimates and invoices keep using the dealership's.

## Days in the live feed (#1063)

In `submissions`, `feed_days` (1 to 30) is the dealer's choice when loading the car. The end of the feed is worked out when it is read and never stored.

## share_links (#1092)

| Collection | Holds | Key | Removed |
| --- | --- | --- | --- |
| `share_links` | One shared link to a car's valuation details: `submission_id`, `dealership_id`, `user_id`, `feed_end` (the car's feed end when shared), `shared_by` {name, company, phone}, `created_at`, `expires_at`, `purge_at` | `id`: SHA-256 of the link's secret | TTL on `purge_at`: at most 24 hours after sharing |

## Owner job record in migrations (#1103)

| Collection | Holds | Key | Removed |
| --- | --- | --- | --- |
| `migrations` | `owner_job`: the `shape` prepared so far (every table, unique and query index the owner jobs prepared, by name and definition hash; earlier items are kept, because nothing is dropped), the last job's `shape_hash`, `commit`, `environment`, `prepared_at`, `result` (`complete` or `incomplete`), `missing` (query indexes it could not build, or found built differently from the code), and the last passing check's `verified_at` and `verified_commit`. `owner_job:<time>`: one row per owner job with the same details, without the shape. | `_id` | Kept. A few rows per schema change; the current row is replaced in place. |

Written by `backend/scripts/database_roles.py`: `prepare` (owner login) writes both rows; `check` (restricted login) only sets the verification fields, after every required object passes. Nothing else reads them. They hold no personal data. The runtime login can write this table, so the rows are operational metadata, not tamper-proof evidence; values read back are validated before they are printed.

## Dealer application records (#968)

| access_requests state | Stored data and removal |
| --- | --- |
| draft | Token digest, start address and time, revision, step and sealed payload. Expires seven days from start. |
| discarded | The payload and digest are removed immediately. A quota marker remains until cleanup after one day. |
| new | Standard request contact fields, encrypted application details, consent version and timestamp. The digest supports replay and the original start markers prevent quota resets. Retention runs from submission for 180 days. |
| accepted (#724) | As `new`, plus `decided_at`, `decided_by_admin_id`, `dealership_id` and `user_id`. The new dealership and user carry `onboarding_application_id`. The same 180-day purge removes the application; the dealership and user stay. |
| documents (#728) | On draft and submitted rows: a short list (id, kind, type, size, sha256, uploaded_at) of files sealed in R2; never the file. Removed with a discard. On acceptance copied, with `application_id`, to the dealership's `verification_documents`, which an admin can trim. JSON fields on existing tables: no table or index changes. |
| declined (#724) | As `new`, plus `decided_at`, `decided_by_admin_id` and `decline_reason`. Removed by the same 180-day purge. |
| needs_info (#724) | As `new`, waiting for the applicant's answer. `info_requests` lists each question (`id`, `asked_at`, `asked_by`, sealed `message_enc`) and its answer once given (sealed `reply_enc`, `replied_at`, `document_count`); `reply_grant_hash` and `reply_grant_expires_at` hold the open link's hash (14 days); `reply_documents` lists files added to an answer not yet sent. Answering returns the row to `new` with `last_reply_at`. Removed by the same 180-day purge. |
| draft email tools (#727) | On an open draft only: `contact_email_enc` (the saved address, sealed), `contact_fp`; `email_send_log` (one entry per email: time, keyed address fingerprint, caller; at most five a day) and `last_send_at` for the limits; `resume_request`/`code_request` (the newest ask, no secret) and `resume_claim`/`code_claim` (the delivery that minted it); `resume_grant_hash`, `resume_grant_fp` and its expiry (24 hours, single use); and `email_code_hash`, `email_code_for`, `email_code_tries` and its expiry (15 minutes). Saving a new address removes the contact, the link and code fields and `email_verified_fp`. The address and the link and code fields are removed when the draft is sent or discarded; the send log stays with the application, and at the purge its last-24-hour entries move to a `status: send_log` row holding only `email_send_log`, `last_send_at` and a `purge_at` one day after the last entry (never counted as a submission); the daily run drops a kept application's send log once all its entries are a day old. A reply link adds `reply_request`, `reply_claim` and `reply_grant_for` (the question it answers). `email_verified_fp` (a keyed fingerprint) stays to show the address was confirmed. JSON fields on the existing table: no table or index changes. |

The daily retention job removes expired rows. See the [draft and submission lifecycle](../modules/dealer-onboarding.md) for audit and outbox cleanup.

## Backup records outside the document store · #1168

The operations database now has two separately managed relations. `backup.state` contains claim times, current provider evidence, thresholds, the heartbeat and findings. `backup.journal` orders attempts and operator activity by event time and append sequence. It has a unique event identity, source and run indexes and no automatic expiry. These relations are excluded from the business collection count.

[Backup NOC implementation and activation](../modules/backup-noc.md) covers this change against the #1164 base. This is source evidence for the development PR only.

## VIN match warning (#1044)

[vin_match.py](../../backend/core/vin_match.py) reads `tu_lookup_log` and `vehicle_specs` and writes neither. Its result is stored on the `submissions` record as `vin_mismatch` and in `audit_events` as `submission.vin_mismatch`.

## Legacy dealer link (#363)

`users`: linking a legacy dealer to their first dealership writes `dealership_id` and the re-sealed `sa_id_number_enc` and `dealer_info.id_number_enc` in one conditional update, matched on each field as read. `dealerships`: the new row is removed again when that update matches nothing, and is never inserted when a stored value fails verification. No new collection, field or index.

## Sign-in writes (#1255)

The login optimisation reuses the existing `login_failures`, `session_families` and `audit_events` collections. The reservation ID identifies just one pending row. The session family keeps its ordinary insert and deletion audit entries. No new collection, index, retention policy or migration is required.

## Writes need the audit hook (#324)

Every collection in this register is written only with the audit hook installed, except through a named opt-out: `migrations` by the owner job, and throwaway schemas by the local benchmark and the test suites. The collections the hook itself does not record (`NOT_AUDITED`) are unchanged.

## Alert centre and a switch for every push (#449, #1282)

`alerts` is prepared at start-up ([TX_COLLECTIONS](../../backend/docstore/runtime.py)) and belongs with "Notifications and scan". Fields: `_id` and `id` (`<user>:<key>`), `user_id`, `kind`, `title`, `message`, `action_url`, `dealership_id` (the dealership the news is about), `created_at` (UTC datetime, 90-day expiry), `k` (UTC time as fixed-width ISO text, then the id: cutoff, order and page cursor) and `read`. Written by [alerts](../../backend/core/alerts.py) from the push senders; read and marked by the three `/api/alerts` routes. [Start-up](../../backend/core/startup.py) also fills `notification_email.cover_accepted` and `.cover_lost` on `users` from an old `cover_outcome` off. Details: [notifications](notifications-architecture.md#alert-centre-built-449).
## Give cover make discovery (#1280)

[The startup worker](../../backend/core/make_popularity.py) reads the existing submissions, cover_offers and cover_vehicle_views collections. Its result is held in memory. Single-make edits write the existing cover_preferences row under the users lock. There is no new collection or expansion of the audit payload.

## List photo and sign-in tab order (#1275, #1276)

`submissions.thumbnail`: the Front Quarter photo when there is one (#1275), then Front and the rest in the app's photo order. `migrations` gains the row `list-photo-front-quarter`, a checkpoint: `after` (the last car scanned), `failed` (car IDs to retry, normally empty), `cars` (cars changed so far) and `done_at` once none is left failing (#1277 review).

`submissions.thumbnail_rev` (#1459): 12 characters of the SHA-256 of a list photo that replaced an earlier one, written with it by `photo_store._new_list_photo` in the photo move and in the front-quarter run. Those leave `updated_at` alone, so this is how an app that kept the old photo learns of the new one. A car whose list photo is still its first has no such field. It is in the light copy, is no input of an AI result and gets no line in the deal log. No table, index or schema shape changes.

## Reading submissions and pending notices (#1302)

The submissions list reads smaller sorted batches for views that include thumbnails. The notification worker applies cursor limits for due work and for the next pending time. Both changes preserve stored keys, retention and indexes. A filtered page can still need more than one batch.

## Coordination and durable records (#1304)

For Give Cover, the authenticated `users` row supplies the previous visit only while its most recent timestamp is inside the current 30-minute window. New visits still lock and reread that user. The ordered `saved_cars` read keeps its 300-row cap. Once vehicles pass their access checks, `dealerships` and `stored_documents` provide the province and presence of an owner Trust Report in a shared read. Cards expose a boolean for the report.

Home reads the dealer’s scoped `submissions` and the corresponding `cover_offers` without looking up agent names (#1302). For agent windows, `cover_offers` and `cover_declines` are filtered by agent and submission IDs in one statement. Both reads remove the agent ID before returning the projected results. This changes no stored fields, indexes, grants or retention periods.

No new collection is needed. `notify_outbox` owns pending deliveries and leases. `operations_settings` owns source switches. `submissions`, `cover_offers` and `cover_declines` supply the paged worklist. Shared rate counters, change signals, market leases and public observations expire outside PostgreSQL. Rebuilding a cache cannot replace a committed delivery or a stored report.

## Market observation table (#1306)

`market_snapshots` holds one replaceable observation per public query digest. It stores the source, UTC `observed_at`, payload version and a bounded allowlisted response with precomputed public variant features. No submission ID, user or dealer is part of this document. The table joins the transaction allowlist for restricted runtime access. Archive and cache retention policies remain separate.

## Read and display performance (#1444)

The submissions, users and cover_offers collections share page-scoped projection trees. These trees describe permitted fields only and expire with the cursor read. This change adds no tables, columns or cross-request row storage.

A standard photo lookup projects the submission access fields and the six shareable positions of its media manifest together by submission ID. The lookup leaves the original objects and manifest format unchanged.

Equality and lists on a field in the query index register use that field's own index, or one text test per row (#1459). A list of submission IDs uses the ID index on the light copy of `submissions`. The admin make counts group on `make_name` and `model_name` in PostgreSQL and read no other field. Text pages consult the existing query index register. Missing indexes affect performance only. The light copy and its indexes need the owner job first. No collection, retention rule or stored field changed.

The light copy of `submissions` also has the index `submissions__l_open` (#1444): the cars with status `pending` or `priced` and no outcome. It adds no field. The index needs the owner job first.

## Supplier counts and the threat index (#1465)

The owner's encrypted monthly book in `operations_settings` also holds a count of answered and unanswered calls per paid supplier service. Each month in the owner's history also keeps the supplier prices it was closed with. It holds no vehicle, dealer, phone number or reply, and adds no row or collection. Its `noc-alerts` row keeps which red NOC problems administrators were told about, as counts and a sequence number for each panel (#1468). `security_events` gains one index on the second of its event time, `security_events__at_second`. Its fields, grants and 90-day retention stay as they were.

## Sign-in and session restore (#1444)

New push registrations carry a session_handle for scoped cleanup. Older rows gain the binding on registration. Device listings derive from active session families. No separate device inventory is required.

## Helpdesk collections (#1472)

helpdesk_tickets holds the requester and dealership scope, queue state, separate public and staff revisions, protected contact snapshot and issue reference. helpdesk_events holds one action per revision. helpdesk_images stores the reference to the encrypted R2 screenshot under the event identifier. Both child rows carry the parent and visibility boundary. All three register content_enc for field key rotation. Ticket closure leaves history intact. See the [helpdesk reference](../modules/helpdesk.md).

## Collections read together (#1444)

No collection, field or index was added. These are now read in one statement, each with its own projection:

| Screen | Collections in one statement |
| --- | --- |
| Beside a car | `submission_media`, `dealerships`, `cover_offers`, `users` |
| The covers on a car | `submissions`, `cover_offers`, `users`, `dealerships`, `user_photos` |
| A page of a dealer's list | `submissions`, `cover_offers`, `users`, `dealerships` |
| A group manager's request | `dealer_groups`, `dealerships` |
| Admin staff | `users`, `user_mfa`, `passkeys` |
| Billing clients | `dealer_groups`, `dealerships`, `billing_clients` |

An earlier valuation of the same VIN is now matched in PostgreSQL on the light copy of `submissions`. It scans that copy. An index on the lower-case VIN would avoid the scan and needs an owner migration.

## Collections touched when a car loaded unseen is completed (#1533)

`submissions` (the car's inspection fields), `submission_media` (recon photos and photos of damaged parts), the audit trail (one `submission.condition_updated` entry), `notification_outbox` and `notification_deliveries` (notices to covering dealers). `users.notification_preferences` and `notification_email` may hold the new key `cover_completed`. Nothing new to prepare and no retention change.

## After the UX check of 25 December 2026 (#1536)

No collection, field or index was added or changed. Startup labels the first admin account of an empty database "TradeApp".

## The services in the service book (#1569)

`submissions` gains one optional field, `service_record` (`interval_km`, `done` and sometimes `first_km`), and `submission_drafts` keeps the same answer while a car is being loaded. No collection, index, retention rule or owner job. How often a car is usually serviced isn't stored: it is a list in the app.

## Where a car was loaded (#1563)

In `submissions`, `loaded_location` holds where the device was when the car was loaded, or the reason there is no position (about 120 bytes). It is null on a car sent by an older app, and missing on cars from before this change. In `submission_drafts`, the field of the same name holds a position only, beside `data`, with the VIN, registration, make and model of the car it was read for (`car`, about 100 bytes, never copied to `submissions`); it is missing on drafts saved before this change or without a position, and is dropped when the draft goes to the trash. No table or index changed.

## Collections touched when a person moves (#1612)

[Moving a person](../../backend/routes/admin_dealers.py) writes `users`, moves their `submission_drafts` to `trash`, and stamps their own old rows without a dealership in `submissions`, `stock_items` and `vin_report_orders`. It reads `cover_offers`, `dealerships` and `dealer_groups`. Reopening an application writes `access_requests` only. No collection, index or retention rule changed.

## Ava operational rows (#1639)

[Shared voice admission](../../backend/services/ava_sessions.py) reuses 128 fixed primary keys in `ai_usage`. Slots keep identity and ticket digests, readiness, timing and expiry. No transcript or SDP is written. `operations_settings` contains the versioned `ava-features` switches, per-day `ava-day-` counters and a scoped `ava-terms:` vocabulary of up to 50 approved mappings per user and acting dealership. The dashboard reads 30 day keys without scanning historic rows. The media entry may include up to 64 topic and time pairs in `topics_v1`. The audio object and its existing ownership lifecycle are unchanged.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-16 | #1255 | Clarify which collections participate in sign-in cleanup. |
| 2026-12-09 | 2.0 | Startup transaction inventory |
| 2026-12-09 | 3.0 | Historical reconciliation superseded by public-safe source register |
| 2026-12-12 | 3.1 | Added the shared schema, function and trigger behind raw_only (#858); only that section was re-verified |
| 2026-12-12 | 3.2 | Added the query indexes (#933); only that row was re-verified |
| 2026-12-12 | 3.3 | Added the column comment that marks a table's flags complete (#937); only that row was re-verified |
| 2026-12-12 | 3.4 | Added “Panel records” (#948). Only this section was checked. |
| 2026-12-13 | 3.5 | Added `session_families` (#714). Only that row was checked. |
| 2026-12-13 | 3.6 | Updated vehicle condition records for #965. Review limited to this section. |
| 2026-12-14 | 3.7 | Added the role-specific grant inventory for #365. Source review only. |
| 2026-12-14 | 3.8 | Updated vehicle condition records for wheel and mechanical findings (#1012). Only this section was checked. |
| 2026-12-14 | 3.9 | Added “Vehicle catalogue rows” (#1019). Only that section was checked. |
| 2026-12-14 | 3.10 | Added “Recon photos in photo_uploads” (#1029). Only this section was checked. |
| 2026-12-14 | 3.11 | Condition and cover fields (#873). Checked this change only. |
| 2026-12-14 | 3.12 | Documented Detailing in the vehicle condition section (#1033). Reviewed this section only. |
| 2026-12-14 | 3.13 | Added the notification records (#866, stage 1). Only this section was checked. |
| 2026-12-13 | 3.14 | Regional access and directory reads (#742). |
| 2026-12-13 | 3.15 | Dealer management centre (#745). |
| 2026-12-13 | 3.16 | Regional invitations and account settings (#748). |
| 2026-12-13 | 3.17 | Added valuation period indexes (#751). |
| 2026-12-14 | 3.18 | Registered the Operations acknowledgement index outside the collection store (#1043). |
| 2026-12-14 | 3.19 | Area rating fields the condition editor updates (#1037). Only this section was checked. |
| 2026-12-14 | 3.20 | Added feed_days (#1063). Only this change was reviewed. |
| 2026-12-15 | 3.21 | Added share_links (#1092). Only this change was reviewed. |
| 2026-12-15 | 3.22 | Added feed_end to share_links (#1092 review). Only this change was reviewed. |
| 2026-12-15 | 3.23 | Owner job record rows in migrations (#1103). Only this change was reviewed. |
| 2026-12-15 | 3.24 | Owner job record fields: result, missing, verified commit; operational metadata (#1103 review). Only this change was reviewed. |
| 2026-12-15 | 3.25 | The owner job shape keeps earlier items; missing includes definitions that differ (#1103 review 2). Only this change was reviewed. |
| 2026-12-15 | 3.26 | stock_items prepared in TX_COLLECTIONS (#1117 review). Only this change was reviewed. |
| 2026-12-15 | 3.27 | notification_settings also keeps edited template rows (#1130). Only this paragraph was reviewed. |
| 2026-12-15 | 3.28 | Query indexes: the owner job's temporary comparison objects, rolled back (#1103). Only this change was reviewed. |
| 2026-12-15 | 3.29 | Backup records outside the document store (#1168, scoped review). |
| 2026-12-16 | 3.30 | Added “VIN match warning (#1044)”. Only this section was checked. |
| 2026-12-16 | 3.31 | Legacy dealer link writes (#363 review). Only this section was checked. |
| 2026-12-16 | 3.32 | Writes to registered collections need the audit hook or a named opt-out (#324). Only this section was checked. |
| 2026-12-16 | 3.33 | Dealer application records: `needs_info`, questions and answers, the draft's one-time link and code fields (#724, #727). Only that section was checked. |
| 2026-12-17 | 3.34 | `submissions.thumbnail` order and the `list-photo-front-quarter` row (#1275). Only this section was checked. |
| 2026-12-17 | 3.35 | The list photo run resumes from a checkpoint and retries only failed cars (#1277 review). Only this section was checked. |
| 2026-12-17 | 3.36 | `outside_sales.sending_at`, the invitation's send claim (#991, #1277 review). Only the outside sales paragraph was checked. |
| 2026-12-17 | 3.37 | Alert centre and a switch for every push (#449, #1282). Only this section was checked. |
| 2026-12-17 | 3.38 | Resend removed: emails sent at once go through the cockpit's email provider (#1297). Only this change was checked. |

## Outside purchase records (#991)

[Runtime table inventory](../../backend/docstore/runtime.py) prepares four collections for [outside sales](../modules/outside-sales.md). outside_contacts holds each dealership's private, versioned contacts with sealed contact details. outside_sales holds the current purchase snapshot, request state, limited correction history and optional onboarding attribution by submission. It also holds external covers (#1478): rows with `kind: "cover"`, their own id and the car in `submission_id`, read through the existing document index. Its `sending_at` claims the invitation email before the provider call; a new request clears it, and only a send the provider proved it never took releases it. No index: it is read and written with the row's own key. outside_limits stores keyed rolling quotas. outside_blocks stores keyed email suppressions independent of the invitation signing key. Prepare and check the shape before deploying a build that reads these tables.
