# Database collection register — source-derived inventory

**v3.0 | 2026-12-09 | main 7f4dd8cc**. This register records names explicitly prepared in startup TX_COLLECTIONS, not a dump of live tables. Some optional or legacy collections may not exist. Add collections as code and live inventory evolve.

| Domain | Startup-prepared collections |
| --- | --- |
| Identity and tenant | users, dealerships, dealer_groups, access_requests, user_mfa, passkeys, login_failures, login_lock_notices |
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

## Live inventory reconciliation — 2026-12-09

All 77 physical tables returned by the read-only development catalog are listed below. Classification is a navigation aid based on collection names and inspected domain code; it does not assert current usage, row-level fields or retention where not verified. Shape 1 is docstore raw/doc; shape 2 adds txid for audit/log scanning; shape 3 is native SQL maintenance evidence. See [exact catalog including indexes/triggers](neon-live-catalog-2026-12-09.md) and [database contract](database-architecture.md). This is not an enumeration of live customer data.

| Collection | Shape | Domain / purpose |
| --- | --- | --- |
| access_requests | 1 | Identity — access request workflow |
| advertising_slots | 1 | Commercial — advertising scheduling |
| ai_result_claims | 1 | AI — duplicate result claims |
| ai_settings | 1 | AI — provider settings |
| ai_usage | 1 | AI — usage accounting |
| audit_events | 2 | Governance — generic/named events |
| audit_findings | 1 | Governance — scan findings |
| audit_seal_checkpoint | 1 | Governance — seal head |
| audit_seals | 1 | Governance — integrity seals |
| auth_challenges | 1 | Identity — authentication challenges |
| cartrust_callback_deliveries | 1 | Integration — delivery dedupe |
| cartrust_callback_quarantine | 1 | Integration — quarantined callbacks |
| cartrust_orders | 1 | Integration — order records |
| cartrust_reports | 1 | Integration — report records |
| cartrust_superseded | 1 | Integration — superseded reports |
| cartrust_unmatched_callbacks | 1 | Integration — unmatched callbacks |
| catalogue_previews | 1 | Catalogue — import previews |
| catalogue_settings | 1 | Catalogue — settings |
| catalogue_versions | 1 | Catalogue — import versions |
| counters | 1 | System — sequence allocation |
| cover_declines | 1 | Trading — cover declines |
| cover_offers | 1 | Trading — offers and history |
| dealer_groups | 1 | Tenant — grouping |
| dealerships | 1 | Tenant — organization |
| disc_scans | 1 | Scan — disc record |
| kredo_cartrust_reports | 1 | Integration — CarTrust report |
| licence_disc_scans | 1 | Scan — licence disc |
| log_scan_known_errors | 1 | Governance — error fingerprint baseline |
| log_scan_pending | 1 | Governance — pending scan work |
| log_scan_state | 1 | Governance — scan progress |
| login_failures | 1 | Identity — attempt reservations |
| login_lock_notices | 1 | Identity — lock notification state |
| makes | 1 | Catalogue — vehicle makes |
| market_estimate_history | 1 | Valuation — estimate history |
| market_listings | 1 | Valuation — listings cache |
| market_searches | 1 | Valuation — search records |
| migrations | 1 | System — migration markers |
| notify_outbox | 1 | Jobs — durable notification dispatch |
| operations_settings | 1 | Operations — cockpit configuration |
| partner_api_calls | 1 | Partner — request evidence |
| partner_api_clients | 1 | Partner — client identity |
| passkeys | 1 | Identity — WebAuthn credentials |
| password_resets | 1 | Identity — reset challenges |
| photo_blobs | 1 | Media — DB object storage |
| photo_uploads | 1 | Media — pending uploads |
| public_submissions | 1 | Trading — public submission |
| push_events | 1 | Notifications — event state |
| push_tokens | 1 | Notifications — device registration |
| r2_copies | 1 | Media — migration verification |
| report_ai_jobs | 1 | Reports — asynchronous AI processing |
| report_orders | 1 | Reports — order lifecycle |
| reward_ledger | 1 | Rewards — ledger |
| reward_redemptions | 1 | Rewards — redemption |
| saved_cars | 1 | Trading — saved cars |
| saved_searches | 1 | Trading — search preferences |
| scan_event_quota | 1 | Scan — quota |
| scan_events | 1 | Scan — event evidence |
| scan_links | 1 | Scan — link grants |
| security_approvals | 1 | Security — privileged approval |
| security_events | 1 | Security — threat events |
| stock_items | 1 | Trading — inventory |
| stored_documents | 1 | Reports — versioned documents |
| submission_drafts | 1 | Trading — drafts |
| submission_media | 1 | Media — submission manifest |
| submissions | 1 | Trading — vehicle workflow |
| suppliers | 1 | Tenant — supplier records |
| support_feedback_quota | 1 | Support — quota |
| system_logs | 2 | Governance — diagnostic log |
| tradeapp_audit_bypass | 3 | Governance — SQL maintenance evidence |
| trash | 1 | Governance — restorable deletion |
| tu_lookup_log | 1 | Integration — TU lookup evidence |
| tu_quotes | 1 | Integration — TU quotes |
| user_media | 1 | Media — user manifest |
| user_mfa | 1 | Identity — factor state |
| users | 1 | Identity — account and role |
| vehicle_specs | 1 | Catalogue — vehicle specifications |
| vin_report_orders | 1 | Reports — VIN orders |

```mermaid
flowchart TD
 U[Identity and tenant] --> T[Trading records]
 C[Catalogue and supplier data] --> T
 T --> M[Media and reports]
 T --> N[Rewards and notifications]
 U --> G[Audit and governance]
 T --> G
 M --> G
 G --> O[Operations evidence]
```

Physical tables do not imply relational foreign keys: no foreign keys or RLS enabled in observed application schema. Ownership/scope checks are application-level. Cross-reference [workflow](workflow-architecture.md), [tenancy](tenancy-architecture.md), [media](media-architecture.md), [audit](audit-and-logging.md), [governance](data-governance.md), [operations](operations-control-centre.md), [integrations](integrations-architecture.md) and [reporting](reporting-architecture.md). The separate optional operations store schema v5 is documented in the operations reference and is not part of this observed 77-table business catalog. Do not create or drop tables solely because an optional collection appears absent/present; inspect feature configuration and migration history. Logical field inventory is sourced from application code, not JSON values sampled from live records.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 2.0 | Startup transaction inventory |
| 2026-12-09 | 3.0 | Reconciled full observed live catalog with domain navigation and schema boundaries |
