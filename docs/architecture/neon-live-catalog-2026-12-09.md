# Neon live database catalog — 2026-12-09

**v1.0 | Read-only provider and PostgreSQL catalog inspection | Development only.** Companion to [database architecture](database-architecture.md), [collection register](database-collection-register.md), and [hosting snapshot](hosting-configuration-2026-12-09.md). Observed schema is not a migration source. Do not execute the index or trigger definitions below as a deployment script.

## Provider topology

```mermaid
flowchart LR
  R[Railway API - one replica] -->|Application asyncpg pool; actual URL mode unverified| C[Neon read-write compute]
  C --> S[(Neon branch storage)]
  S --> H[6-hour retained history]
  C --> D[tradeapp database]
  D --> T[tradeapp schema - 77 tables]
  D --> F[docstore_internal functions]
```

| Setting | Observed value |
| --- | --- |
| Organization / project | TradeApp / tradeapp-dev |
| Project ID | aged-firefly-12661848 |
| Region | aws-eu-central-1 (Frankfurt) |
| PostgreSQL | 18.7 (1a43115) |
| Branch | development; default, ready, not protected |
| Branch ID | br-rough-bar-bhzaxbtx |
| Branch logical size (provider) | 102,113,280 bytes |
| Database size (pg_database_size) | 77,807,616 bytes |
| Database / owner | tradeapp / tradeapp_owner |
| Compute | ep-lingering-pond-bhgm7j51, one read-write endpoint; idle before SQL inspection |
| Compute range | 0.25–8 CU (project and endpoint) |
| Suspend timeout | 0 (provider default, not evidence that suspend is disabled) |
| Pooler | endpoint pooler_enabled=false; pooler_mode=transaction field returned; deployed connection mode not inspected |
| Retention | 21,600 seconds (6 hours); retained history is not an independent backup |
| Snapshots | none returned; schedule empty |
| Logical replication | disabled |
| Public connections blocked | false |
| VPC connections blocked | false |
| Allowed IPs | empty; protected-branches-only false |
| Maintenance window | weekdays=[5], 03:00–04:00; provider raw values, confirm timezone/day semantics |
| Branch logical size limit | 17,592,186,044,416 bytes; provider limit, not a purchased quota or usable capacity estimate |
| Custom PostgreSQL settings | empty endpoint pg_settings |
| Replica | none returned; pg_is_in_recovery=false on inspected connection |

## PostgreSQL session and security metadata

| Parameter | Value observed |
| --- | --- |
| max_connections | 901 (not a recommended app pool size) |
| shared_buffers | 29,824 × 8 KiB |
| work_mem | 4,096 KiB |
| maintenance_work_mem | 65,536 KiB |
| statement_timeout / lock_timeout | 0 / 0 (inspection session, not app defaults) |
| idle_in_transaction_session_timeout | 300,000 ms |
| autovacuum | on |
| default_transaction_isolation | read committed |
| wal_level | replica |
| max_wal_senders / max_replication_slots | 10 / 10 |
| Installed extensions | plpgsql 1.0 |
| Inspection session transaction_read_only | off; only SELECT statements executed |
| Inspection session SSL | pg_settings.ssl=off and pg_stat_ssl.ssl=false; may reflect proxy-to-compute transport; **does not establish client-to-Neon TLS status**. Verify from Railway application connection separately. |

77 ordinary application tables, 76 sequences, 342 indexes (all valid in inspection), 84 non-internal triggers, zero RLS-enabled tables. pg_constraint returned 77 primary keys and 310 NOT NULL constraints; no foreign keys returned for this schema. Logical relations and tenant isolation depend on application checks, not relational FK/RLS enforcement. Unique expression indexes are separate from constraint count. Five functions in tradeapp and one in docstore_internal. No separate native ops schema with ordinary tables was returned in this database; its deployment remains unverified (may use a separate connection or may not be initialized).

| Role | Login | Superuser | Create role | Create DB | Bypass RLS |
| --- | --- | --- | --- | --- | --- |
| cloud_admin | yes | yes | yes | yes | yes |
| neon_service | yes | no | yes | yes | yes |
| neon_superuser | no | no | yes | yes | yes |
| token_roles | no | no | no | no | no |
| tradeapp_owner | yes | no | yes | yes | yes |

Provider-managed roles are not application identities. Observed owner grants on users, submissions, audit_events, audit_seals and tradeapp_audit_bypass include SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES and TRIGGER. Audit guard triggers are defense in depth, not immutability against a privileged owner. Confirm Railway runtime role from redacted connection metadata; evaluate dedicated limited runtime and migration roles before production, with tests for docstore dynamic DDL. No credentials or row contents inspected.

## Physical table shapes

**Shape 1:** `seq bigint NOT NULL, _id text NOT NULL, raw text NOT NULL, doc jsonb NOT NULL, raw_only boolean`

**Shape 2:** `seq bigint NOT NULL, _id text NOT NULL, raw text NOT NULL, doc jsonb NOT NULL, txid bigint, raw_only boolean`

**Shape 3:** `txid bigint NOT NULL, tbl text NOT NULL, op text NOT NULL, at timestamp with time zone NOT NULL, usr text NOT NULL, reason text NOT NULL`

## Complete table inventory

Sizes are point-in-time total relation bytes including indexes and TOAST; do not sum them with provider storage size. No exact customer record counts collected.

