# Database structure and persistence

**Living reference — v1.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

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
| vehicle_specs | Reference catalogue |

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

## 4. Recovery and evidence
Neon PostgreSQL 18 Frankfurt is recorded in [hosted development](hosted-development-2026-12-04.md), not independently checked today. Large media is separated into manifests and content-addressed blobs; R2 depends on configuration. Restore database, object store and encryption keys together; PITR alone is insufficient. Reconcile manifests, decrypt synthetic samples, check indexes and tenant isolation before cutover. Live collection counts, field inventory, backup coverage and restore timings are outstanding.

Sources: [docstore](../../backend/docstore/__init__.py), [db](../../backend/core/db.py), [unique indexes](../../backend/unique_indexes.py), [query indexes](../../backend/query_indexes.py), [startup](../../backend/core/startup.py), [ops SQL](../../backend/operations_schema.sql). Update on schema, indexes, migrations, retention or storage changes.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
