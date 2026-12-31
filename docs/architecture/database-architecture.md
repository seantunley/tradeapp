# Database structure and persistence

## Development hosting on 31 December 2026

Development uses distinct RDS PostgreSQL 18 databases for the application and operations in Cape Town. Production accounts remain separate. The application uses a restricted runtime role. Restore checks use isolated databases. The original Neon source is preserved and the independent Frankfurt recovery projects hold the earlier restored copies and encrypted archives.

[Current architecture, verification and recovery](../modules/aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Earlier reference and implementation details

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference — v2.2 | 2026-12-09**  
Evidence status: source-verified at the historical 9 December baseline only; current implementation and deployed settings remain unknown pending #909.

**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code baseline supplemented by dated live catalog; not a test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Give Cover vehicle details (#1454)

After authentication the [Give Cover route](../../backend/routes/cover.py) issues one bounded statement for the car, the caller's offer, media manifest, up to 50 report orders and the presence of an owner report. The metadata path reads only the first two. Lossless predicate checks precede projection. Ambiguous candidates can fall back to ordinary reads. Duplicate car or offer matches fail closed. The existing bounded connection reset can overlap response work. The write transaction and its locks are unchanged.

## Billing credits (#1479)

[Runtime table inventory](../../backend/docstore/runtime.py) adds three transactional tables: `billing_credits` (one balance row per payer), `billing_credit_ledger` (one row per movement, keyed by its idempotency key) and `billing_credit_requests` (a manager's request for a credit invoice). `billing_charges` joins TX_COLLECTIONS. A charge paid with credits and its balance decrement are written in one transaction. The decrement is a conditional update (`balance >= n`) that docstore checks again under the row lock, so a balance never goes below zero. No index is added beyond each table's standard ones. The owner job must create the three tables before a restricted server serves this build. See [billing](billing.md#12-credits-1479).

## Recon records and concurrency (#1414)

The transactional document store adds `recon_costs` and `recon_research` with unique application IDs. Cost indexes support dealership reads and a kind, province, body and date lookup for consenting peers. Review scans use status and submission time. Manager writes use the dealership guard. Invoice eligibility requires the current condition revision. Approving eligible prices writes a separate public price record within the review transaction. See [recon estimates](../modules/recon-estimates.md).

## 1. Physical model
TradeAPP uses PostgreSQL through a custom Motor-compatible document store. It is not a MongoDB server or a conventional relational ORM. One normalized DB_NAME schema contains a table per collection; a separate native ops schema supports operations.

```mermaid
flowchart TD
  A[FastAPI] --> B[core.db]
  B --> C[docstore compatibility layer]
  C --> P[asyncpg pool]
  P --> D[(PostgreSQL)]
  D --> T[Application collection tables]
  D --> O[Native ops schema]
  A --> M[Media adapters]
  M --> D
  M -->|MEDIA_STORE=r2| R[(Private R2)]
```

| Column | Purpose |
| --- | --- |
| seq bigserial | Natural insertion order |
| _id text PK | Type-tagged document identity, distinct from business id |
| raw text | Extended JSON preserving representation and key order |
| doc jsonb | Searchable document representation |
| raw_only boolean | Marks rows requiring whole raw representation |
| light jsonb, on `submissions` only | `doc` without its large fields, worked out by PostgreSQL (#1459) |

SQL pushdown narrows candidate rows; the compatibility layer preserves Mongo-style semantics and raises on unsupported operators. Keep both representations consistent and do not bypass audit hooks with ad hoc SQL updates.

## 2. Logical relationships

```mermaid
erDiagram
  DEALER_GROUPS }o--o{ DEALERSHIPS : membership
  DEALERSHIPS ||--o{ USERS : home
  DEALERSHIPS ||--o{ SUBMISSIONS : owns
  USERS ||--o{ SUBMISSIONS : submits
  USERS ||--o{ SUBMISSION_DRAFTS : prepares
  SUBMISSIONS ||--o{ COVER_OFFERS : receives
  USERS ||--o{ COVER_OFFERS : agent
  SUBMISSIONS ||--o| STOCK_ITEMS : transfers
  SUBMISSIONS ||--o| SUBMISSION_MEDIA : manifest
  SUBMISSIONS ||--o{ STORED_DOCUMENTS : versions
  USERS ||--o{ PUSH_TOKENS : registers
```

Conceptual cardinalities, not SQL foreign keys. Group membership uses dealership_ids. This selected inventory is not an exhaustive live schema dump.

| Collections | Purpose and invariants |
| --- | --- |
| users, dealerships, dealer_groups | Identity and tenancy; unique email |
| submissions | Vehicle, condition, valuation, deal; unique reference and idempotency_key |
| submission_drafts | Unfinished intake; owner/context checks |
| cover_offers, cover_declines | Offers and declines; unique offer per submission and agent |
| stock_items | Inventory; unique submission_id |
| submission_media, user_media, photo_uploads | Media manifests and staged uploads; submission manifest id equals submission id |
| stored_documents | Versioned PDFs; unique submission/kind/audience/version |
| report_orders, vin_report_orders | Supplier report lifecycle; inspect supplier-specific linkage |
| market_listings, market_searches | Comparables and saved search records |
| reward_ledger, reward_redemptions | Earning uniqueness and redemption idempotency |
| push_tokens, password_resets | Device registrations and recovery |
| partner_api_clients, partner_api_calls, public_submissions | Partner/public flows |
| audit_events, audit_seals, system_logs, audit_findings, trash | Traceability and recovery |
| notify_outbox | Durable notification work |
| vehicle_specs | Reference catalogue: passenger cars and light commercials of the last 20 model years (#1019) |

## 3. Consistency, performance and migrations

```mermaid
sequenceDiagram
  participant R as Route
  participant D as docstore
  participant P as PostgreSQL
  participant A as Audit
  R->>D: Begin transaction and optional advisory lock
  D->>P: Acquire pooled connection
  D->>P: Update raw and doc
  D->>A: Record change inside transaction
  A->>P: Write audit event
  alt Required writes succeed
    D->>P: Commit
    D-->>R: Result and after-commit callbacks
  else Failure
    D->>P: Roll back
  end
```

Transaction-scoped advisory locks coordinate competing writes. Keep slow supplier calls outside held transactions. Unique indexes enforce business invariants; query indexes and statistics support common sorting/filtering. Startup prepares transactional collections. DB_POOL_SIZE defaults to 10 in code; actual capacity depends on processes, provider limits and pooler settings. Before schema changes, check duplicates, migration idempotency, query plans, lock waits and rollback. Audit atomicity differs from best-effort named events; see [audit and logging](audit-and-logging.md).

An email sent at once ([#1297](https://github.com/seantunley/tradeapp/issues/1297)) writes no row of its own: `send_email_now` reads the `notification_settings` row and calls the provider. The caller keeps its own record (the outbox row, the reset token).

## 4. Recovery and evidence
Neon PostgreSQL 18 Frankfurt is recorded in [hosted development](hosted-development-2026-12-04.md), not independently checked today. Large media is separated into manifests and content-addressed blobs; R2 depends on configuration. Restore database, object store and encryption keys together; PITR alone is insufficient. Reconcile manifests, decrypt synthetic samples, check indexes and tenant isolation before cutover. Live collection counts, field inventory, backup coverage and restore timings are outstanding.

Sources: [docstore](../../backend/docstore/__init__.py), [db](../../backend/core/db.py), [unique indexes](../../backend/unique_indexes.py), [query indexes](../../backend/query_indexes.py), [startup](../../backend/core/startup.py), [ops SQL](../../backend/operations_schema.sql). Update on schema, indexes, migrations, retention or storage changes.

## 5. Physical PostgreSQL implementation

The application uses an AsyncIOMotorClient-compatible class implemented in docstore, backed by asyncpg. PyMongo/BSON dependencies supply compatibility types, not a MongoDB server. DATABASE_URL selects the physical database; DB_NAME selects a normalized SQL schema (lowercase, non-alphanumeric characters except underscore replaced, 63-character cap). Ordinary lowercase collection names map directly to table names; unusual names use a sanitized prefix and CRC32 suffix. Verify the actual schema with Neon before running SQL.

Representative generated DDL (illustrative schema name; not a migration):

```sql
CREATE TABLE IF NOT EXISTS app_schema.submissions (
  seq bigserial,
  _id text PRIMARY KEY,
  raw text NOT NULL,
  doc jsonb NOT NULL,
  raw_only boolean
);
CREATE INDEX IF NOT EXISTS submissions__doc
  ON app_schema.submissions USING gin (doc jsonb_path_ops);
CREATE INDEX IF NOT EXISTS submissions__seq
  ON app_schema.submissions (seq);
```

| Attribute | Semantics |
| --- | --- |
| _id | Type-tagged BSON identity; distinct from application id |
| seq | Insertion ordering; sequence gaps are normal; not proof of commit order |
| raw | BSON Extended JSON preserving types and representation/key order |
| doc | Searchable JSONB mirror generated from the same serialization |
| raw_only | Trigger-maintained flag for exceptional values (escaped NUL, or a number in exponent form outside any JSON string) requiring raw reads; see below |
| light | On `submissions` only: a stored generated column, `doc` minus the fields in `docstore.LIGHT`; see [the light copy](#the-light-copy-of-a-car-1459) |
| txid | Extra metadata on audit_events and system_logs; index on (coalesce(txid,0),seq); not a universal commit timestamp |

Never manually update only doc or raw. Collection._write serializes through _dump, derives JSONB via _jsonb_text and writes both. Direct SQL can bypass business validation and audit hooks. The compatible query layer pushes supported predicates down to SQL as a candidate superset and rechecks matching semantics in Python. Sorting, limit, projection and aggregation pushdown depend on correctness; unsupported Mongo operators raise rather than silently changing behavior.

```mermaid
flowchart TD
 F[Filter and projection] --> S[SQL candidate predicate]
 S --> I[GIN or expression B-tree or scan]
 I --> R{Safe projection}
 R -->|yes| J[Projected JSONB]
 R -->|no| O[Whole raw Extended JSON]
 J --> M[Exact matching semantics]
 O --> M
 M --> T[Sort and result]
```

### The raw_only rule and what happens when it changes

A field-only read can use the trimmed `doc` only when `doc` holds exactly what `raw` holds. `raw_only` marks the rows where it doesn't. The rule is the trigger function `docstore_internal.raw_only_v3` (#858): it removes every JSON string from the text, then looks for a digit, `e` and a digit. Only a real number can match. Text inside a string, such as a sealed value or a note reading "range [3e5]", no longer makes the whole row load.

| Moment | What reads do | Cost |
| --- | --- | --- |
| Normal running | Use the saved flag | None beyond the read |
| First start on a new rule | Each table's trigger moves to the new function and its saved flags stop being used. Reads check the row's full text until `backfill_raw_only` has rechecked that table | Slower field-only reads for that time, and one pass over every row of every table |
| Rollback to a release with an earlier rule | The older release does not recognise the v3 trigger, so it checks the full text on every field-only read | Slower reads until the newer release is back. The saved flags stay valid, so the newer release uses them again at once |

`backfill_raw_only` runs at every start and takes the unfinished tables in name order. A table that refuses the update is skipped with one warning, and the rest still finish (#937). The append-only audit tables do this whenever they hold rows whose flag is missing or out of date: the audit guard is not opened for a speed flag, so their field-only reads keep checking the full text.

None of these returns wrong data. A trigger that someone has disabled or set to replica-only is left alone, and reads check the text. A new rule must get a new function name; never replace a function that triggers already use. Test: [test_raw_only.py](../../backend/tests_docstore/test_raw_only.py).

### Looking up a long list of values

`{"field": {"$in": [...]}}` takes one of three forms ([query.py](../../backend/docstore/query.py)):

| List | SQL | Why |
| --- | --- | --- |
| On `_id` | `_id = ANY(array)` | The primary key |
| Up to 10 values, or values that aren't all strings | One containment test per value, joined with OR | Uses the GIN index every table has |
| More than 10 strings on a top-level field (#933) | One test against an array, for strings and for arrays holding one | One test per value made Postgres read each whole row once per value. 500 ids against 6,000 cars took 19 s |

The long form doesn't use the GIN index. It uses a B-tree when [query_indexes.py](../../backend/query_indexes.py) lists the field, and otherwise reads the rows the rest of the filter leaves. Add the field there when long lists are looked up in a large table with nothing else to narrow the search. Test: [test_pushdown.py](../../backend/tests_docstore/test_pushdown.py).

read_together constructs UNION ALL parts with a single SQL statement and snapshot. Ordinary READ COMMITTED does not give an entire multi-statement transaction one fixed snapshot. Use repeatable_read when needed and handle serialization failure. An update or delete is normally one read and one conditional statement ([details](#fewer-round-trips-per-read-and-write-1444)). Its fallback, _lock_targets, selects candidates, locks target IDs using SELECT FOR UPDATE in seq order, rechecks fresh predicates and retries single-target selection up to five times. Unique violations map to DuplicateKeyError. Nested transactions are savepoints; do not start concurrent tasks in a transaction because they inherit the same connection context.

## 6. Logical data dictionary

This is a code-derived dictionary, not a live extraction. JSON fields can be absent in old rows; no SQL foreign keys are implied. Identifiers are generally strings, timestamps generally ISO representations unless the writer specifies otherwise; verify exact legacy types before migrations.

### Identity and dealerships

| Collection / keys | Logical purpose |
| --- | --- |
| users.id, email | App identity, normalized login email; partial unique string indexes |
| users.password_hash, role | bcrypt; admin/dealer base roles; never expose password hash |
| users.active, archived_at | Account lifecycle |
| users.dealership_id, dealer_group_id | Home dealership and group membership; evaluated against live records |
| users.dealer_info | first_name, last_name, phone, job_title |
| users.company_info | Company snapshot and legacy organization fields |
| users.sa_id_number_enc | Sealed ID value |
| users.referral_code, referred_by_user_id, referred_by_code | Referral linkage |
| users.sessions_valid_from, security_locked_at, security_hold_until | Session cutoff and security state |
| dealerships.id, name, address, company_reg_no, vat_no, active | Business tenant |
| dealerships.accounts_contact | name, phone, email |
| dealerships.created_at, created_by_admin_id | Creation provenance |
| dealer_groups.id, name, dealership_ids | Group membership array |
| dealer_groups.address_lines, address | Billing address for the group's tax invoices: five lines, and the same as one line (#1499) |
| user_mfa, passkeys | Factor metadata and public credential material; see security architecture |
| session_families | One row per sign-in: whose it is, its current and previous token ids (never the tokens), sign-in methods, idle deadline and when it was revoked. Removed at that person's next sign-in, a day after the deadline |

Writers: [admin dealers](../../backend/routes/admin_dealers.py), [groups](../../backend/routes/dealer_groups.py), [auth](../../backend/core/auth.py), [MFA](../../backend/core/mfa.py). Group manager is a membership-based capability, not a presumed regional hierarchy. Never infer cascade-delete behavior from an ER diagram.

### Submissions — actual builder keys grouped by domain

| Fields | Meaning and constraints |
| --- | --- |
| id, reference, dealer_id, dealership_id, submitted_by_user_id, idempotency_key | App ID, unique human reference, tenant and actor; dealer_id historically submitting user |
| submitted_by_name, submitted_by_job_title, dealer_email, dealer_name, dealer_first_name, dealer_phone, company_name | Denormalized snapshots, not authorization |
| make_name, model_name, derivative_name, fuel_type, year_of_production, transmission, year, year_registered, mm_code | Catalogue identity, year legacy alias; FREETEXT for manual entry |
| variant_manufacture_range, registered_after_discontinued, manual_entry, seeking_cover | Catalogue flags and submission intention |
| vin, license_number, engine_number, colour, license_disk_data, license_disk_photo | Vehicle identity; VIN/engine can be TBC; registration normalized; media representation varies with cutover |
| unseen, mechanical_condition, cosmetic_condition, interior_condition, history_condition, exterior_condition, tyre_condition, windscreen_condition, condition, overall_condition | Inspected four ratings 1–10; rounded weighted score 30/25/25/20; legacy fields |
| service_history, last_service_date, last_service_mileage | Service evidence; TBC/null behavior |
| service_record | Optional (#1569): `interval_km`, `done` (the services in the service book) and, when the first service isn't at the interval, `first_km`, all in km. Null when skipped. No table, index or migration |
| paint_evidence, paint_quality, accident_damage, accident_damage_types, rim_size | Conditional damage attributes |
| reconditioning_items, reconditioning_total_zar | Embedded lines, category/label, amount_zar, photo references; rounded sum |
| factory_warranty_status, maintenance_plan_status, service_plan_status, factory_warranty | Plan state, null when not answered; the legacy boolean is true for active, false for expired and null when not answered (#1613). Cars saved before that can hold false for a warranty nobody answered |
| mileage, body_type, extras_fitted, extras_other, marked_panels | Validated extras and panel data; unseen excludes panels |
| photos, thumbnail | Original/display manifest or legacy inline; lists must use small thumbnail |
| status, price, price_notes, priced_at, market_analysis, market_analysis_at, tyre_estimate, tyre_estimate_at | Pricing and analysis, initially pending/null in builder; valuation adapter applies final fields |
| created_at, submitted_at, retracted, retracted_at, retracted_by, resubmit_in_progress, original_ref, version, list_until, deal, stock_item_id | Lifecycle fields; separate pricing, deal, cover and inventory concepts |
| license_disk_history | Identity correction audit history |

Source: [submission builder](../../backend/services/submission_builder.py), [model](../../backend/models/submission.py), [submission routes](../../backend/routes/submissions.py), [edits](../../backend/routes/submission_edits.py). For a new field identify writer, default, validator, sensitivity, response projection, old-reader behavior, migration and PDF consumers.

### Covers, stock, drafts and media

| Collection | Actual keys / constraints |
| --- | --- |
| cover_offers | id, submission_id, agent_user_id, agent_dealership_id, price_zar, note, status, created_at, updated_at, history, binding_caveat; unique submission/agent pair |
| cover_declines | User's decline of a feed item, distinct from rejection of an offer |
| submission_drafts | id, dealer_id, data, label, generated_label, created_at, updated_at, media, media_at. Checkpoints match dealer, ID and the previous updated_at in one conditional write. A listing sorts by updated_at then id descending and continues before that pair. Legacy rows without generated_label retain named titles. The id of a draft made by a create key is worked out from the dealer and that key, and a submission's `idempotency_key` names it as `draft-<id>` (#1499) |
| stock_items | id, dealership_id, dealership_name, dealer_id, submission_id, stock_number, target_sell_price_zar, year, make_name, model_name, derivative_name, mm_code, mileage, vin, colour, condition_score, my_offer_price_zar, sold, sold_at, sale_price_zar, recon_cost_zar, buyer_name, buyer_notes, days_to_sell, created_at, updated_at; unique submission_id |
| submission_media | id = submission id; photos map and licence photo/recon references; original {key,prefix}, display {key,type,w,h}, url or text |
| user_media | Profile and cover photo manifest by user |
| photo_blobs | Content-addressed binary representation in database mode or migration copies |
| photo_uploads | Staged upload ownership, dealership context, expiry and claim |
| stored_documents | submission_id, kind, audience, version, fingerprint, created_at, requested_by, size_bytes, sha256; R2 pointer or inline pdf_b64 |
| access_requests.documents, dealerships.verification_documents | id, kind, type, size, sha256, uploaded_at (and application_id on the dealership); the file itself is sealed in R2 under applications/<application id>/<id> (#728) |
| counters | _id=submission_ref, seq; atomic increment; collision check skips used reference, TA- prefix; historic FB- references retained |

Writers: [cover](../../backend/routes/cover.py), [stock](../../backend/routes/stock.py), [drafts](../../backend/routes/drafts.py), [photo store](../../backend/core/photo_store.py), [documents](../../backend/core/stored_documents.py), [counter](../../backend/core/dealerships.py).

## 7. Exact required indexes

| Collection(s) | Unique key(s) | Partial predicate |
| --- | --- | --- |
| users, dealerships, submissions, stock_items, vin_report_orders, report_orders, reward_redemptions, reward_ledger, cover_offers, suppliers, partner_api_clients, public_submissions, notify_outbox | id | JSON string |
| users | email | JSON string |
| submissions | reference | JSON string |
| submissions | idempotency_key | JSON string; global key |
| stock_items | submission_id | JSON string |
| push_tokens | device_token | JSON string |
| market_searches | id | JSON string |
| cover_offers | submission_id, agent_user_id | submission_id string |
| report_orders | submission_id | Separate type predicates for bmw_options, mb_options, outvin_spec, landrover_osh, porsche_vin, ferrari_vin |
| reward_ledger | sub_id | Separate earn and referral_earn types, string sub_id |
| users | referral_code | Sparse, path exists |
| reward_redemptions | user_id, idempotency_key | idempotency_key string |
| stored_documents | submission_id, kind, audience, version | submission_id string |
| market_listings | source, listing_id | listing_id string |

Example generated SQL (illustrative schema):
```sql
CREATE UNIQUE INDEX IF NOT EXISTS submissions__uniq_reference
ON app_schema.submissions ((doc #>> '{reference}'))
WHERE jsonb_typeof(doc #> '{reference}') = 'string';
```
Source: [unique_indexes.py](../../backend/unique_indexes.py). Missing/non-string legacy fields can escape partial uniqueness. Startup deduplicates device-token bindings by latest updated_at before required indexes; failed required index is a startup issue. Unique builds serialize via advisory lock and may block writes, unlike the performance indexes.

### Query indexes (exact QUERY_INDEXES)

| Collections | Fields |
| --- | --- |
| submissions | created_at, priced_at |
| users | created_at |
| dealerships | name, created_at |
| cover_offers | created_at, submission_id |
| cover_declines | declined_at |
| saved_cars | user_id |
| report_orders | ordered_at, delivered_at |
| vin_report_orders | ordered_at, completed_at |
| public_submissions | created_at, deleted_at |
| reward_redemptions | requested_at |
| reward_ledger | at |
| submission_drafts | updated_at |
| partner_api_clients | created_at |
| partner_api_calls | started_at |
| password_resets | created_at |
| push_tokens | updated_at |
| audit_events, system_logs, scan_events | at |
| market_listings | first_seen_at, last_seen_at |
| market_searches | checked_at |
| security_events | One expression index on the whole second of `at` (#1465) |

`submissions` carries every index and statistic in this table a second time on its light copy (`submissions__l_...`), plus an index on the car ID, an index of the open cars (`submissions__l_open`, #1444) and a GIN index there (#1459).

Each listed field receives a string-expression B-tree ASC NULLS FIRST, partial seq index for non-string rows and expression statistics. Each table receives NUL-row partial index/statistics. ensure_query_indexes serializes per schema, builds CONCURRENTLY, replaces invalid interrupted builds, ANALYZEs changed tables. Nonunique create_index calls in docstore may register TTL or return without creating a SQL index. TTL cleanup is opportunistic outside transactions, at most once per 60 s per collection check. Source: [query indexes](../../backend/query_indexes.py).

`security_events` is the exception: its `at` is an Extended JSON date, read only by the Security NOC's own SQL. It has the single B-tree `security_events__at_second` on `left(doc->'at'->>'$date', 19)` with byte-wise comparison and none of the helper indexes, because the table takes a write for each threat.

### Agent history indexes (#856)

Updated on 14 December 2026 for the active [cover history route](../../backend/routes/cover.py). The correlated query from #791 belonged to a superseded branch.

On 14 December, the [baseline](https://github.com/seantunley/tradeapp/actions/runs/49217713334/job/151412004879) and [proposed read](https://github.com/seantunley/tradeapp/actions/runs/49218328760/job/151414317786) used temporary PostgreSQL schemas with 6,000 synthetic offers, 2,000 for this agent, and 6,001 cars. Each run read the fifth page of 200, warmed up once and took the median of three calls. PostgreSQL execution times came from a separate replay of the exact statements with `EXPLAIN ANALYZE`.

| Measurement | Baseline | Proposed read |
| --- | ---: | ---: |
| Route median | 47.11 ms | 22.76 ms |
| SQL execution | 27.05 ms | 14.69 ms |
| Offer tuples visited | 12,000 | 6,000 |
| Car tuples visited | 6,001 | 200 |
| SQL rows transferred | 2,200 | 401 |

On this distribution PostgreSQL chose a bitmap check with zero matching legacy rows, one sequential scan of offers and an index scan of cars. It did not select the history ordering index for an agent with a third of all offers. These measurements cover the fixture only. Check actual index use and write overhead before drawing conclusions about production.

[Query index creation](../../backend/query_indexes.py) adds two indexes to `cover_offers`. The main B-tree orders agent, descending creation time, descending offer ID and ascending insertion sequence, with byte-wise string comparison. The partial B-tree on agent covers NULs and nonstandard sort types. It checks whether an agent needs lossless legacy ordering without inspecting another agent's history in the application. One extra index entry per ordinary offer and a second for legacy offers trade write and storage costs for smaller reads. They use the existing concurrent, retryable build process.

For cars, equality against a single text array reuses the existing partial unique expression on `submissions` for string IDs. A window count over those candidates excludes ambiguous IDs on older schemas. Missing indexes affect speed. They do not change access decisions. The [synthetic benchmark](../../backend/tests_docstore/test_cover_history_cost.py) replays the captured statements with PostgreSQL execution plans and counts the SQL rows returned.

## 8. Transaction and lock contract

| Mechanism | Implementation |
| --- | --- |
| transaction(db) | ContextVar connection, default READ COMMITTED |
| repeatable_read | Snapshot; caller handles conflicting-write serialization errors |
| Nested use | Savepoint; after_commit callbacks propagate only if savepoint succeeds |
| transaction(db,lock=key) | First statement tries xact advisory lock; busy attempt rolled back, wait and start fresh; 60 s wait constant |
| lock(key) | pg_advisory_xact_lock(hashtext(key)); ends with transaction |
| prepare(db,names) | Initializes tables before acquiring transaction connection; avoids pool deadlock |
| _swap | Change only the versions read (`xmin`) and store their audit entries, in one statement; nothing changes if one of them moved |
| _lock_targets | The fallback of `_swap`: lock matching IDs in seq order; recheck fresh row |
| after_commit | Only after successful commit; not inherently durable |
| audit hook | Document changes recorded in same transaction; distinguish named events |
| write_guard | Dealer advisory lock then dealership rows in sorted id order, user, group; revalidate session and reach |

```mermaid
sequenceDiagram
 participant W as Dealer write guard
 participant P as PostgreSQL
 participant C as Cover action
 W->>P: Dealership advisory transaction lock
 W->>P: Lock dealerships in sorted ID order
 W->>P: Lock user, recheck session
 W->>P: Lock group if needed
 W->>C: Authorized transaction body
 C->>P: Car cover-state lock, fresh eligibility
 C->>P: Write and audit
 W->>P: Commit
```

Not every route uses write_guard; inspect multi-step paths rather than implying universal atomicity. Since #1117's review, the stock routes (transfer, untransfer, mark-sold, stock edit) and the vehicle edit's final step each run in one write_guard transaction that also holds the car's cover-state lock, so `stock_items` is in TX_COLLECTIONS (moved from the non-transactional allowlist; the set of tables is unchanged, so no owner job is needed). `billing_state` moved the same way (#1615): reversing a payment and an admin's lift of a hold change, in their own transaction, what the daily billing run recorded for an invoice. Since #1499 a catalogue change reads the stored hidden makes and models and writes them back in one transaction under the `makes-catalogue` lock, so `catalogue_settings` moved to TX_COLLECTIONS in the same way. R2 and supplier calls are not PostgreSQL transactions. Transaction table preparation includes TX_COLLECTIONS in startup; test tx_inventory checks coverage.

### Separating schema ownership from runtime access

Part of #365, #325 and #642. This is an opt-in migration for a dedicated, already initialised application schema. The [owner job](../../backend/scripts/database_roles.py) creates and checks objects without starting the API or running existing data cleanup. Keep the original owner as the migration principal and issue a separate restricted application login. No credentials are passed as command-line arguments.

1. Rehearse on an isolated copy after the normal initialisation has finished. Confirm the schema and table owner, unique constraints, restore evidence and absence of concurrent migrations. Resolve duplicates separately. Have the owner create a dedicated login with SQL. Check for inherited provider administration roles. Require no role memberships, elevated attributes, schema ownership or creation rights, including rights from public grants. Review provider administrators and their MFA independently.
2. In the private migration environment set `DATABASE_URL` to the direct owner connection, `DB_NAME` to the exact schema name, `AUDIT_APP_ROLE` to the new login and `DB_SCHEMA_MODE=manage` (the compatibility default). Use certificate-verified connections. From the repository root run `PYTHONPATH=backend python backend/scripts/database_roles.py prepare`. This can build indexes and take locks. Allow a maintenance window. A failed job may leave idempotent DDL in place. Keep the API unchanged, investigate and repeat preparation.
3. The owner creates only the [registered tables](../../backend/docstore/runtime.py), required unique indexes, query indexes and guard functions. It grants schema usage, sequence usage and the application's ordinary row permissions. The four audit tables receive SELECT and INSERT only. The application needs EXECUTE on three narrowly scoped functions with fixed search paths and no public execution. Check existing grants separately. Preparation does not remove inherited or legacy rights.
4. In an isolated verification job using the new login's `DATABASE_URL`, the same `DB_NAME` and `AUDIT_APP_ROLE`, and `DB_SCHEMA_MODE=runtime`, run `PYTHONPATH=backend python backend/scripts/database_roles.py check`. Save the dated result privately alongside the deployment identity and owner-reviewed catalogue evidence. Inspect owners, role memberships, sequence permissions, function grants, enabled triggers and schema grants after every grant change. Inspect `missing_query_indexes` in the read-only report. It lists absent or invalid query indexes and missing expression statistics by name and owning table. It does not inspect expression equivalence. Resolve performance warnings with the owner job before switching. A failed access check blocks the switch.
5. Only after the separate login passes, drain old writers, roll out the restricted connection and mode together, and remove owner credentials from the web service. Confirm an append, two checkpoint advances, a denied direct change in rehearsal, the daily verification and [Trail health](audit-and-logging.md#signing-an-existing-trail-and-retaining-evidence). Retain a known compatible build for rollback. Never put owner credentials into the API as a recovery shortcut.

Runtime startup reads catalogues and checks required unique keys and predicates. Missing tables, grants, transaction stamps or guard functions stop the restricted service. Startup skips index builds and column backfill. Existing raw text remains authoritative where flags are untrusted. New collections and DDL require the owner job before rollout. Ordinary startup still runs application data migrations. Authorization and tenant filters continue to apply in the application. This change does not add row-level security.

**Owner job record (#1103).** `prepare` records its result in the `migrations` table.
- **One at a time:** `prepare` holds the `owner_job:<schema>` lock for its whole run. A second job changes nothing and fails, saying so. Jobs on other schemas of the same database share `docstore_internal`: each waits for its `docstore_internal` lock before granting rights on it, because two grants at once fail with "tuple concurrently updated" (#1495).
- **The record:** the current row `owner_job` holds the schema shape prepared so far (earlier jobs' items are kept, because nothing is dropped), this build's fingerprint, the commit, the environment, the time, the result (`complete` or `incomplete`) and any missing items. The shape is every table, unique index and query index, by name and a hash of its definition, from `database_roles.shape()`. A history row `owner_job:<time>` holds the same details without the shape.
- **Complete only when built as the code says:** `prepare` checks the catalogue after building. Query indexes that a contended lock or a failed build left out are not recorded as prepared, and the job fails. So are query indexes and statistics built differently under the same name (`query_indexes.changed_query_indexes`). That check builds the expected definitions on empty copies of their tables, one statement per table inside one rolled-back transaction, and reads each side once, so both sides are compared as Postgres writes them in a few dozen round trips. Unique indexes are compared by key and filter in both modes (docstore `create_index`).
- **Changed definitions:** never dropped or rebuilt. A changed definition gets a new name, so an older build rolled back to keeps its own; the `schema-migration` check refuses a same-name change.
- **The deploy check:** `check`, which Railway runs before every deploy, fails on any missing or invalid query index. It then compares the build's shape with `owner_job`. A missing item raises `MigrationNeeded`, whose message names the items and the validated details of the last owner job, and the job prints it. Missing tables found by the catalogue check raise the same type.
- **Its only write:** a passing `check` writes `verified_at` and `verified_commit` to the row, and only after everything passes.
- **Not evidence:** the runtime login can write this table, so the record is operational metadata, not evidence.
- **The CI check:** the `schema-migration` check compares the shape of a PR with its base. It requires the body to declare the owner job for this head's fingerprint; that is a declaration, which the reviewer confirms from the `check` output.

**Development backup reader (#1283).** On the development tradeapp schema the [owner job](../../backend/scripts/database_roles.py) also checks the existing backup reader separately from the API login. It repairs missing SELECT grants on registered, owner-held tables and their owned sequences. It checks again inside the grants transaction. It creates no login and sets no default privileges. The reader must already have schema usage, a read-only login default and no privileged role or membership.

The restricted check inspects the table and sequence inventory across tradeapp and docstore_internal before recording verification. An unreadable object outside the registry requires owner review. An unsafe reader also stops verification. [Role tests](../../backend/tests_docstore/test_database_roles.py) cover revoked reads, repeat preparation and refusal to grant access to an unrelated table.

The release steps are in [deployment and release](deployment-and-release.md#schema-changes-and-the-owner-job-1103).

## 9. Configuration and resource limits

Code defaults, not live decrypted values.

| Variable | Default/requirement | Railway development name | Purpose |
| --- | --- | --- | --- |
| DATABASE_URL | required | present | Secret DSN; production verify-full, no TLS overrides |
| DB_NAME | required | present | Application schema |
| DB_POOL_SIZE | 10 | present | Max per pool/event loop |
| DB_STATEMENT_TIMEOUT_MS | 30000 | not listed | Statement timeout; zero disables, blank omits |
| DB_LOCK_TIMEOUT_MS | 10000 | not listed | Lock timeout |
| DB_IDLE_TX_TIMEOUT_MS | 120000 | not listed | Idle transaction timeout |
| DB_ACQUIRE_TIMEOUT_S | 10 | not listed | Pool exhaustion -> 503 |
| APP_ECONOMY_MODE | see economy.enabled | present | Min pool 0, idle connection lifetime 60 s in economy; normal min 1 |
| OPS_DATABASE_URL | optional separate DB | not listed | Independent operations store |
| FIELD_ENCRYPTION_KEY | required production | present | Key ring, secret escrow |
| MEDIA_STORE | postgres | present | Storage adapter selection |
| TRASH_RETENTION_DAYS | 0 | present | Review actual retention setting |

DDL may lift timeouts. First table use inside transaction waits at most 30 s for another pool connection. Keyed transaction lock wait constant 60 s. Connection ceiling approximately replicas × workers × DB_POOL_SIZE, plus other clients, scripts and operations pools. Actual provider sizing and pool configuration are private and must be verified. Leave provider headroom for overlapping deployments. See [configuration register](configuration-register.md).

### Checkout and client timings (14 December 2026, #129)

[Docstore](../../backend/docstore/__init__.py) now uses `_checkout` for first-use table
creation too. Outside a transaction, exhaustion raises `PoolTimeout` at
`DB_ACQUIRE_TIMEOUT_S`. Inside a transaction, the separate table connection retains
its 30-second deadline and preparation diagnostic. Reusing a transaction's own
connection creates no extra checkout.

The business pool passes `_connect` and `_MeasuredConnection` to asyncpg. Physical
connection setup can include negotiation, authentication and a provider resume.
Acquisition includes queueing and any connection setup on that path. The six
execute and fetch methods include transfer and decoding and can include transaction
control. Release cleanup runs only on direct pool checkouts (#1459). Do not add these overlapping durations together.
Direct startup and maintenance checkouts outside these wrappers have no acquisition
counter. No pool sizes, server settings or idle lifetimes change.

## 10. Independent operations database

[operations_schema.sql](../../backend/operations_schema.sql) schema version 5, applied explicitly on separate DB, not at app startup. Upgrade in single transaction protected by advisory lock.

| Table | PK | Columns / constraints |
| --- | --- | --- |
| ops.snapshots | instance text | observed_at timestamptz, payload jsonb |
| ops.history | instance, observed_at | payload jsonb; time index |
| ops.incidents | id text | instance, service, severity, message, opened_at, last_seen, acknowledged_at, resolved_at, notified_at, last_attempt, handed_over_at, unconfirmed_since, host, successor; partial unique active instance/service |
| ops.actions | bigint identity | incident_id, actor_id, action, at, reason, actor_email. The partial index `ops_actions_ack` orders acknowledgement IDs newest first per incident. |
| ops.alert_events | bigint identity | incident_id, kind, severity, service, instance, message, created_at, attempts, next_attempt, claim_token, sent_at, dead_at, replayed_at; due and incident indexes |
| ops.operator_actions | action_id text | kind, actor_id, reason, result jsonb, at |
| ops.meta | key text | value text; schema_version=5, stable namespace UUID |

Store verifies independence (including aliases), schema, grants and TLS; min pool 1 max 2, connect/command 3 s, acquire 2 s, schema recheck 600 s. OPS_DATABASE_URL absent from returned Railway names: do not claim independent ops persistence is deployed.

## 11. Read-only live validation procedure

Run using an approved read-only role, replacing illustrative app_schema after discovering it. Do not access customer values; avoid long queries on production writer. Capture sanitized results privately.

```sql
SELECT current_database(), current_setting('server_version'),
       pg_is_in_recovery(), current_setting('transaction_read_only');
SELECT table_schema, table_name, column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema IN ('app_schema','ops')
ORDER BY table_schema, table_name, ordinal_position;
SELECT schemaname, tablename, indexname, indexdef
FROM pg_indexes WHERE schemaname IN ('app_schema','ops');
SELECT n.nspname, c.relname, c.reltuples::bigint AS estimated_rows,
       pg_total_relation_size(c.oid) AS total_bytes
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE c.relkind='r' AND n.nspname='app_schema'
ORDER BY total_bytes DESC;
SELECT ssl, version, cipher FROM pg_stat_ssl WHERE pid=pg_backend_pid();
SELECT current_setting('statement_timeout'), current_setting('lock_timeout'),
       current_setting('idle_in_transaction_session_timeout');
```

Inspect pg_index.indisvalid, trigger definitions, grants, RLS policies, vacuum and index stats. A JSON key/type inventory can be gathered on sanitized clone using jsonb_object_keys and jsonb_typeof; full scans need bounded execution. Confirm Neon version, region, compute range, endpoint/pooler, autosuspend, branch policy, backup/PITR retention, role separation and measured restore. See the dated Neon catalog for verified values; deployed connection role, URL mode, TLS and restore remain unverified. Restore DB, media objects and encryption key ring consistently; verify reference integrity, counters, uniqueness, decryptability, tenant reach and audit. See DR.

## 12. Test evidence and migration acceptance

| Repository test | Area |
| --- | --- |
| test_docstore.py, test_raw_only.py, test_projection_pushdown.py, test_pushdown.py | Compatibility |
| test_db_limits.py, tx_inventory.py, test_database_sleeps.py | Pool/locks/preparation/economy |
| test_unique_indexes.py, test_query_indexes.py | Index contracts |
| test_commit_order_migration.py, test_audit_every_write.py, test_audit_integrity.py | Audit consistency |
| test_tenancy.py, test_dealer_groups.py, test_session_binding.py | Authorization and revocation |
| test_photo_store_rows.py, test_r2_storage.py, test_stored_documents_bounds.py | Media and PDF storage |
| test_import_export.py, test_catalogue_checksum.py | Import and catalogue |

All in backend/tests_docstore; presence verified, not run here. Migration acceptance: identify every writer and old reader; test missing/null legacy values; use reversible expansion before destructive removal; check duplicate rows before constraints; bound backfill and lock duration; capture query plans; verify audit and media compatibility; document backup/rollback. Do not execute this documentation as a migration.


## Provider evidence boundary

Detailed provider configuration, identifiers, privileges and physical catalog evidence belong in the private operating record. See the public-safe [database](neon-live-catalog-2026-12-09.md), [edge](cloudflare-live-configuration-2026-12-09.md) and [hosting](hosting-configuration-2026-12-09.md) summaries. Current runtime verification is outstanding.

## Inspection data and media (#1450)

An inspection preview or saved draft may carry an English description reminder (#1556). [Panel validation](../../backend/models/submission.py) rejects that marker in both descriptions and detailing notes on submission and condition edits. The dealer must replace the wording first. Validation runs before a write, so rejected edits cannot change totals, cancel covers or append an accepted edit to the audit trail. No new database field is needed.

The existing panel array accommodates up to twelve independent Other marks for each of body, interior, wheels and mechanical. Stable IDs start at `body_other`, `interior_other`, `wheels_other` and `mechanical_other`, with suffixes `_2` through `_12`. Each submitted mark carries condition `Other` and a printable description in `other` of at most 120 characters. Its optional whole-rand cost and evidence stay tied to the same ID after edits. Detailing keeps its own catalogue. The audio uses separate managed media references, so no table or index migration is needed.

## Vehicle condition storage (#965, #1012, #1033)

Detailing uses the existing submission document and condition revision. Each service has a stable key in `marked_panels`. The server rebuilds one `body_panel` row per positive service amount under the existing Valet supplier category. The area identifies the service. Existing manual Valet rows keep their original attachment and supplier references. No schema migration is needed.

The wheel and mechanical extension adds ten position-specific wheel parts and six systems. The array can hold 52 unique parts. `tread_mm` is numeric, including zero. `other` holds the trimmed description only when the selected states include Other. These optional fields use the same JSON records and revision lock as the original marks.

The draft and submission document keep the ordered `marked_panels` array. A priced panel carries `recon_zar` and produces one `reconditioning_items` row identified by `body_panel`. Manual lines have no such key. Condition revisions update both arrays and `reconditioning_total_zar` under the same lock with before/after audit data. No new column, index or migration is needed.

Each part has a stable key across take-on, reconditioning and follow-up edits. Saved photo slot IDs are a small projection on the submission. The submission lock serialises a merge into the photo manifest. A photo-only save advances `condition_revision` and the edit timestamps even when the estimate stays the same. A transaction failure rolls back the manifest, upload claim, submission update and audit together.

### Area ratings (#1037)

An edit to any of the four area ratings also rewrites `submissions.condition`, their weighted whole number (mechanical 30%, cosmetic 25%, interior 25%, general 20%), in the same transaction. Submission works it out the same way. The number is left alone when one of the four ratings is missing. There is no new field, index or migration.

## Notification records (#866, stage 1)

| Collection | Contract |
|---|---|
| `notification_settings` | One row, `id` "notifications". It holds the `revision` (compare-and-set on every change), `dispatch_paused`, the channel switches, and each provider's public fields and `source`. Secrets are stored only as `<secret>_enc`, sealed with `field_crypto` in the context `notification_settings:<provider>:<purpose>:g<generation>`, so a sealed value can't be moved to another provider or generation. `health` is written without a revision bump. |
| `notification_deliveries` | One row per message. Its `_id` and `id` equal the outbox key, written in the same transaction as the outbox row. It holds the masked destination (for display), `destination_fp` (a keyed HMAC of the whole destination, compared at send time under every listed `FIELD_ENCRYPTION_KEY`, #1499), `pinned` (a test's settings source and generation), a fixed `reason` code, `attempts`, at most 20 history entries, `expires_at` and `purge_at`. Status changes compare-and-set on `status` and `attempts`. |

Both are in `TX_COLLECTIONS`. `QUERY_INDEXES` adds `notification_deliveries.created_at` and `purge_at`, and `notify_outbox.next_at`.

## Regional access and directory reads

[Regional scope](../../backend/core/regional.py) joins assigned groups, direct IDs and provinces against live dealerships. SQL limits the deduplicated result to 10,001 IDs to detect overflow. The directory groups dealer counts for the requested page before sending results to the API.

## Dealer management centre

The directory materialises page counts once. Composite name and date indexes support keyset paging. Indexed counts per requested ID avoid reading unrelated submission histories. The extra indexes cost storage and write time.

Directory filters and account totals run in PostgreSQL. Name search escapes wildcard characters and can use optional pg_trgm indexes. [Lifetime submission counts](../../backend/routes/admin_dealers.py) group by submitting user across every dealership so the removal decision includes work done for another branch.

## Regional invitations and account settings

The people query joins dealership and group names for filtering and sorts before paging. It transfers up to 100 display records per call and counts matches in the same query. Assignment labels are loaded for one selected manager. Suspension removes unused links from password_resets in the same transaction as revocation.

The [password setup flow](../../backend/routes/auth.py) uses the existing password_resets collection. [Startup](../../backend/core/startup.py) prepares that table before any invitation transaction can hold a pooled connection. The service records a one-time invitation in the transaction that provisions the user. Delivery happens after commit. A failed send leaves no assigned access and permits recovery through the existing password reset flow.

## Regional network performance

[Network reporting](../../backend/core/regional.py) aggregates adjacent submission periods using PostgreSQL grouping sets. Small scopes use indexed dealership ID lookups. Larger scopes use a membership filter to avoid repeated scans. The effective date uses created_at with submitted_at as a fallback. Naive dates are interpreted as UTC. Two additional indexes trade write and storage cost for period lookups with or without a dealership. The query unpacks each candidate once with jsonb_to_record and filters membership before aggregation. A worker runs one report at a time and cancels abandoned work. Measure full-network comparisons under concurrent load and verify the expression indexes before rollout.

## Atomic cover cancellation (#873)

The condition route takes the dealership write guard, the same per-vehicle cover lock as a sale
and the submission row lock, in that order. It compares the submitted revision and a fingerprint
of active cover IDs, agents, prices and timestamps before changing any records. The condition,
cover status updates, per-cover audit events and notification outbox rows commit together.
The existing submission ID lookup supplies the active set. Agent addresses use one batched read.
The [transaction tests](../../backend/tests_docstore/test_submission_condition.py) exercise a lost
audit write and a price change between preview and approval.

## Recon photo uploads (#1029)

A recon photo added on Submit is first a `photo_uploads` row with its stored copies, as a car photo is. Saving the car deletes that row and writes the same entry on the matching line in `submission_media`, in one transaction. The [form validation](../../backend/models/submission.py) reads `upload://<id>` on a line. No submission or manifest stores either form of the reference. There is no new table, column or index.

## The car's own province (#1558)

No table or index changes. A car row gains one small value, `province`, which is null when the dealer keeps the dealership's. The Give cover query and the cover deadline search read `coalesce(doc->>'province', …)` in front of the dealership's province they already read. Older rows have no value and need no backfill.

## Days in the live feed (#1063)

No table or index changes. Each car row gains one small value, `feed_days`. The end of a car's time in the feed is not stored. The Give cover query and the automatic no deal work it out from the car's own dates and `feed_days` as they are now, so a write by an older release can't leave a wrong end behind. `list_until` moves to rule `r3`, so the existing start-up backfill rewrites each car once, 200 at a time. Until it reaches a car, lists judge that car by its dates.

## Billing read boundaries (#1066)

The billing wall reads fixed business collections in one read-only repeatable-read transaction. It selects invoice and payment fields, group membership, plan, hold and service counts. Summary queries omit names and individual invoice numbers. Limits reject incomplete snapshots. There is no secondary ledger, Operations-store copy, DDL or migration. The optional delivery table is checked before reading. See the [Billing NOC reference](../modules/billing-noc.md) for the detailed contract.

## Shared links (#1092)

A shared link is one row in `share_links`. The row's id is the SHA-256 of the link's secret, so the database never holds a working link. Each row carries the car, the dealership, the dealer who shared it, the car's feed end at sharing (`feed_end`, which ties the link to that stay in the feed), the sharer's name, dealership and phone as shown on the page, and when it ends. Every read finds the row by its hashed id and checks `expires_at`, then reads the car to check it is still in the live feed, on the same stay and with the same dealership.

The docstore TTL deletes a row at `purge_at`, the moment it ends. Rows last at most 24 hours, so the table stays small. Sharing writes one row. Opening the page reads the row, the car and its report types and statuses once; the open page then repeats only the small status read (the row and the car's access fields) every minute while visible.

## Application promotion (#968)

The [dealer application](../modules/dealer-onboarding.md) uses the existing access request collection. Start, draft commands, promotion and retention serialize on `access-requests:all`. Browser verification finishes before this lock is acquired. Promotion reuses the ID, replaces the sealed draft with the submitted record, and enqueues the support notification in one transaction. The separate encryption contexts bind each payload to its record and stage. A retry can recover the reference without creating another notification.

Accepting or declining an application (#724) takes `access-requests:all` (so the daily purge and submissions wait), then `onboarding-decision:<id>`, and reads the row locked (`FOR UPDATE`) only while it is still new, pending or under review and before its `purge_at`. Adding the person to an existing dealership takes `dealership-write:<id>` before the admin recheck, the order `admin_update_dealership` and `tenancy.write_guard` use, and reads the dealership locked, so a suspension or archive is either seen or waits. A new dealership takes `dealership-name:<canonical lower-case name>` through `claim_dealership_name`, which admin creation and admin rename take too, so none of those three can claim a name another holds. Names are stored canonical (outer spaces trimmed, inner runs made one) and compared ignoring case and spacing, so older names stored with odd spacing still count; they are not rewritten or merged. Legacy per-user dealerships made by `core.dealerships._ensure_dealership_for_user` (startup and lazy repair) are outside this check and are never linked by name. The email is checked against users (the unique email index is the final guard). The status change is conditional on the row still being open; if it matches nothing, the whole decision rolls back. The dealership, the user, the status change and the named events commit in one transaction. No table or index is added.

"Needs information" and the applicant's answer (#724, #727) take the same two locks, so an answer, a question and a decision on one application run one at a time and a decision ends the reply link. Draft email commands (a code, a resume link, checking a code, using a link) take `access-requests:all` like every draft command; a wrong code's count commits before the refusal is returned. The link and code hashes are written by the email sender under the same locks, `access-requests:all` and then the row's own (`FOR UPDATE`), when the email goes out, and a link is used by a conditional update on its hash, so issuing and using one never interleave. The daily email limits are one SQL count over each draft's `email_send_log` entries for the last day, read under `access-requests:all`. All of it is JSON fields on `access_requests` (see the [collection register](database-collection-register.md)): no table or index changes.

## Independent backup monitoring store · #1168

Apply the owner migration only to the separate operations database. The application role can upsert the backup state and append immutable-by-role journal records. The role must lack journal update, truncate and delete rights. No application startup DDL runs. Loss of the monitoring database is a visibility failure, so preserve an independent snapshot strategy for it.

[Backup NOC implementation and activation](../modules/backup-noc.md) covers this change against the #1164 base. This is source evidence for the development PR only.

## Recorded migration checks (#1103)

The [owner job](../../backend/scripts/database_roles.py) records a verified timestamp when the restricted pre-deploy check passes. If a required migration is missing, it tries to record a refusal timestamp on the current owner record and returns the original failure. A database, permission or schema error can prevent recording. The Operations reader exposes a small allowlist of dates, preparation commit and derived state. The record is operational metadata, and the actual catalogue checks remain authoritative.

## VIN match warning (#1044)

`submissions` documents gain an optional `vin_mismatch` object: `problems` (a list of `field`, `vin_says`, `picked`), `warning_skipped`, `check_unavailable` (only when the app's last check couldn't answer), `by` and `at`. It is absent on a car that fits its VIN. There is no new table, index or migration, and cars saved earlier are not checked again.

A check that has a usable VIN reads at most ten `tu_lookup_log` rows (seven small fields, for the user, dealership and VIN), or the one accepted quote by its ID, and, when one names a vehicle code, one or two `vehicle_specs` rows (four columns). Only a fresh row with `mm_used` recorded as null counts; a row without `mm_used` is of unknown origin and is not used. An accepted quote asked by a vehicle code counts for its `vin_vehicle` only.

`tu_lookup_log` rows and a car's `tu_values_attempt` gain an optional `vin_vehicle` object (`mm_code`, `name`): the other variant TransUnion had matched the VIN to, before the value was asked by the car's own code (#1591). It is absent when the VIN gave the car picked. They gain `vin_missed` (`true`) instead when TransUnion confirmed it has no car for the VIN. A car keeps whichever it was beside its figures, as `tu_values_vin_match`, on submission with an accepted quote and on every priced lookup: empty when the VIN itself was used or the quote doesn't say (#1596). No table, index or migration.

Both also keep `guide`, the TransUnion guide month the answer is from (`2027-01`), and a car keeps `tu_values_guide` beside its figures (#1593). `adjusted` on a logged lookup and `tu_values_adjusted` on a car hold the pair adjusted for mileage and condition (`trade`, `retail`), for admins only (#1595). The guide in use is the `operations_settings` row `tu_guide`: `month`, `found_at` and `checked_at`. Rows from before then have no `guide`. No table, index or migration.

## A legacy dealer's first dealership (#363)

The link is one conditional `users` update: it matches the user with no dealership and each sealed identity field (`sa_id_number_enc`, `dealer_info.id_number_enc`) exactly as read, absent included, and sets `dealership_id` with the re-sealed values. A concurrent write to any of them makes it match nothing; the new `dealerships` row is then deleted. A value that fails verification stops the link before the row is inserted. No new table or index.

## Transaction boundaries during sign-in (#1255)

In [docstore](../../backend/docstore/__init__.py), `join_transaction=True` requires an active transaction. The pending reservation and session family writes opt in because their callers propagate failures to the outer transaction. This removes a savepoint and release per write. The family cleanup, insertion and audit entries roll back together. Ordinary callers retain savepoints. A standalone audit insertion requires one atomic PostgreSQL statement because audit rows have no further audit hook. The [rollback tests](../../backend/tests_docstore/test_login_round_trips.py) cover both paths.

## Personalised Waiting query (#1159)

The [ranked window](../../backend/core/cover_picks.py) excludes agent-declined and already covered submissions before sorting. Startup prepares `cover_declines` with `submissions` and `cover_offers` for the joined query. The new `cover_preferences` collection keeps one user-keyed row outside authentication reads. The optional history read uses existing activity rows. A bounded cache holds only aggregate history and the ranked IDs, and a cache hit re-reads current eligible rows.

## No write without the audit hook (#324)

`docstore` refuses an insert, update, replace, delete or drop that would change something while no audit hook is installed (`UnauditedWrite`), inside the write's own transaction, so nothing lands. A write that changes nothing writes nothing and is not refused. The opt-out is named in the call: `allow_unaudited(reason)` for a whole process (the test suites) or `with unaudited(reason):` for one step. The owner job (`scripts/database_roles.py`) uses the second for its own record in `migrations`, because it never loads the server. Cost: one comparison in memory per write.

## Alert centre and a switch for every push (#449, #1282)

`alerts` is in [TX_COLLECTIONS](../../backend/docstore/runtime.py): it is written in the savepoint of the push notice it records. One row per dealer per notice; `_id` `<user>:<key>` is its only uniqueness. Each row also holds `dealership_id` (the dealership its news is about) and `k`, its UTC time as fixed-width ISO text then its id. Reads filter on `user_id` and the caller's dealerships (GIN equality), and on `k` for the 90-day cutoff and the page cursor; they sort by `k`. All of that runs in Postgres: the unread count (`read: false`) is a SQL count, and a page is one sorted read of docstore's batch with only the shown fields. Measured with 5,000 alerts for one dealer: count 1.3 MiB and 222 ms before, one row and 17 ms after; first page 1.6 MiB and 487 ms before, 75 KiB and 34 ms after (review of #1288). Rows expire after 90 days through the in-process expiry list. The owner job must create the table before a restricted server serves this build. Details: [notifications](notifications-architecture.md#alert-centre-built-449).
## Give cover make discovery (#1280)

[The make popularity query](../../backend/core/make_popularity.py) groups non-draft, non-retracted submissions created in the last 90 days. It joins distinct recently viewed and non-cancelled covered submission IDs and reads the deal completion flag on each submission. The query applies the shared [make aliases](../../backend/core/cover_picks.py) before grouping. VW and Volkswagen therefore contribute to one vehicle count, one distinct dealership count and one popularity score. Counts stay in SQL. A minimum of ten submissions across three dealerships limits sparse results. The query returns at most 100 names for catalogue filtering. No new table or index is needed.

## List photo and sign-in tab order (#1275, #1276)

A car's list photo (`submissions.thumbnail`) is now made in the app's photo order, Front Quarter first (`core.storage.THUMBNAIL_SLOTS`), the photo every gallery opens on. Before, it was made from Front first, so a car opened from Give cover showed its card photo and then switched to Front Quarter. Cars made before the change get their list photo again once: `photo_store.refresh_list_photos` runs at start-up after the photo move, for cars whose stored photos include both Front and Front Quarter, from the Front Quarter display copy already stored (no original is read). Its row in `migrations`, `list-photo-front-quarter`, is a checkpoint: after each batch it keeps the last car scanned (`after`), the cars that failed (`failed`) and the running count (`cars`). A car that fails is logged; the next start retries only the failed cars and carries on from `after`, so no car that succeeded is read or encoded again (#1277 review). `done_at` is set when none is left failing.

## Limiting thumbnail reads (#1302)

A sorted projection that requests a thumbnail starts with the requested window, with a minimum of 32 candidates. The adapter rechecks each candidate against the original document. If some fail, it advances by the number examined and refills in the same order with the same tie-break. For a clean 501-row window the first request fell from 1,002 candidates to 501. This limits transferred rows. Check the plan separately for sorting and filtering costs.

## Rechecking long membership lists (#1304)

For the Home scan, Worklist date scan and saved car IDs, `Cursor.to_text_page` checks and sorts a bounded page in one statement. Missing values and nulls retain their ordinary ordering, and sequence breaks ties. A non-text sort value or a document containing an escaped NUL sorts ahead of ordinary rows and triggers the existing cursor path. If the exact filter removes a candidate from a full page, the original cursor refills from a fresh read. The two sets of results never mix. A fallback costs an extra bounded query.

The Home summary groups offers by submission ID in PostgreSQL. It uses the same ID membership predicate as the ordinary projected lookup and checks for unreliable JSONB values. A single exception discards the grouped result. No summary persists across requests.

[read_together](../../backend/docstore/__init__.py) accepts one optional projection per read (#1302). Each part uses the shared parameter list and its own collection’s projection flags. SQL retains fields required for filtering. Python checks the original values before applying the output projection, including when legacy rows require the raw document. One statement gives offers and declines the same snapshot. Vehicle eligibility is still checked separately. Callers omitting projections continue to receive complete documents.

The SQL builder still receives the original filter. Each result batch reuses a prepared set for string-only `$in` or `$nin` lists of at least 32 entries. This removes repeated linear searches without changing mixed, array or missing-value rules. The capacity test analyses 40,000 offers, verifies the existing submission ID index and checks two bounded pages of cars. Deep offsets and personalised scoring still require measurement.

## Indexing current market observations (#1306)

`market_snapshots` uses the digest of source, case-normalised make and model, year bounds, fuel and gearbox as its string primary key. Reads group up to 16 distinct keys per event-loop turn via the existing `_id` index. The worker locks that digest in a transaction, compares observation time and discards late writes. `observed_at` has the standard query index for bounded retention sweeps.

## Read and display performance (#1444)

Limited cursors request the needed rows including skip and lookahead. SQL candidates still pass the Python filter. A shortfall widens the next read from the last sequence or sorted offset. A nonempty filter with no insertion-order SQL predicate starts wide. Projection trees are built once per page. Sparse matches can cost another round trip.

Session resolution and password sign-in read a projected account and its home dealership with one lateral join. Python rechecks both filters. Ambiguous legacy matches fall back to ordinary lookups. The reader releases the connection before family checks and reuses an existing transaction when present.

For required string IDs, sorting the matches by sequence plus zero avoids encouraging a walk through the insertion index to satisfy LIMIT. For indexed text sorts, a count in the same statement detects legacy keys without inserting an extra leading sort column. First pages of up to 500 rows use that path automatically.

## Look-ups and connection release (#1459)

PostgreSQL unpacks a whole document, photos included, for every containment test (`doc @>`), and its planner treats that as free. On a small table of wide rows it therefore reads every row instead of using the JSONB index. The page of 11 to 64 car IDs added in #1444 tested each car twice per ID, which took 1.5 seconds on 1,000 synthetic cars. [`Collection._filter_sql`](../../backend/docstore/__init__.py) now applies these rules:

- A string compared with a field listed in [query_indexes.py](../../backend/query_indexes.py) is a text comparison. It uses the index on that field, or costs one test per row.
- A list of car IDs is one array test, however short. Read from `doc`, that test grows with the table (about 60 ms on 2,000 cars). Car reads now use the light copy below, where the car ID has an index of its own.
- Every other equality keeps the containment test, which the JSONB index serves. The builder no longer sends the same shape twice.
- A statement over several tables shares one builder. Each table passes its own filter through `_filter_sql`, so one table never relies on the indexes of another.

The Python recheck and the results are unchanged. An empty `$in` list matches nothing and reads no table. A count the SQL can judge exactly runs as one statement without a transaction. Other counts read only the fields their filter names.

When a connection returns to the pool, asyncpg normally runs a clean-up query, which is one more round trip on every checkout. Checkouts through `_checkout` skip it, because code on that path uses only `SET LOCAL` and transaction-level locks, and those end with the transaction. The driver still rolls back an open transaction first. A checkout whose statement was cut off, for example because the caller left, does run the query (#1499). The driver prepares a new statement in one step and runs it in the next. Cut off in between, the server waits for the second step and keeps the table locked, and the driver sees no transaction to roll back. Code that needs a session setting, a session lock or a listener takes its connection with `pool.acquire()`, which is always cleaned: start-up, the index builder, the owner job and the importer. [test_session_reset.py](../../backend/tests_docstore/test_session_reset.py) searches the source for session-changing SQL and fails on a new use that is not listed.

## The light copy of a car (#1459)

A car's list photo, stored reports and repair lines are about nine tenths of its record. PostgreSQL stores a wide document compressed and in pieces, and unpacks all of it to read one field. So a list that needs 20 small fields of 1,000 cars read and unpacked every photo.

`submissions` therefore has a second document column, `light`: `doc` without the 16 large top-level fields named in `LIGHT` in [docstore](../../backend/docstore/__init__.py). They are the photos, the list photo, the licence disc photo, the submitter's pictures, the repair lines, the supplier reports and specifications, and the stored market, tyre and advert text.

```mermaid
flowchart LR
  W[Any insert or update] --> D[raw and doc]
  D -->|PostgreSQL works it out| L[light]
  R[Read] --> Q{Filter or sort needs a large field?}
  Q -->|No| L
  Q -->|Yes| D
  L -->|A large field is wanted for the rows found| D
```

- It is a stored generated column. PostgreSQL works it out in the same insert or update, whoever writes: this code, an older release or plain SQL. No code maintains it and it cannot be out of date. Nothing was moved out of `doc`.
- `Collection._source` chooses it when neither the filter nor the sort reads a large field. The projection does not decide. A large field that is asked for comes from `doc`, for the matching rows only. A read of the whole record still returns `raw`.
- Handwritten queries read `FROM {collection._light_tbl}`. There `doc` is the light copy and `whole` is the full document. A query that needs a large field in its condition reads the table itself.
- A row being changed is found through the light copy, then locked and read in the table.
- Reads use the copy only when its definition matches the code exactly. A server that manages its own schema adds the column at first use and waits at most five seconds for the lock. If it cannot, it reads `doc` as before and tries again at the next start. A restricted server refuses to start until the owner job has added it.

What it costs: `raw` and `doc` still hold everything, so storage does not shrink. The copy averages 0.8 KB a car on synthetic records of 63 KB. Its indexes add about 1.9 KB a car until the old ones on `doc` are dropped. Adding the column rewrites the table while it is locked. See [capacity](../modules/capacity.md#lighter-car-records-1459) and [the release steps](deployment-and-release.md#adding-the-light-copy-1459).

To change the list of fields, use a new column name. The owner job never rewrites an existing column. [test_light_copy.py](../../backend/tests_docstore/test_light_copy.py) checks the copy against the record after every kind of write, and compares each filter, sort and projection with and without it.

## Reads that stay fast as the data grows (#1444)

A dealership's lists used to slow down with every car it had ever loaded, and some reads with every car of every dealership. These rules keep a read in step with its answer:

- **Unpack once.** PostgreSQL unpacks a compressed document again for every field read from it. A query that reads many fields first names its rows by an index, then copies each document once behind `OFFSET 0`, and reads its fields from the copy. [Home](../../backend/services/home_analytics.py) and [Give cover](../../backend/core/cover_browse.py) do this.
- **Don't open the full record to leave a row out.** The check for text that JSONB can't hold read `raw`, photos included, for every row a list skipped. `Collection._nul` asks the row's `raw_only` flag first, where that flag can be trusted.
- **Count rare rows, don't ask whether one exists.** Under `EXISTS`, PostgreSQL expects to meet the first match soon and reads the whole table to learn there is none. A count is planned for the whole answer, so it uses the index of the filter.
- **Start from the open cars.** Waiting in Give cover reads only cars that are open: status `pending` or `priced`, with no outcome. The partial index `submissions__l_open` holds just those cars, so an archive of any size is never read. The exact end of each car's days still decides. The condition is written once, as `OPEN_CARS` in [query_indexes.py](../../backend/query_indexes.py), because PostgreSQL uses a partial index only when the query repeats its condition.
- **One JSON path instead of several fields.** At each start the server looks for completed ownership reports that this version hasn't derived. The general filter opened every car in full: 15.4 seconds for 10,000 cars. [`_cars_due`](../../backend/routes/cartrust_reports.py) asks one JSON path, which the car's own index answers. It took 1 ms with no completed report, and it grows with the completed reports only.
- **"One of these, or not set" is judged in the database.** A `$in` list of strings and null on a plain field now leaves out rows with another string. Everything it can't judge is still checked in Python.
- **Longer pages over a sparse list.** When few rows pass the Python check, each further page is as long as everything read so far, up to 5,000 rows. Equal pages cost the square of the table.

The results don't change: the Python check still decides, and [test_docstore.py](../../backend/tests_docstore/test_docstore.py), [test_light_copy.py](../../backend/tests_docstore/test_light_copy.py) and [test_give_cover_lists.py](../../backend/tests_docstore/test_give_cover_lists.py) compare the answers. See [the measurements](../modules/capacity.md#thousands-of-cars-and-hundreds-of-dealers-1444).

## Month totals (#1444)

The admin Home read aggregates priced submissions, report orders and cover offers together in PostgreSQL. It returns counts, amounts and one row per report type. Noncanonical dates, incompatible value types and lossless document flags can send this request back to the document reader. The query performs no writes and stores no rollup.

## Request snapshots (#1444)

The shared session lookup projects the family owner, revocation and deadline beside the account and dealership. Separate media reads use one read_together statement for the authorised car, submitter and their picture descriptors. PDF preparation also includes dealership details. The caller rechecks the full document filter before using each projected row.

## Sign-in and session restore (#1444)

Passkey admission and challenge creation share a transaction. Sign-in combines family creation with its required audit event. Session checks join account, home dealership and family data while retaining generation and expiry checks.

## Loading and response times (#1444)

[Paired reads](../../backend/core/read_pair.py) share a single extra concurrency slot per event loop across lists, Home, activity and owner report inputs. These independent reads can use different snapshots. Only start the second task with two idle connections and outside a transaction. Cancel and drain the sibling on failure. Decisions needing one consistent snapshot continue to use one SQL statement.

## Partner VIN claims (#1459)

The partner VIN service uses two existing tables, with no new column, table or index. While it pays for a VIN, `partner_api_rate` holds one row `vin:<VIN>` with who holds the claim and when. A claim older than 90 seconds can be taken over, and the row goes with the other expired rate slots. A definite "no data" is a row in `outvin_vin_cache` with `no_data_at` and no specification; it counts for 7 days. An older build reads that row as a miss.

## Inventory query plans (#1444)

[Give Cover](../../backend/core/cover_browse.py) computes offer and decline membership independently of the vehicle scan. A poor selectivity estimate on JSON filters previously let a nested loop aggregate the same account history for thousands of vehicles. Waiting uses membership sets and Given and Declined use arrays of candidate IDs. Null history keys cannot exclude unrelated cars. Check actual inner loop counts on a busy agent as well as one with no prior offers. The [live page index](../../backend/core/cover_pages.py) checks the statement snapshot and time boundaries before reuse.

For repeat Waiting, totals, Declined, Saved and Given reads, the account query can project current card data from the prior set of keys. A page miss discards those rows, even if a later selection happens to return identical IDs. Explicit text casts preserve long visibility tokens. Plain JSON without a possible dollar-prefixed type tag takes the standard decoder. Escaped and literal dollar signs retain the Extended JSON decoder. [Selected read checkouts](../../backend/docstore/__init__.py) can overlap response work with one pool reset per event loop. The driver keeps the connection unavailable until reset completes. Failures, transactions and single-slot pools keep synchronous cleanup.

## Transaction preparation (#1444)

Startup prepares push_tokens alongside other transaction targets. It was already in the restricted runtime collection list. This changes neither the collection set nor grants.

## Ticket transactions (#1472)

Prepare the three helpdesk collections before enabling intake. The ticket header has indexed creation, staff update, visible update and due times. Replies lock the user and ticket, compare the caller’s revision, then commit the header, event, optional R2 image reference, audit entry and outbox rows together. An internal note advances only the staff revision. An issue request commits its claim before calling the external service. A lost response leaves the claim in place for reconciliation. See the [helpdesk reference](../modules/helpdesk.md).

## Fewer round trips per read and write (#1444)

The API and the database are in different cities, so a statement costs about 9 ms before it does any work. [docstore](../../backend/docstore/__init__.py) now sends fewer of them.

- **A write is one statement.** The row and its audit entries are stored together. PostgreSQL commits that statement whole or not at all. It used to be `BEGIN`, the row, each entry and `COMMIT`.
- **An update or delete reads first, without a lock,** then changes exactly the versions it read. The version is the row's `xmin`. If another writer changed one of them in between, or holds one now, nothing is changed and the write falls back to `_lock_targets`. The statement never waits for a busy row itself: it already holds the table's write lock, so an index being built would wait for it and every other write for the index. Inside a transaction, a write that names one record by `id` locks it in the same read, for the same number of trips. More than 50 rows, and an upsert that finds nothing, always take the locks. Inside a transaction a write keeps its savepoint unless the caller passes `join_transaction=True`. An update that leaves a record as it was still holds it to the end of the transaction.
- **A chain of reads can be one statement.** A filter value in `read_together` may be `Via(part, field)`: the values of that field in the rows an earlier part returned. `pages` gives a part its order and limit in SQL. Each part keeps its own projection and the Python re-check. If SQL can't judge a row, or a sort field holds something other than text, the parts are read one after the other as before.
- **A sorted page and its check share one statement,** so they share one snapshot. A page the re-check leaves short is refilled inside one read-only snapshot.
- **Long statements stay prepared.** The pool sets `max_cacheable_statement_size=0`, because asyncpg otherwise prepares every statement over 15 KB again on each call.
- **Each call gets its own plan.** After five calls PostgreSQL may keep one plan for everyone who sends the same statement. That plan can't know whose rows are asked for. With 10,000 cars, Home's totals for a dealership with one car then read every car: about 155 ms instead of 4 ms, from the sixth call on. The pool sends `plan_cache_mode=force_custom_plan` with its limits, so PostgreSQL plans for the values of the call. Planning costs about 3 ms for the longest list. When all three limits are left empty, for a pooler that refuses start-up settings, this isn't sent either: set it on the database role instead. [test_db_limits.py](../../backend/tests_docstore/test_db_limits.py) counts the plans.
- **The planner is told the storage is solid state.** PostgreSQL's default `random_page_cost` of 4 is for spinning disks, and development had it. For a dealership with a tenth of all cars, PostgreSQL then preferred to read every car rather than use the dealership's index. The pool sends `random_page_cost=1.1` with the setting above. That car's deal log went from 216 ms to 85 ms with 10,000 cars. Like the plan setting, it isn't sent when all three limits are empty.

Tests count what crosses the wire with the `sent` fixture in [conftest.py](../../backend/tests_docstore/conftest.py): [test_docstore.py](../../backend/tests_docstore/test_docstore.py), [test_session_reset.py](../../backend/tests_docstore/test_session_reset.py) and [test_trail_complete.py](../../backend/tests_docstore/test_trail_complete.py). No table, index or setting changed.

## Fields written when a car loaded unseen is completed (#1533)

No table, index or new field. The save ([condition route](../../backend/routes/submission_condition.py)) updates the car's existing inspection fields, `unseen`, `reconditioning_items`, `reconditioning_total_zar`, `panel_photo_ids`, `condition_revision`, `cover_revision`, `condition_edited_at` and `body_panels_edited_at` in one transaction with its audit entry, its photos and the queued notices. It locks the car's cover state first, like a cover or an outcome. `condition` is worked out from the four ratings; `price` is never written. [submission_builder.py](../../backend/services/submission_builder.py) builds these fields for a new car and for this save.

## After the UX check of 25 December 2026 (#1536)

The first admin account that startup creates in an empty database is labelled "TradeApp". Tables, indexes and existing rows are unchanged, so no owner job is needed.

## Where a car was loaded (#1563)

No table or index changes and nothing is backfilled. A new car's row gains one small value, `loaded_location` (about 120 bytes), written in the insert that saves the car, so there is no extra statement. An edited car copies it from the version it replaces.

## Moving people and correcting applications (#1612)

No table or index was added or changed. [The move](../../backend/routes/admin_dealers.py) sets `users.dealership_id`, `company_info`, the permission flags and `sa_id_number_enc`, raises `scope_version`, removes the group links that no longer fit, and gives the person's own `submissions`, `stock_items` and `vin_report_orders` rows without a `dealership_id` the old one. `access_requests` gains `reopened_at`; an accepted application may hold a corrected `email` and `dealership`. Deal outcomes and VIN reports add the dealership to reads that already used the person's id, so they read the same rows or fewer.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-16 | #1255 | Record transaction ownership and standalone audit inserts. |
| 2026-12-16 | #1103 | Record restricted migration refusals. |
| 2026-12-15 | #1159 | Added the Waiting query and startup preparation for declines. |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Physical DDL, field dictionary, indexes, transaction protocol, settings, live verification and test matrix |
| 2026-12-09 | 2.1 | Added dated Neon/Cloudflare verification and remaining gaps |
| 2026-12-09 | 2.2 | Rechecked Cloudflare source and corroborated EU R2 destination; documented remaining permission and runtime gaps |
| 2026-12-12 | 2.3 | Described the raw_only rule, its first start and rollback (#858); only that section was re-verified |
| 2026-12-12 | 2.4 | Added how long lists of values are looked up, and the index on cover_offers.submission_id (#933); only those parts were re-verified |
| 2026-12-12 | 2.5 | A table that refuses the raw_only backfill no longer stops the others (#937); only that section was re-verified |
| 2026-12-12 | 2.6 | Added “Panel storage” (#948). Only this section was checked. |
| 2026-12-13 | 2.7 | Added `session_families` (#714). Only that row was checked. |
| 2026-12-13 | 2.8 | Updated vehicle condition storage for #965. Review limited to this section. |
| 2026-12-14 | 2.9 | Added restricted startup, migration and verification for #365 and #642. Review limited to those paths. |
| 2026-12-14 | 2.10 | Updated vehicle condition storage for wheel and mechanical findings (#1012). Only this section was checked. |
| 2026-12-14 | 2.11 | The years vehicle_specs holds (#1019). Only that row was checked. |
| 2026-12-14 | 2.12 | Added “Recon photo uploads” (#1029). Only this section was checked. |
| 2026-12-14 | 2.13 | Atomic cover cancellation (#873). Checked this change only. |
| 2026-12-14 | 2.14 | Documented Detailing in the vehicle condition section (#1033). Reviewed this section only. |
| 2026-12-14 | 2.15 | Added the notification records and their indexes (#866, stage 1). Only this section was checked. |
| 2026-12-13 | 2.16 | Regional access and directory reads (#742). |
| 2026-12-13 | 2.17 | Dealer management centre (#745). |
| 2026-12-13 | 2.18 | Regional invitations and account settings (#748). |
| 2026-12-13 | 2.19 | Regional network performance (#751). |
| 2026-12-14 | 2.20 | Indexed the latest acknowledgement in the independent Operations database (#1043). Only this lookup was reviewed. |
| 2026-12-14 | 2.21 | Stored overall number after an area rating edit (#1037). Only this section was checked. |
| 2026-12-14 | 2.22 | Per-car feed days in the Give cover query and the list_until r3 backfill (#1063). Only this change was reviewed. |
| 2026-12-14 | 2.23 | Billing read boundaries (#1066). Review limited to this change. |
| 2026-12-15 | 2.24 | Shared links table and its reads (#1092). Only this change was reviewed. |
| 2026-12-15 | 2.25 | Shared link feed_end and the status read (#1092 review). Only this change was reviewed. |
| 2026-12-15 | 2.26 | Owner job record, schema shape and named missing-migration failures (#1103). Only this change was reviewed. |
| 2026-12-15 | 2.27 | Owner job record: complete only after a catalogue check, hashed index definitions, validated values (#1103 review). Only this change was reviewed. |
| 2026-12-15 | 2.28 | Owner job lock, definitions compared with the code, unique definitions checked in both modes, no drops, cumulative record (#1103 review 2). Only this change was reviewed. |
| 2026-12-15 | 2.29 | stock_items moved into TX_COLLECTIONS: stock routes and the vehicle edit write it under the car lock (#1117 review). Only this change was reviewed. |
| 2026-12-15 | 2.30 | Definition comparison batched per table (#1103). Only this change was reviewed. |
| 2026-12-15 | 2.31 | Independent backup monitoring store (#1168, scoped review). |
| 2026-12-16 | 2.32 | Added “VIN match warning (#1044)”. Only this section was checked. |
| 2026-12-16 | 2.33 | `check_unavailable` on `vin_mismatch` (#1044 review). Only this section was checked. |
| 2026-12-16 | 2.34 | A legacy dealer's first dealership: one conditional update matching every identity field (#363 review). Only this section was checked. |
| 2026-12-16 | 2.35 | Writes refused with no audit hook; the owner job's named opt-out (#324). Only this section was checked. |
| 2026-12-16 | 2.36 | Locks for needs information, the applicant's answer and the draft email commands (#724, #727). Only that paragraph was checked. |
| 2026-12-17 | 2.37 | List photo order and its one-time refresh (#1275). Only this section was checked. |
| 2026-12-17 | 2.39 | The list photo run resumes from a checkpoint and retries only failed cars (#1277 review). Only this section was checked. |
| 2026-12-17 | 2.40 | Alert centre and a switch for every push (#449, #1282). Only this section was checked. |
| 2026-12-17 | 2.41 | Resend removed: emails sent at once go through the cockpit's email provider (#1297). Only this change was checked. |

## Outside sale corrections (#991)

The [outcome transaction](../../backend/routes/submission_edits.py) opens the audit and notification tables before taking the dealership and vehicle locks. The guest reply and the seller's corrections use the same per-vehicle lock. A separate evidence revision prevents a stale seller form replacing a buyer reply even when the submission timestamp has stayed unchanged. The [outside sale record](../../backend/core/outside_sales.py) retains previous answers on correction. Reports join by submission and dealership and discard stale bindings. The restricted API needs all four collections prepared before rollout.