| Table | Shape | Owner | Total bytes | Indexes | Triggers |
| --- | --- | --- | ---: | ---: | ---: |
| access_requests | 1 | tradeapp_owner | 40960 | 3 | 1 |
| advertising_slots | 1 | tradeapp_owner | 40960 | 3 | 1 |
| ai_result_claims | 1 | tradeapp_owner | 73728 | 3 | 1 |
| ai_settings | 1 | tradeapp_owner | 172032 | 3 | 1 |
| ai_usage | 1 | tradeapp_owner | 73728 | 3 | 1 |
| audit_events | 2 | tradeapp_owner | 8421376 | 8 | 4 |
| audit_findings | 1 | tradeapp_owner | 532480 | 3 | 1 |
| audit_seal_checkpoint | 1 | tradeapp_owner | 180224 | 3 | 1 |
| audit_seals | 1 | tradeapp_owner | 4186112 | 3 | 3 |
| auth_challenges | 1 | tradeapp_owner | 73728 | 3 | 1 |
| cartrust_callback_deliveries | 1 | tradeapp_owner | 73728 | 3 | 1 |
| cartrust_callback_quarantine | 1 | tradeapp_owner | 40960 | 3 | 1 |
| cartrust_orders | 1 | tradeapp_owner | 40960 | 3 | 1 |
| cartrust_reports | 1 | tradeapp_owner | 40960 | 3 | 1 |
| cartrust_superseded | 1 | tradeapp_owner | 335872 | 3 | 1 |
| cartrust_unmatched_callbacks | 1 | tradeapp_owner | 163840 | 3 | 1 |
| catalogue_previews | 1 | tradeapp_owner | 40960 | 3 | 1 |
| catalogue_settings | 1 | tradeapp_owner | 40960 | 3 | 1 |
| catalogue_versions | 1 | tradeapp_owner | 73728 | 3 | 1 |
| counters | 1 | tradeapp_owner | 73728 | 3 | 1 |
| cover_declines | 1 | tradeapp_owner | 65536 | 6 | 1 |
| cover_offers | 1 | tradeapp_owner | 139264 | 8 | 1 |
| dealer_groups | 1 | tradeapp_owner | 40960 | 3 | 1 |
| dealerships | 1 | tradeapp_owner | 196608 | 9 | 1 |
| disc_scans | 1 | tradeapp_owner | 40960 | 3 | 1 |
| kredo_cartrust_reports | 1 | tradeapp_owner | 40960 | 3 | 1 |
| licence_disc_scans | 1 | tradeapp_owner | 40960 | 3 | 1 |
| log_scan_known_errors | 1 | tradeapp_owner | 139264 | 3 | 1 |
| log_scan_pending | 1 | tradeapp_owner | 40960 | 3 | 1 |
| log_scan_state | 1 | tradeapp_owner | 393216 | 3 | 1 |
| login_failures | 1 | tradeapp_owner | 147456 | 3 | 1 |
| login_lock_notices | 1 | tradeapp_owner | 90112 | 4 | 1 |
| makes | 1 | tradeapp_owner | 40960 | 3 | 1 |
| market_estimate_history | 1 | tradeapp_owner | 40960 | 3 | 1 |
| market_listings | 1 | tradeapp_owner | 90112 | 9 | 1 |
| market_searches | 1 | tradeapp_owner | 73728 | 7 | 1 |
| migrations | 1 | tradeapp_owner | 172032 | 3 | 1 |
| notify_outbox | 1 | tradeapp_owner | 319488 | 4 | 1 |
| operations_settings | 1 | tradeapp_owner | 73728 | 3 | 1 |
| partner_api_calls | 1 | tradeapp_owner | 65536 | 6 | 1 |
| partner_api_clients | 1 | tradeapp_owner | 73728 | 7 | 1 |
| passkeys | 1 | tradeapp_owner | 49152 | 4 | 1 |
| password_resets | 1 | tradeapp_owner | 106496 | 6 | 1 |
| photo_blobs | 1 | tradeapp_owner | 40960 | 3 | 1 |
| photo_uploads | 1 | tradeapp_owner | 40960 | 3 | 1 |
| public_submissions | 1 | tradeapp_owner | 98304 | 10 | 1 |
| push_events | 1 | tradeapp_owner | 73728 | 3 | 1 |
| push_tokens | 1 | tradeapp_owner | 245760 | 7 | 1 |
| r2_copies | 1 | tradeapp_owner | 106496 | 3 | 1 |
| report_ai_jobs | 1 | tradeapp_owner | 73728 | 3 | 1 |
| report_orders | 1 | tradeapp_owner | 466944 | 15 | 1 |
| reward_ledger | 1 | tradeapp_owner | 147456 | 9 | 1 |
| reward_redemptions | 1 | tradeapp_owner | 81920 | 8 | 1 |
| saved_cars | 1 | tradeapp_owner | 65536 | 6 | 1 |
| saved_searches | 1 | tradeapp_owner | 40960 | 3 | 1 |
| scan_event_quota | 1 | tradeapp_owner | 131072 | 3 | 1 |
| scan_events | 1 | tradeapp_owner | 221184 | 6 | 1 |
| scan_links | 1 | tradeapp_owner | 73728 | 3 | 1 |
| security_approvals | 1 | tradeapp_owner | 40960 | 3 | 1 |
| security_events | 1 | tradeapp_owner | 40960 | 3 | 1 |
| stock_items | 1 | tradeapp_owner | 57344 | 5 | 1 |
| stored_documents | 1 | tradeapp_owner | 417792 | 4 | 1 |
| submission_drafts | 1 | tradeapp_owner | 122880 | 6 | 1 |
| submission_media | 1 | tradeapp_owner | 122880 | 3 | 1 |
| submissions | 1 | tradeapp_owner | 4046848 | 11 | 1 |
| suppliers | 1 | tradeapp_owner | 49152 | 4 | 1 |
| support_feedback_quota | 1 | tradeapp_owner | 40960 | 3 | 1 |
| system_logs | 2 | tradeapp_owner | 2080768 | 7 | 2 |
| tradeapp_audit_bypass | 3 | tradeapp_owner | 32768 | 1 | 2 |
| trash | 1 | tradeapp_owner | 40960 | 3 | 1 |
| tu_lookup_log | 1 | tradeapp_owner | 106496 | 3 | 1 |
| tu_quotes | 1 | tradeapp_owner | 40960 | 3 | 1 |
| user_media | 1 | tradeapp_owner | 73728 | 3 | 1 |
| user_mfa | 1 | tradeapp_owner | 90112 | 3 | 1 |
| users | 1 | tradeapp_owner | 425984 | 9 | 1 |
| vehicle_specs | 1 | tradeapp_owner | 39813120 | 3 | 1 |
| vin_report_orders | 1 | tradeapp_owner | 147456 | 9 | 1 |

## Index and trigger catalog

342 index definitions and 84 trigger definitions returned in grouped metadata queries. These are observed DDL for comparison and recovery planning; schema functions, defaults, grants and migration history also matter. Audit guard triggers protect updates/deletes/truncates; txid triggers populate audit_events and system_logs; raw-only trigger keeps the document-store marker consistent.

### access_requests

```sql
CREATE INDEX access_requests__doc ON tradeapp.access_requests USING gin (doc jsonb_path_ops)
CREATE INDEX access_requests__seq ON tradeapp.access_requests USING btree (seq)
CREATE UNIQUE INDEX access_requests_pkey ON tradeapp.access_requests USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.access_requests FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### advertising_slots

```sql
CREATE INDEX advertising_slots__doc ON tradeapp.advertising_slots USING gin (doc jsonb_path_ops)
CREATE INDEX advertising_slots__seq ON tradeapp.advertising_slots USING btree (seq)
CREATE UNIQUE INDEX advertising_slots_pkey ON tradeapp.advertising_slots USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.advertising_slots FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### ai_result_claims

```sql
CREATE INDEX ai_result_claims__doc ON tradeapp.ai_result_claims USING gin (doc jsonb_path_ops)
CREATE INDEX ai_result_claims__seq ON tradeapp.ai_result_claims USING btree (seq)
CREATE UNIQUE INDEX ai_result_claims_pkey ON tradeapp.ai_result_claims USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.ai_result_claims FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### ai_settings

```sql
CREATE INDEX ai_settings__doc ON tradeapp.ai_settings USING gin (doc jsonb_path_ops)
CREATE INDEX ai_settings__seq ON tradeapp.ai_settings USING btree (seq)
CREATE UNIQUE INDEX ai_settings_pkey ON tradeapp.ai_settings USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.ai_settings FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### ai_usage

