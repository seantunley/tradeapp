# Database collection register — source-derived inventory

**v2.0 | 2026-12-09 | main 7f4dd8cc**. This register records names explicitly prepared in startup TX_COLLECTIONS, not a dump of live tables. Some optional or legacy collections may not exist. Add collections as code and live inventory evolve.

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

Next live inventory: compare table names/columns/index definitions with these registers; mark missing/unused tables; inspect JSON key/type frequencies on sanitized clone without exporting values; map each to retention, ownership, writer and reader. Do not treat an absent optional collection as corruption without checking feature configuration.