```sql
CREATE INDEX ai_usage__doc ON tradeapp.ai_usage USING gin (doc jsonb_path_ops)
CREATE INDEX ai_usage__seq ON tradeapp.ai_usage USING btree (seq)
CREATE UNIQUE INDEX ai_usage_pkey ON tradeapp.ai_usage USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.ai_usage FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### audit_events

```sql
CREATE INDEX audit_events__commit ON tradeapp.audit_events USING btree (COALESCE(txid, (0)::bigint), seq)
CREATE INDEX audit_events__doc ON tradeapp.audit_events USING gin (doc jsonb_path_ops)
CREATE INDEX audit_events__nul ON tradeapp.audit_events USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX audit_events__o_at ON tradeapp.audit_events USING btree (seq) WHERE (jsonb_typeof((doc -> 'at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX audit_events__s_at ON tradeapp.audit_events USING btree (((doc ->> 'at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX audit_events__seq ON tradeapp.audit_events USING btree (seq)
CREATE UNIQUE INDEX audit_events__uniq_id ON tradeapp.audit_events USING btree (((doc #>> '{id}'::text[]))) WHERE (jsonb_typeof((doc #> '{id}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX audit_events_pkey ON tradeapp.audit_events USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.audit_events FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
CREATE TRIGGER tradeapp_audit_guard BEFORE DELETE OR UPDATE ON tradeapp.audit_events FOR EACH ROW EXECUTE FUNCTION tradeapp.tradeapp_audit_guard()
CREATE TRIGGER tradeapp_audit_guard_truncate BEFORE TRUNCATE ON tradeapp.audit_events FOR EACH STATEMENT EXECUTE FUNCTION tradeapp.tradeapp_audit_guard()
CREATE TRIGGER tradeapp_set_txid BEFORE INSERT ON tradeapp.audit_events FOR EACH ROW EXECUTE FUNCTION tradeapp.tradeapp_set_txid()
```

### audit_findings

```sql
CREATE INDEX audit_findings__doc ON tradeapp.audit_findings USING gin (doc jsonb_path_ops)
CREATE INDEX audit_findings__seq ON tradeapp.audit_findings USING btree (seq)
CREATE UNIQUE INDEX audit_findings_pkey ON tradeapp.audit_findings USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.audit_findings FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### audit_seal_checkpoint

```sql
CREATE INDEX audit_seal_checkpoint__doc ON tradeapp.audit_seal_checkpoint USING gin (doc jsonb_path_ops)
CREATE INDEX audit_seal_checkpoint__seq ON tradeapp.audit_seal_checkpoint USING btree (seq)
CREATE UNIQUE INDEX audit_seal_checkpoint_pkey ON tradeapp.audit_seal_checkpoint USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.audit_seal_checkpoint FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### audit_seals

```sql
CREATE INDEX audit_seals__doc ON tradeapp.audit_seals USING gin (doc jsonb_path_ops)
CREATE INDEX audit_seals__seq ON tradeapp.audit_seals USING btree (seq)
CREATE UNIQUE INDEX audit_seals_pkey ON tradeapp.audit_seals USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.audit_seals FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
CREATE TRIGGER tradeapp_audit_guard BEFORE DELETE OR UPDATE ON tradeapp.audit_seals FOR EACH ROW EXECUTE FUNCTION tradeapp.tradeapp_audit_guard()
CREATE TRIGGER tradeapp_audit_guard_truncate BEFORE TRUNCATE ON tradeapp.audit_seals FOR EACH STATEMENT EXECUTE FUNCTION tradeapp.tradeapp_audit_guard()
```

### auth_challenges

```sql
CREATE INDEX auth_challenges__doc ON tradeapp.auth_challenges USING gin (doc jsonb_path_ops)
CREATE INDEX auth_challenges__seq ON tradeapp.auth_challenges USING btree (seq)
CREATE UNIQUE INDEX auth_challenges_pkey ON tradeapp.auth_challenges USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.auth_challenges FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### cartrust_callback_deliveries

```sql
CREATE INDEX cartrust_callback_deliveries__doc ON tradeapp.cartrust_callback_deliveries USING gin (doc jsonb_path_ops)
CREATE INDEX cartrust_callback_deliveries__seq ON tradeapp.cartrust_callback_deliveries USING btree (seq)
CREATE UNIQUE INDEX cartrust_callback_deliveries_pkey ON tradeapp.cartrust_callback_deliveries USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.cartrust_callback_deliveries FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### cartrust_callback_quarantine

```sql
CREATE INDEX cartrust_callback_quarantine__doc ON tradeapp.cartrust_callback_quarantine USING gin (doc jsonb_path_ops)
CREATE INDEX cartrust_callback_quarantine__seq ON tradeapp.cartrust_callback_quarantine USING btree (seq)
CREATE UNIQUE INDEX cartrust_callback_quarantine_pkey ON tradeapp.cartrust_callback_quarantine USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.cartrust_callback_quarantine FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### cartrust_orders

```sql
CREATE INDEX cartrust_orders__doc ON tradeapp.cartrust_orders USING gin (doc jsonb_path_ops)
CREATE INDEX cartrust_orders__seq ON tradeapp.cartrust_orders USING btree (seq)
CREATE UNIQUE INDEX cartrust_orders_pkey ON tradeapp.cartrust_orders USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.cartrust_orders FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### cartrust_reports

```sql
CREATE INDEX cartrust_reports__doc ON tradeapp.cartrust_reports USING gin (doc jsonb_path_ops)
CREATE INDEX cartrust_reports__seq ON tradeapp.cartrust_reports USING btree (seq)
CREATE UNIQUE INDEX cartrust_reports_pkey ON tradeapp.cartrust_reports USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.cartrust_reports FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### cartrust_superseded

```sql
CREATE INDEX cartrust_superseded__doc ON tradeapp.cartrust_superseded USING gin (doc jsonb_path_ops)
CREATE INDEX cartrust_superseded__seq ON tradeapp.cartrust_superseded USING btree (seq)
CREATE UNIQUE INDEX cartrust_superseded_pkey ON tradeapp.cartrust_superseded USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.cartrust_superseded FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### cartrust_unmatched_callbacks

```sql
CREATE INDEX cartrust_unmatched_callbacks__doc ON tradeapp.cartrust_unmatched_callbacks USING gin (doc jsonb_path_ops)
CREATE INDEX cartrust_unmatched_callbacks__seq ON tradeapp.cartrust_unmatched_callbacks USING btree (seq)
CREATE UNIQUE INDEX cartrust_unmatched_callbacks_pkey ON tradeapp.cartrust_unmatched_callbacks USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.cartrust_unmatched_callbacks FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### catalogue_previews

```sql
CREATE INDEX catalogue_previews__doc ON tradeapp.catalogue_previews USING gin (doc jsonb_path_ops)
CREATE INDEX catalogue_previews__seq ON tradeapp.catalogue_previews USING btree (seq)
CREATE UNIQUE INDEX catalogue_previews_pkey ON tradeapp.catalogue_previews USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.catalogue_previews FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### catalogue_settings

```sql
CREATE INDEX catalogue_settings__doc ON tradeapp.catalogue_settings USING gin (doc jsonb_path_ops)
CREATE INDEX catalogue_settings__seq ON tradeapp.catalogue_settings USING btree (seq)
CREATE UNIQUE INDEX catalogue_settings_pkey ON tradeapp.catalogue_settings USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.catalogue_settings FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### catalogue_versions

```sql
CREATE INDEX catalogue_versions__doc ON tradeapp.catalogue_versions USING gin (doc jsonb_path_ops)
CREATE INDEX catalogue_versions__seq ON tradeapp.catalogue_versions USING btree (seq)
CREATE UNIQUE INDEX catalogue_versions_pkey ON tradeapp.catalogue_versions USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.catalogue_versions FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### counters

```sql
CREATE INDEX counters__doc ON tradeapp.counters USING gin (doc jsonb_path_ops)
CREATE INDEX counters__seq ON tradeapp.counters USING btree (seq)
CREATE UNIQUE INDEX counters_pkey ON tradeapp.counters USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.counters FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### cover_declines

```sql
CREATE INDEX cover_declines__doc ON tradeapp.cover_declines USING gin (doc jsonb_path_ops)
CREATE INDEX cover_declines__nul ON tradeapp.cover_declines USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX cover_declines__o_declined_at ON tradeapp.cover_declines USING btree (seq) WHERE (jsonb_typeof((doc -> 'declined_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX cover_declines__s_declined_at ON tradeapp.cover_declines USING btree (((doc ->> 'declined_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX cover_declines__seq ON tradeapp.cover_declines USING btree (seq)
CREATE UNIQUE INDEX cover_declines_pkey ON tradeapp.cover_declines USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.cover_declines FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### cover_offers

```sql
CREATE INDEX cover_offers__doc ON tradeapp.cover_offers USING gin (doc jsonb_path_ops)
CREATE INDEX cover_offers__nul ON tradeapp.cover_offers USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX cover_offers__o_created_at ON tradeapp.cover_offers USING btree (seq) WHERE (jsonb_typeof((doc -> 'created_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX cover_offers__s_created_at ON tradeapp.cover_offers USING btree (((doc ->> 'created_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX cover_offers__seq ON tradeapp.cover_offers USING btree (seq)
CREATE UNIQUE INDEX cover_offers__uniq_cover_per_agent ON tradeapp.cover_offers USING btree (((doc #>> '{submission_id}'::text[])), ((doc #>> '{agent_user_id}'::text[]))) WHERE (jsonb_typeof((doc #> '{submission_id}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX cover_offers__uniq_id ON tradeapp.cover_offers USING btree (((doc #>> '{id}'::text[]))) WHERE (jsonb_typeof((doc #> '{id}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX cover_offers_pkey ON tradeapp.cover_offers USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.cover_offers FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### dealer_groups

```sql
CREATE INDEX dealer_groups__doc ON tradeapp.dealer_groups USING gin (doc jsonb_path_ops)
CREATE INDEX dealer_groups__seq ON tradeapp.dealer_groups USING btree (seq)
CREATE UNIQUE INDEX dealer_groups_pkey ON tradeapp.dealer_groups USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.dealer_groups FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### dealerships

```sql
CREATE INDEX dealerships__doc ON tradeapp.dealerships USING gin (doc jsonb_path_ops)
CREATE INDEX dealerships__nul ON tradeapp.dealerships USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX dealerships__o_created_at ON tradeapp.dealerships USING btree (seq) WHERE (jsonb_typeof((doc -> 'created_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX dealerships__o_name ON tradeapp.dealerships USING btree (seq) WHERE (jsonb_typeof((doc -> 'name'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX dealerships__s_created_at ON tradeapp.dealerships USING btree (((doc ->> 'created_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX dealerships__s_name ON tradeapp.dealerships USING btree (((doc ->> 'name'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX dealerships__seq ON tradeapp.dealerships USING btree (seq)
CREATE UNIQUE INDEX dealerships__uniq_id ON tradeapp.dealerships USING btree (((doc #>> '{id}'::text[]))) WHERE (jsonb_typeof((doc #> '{id}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX dealerships_pkey ON tradeapp.dealerships USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.dealerships FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### disc_scans

```sql
CREATE INDEX disc_scans__doc ON tradeapp.disc_scans USING gin (doc jsonb_path_ops)
CREATE INDEX disc_scans__seq ON tradeapp.disc_scans USING btree (seq)
CREATE UNIQUE INDEX disc_scans_pkey ON tradeapp.disc_scans USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.disc_scans FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### kredo_cartrust_reports

```sql
CREATE INDEX kredo_cartrust_reports__doc ON tradeapp.kredo_cartrust_reports USING gin (doc jsonb_path_ops)
CREATE INDEX kredo_cartrust_reports__seq ON tradeapp.kredo_cartrust_reports USING btree (seq)
CREATE UNIQUE INDEX kredo_cartrust_reports_pkey ON tradeapp.kredo_cartrust_reports USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.kredo_cartrust_reports FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### licence_disc_scans

```sql
CREATE INDEX licence_disc_scans__doc ON tradeapp.licence_disc_scans USING gin (doc jsonb_path_ops)
CREATE INDEX licence_disc_scans__seq ON tradeapp.licence_disc_scans USING btree (seq)
CREATE UNIQUE INDEX licence_disc_scans_pkey ON tradeapp.licence_disc_scans USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.licence_disc_scans FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### log_scan_known_errors

```sql
CREATE INDEX log_scan_known_errors__doc ON tradeapp.log_scan_known_errors USING gin (doc jsonb_path_ops)
CREATE INDEX log_scan_known_errors__seq ON tradeapp.log_scan_known_errors USING btree (seq)
CREATE UNIQUE INDEX log_scan_known_errors_pkey ON tradeapp.log_scan_known_errors USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.log_scan_known_errors FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### log_scan_pending

```sql
CREATE INDEX log_scan_pending__doc ON tradeapp.log_scan_pending USING gin (doc jsonb_path_ops)
CREATE INDEX log_scan_pending__seq ON tradeapp.log_scan_pending USING btree (seq)
CREATE UNIQUE INDEX log_scan_pending_pkey ON tradeapp.log_scan_pending USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.log_scan_pending FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### log_scan_state

```sql
CREATE INDEX log_scan_state__doc ON tradeapp.log_scan_state USING gin (doc jsonb_path_ops)
CREATE INDEX log_scan_state__seq ON tradeapp.log_scan_state USING btree (seq)
CREATE UNIQUE INDEX log_scan_state_pkey ON tradeapp.log_scan_state USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.log_scan_state FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### login_failures

```sql
CREATE INDEX login_failures__doc ON tradeapp.login_failures USING gin (doc jsonb_path_ops)
CREATE INDEX login_failures__seq ON tradeapp.login_failures USING btree (seq)
CREATE UNIQUE INDEX login_failures_pkey ON tradeapp.login_failures USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.login_failures FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### login_lock_notices

```sql
CREATE INDEX login_lock_notices__doc ON tradeapp.login_lock_notices USING gin (doc jsonb_path_ops)
CREATE UNIQUE INDEX login_lock_notices__id_1 ON tradeapp.login_lock_notices USING btree (((doc #>> '{id}'::text[])))
CREATE INDEX login_lock_notices__seq ON tradeapp.login_lock_notices USING btree (seq)
CREATE UNIQUE INDEX login_lock_notices_pkey ON tradeapp.login_lock_notices USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.login_lock_notices FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### makes

```sql
CREATE INDEX makes__doc ON tradeapp.makes USING gin (doc jsonb_path_ops)
CREATE INDEX makes__seq ON tradeapp.makes USING btree (seq)
CREATE UNIQUE INDEX makes_pkey ON tradeapp.makes USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.makes FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### market_estimate_history

```sql
CREATE INDEX market_estimate_history__doc ON tradeapp.market_estimate_history USING gin (doc jsonb_path_ops)
CREATE INDEX market_estimate_history__seq ON tradeapp.market_estimate_history USING btree (seq)
CREATE UNIQUE INDEX market_estimate_history_pkey ON tradeapp.market_estimate_history USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.market_estimate_history FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### market_listings

```sql
CREATE INDEX market_listings__doc ON tradeapp.market_listings USING gin (doc jsonb_path_ops)
CREATE INDEX market_listings__nul ON tradeapp.market_listings USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX market_listings__o_first_seen_at ON tradeapp.market_listings USING btree (seq) WHERE (jsonb_typeof((doc -> 'first_seen_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX market_listings__o_last_seen_at ON tradeapp.market_listings USING btree (seq) WHERE (jsonb_typeof((doc -> 'last_seen_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX market_listings__s_first_seen_at ON tradeapp.market_listings USING btree (((doc ->> 'first_seen_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX market_listings__s_last_seen_at ON tradeapp.market_listings USING btree (((doc ->> 'last_seen_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX market_listings__seq ON tradeapp.market_listings USING btree (seq)
CREATE UNIQUE INDEX market_listings__uniq_market_listing ON tradeapp.market_listings USING btree (((doc #>> '{source}'::text[])), ((doc #>> '{listing_id}'::text[]))) WHERE (jsonb_typeof((doc #> '{listing_id}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX market_listings_pkey ON tradeapp.market_listings USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.market_listings FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### market_searches

```sql
CREATE INDEX market_searches__doc ON tradeapp.market_searches USING gin (doc jsonb_path_ops)
CREATE INDEX market_searches__nul ON tradeapp.market_searches USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX market_searches__o_checked_at ON tradeapp.market_searches USING btree (seq) WHERE (jsonb_typeof((doc -> 'checked_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX market_searches__s_checked_at ON tradeapp.market_searches USING btree (((doc ->> 'checked_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX market_searches__seq ON tradeapp.market_searches USING btree (seq)
CREATE UNIQUE INDEX market_searches__uniq_id ON tradeapp.market_searches USING btree (((doc #>> '{id}'::text[]))) WHERE (jsonb_typeof((doc #> '{id}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX market_searches_pkey ON tradeapp.market_searches USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.market_searches FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### migrations

```sql
CREATE INDEX migrations__doc ON tradeapp.migrations USING gin (doc jsonb_path_ops)
CREATE INDEX migrations__seq ON tradeapp.migrations USING btree (seq)
CREATE UNIQUE INDEX migrations_pkey ON tradeapp.migrations USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.migrations FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### notify_outbox

```sql
CREATE INDEX notify_outbox__doc ON tradeapp.notify_outbox USING gin (doc jsonb_path_ops)
CREATE INDEX notify_outbox__seq ON tradeapp.notify_outbox USING btree (seq)
CREATE UNIQUE INDEX notify_outbox__uniq_id ON tradeapp.notify_outbox USING btree (((doc #>> '{id}'::text[]))) WHERE (jsonb_typeof((doc #> '{id}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX notify_outbox_pkey ON tradeapp.notify_outbox USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.notify_outbox FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### operations_settings

```sql
CREATE INDEX operations_settings__doc ON tradeapp.operations_settings USING gin (doc jsonb_path_ops)
CREATE INDEX operations_settings__seq ON tradeapp.operations_settings USING btree (seq)
CREATE UNIQUE INDEX operations_settings_pkey ON tradeapp.operations_settings USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.operations_settings FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### partner_api_calls

```sql
CREATE INDEX partner_api_calls__doc ON tradeapp.partner_api_calls USING gin (doc jsonb_path_ops)
CREATE INDEX partner_api_calls__nul ON tradeapp.partner_api_calls USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX partner_api_calls__o_started_at ON tradeapp.partner_api_calls USING btree (seq) WHERE (jsonb_typeof((doc -> 'started_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX partner_api_calls__s_started_at ON tradeapp.partner_api_calls USING btree (((doc ->> 'started_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX partner_api_calls__seq ON tradeapp.partner_api_calls USING btree (seq)
CREATE UNIQUE INDEX partner_api_calls_pkey ON tradeapp.partner_api_calls USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.partner_api_calls FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### partner_api_clients

```sql
CREATE INDEX partner_api_clients__doc ON tradeapp.partner_api_clients USING gin (doc jsonb_path_ops)
CREATE INDEX partner_api_clients__nul ON tradeapp.partner_api_clients USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX partner_api_clients__o_created_at ON tradeapp.partner_api_clients USING btree (seq) WHERE (jsonb_typeof((doc -> 'created_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX partner_api_clients__s_created_at ON tradeapp.partner_api_clients USING btree (((doc ->> 'created_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX partner_api_clients__seq ON tradeapp.partner_api_clients USING btree (seq)
CREATE UNIQUE INDEX partner_api_clients__uniq_id ON tradeapp.partner_api_clients USING btree (((doc #>> '{id}'::text[]))) WHERE (jsonb_typeof((doc #> '{id}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX partner_api_clients_pkey ON tradeapp.partner_api_clients USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.partner_api_clients FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### passkeys

```sql
CREATE UNIQUE INDEX passkeys__credential_id_1 ON tradeapp.passkeys USING btree (((doc #>> '{credential_id}'::text[])))
CREATE INDEX passkeys__doc ON tradeapp.passkeys USING gin (doc jsonb_path_ops)
CREATE INDEX passkeys__seq ON tradeapp.passkeys USING btree (seq)
CREATE UNIQUE INDEX passkeys_pkey ON tradeapp.passkeys USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.passkeys FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### password_resets

```sql
CREATE INDEX password_resets__doc ON tradeapp.password_resets USING gin (doc jsonb_path_ops)
CREATE INDEX password_resets__nul ON tradeapp.password_resets USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX password_resets__o_created_at ON tradeapp.password_resets USING btree (seq) WHERE (jsonb_typeof((doc -> 'created_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX password_resets__s_created_at ON tradeapp.password_resets USING btree (((doc ->> 'created_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX password_resets__seq ON tradeapp.password_resets USING btree (seq)
CREATE UNIQUE INDEX password_resets_pkey ON tradeapp.password_resets USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.password_resets FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### photo_blobs

```sql
CREATE INDEX photo_blobs__doc ON tradeapp.photo_blobs USING gin (doc jsonb_path_ops)
CREATE INDEX photo_blobs__seq ON tradeapp.photo_blobs USING btree (seq)
CREATE UNIQUE INDEX photo_blobs_pkey ON tradeapp.photo_blobs USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.photo_blobs FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### photo_uploads

```sql
CREATE INDEX photo_uploads__doc ON tradeapp.photo_uploads USING gin (doc jsonb_path_ops)
CREATE INDEX photo_uploads__seq ON tradeapp.photo_uploads USING btree (seq)
CREATE UNIQUE INDEX photo_uploads_pkey ON tradeapp.photo_uploads USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.photo_uploads FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### public_submissions

```sql
CREATE INDEX public_submissions__doc ON tradeapp.public_submissions USING gin (doc jsonb_path_ops)
CREATE INDEX public_submissions__nul ON tradeapp.public_submissions USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX public_submissions__o_created_at ON tradeapp.public_submissions USING btree (seq) WHERE (jsonb_typeof((doc -> 'created_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX public_submissions__o_deleted_at ON tradeapp.public_submissions USING btree (seq) WHERE (jsonb_typeof((doc -> 'deleted_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE UNIQUE INDEX public_submissions__reference_1 ON tradeapp.public_submissions USING btree (((doc #>> '{reference}'::text[])))
CREATE INDEX public_submissions__s_created_at ON tradeapp.public_submissions USING btree (((doc ->> 'created_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX public_submissions__s_deleted_at ON tradeapp.public_submissions USING btree (((doc ->> 'deleted_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX public_submissions__seq ON tradeapp.public_submissions USING btree (seq)
CREATE UNIQUE INDEX public_submissions__uniq_id ON tradeapp.public_submissions USING btree (((doc #>> '{id}'::text[]))) WHERE (jsonb_typeof((doc #> '{id}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX public_submissions_pkey ON tradeapp.public_submissions USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.public_submissions FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### push_events

```sql
CREATE INDEX push_events__doc ON tradeapp.push_events USING gin (doc jsonb_path_ops)
CREATE INDEX push_events__seq ON tradeapp.push_events USING btree (seq)
CREATE UNIQUE INDEX push_events_pkey ON tradeapp.push_events USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.push_events FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### push_tokens

```sql
CREATE INDEX push_tokens__doc ON tradeapp.push_tokens USING gin (doc jsonb_path_ops)
CREATE INDEX push_tokens__nul ON tradeapp.push_tokens USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX push_tokens__o_updated_at ON tradeapp.push_tokens USING btree (seq) WHERE (jsonb_typeof((doc -> 'updated_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX push_tokens__s_updated_at ON tradeapp.push_tokens USING btree (((doc ->> 'updated_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX push_tokens__seq ON tradeapp.push_tokens USING btree (seq)
CREATE UNIQUE INDEX push_tokens__uniq_device_token ON tradeapp.push_tokens USING btree (((doc #>> '{device_token}'::text[]))) WHERE (jsonb_typeof((doc #> '{device_token}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX push_tokens_pkey ON tradeapp.push_tokens USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.push_tokens FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### r2_copies

```sql
CREATE INDEX r2_copies__doc ON tradeapp.r2_copies USING gin (doc jsonb_path_ops)
CREATE INDEX r2_copies__seq ON tradeapp.r2_copies USING btree (seq)
CREATE UNIQUE INDEX r2_copies_pkey ON tradeapp.r2_copies USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.r2_copies FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### report_ai_jobs

```sql
CREATE INDEX report_ai_jobs__doc ON tradeapp.report_ai_jobs USING gin (doc jsonb_path_ops)
CREATE INDEX report_ai_jobs__seq ON tradeapp.report_ai_jobs USING btree (seq)
CREATE UNIQUE INDEX report_ai_jobs_pkey ON tradeapp.report_ai_jobs USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.report_ai_jobs FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### report_orders

```sql
CREATE INDEX report_orders__doc ON tradeapp.report_orders USING gin (doc jsonb_path_ops)
CREATE INDEX report_orders__nul ON tradeapp.report_orders USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX report_orders__o_delivered_at ON tradeapp.report_orders USING btree (seq) WHERE (jsonb_typeof((doc -> 'delivered_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX report_orders__o_ordered_at ON tradeapp.report_orders USING btree (seq) WHERE (jsonb_typeof((doc -> 'ordered_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX report_orders__s_delivered_at ON tradeapp.report_orders USING btree (((doc ->> 'delivered_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX report_orders__s_ordered_at ON tradeapp.report_orders USING btree (((doc ->> 'ordered_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX report_orders__seq ON tradeapp.report_orders USING btree (seq)
CREATE UNIQUE INDEX report_orders__uniq_id ON tradeapp.report_orders USING btree (((doc #>> '{id}'::text[]))) WHERE (jsonb_typeof((doc #> '{id}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX report_orders__uniq_report_bmw_options ON tradeapp.report_orders USING btree (((doc #>> '{submission_id}'::text[]))) WHERE (((doc #> '{type}'::text[]) = '"bmw_options"'::jsonb) AND (jsonb_typeof((doc #> '{submission_id}'::text[])) = 'string'::text))
CREATE UNIQUE INDEX report_orders__uniq_report_ferrari_vin ON tradeapp.report_orders USING btree (((doc #>> '{submission_id}'::text[]))) WHERE (((doc #> '{type}'::text[]) = '"ferrari_vin"'::jsonb) AND (jsonb_typeof((doc #> '{submission_id}'::text[])) = 'string'::text))
CREATE UNIQUE INDEX report_orders__uniq_report_landrover_osh ON tradeapp.report_orders USING btree (((doc #>> '{submission_id}'::text[]))) WHERE (((doc #> '{type}'::text[]) = '"landrover_osh"'::jsonb) AND (jsonb_typeof((doc #> '{submission_id}'::text[])) = 'string'::text))
CREATE UNIQUE INDEX report_orders__uniq_report_mb_options ON tradeapp.report_orders USING btree (((doc #>> '{submission_id}'::text[]))) WHERE (((doc #> '{type}'::text[]) = '"mb_options"'::jsonb) AND (jsonb_typeof((doc #> '{submission_id}'::text[])) = 'string'::text))
CREATE UNIQUE INDEX report_orders__uniq_report_outvin_spec ON tradeapp.report_orders USING btree (((doc #>> '{submission_id}'::text[]))) WHERE (((doc #> '{type}'::text[]) = '"outvin_spec"'::jsonb) AND (jsonb_typeof((doc #> '{submission_id}'::text[])) = 'string'::text))
CREATE UNIQUE INDEX report_orders__uniq_report_porsche_vin ON tradeapp.report_orders USING btree (((doc #>> '{submission_id}'::text[]))) WHERE (((doc #> '{type}'::text[]) = '"porsche_vin"'::jsonb) AND (jsonb_typeof((doc #> '{submission_id}'::text[])) = 'string'::text))
CREATE UNIQUE INDEX report_orders_pkey ON tradeapp.report_orders USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.report_orders FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### reward_ledger

```sql
CREATE INDEX reward_ledger__doc ON tradeapp.reward_ledger USING gin (doc jsonb_path_ops)
CREATE INDEX reward_ledger__nul ON tradeapp.reward_ledger USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX reward_ledger__o_at ON tradeapp.reward_ledger USING btree (seq) WHERE (jsonb_typeof((doc -> 'at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX reward_ledger__s_at ON tradeapp.reward_ledger USING btree (((doc ->> 'at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX reward_ledger__seq ON tradeapp.reward_ledger USING btree (seq)
CREATE UNIQUE INDEX reward_ledger__uniq_earn_sub_id ON tradeapp.reward_ledger USING btree (((doc #>> '{sub_id}'::text[]))) WHERE (((doc #> '{type}'::text[]) = '"earn"'::jsonb) AND (jsonb_typeof((doc #> '{sub_id}'::text[])) = 'string'::text))
CREATE UNIQUE INDEX reward_ledger__uniq_id ON tradeapp.reward_ledger USING btree (((doc #>> '{id}'::text[]))) WHERE (jsonb_typeof((doc #> '{id}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX reward_ledger__uniq_referral_earn_sub_id ON tradeapp.reward_ledger USING btree (((doc #>> '{sub_id}'::text[]))) WHERE (((doc #> '{type}'::text[]) = '"referral_earn"'::jsonb) AND (jsonb_typeof((doc #> '{sub_id}'::text[])) = 'string'::text))
CREATE UNIQUE INDEX reward_ledger_pkey ON tradeapp.reward_ledger USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.reward_ledger FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### reward_redemptions

```sql
CREATE INDEX reward_redemptions__doc ON tradeapp.reward_redemptions USING gin (doc jsonb_path_ops)
CREATE INDEX reward_redemptions__nul ON tradeapp.reward_redemptions USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX reward_redemptions__o_requested_at ON tradeapp.reward_redemptions USING btree (seq) WHERE (jsonb_typeof((doc -> 'requested_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX reward_redemptions__s_requested_at ON tradeapp.reward_redemptions USING btree (((doc ->> 'requested_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX reward_redemptions__seq ON tradeapp.reward_redemptions USING btree (seq)
CREATE UNIQUE INDEX reward_redemptions__uniq_id ON tradeapp.reward_redemptions USING btree (((doc #>> '{id}'::text[]))) WHERE (jsonb_typeof((doc #> '{id}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX reward_redemptions__uniq_redeem_idempotency_key ON tradeapp.reward_redemptions USING btree (((doc #>> '{user_id}'::text[])), ((doc #>> '{idempotency_key}'::text[]))) WHERE (jsonb_typeof((doc #> '{idempotency_key}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX reward_redemptions_pkey ON tradeapp.reward_redemptions USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.reward_redemptions FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### saved_cars

```sql
CREATE INDEX saved_cars__doc ON tradeapp.saved_cars USING gin (doc jsonb_path_ops)
CREATE INDEX saved_cars__nul ON tradeapp.saved_cars USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX saved_cars__o_user_id ON tradeapp.saved_cars USING btree (seq) WHERE (jsonb_typeof((doc -> 'user_id'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX saved_cars__s_user_id ON tradeapp.saved_cars USING btree (((doc ->> 'user_id'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX saved_cars__seq ON tradeapp.saved_cars USING btree (seq)
CREATE UNIQUE INDEX saved_cars_pkey ON tradeapp.saved_cars USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.saved_cars FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### saved_searches

```sql
CREATE INDEX saved_searches__doc ON tradeapp.saved_searches USING gin (doc jsonb_path_ops)
CREATE INDEX saved_searches__seq ON tradeapp.saved_searches USING btree (seq)
CREATE UNIQUE INDEX saved_searches_pkey ON tradeapp.saved_searches USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.saved_searches FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### scan_event_quota

```sql
CREATE INDEX scan_event_quota__doc ON tradeapp.scan_event_quota USING gin (doc jsonb_path_ops)
CREATE INDEX scan_event_quota__seq ON tradeapp.scan_event_quota USING btree (seq)
CREATE UNIQUE INDEX scan_event_quota_pkey ON tradeapp.scan_event_quota USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.scan_event_quota FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### scan_events

```sql
CREATE INDEX scan_events__doc ON tradeapp.scan_events USING gin (doc jsonb_path_ops)
CREATE INDEX scan_events__nul ON tradeapp.scan_events USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX scan_events__o_at ON tradeapp.scan_events USING btree (seq) WHERE (jsonb_typeof((doc -> 'at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX scan_events__s_at ON tradeapp.scan_events USING btree (((doc ->> 'at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX scan_events__seq ON tradeapp.scan_events USING btree (seq)
CREATE UNIQUE INDEX scan_events_pkey ON tradeapp.scan_events USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.scan_events FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### scan_links

```sql
CREATE INDEX scan_links__doc ON tradeapp.scan_links USING gin (doc jsonb_path_ops)
CREATE INDEX scan_links__seq ON tradeapp.scan_links USING btree (seq)
CREATE UNIQUE INDEX scan_links_pkey ON tradeapp.scan_links USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.scan_links FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### security_approvals

```sql
CREATE INDEX security_approvals__doc ON tradeapp.security_approvals USING gin (doc jsonb_path_ops)
CREATE INDEX security_approvals__seq ON tradeapp.security_approvals USING btree (seq)
CREATE UNIQUE INDEX security_approvals_pkey ON tradeapp.security_approvals USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.security_approvals FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### security_events

```sql
CREATE INDEX security_events__doc ON tradeapp.security_events USING gin (doc jsonb_path_ops)
CREATE INDEX security_events__seq ON tradeapp.security_events USING btree (seq)
CREATE UNIQUE INDEX security_events_pkey ON tradeapp.security_events USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.security_events FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### stock_items

```sql
CREATE INDEX stock_items__doc ON tradeapp.stock_items USING gin (doc jsonb_path_ops)
CREATE INDEX stock_items__seq ON tradeapp.stock_items USING btree (seq)
CREATE UNIQUE INDEX stock_items__uniq_id ON tradeapp.stock_items USING btree (((doc #>> '{id}'::text[]))) WHERE (jsonb_typeof((doc #> '{id}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX stock_items__uniq_submission_id ON tradeapp.stock_items USING btree (((doc #>> '{submission_id}'::text[]))) WHERE (jsonb_typeof((doc #> '{submission_id}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX stock_items_pkey ON tradeapp.stock_items USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.stock_items FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### stored_documents

```sql
CREATE INDEX stored_documents__doc ON tradeapp.stored_documents USING gin (doc jsonb_path_ops)
CREATE INDEX stored_documents__seq ON tradeapp.stored_documents USING btree (seq)
CREATE UNIQUE INDEX stored_documents__uniq_stored_doc_version ON tradeapp.stored_documents USING btree (((doc #>> '{submission_id}'::text[])), ((doc #>> '{kind}'::text[])), ((doc #>> '{audience}'::text[])), ((doc #>> '{version}'::text[]))) WHERE (jsonb_typeof((doc #> '{submission_id}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX stored_documents_pkey ON tradeapp.stored_documents USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.stored_documents FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### submission_drafts

```sql
CREATE INDEX submission_drafts__doc ON tradeapp.submission_drafts USING gin (doc jsonb_path_ops)
CREATE INDEX submission_drafts__nul ON tradeapp.submission_drafts USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX submission_drafts__o_updated_at ON tradeapp.submission_drafts USING btree (seq) WHERE (jsonb_typeof((doc -> 'updated_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX submission_drafts__s_updated_at ON tradeapp.submission_drafts USING btree (((doc ->> 'updated_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX submission_drafts__seq ON tradeapp.submission_drafts USING btree (seq)
CREATE UNIQUE INDEX submission_drafts_pkey ON tradeapp.submission_drafts USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.submission_drafts FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### submission_media

```sql
CREATE INDEX submission_media__doc ON tradeapp.submission_media USING gin (doc jsonb_path_ops)
CREATE INDEX submission_media__seq ON tradeapp.submission_media USING btree (seq)
CREATE UNIQUE INDEX submission_media_pkey ON tradeapp.submission_media USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.submission_media FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### submissions

```sql
CREATE INDEX submissions__doc ON tradeapp.submissions USING gin (doc jsonb_path_ops)
CREATE INDEX submissions__nul ON tradeapp.submissions USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX submissions__o_created_at ON tradeapp.submissions USING btree (seq) WHERE (jsonb_typeof((doc -> 'created_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX submissions__o_priced_at ON tradeapp.submissions USING btree (seq) WHERE (jsonb_typeof((doc -> 'priced_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX submissions__s_created_at ON tradeapp.submissions USING btree (((doc ->> 'created_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX submissions__s_priced_at ON tradeapp.submissions USING btree (((doc ->> 'priced_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX submissions__seq ON tradeapp.submissions USING btree (seq)
CREATE UNIQUE INDEX submissions__uniq_id ON tradeapp.submissions USING btree (((doc #>> '{id}'::text[]))) WHERE (jsonb_typeof((doc #> '{id}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX submissions__uniq_idempotency_key ON tradeapp.submissions USING btree (((doc #>> '{idempotency_key}'::text[]))) WHERE (jsonb_typeof((doc #> '{idempotency_key}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX submissions__uniq_reference ON tradeapp.submissions USING btree (((doc #>> '{reference}'::text[]))) WHERE (jsonb_typeof((doc #> '{reference}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX submissions_pkey ON tradeapp.submissions USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.submissions FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### suppliers

```sql
CREATE INDEX suppliers__doc ON tradeapp.suppliers USING gin (doc jsonb_path_ops)
CREATE INDEX suppliers__seq ON tradeapp.suppliers USING btree (seq)
CREATE UNIQUE INDEX suppliers__uniq_id ON tradeapp.suppliers USING btree (((doc #>> '{id}'::text[]))) WHERE (jsonb_typeof((doc #> '{id}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX suppliers_pkey ON tradeapp.suppliers USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.suppliers FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### support_feedback_quota

```sql
CREATE INDEX support_feedback_quota__doc ON tradeapp.support_feedback_quota USING gin (doc jsonb_path_ops)
CREATE INDEX support_feedback_quota__seq ON tradeapp.support_feedback_quota USING btree (seq)
CREATE UNIQUE INDEX support_feedback_quota_pkey ON tradeapp.support_feedback_quota USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.support_feedback_quota FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### system_logs

```sql
CREATE INDEX system_logs__commit ON tradeapp.system_logs USING btree (COALESCE(txid, (0)::bigint), seq)
CREATE INDEX system_logs__doc ON tradeapp.system_logs USING gin (doc jsonb_path_ops)
CREATE INDEX system_logs__nul ON tradeapp.system_logs USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX system_logs__o_at ON tradeapp.system_logs USING btree (seq) WHERE (jsonb_typeof((doc -> 'at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX system_logs__s_at ON tradeapp.system_logs USING btree (((doc ->> 'at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX system_logs__seq ON tradeapp.system_logs USING btree (seq)
CREATE UNIQUE INDEX system_logs_pkey ON tradeapp.system_logs USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.system_logs FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
CREATE TRIGGER tradeapp_set_txid BEFORE INSERT ON tradeapp.system_logs FOR EACH ROW EXECUTE FUNCTION tradeapp.tradeapp_set_txid()
```

### tradeapp_audit_bypass

```sql
CREATE UNIQUE INDEX tradeapp_audit_bypass_pkey ON tradeapp.tradeapp_audit_bypass USING btree (txid, tbl, op)
CREATE TRIGGER tradeapp_audit_bypass_guard BEFORE DELETE OR UPDATE ON tradeapp.tradeapp_audit_bypass FOR EACH ROW EXECUTE FUNCTION tradeapp.tradeapp_audit_bypass_guard()
CREATE TRIGGER tradeapp_audit_bypass_guard_truncate BEFORE TRUNCATE ON tradeapp.tradeapp_audit_bypass FOR EACH STATEMENT EXECUTE FUNCTION tradeapp.tradeapp_audit_bypass_guard()
```

### trash

```sql
CREATE INDEX trash__doc ON tradeapp.trash USING gin (doc jsonb_path_ops)
CREATE INDEX trash__seq ON tradeapp.trash USING btree (seq)
CREATE UNIQUE INDEX trash_pkey ON tradeapp.trash USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.trash FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### tu_lookup_log

```sql
CREATE INDEX tu_lookup_log__doc ON tradeapp.tu_lookup_log USING gin (doc jsonb_path_ops)
CREATE INDEX tu_lookup_log__seq ON tradeapp.tu_lookup_log USING btree (seq)
CREATE UNIQUE INDEX tu_lookup_log_pkey ON tradeapp.tu_lookup_log USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.tu_lookup_log FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### tu_quotes

```sql
CREATE INDEX tu_quotes__doc ON tradeapp.tu_quotes USING gin (doc jsonb_path_ops)
CREATE INDEX tu_quotes__seq ON tradeapp.tu_quotes USING btree (seq)
CREATE UNIQUE INDEX tu_quotes_pkey ON tradeapp.tu_quotes USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.tu_quotes FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### user_media

```sql
CREATE INDEX user_media__doc ON tradeapp.user_media USING gin (doc jsonb_path_ops)
CREATE INDEX user_media__seq ON tradeapp.user_media USING btree (seq)
CREATE UNIQUE INDEX user_media_pkey ON tradeapp.user_media USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.user_media FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### user_mfa

```sql
CREATE INDEX user_mfa__doc ON tradeapp.user_mfa USING gin (doc jsonb_path_ops)
CREATE INDEX user_mfa__seq ON tradeapp.user_mfa USING btree (seq)
CREATE UNIQUE INDEX user_mfa_pkey ON tradeapp.user_mfa USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.user_mfa FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### users

```sql
CREATE INDEX users__doc ON tradeapp.users USING gin (doc jsonb_path_ops)
CREATE INDEX users__nul ON tradeapp.users USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX users__o_created_at ON tradeapp.users USING btree (seq) WHERE (jsonb_typeof((doc -> 'created_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX users__s_created_at ON tradeapp.users USING btree (((doc ->> 'created_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX users__seq ON tradeapp.users USING btree (seq)
CREATE UNIQUE INDEX users__uniq_email ON tradeapp.users USING btree (((doc #>> '{email}'::text[]))) WHERE (jsonb_typeof((doc #> '{email}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX users__uniq_id ON tradeapp.users USING btree (((doc #>> '{id}'::text[]))) WHERE (jsonb_typeof((doc #> '{id}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX users__uniq_referral_code ON tradeapp.users USING btree (((doc #>> '{referral_code}'::text[]))) WHERE ((doc #> '{referral_code}'::text[]) IS NOT NULL)
CREATE UNIQUE INDEX users_pkey ON tradeapp.users USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.users FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### vehicle_specs

```sql
CREATE INDEX vehicle_specs__doc ON tradeapp.vehicle_specs USING gin (doc jsonb_path_ops)
CREATE INDEX vehicle_specs__seq ON tradeapp.vehicle_specs USING btree (seq)
CREATE UNIQUE INDEX vehicle_specs_pkey ON tradeapp.vehicle_specs USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.vehicle_specs FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

### vin_report_orders

```sql
CREATE INDEX vin_report_orders__doc ON tradeapp.vin_report_orders USING gin (doc jsonb_path_ops)
CREATE INDEX vin_report_orders__nul ON tradeapp.vin_report_orders USING btree (seq) WHERE (POSITION(((chr(92) || 'u0000'::text)) IN (raw)) > 0)
CREATE INDEX vin_report_orders__o_completed_at ON tradeapp.vin_report_orders USING btree (seq) WHERE (jsonb_typeof((doc -> 'completed_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX vin_report_orders__o_ordered_at ON tradeapp.vin_report_orders USING btree (seq) WHERE (jsonb_typeof((doc -> 'ordered_at'::text)) <> ALL (ARRAY['string'::text, 'null'::text]))
CREATE INDEX vin_report_orders__s_completed_at ON tradeapp.vin_report_orders USING btree (((doc ->> 'completed_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX vin_report_orders__s_ordered_at ON tradeapp.vin_report_orders USING btree (((doc ->> 'ordered_at'::text)) COLLATE "C" NULLS FIRST)
CREATE INDEX vin_report_orders__seq ON tradeapp.vin_report_orders USING btree (seq)
CREATE UNIQUE INDEX vin_report_orders__uniq_id ON tradeapp.vin_report_orders USING btree (((doc #>> '{id}'::text[]))) WHERE (jsonb_typeof((doc #> '{id}'::text[])) = 'string'::text)
CREATE UNIQUE INDEX vin_report_orders_pkey ON tradeapp.vin_report_orders USING btree (_id)
CREATE TRIGGER docstore_raw_only BEFORE INSERT OR UPDATE ON tradeapp.vin_report_orders FOR EACH ROW EXECUTE FUNCTION docstore_internal.raw_only_v1()
```

## Verification and production readiness

- Capture redacted Railway connection mode, runtime role, TLS verification and application session timeouts; never store DATABASE_URL.
- Confirm ops database separately; do not infer its existence from code.
- Set an explicit recovery objective, increase retention as appropriate, create independent backups and test restore into an isolated branch; test R2 and encryption-key recovery together.
- Evaluate branch protection, network restriction compatible with Railway egress, owner separation, and tenant isolation regression tests.
- No restore, migration, privilege change, or production certification performed. SQL inspection can wake an idle compute.
- Re-run catalog queries on release, compare DDL with migration source and append a dated snapshot; never overwrite historical evidence.

Evidence: Neon project, branch, endpoint, database, snapshot and schedule inventory plus SELECT queries against pg_class, pg_namespace, pg_attribute, pg_index, pg_trigger, pg_proc, pg_constraint, pg_roles, information_schema.role_table_grants, pg_settings, pg_extension and pg_stat_ssl on 2026-12-09.
