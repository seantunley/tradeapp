# Testing and quality assurance

## Cape Town development checks on 31 December 2026

The [development workflow](../../.github/workflows/ci.yml) builds the new origin by default. Validate both public URLs, the development site's public Turnstile key and secure web sessions. Pull requests carry no publication credentials. Only a manually requested main build with the two recovery switches enabled can retain an export for the former gateway. Test a rejected origin and a missing site identifier before approving a release. Keep the commercial build separate.

Run `python3 -m unittest discover -s infrastructure/aws-development -p 'test_*.py'` and `node --test infrastructure/aws-development/redirect.test.mjs`. CI includes both commands. The [uptime tests](../../infrastructure/aws-development/test_uptime.py) run both workflow steps against local HTTP and GitHub fixtures. They cover a service outage during a drill alert, partial recovery, human comments, unchanged checks and closure. The development boundary suite checks that an intentional billing pause excludes only Lago. The candidate gate test replaces process execution. Run [the queue regression](../../backend/tests_docstore/test_alerts.py) on a disposable PostgreSQL database. Require one match, one owed audit event and no attempts on an imported job. The [export tests](../../infrastructure/aws-development/test_webcopy.py) cover altered bytes, a changed deployment, stale evidence, private files, symbolic links and failed copies. The redirect tests cover navigation and rejection of writes. Use a disposable database for the [development boundary tests](../../backend/tests_docstore/test_aws_development.py). The dashboard's recovery claim requires an actual readback and isolated drill. Check the four database restores, billing Redis, every R2 object and the public export against the [operating procedure](../modules/aws-development.md). A working readiness endpoint alone cannot establish a signed-in dealer journey.

## Earlier reference

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Assurance layers

```mermaid
flowchart TD
  P[Check mobile test paths] --> U[Unit and compatibility tests]
  U --> I[DB and API integration]
  I --> S[Security and tenant negative cases]
  S --> W[Web and native regression]
  W --> E[End-to-end synthetic flow]
  E --> R[Release evidence]
```

[tests_docstore](../../backend/tests_docstore/) contains database/compatibility and business regression tests. CI workflows are linked in [release architecture](deployment-and-release.md). This is a test strategy, not proof all listed tests exist or pass.

Required review matrix: database transactions and uniqueness; cross-tenant reads/writes; authentication, cookies and key rotation; duplicate submissions/cover races; report/media permissions; offline PWA, update and session switching; supplier timeout and malformed responses; responsive UI at mobile and desktop widths; restore and rollback drills. Use synthetic accounts and fixtures, not real customer records. Record command, commit, environment, expected/actual result and unresolved failures. A docs-only PR cannot certify runtime behaviour.


## 2. Actual CI and test structure
| Stage | Implementation and evidence |
| --- | --- |
| Backend | .github/workflows/ci.yml Python 3.11 install, compileall, undefined-name lint, app import, PostgreSQL tests sharded |
| Frontend | Node 22, yarn --frozen-lockfile, Expo SDK compatibility, TypeScript/lint ratchets, Jest CI, SAST timezone boundary tests |
| Secret detection | Tracked vendor documents/client PDFs/credential exclusion and full-history secret scan |
| Dependency audit | pip and yarn audit gates, fail closed on incomplete audit; accepted exceptions are explicitly bounded |
| Container | Docker build, non-root Chromium validation, disposable PostgreSQL verified TLS, app boot development/production, fixable high/critical image vulnerability gate |
| Uptime | .github/workflows/uptime.yml; inspect schedule and target before assuming current monitoring |
| Release | release-please.yml maintains versioning; separate deploy validation |
Backend tests use throwaway PostgreSQL schema and in-process app, not live customers or paid vendors. test_env_example verifies exact backend env names used versus example; tx_inventory plus test_db_limits protects table preparation. Read CI commands as source of truth; use isolated test settings and never run tests against hosted writer.

## Mobile test discovery and dependency controls

[The Jest configuration](../../mobile/jest.config.cjs) preserves the project preset, module mappings, timeout, setup
file and test match. It checks the project and current working directories and their canonical paths before test
discovery. A path containing braces stops the run with a specific error while the test-only 7.x glob dependency
remains. Use an ordinary checkout path. This applies to the standard local command and the CI command below.

[Dependency regression checks](../../mobile/__tests__/dependencyBoundary.test.ts) exercise that rejection, review the
lockfile parents of the older glob and selector packages, and cover valid and rejected QR geometry. The
[server test](../../backend/tests_docstore/test_mfa.py) checks the actual generated SVG against the geometry consumed
by both setup screens. The lint configuration also restricts dynamic SVG and selector imports. Recheck the held
parents by 11 January 2027. Passing the tests does not establish that upstream advisory versions have changed.

## 3. Regression evidence by domain

| Area | Backend test files (under tests_docstore) | Mobile test files (under __tests__) |
| --- | --- | --- |
| Auth/MFA | test_mfa_races, test_passkeys_mfa, test_sec05_sessions, test_session_binding | secondStep, sessionCookie, sessionDispatch, securitySettings |
| Tenancy | test_endpoint_access_matrix, test_tenancy, test_dealer_groups, test_admin_staff | dealerGroups, redesignProfileScope, adminUsers |
| DB compatibility | test_docstore, test_raw_only, test_pushdown, test_projection_pushdown, test_query_indexes | — |
| Submission/cover/deal | test_api_core, test_deal_expiry, test_buy_in_lock, test_no_profit, test_cover_decline | redesignSubmit, redesignGiveWorkflow, redesignDealOutcomes, tuQuote |
| Media/PDF | test_r2_storage, test_photo_uploads, test_stored_documents_bounds, test_trust_report_seal | photoUploads, submitPhotoPreviews, authedPdf, vinReportPdfGuard |
| PWA/navigation | test_web_push, test_api_no_store | pwa, pwaCameraScope, pushOpen, returnAfterLogin, reloadGate |
| Observability/security | test_audit_integrity, test_ops_alerts_hardening, test_log_leaks, test_origin_guard | operationsNoc, operationsSecurity, reportError |
| Suppliers | test_cartrust_callback_hardening, test_paid_lookups, test_outvin_not_set_up | paidLookups, vinOrderFailure |
Names above omit suffix .py/.ts/.tsx; files exist at inspected baseline. No results claimed.

## 4. Execution and release acceptance
```bash
# From a properly initialized isolated repository, using README prerequisites
npm run test:backend
cd mobile
npx expo install --check
npx jest --ci
```
Use exact CI shard/ratchet commands for parity; npm run test:backend must target disposable local DB. For container verification follow container.yml (do not use live DB credentials). For browser tests record device and width (e.g. 390, 768, 1280, 1440 CSS px), screenshot before/after, focus/keyboard, touch targets, empty/error/loading state and contrast; use synthetic fixture data. Native camera, installation, PWA offline and provider integration need real environment acceptance beyond Jest.

Every change PR should include actual test commands, pass/fail counts, commit SHA, relevant test additions, known skipped scenarios, migration/rollback compatibility and reviewer signoff. Do not mark a broken/incomplete security scan as passing. A documentation-only change can verify links, Markdown and Mermaid, but cannot certify runtime behavior. Config sources: backend/.env.example, test-only TRADEAPP_TEST_* variables for legacy live-server tests, APP_ENV=test for isolated test use; never expose or activate these on commercial infrastructure.


## 5. Verified repository test-file inventory and execution boundaries

Inventory derived from Git tree at inspected baseline, not pytest/Jest execution: 154 backend test-named Python files and 113 mobile test-named TS/TSX files. File presence does not establish collection count, pass status or exhaustive coverage. CI actually collects using pytest, so this is a navigation inventory, not an executed-test metric.

### Backend test files

- [test_ad_images.py](../../backend/tests_docstore/test_ad_images.py)
- [test_admin_money_recheck.py](../../backend/tests_docstore/test_admin_money_recheck.py)
- [test_admin_ownership_report.py](../../backend/tests_docstore/test_admin_ownership_report.py)
- [test_admin_rating.py](../../backend/tests_docstore/test_admin_rating.py)
- [test_admin_staff.py](../../backend/tests_docstore/test_admin_staff.py)
- [test_ai_anthropic.py](../../backend/tests_docstore/test_ai_anthropic.py)
- [test_ai_hardening.py](../../backend/tests_docstore/test_ai_hardening.py)
- [test_ai_market_honest.py](../../backend/tests_docstore/test_ai_market_honest.py)
- [test_ai_prompt_inputs.py](../../backend/tests_docstore/test_ai_prompt_inputs.py)
- [test_ai_provider.py](../../backend/tests_docstore/test_ai_provider.py)
- [test_ai_round3.py](../../backend/tests_docstore/test_ai_round3.py)
- [test_ai_round4.py](../../backend/tests_docstore/test_ai_round4.py)
- [test_ai_round5.py](../../backend/tests_docstore/test_ai_round5.py)
- [test_ai_round6.py](../../backend/tests_docstore/test_ai_round6.py)
- [test_ai_sdk_contract.py](../../backend/tests_docstore/test_ai_sdk_contract.py)
- [test_api_core.py](../../backend/tests_docstore/test_api_core.py)
- [test_api_no_store.py](../../backend/tests_docstore/test_api_no_store.py)
- [test_api_reference.py](../../backend/tests_docstore/test_api_reference.py)
- [test_audit_every_write.py](../../backend/tests_docstore/test_audit_every_write.py)
- [test_audit_integrity.py](../../backend/tests_docstore/test_audit_integrity.py)
- [test_audit_reports.py](../../backend/tests_docstore/test_audit_reports.py)
- [test_audit_vendor_ids.py](../../backend/tests_docstore/test_audit_vendor_ids.py)
- [test_bcrypt_long_password.py](../../backend/tests_docstore/test_bcrypt_long_password.py)
- [test_business_events.py](../../backend/tests_docstore/test_business_events.py)
- [test_buy_in_lock.py](../../backend/tests_docstore/test_buy_in_lock.py)
- [test_car_lists.py](../../backend/tests_docstore/test_car_lists.py)
- [test_car_name.py](../../backend/tests_docstore/test_car_name.py)
- [test_car_reads.py](../../backend/tests_docstore/test_car_reads.py)
- [test_cartrust_at_rest.py](../../backend/tests_docstore/test_cartrust_at_rest.py)
- [test_cartrust_callback.py](../../backend/tests_docstore/test_cartrust_callback.py)
- [test_cartrust_callback_hardening.py](../../backend/tests_docstore/test_cartrust_callback_hardening.py)
- [test_cartrust_files.py](../../backend/tests_docstore/test_cartrust_files.py)
- [test_catalogue_checksum.py](../../backend/tests_docstore/test_catalogue_checksum.py)
- [test_change_password.py](../../backend/tests_docstore/test_change_password.py)
- [test_commit_order_migration.py](../../backend/tests_docstore/test_commit_order_migration.py)
- [test_cover_decline.py](../../backend/tests_docstore/test_cover_decline.py)
- [test_database_sleeps.py](../../backend/tests_docstore/test_database_sleeps.py)
- [test_db_limits.py](../../backend/tests_docstore/test_db_limits.py)
- [test_deal_expiry.py](../../backend/tests_docstore/test_deal_expiry.py)
- [test_dealer_groups.py](../../backend/tests_docstore/test_dealer_groups.py)
- [test_deployment_audit.py](../../backend/tests_docstore/test_deployment_audit.py)
- [test_docstore.py](../../backend/tests_docstore/test_docstore.py)
- [test_draft_photos.py](../../backend/tests_docstore/test_draft_photos.py)
- [test_economy.py](../../backend/tests_docstore/test_economy.py)
- [test_env_example.py](../../backend/tests_docstore/test_env_example.py)
- [test_extras_panels.py](../../backend/tests_docstore/test_extras_panels.py)
- [test_factory_options_layout.py](../../backend/tests_docstore/test_factory_options_layout.py)
- [test_factory_options_pages.py](../../backend/tests_docstore/test_factory_options_pages.py)
- [test_failures_reach_the_logs.py](../../backend/tests_docstore/test_failures_reach_the_logs.py)
- [test_first_operator.py](../../backend/tests_docstore/test_first_operator.py)
- [test_fix_mirrored_tu_values.py](../../backend/tests_docstore/test_fix_mirrored_tu_values.py)
- [test_flatfile_csv.py](../../backend/tests_docstore/test_flatfile_csv.py)
- [test_give_cover_lists.py](../../backend/tests_docstore/test_give_cover_lists.py)
- [test_give_cover_redo.py](../../backend/tests_docstore/test_give_cover_redo.py)
- [test_governance.py](../../backend/tests_docstore/test_governance.py)
- [test_import_export.py](../../backend/tests_docstore/test_import_export.py)
- [test_jwt_key_strength.py](../../backend/tests_docstore/test_jwt_key_strength.py)
- [test_kredo_auth.py](../../backend/tests_docstore/test_kredo_auth.py)
- [test_licence_disc.py](../../backend/tests_docstore/test_licence_disc.py)
- [test_licence_disc_ai.py](../../backend/tests_docstore/test_licence_disc_ai.py)
- [test_licence_disc_fixture.py](../../backend/tests_docstore/test_licence_disc_fixture.py)
- [test_lifecycle.py](../../backend/tests_docstore/test_lifecycle.py)
- [test_listings_check.py](../../backend/tests_docstore/test_listings_check.py)
- [test_live_changes.py](../../backend/tests_docstore/test_live_changes.py)
- [test_live_listings.py](../../backend/tests_docstore/test_live_listings.py)
- [test_live_listings_exact.py](../../backend/tests_docstore/test_live_listings_exact.py)
- [test_live_listings_joined_words.py](../../backend/tests_docstore/test_live_listings_joined_words.py)
- [test_live_listings_limits.py](../../backend/tests_docstore/test_live_listings_limits.py)
- [test_live_listings_similar.py](../../backend/tests_docstore/test_live_listings_similar.py)
- [test_log_leaks.py](../../backend/tests_docstore/test_log_leaks.py)
- [test_log_scans.py](../../backend/tests_docstore/test_log_scans.py)
- [test_login_guard.py](../../backend/tests_docstore/test_login_guard.py)
- [test_make_logos.py](../../backend/tests_docstore/test_make_logos.py)
- [test_market_listings.py](../../backend/tests_docstore/test_market_listings.py)
- [test_market_values.py](../../backend/tests_docstore/test_market_values.py)
- [test_mfa.py](../../backend/tests_docstore/test_mfa.py)
- [test_mfa_locks.py](../../backend/tests_docstore/test_mfa_locks.py)
- [test_mfa_races.py](../../backend/tests_docstore/test_mfa_races.py)
- [test_mfa_review.py](../../backend/tests_docstore/test_mfa_review.py)
- [test_mfa_test_off.py](../../backend/tests_docstore/test_mfa_test_off.py)
- [test_my_submissions_cap.py](../../backend/tests_docstore/test_my_submissions_cap.py)
- [test_no_ai_wording.py](../../backend/tests_docstore/test_no_ai_wording.py)
- [test_no_data_source_names.py](../../backend/tests_docstore/test_no_data_source_names.py)
- [test_no_profit.py](../../backend/tests_docstore/test_no_profit.py)
- [test_no_silent_handlers.py](../../backend/tests_docstore/test_no_silent_handlers.py)
- [test_nothing_silent.py](../../backend/tests_docstore/test_nothing_silent.py)
- [test_open_car_fast.py](../../backend/tests_docstore/test_open_car_fast.py)
- [test_operations.py](../../backend/tests_docstore/test_operations.py)
- [test_operations_insights.py](../../backend/tests_docstore/test_operations_insights.py)
- [test_operations_status.py](../../backend/tests_docstore/test_operations_status.py)
- [test_operations_store.py](../../backend/tests_docstore/test_operations_store.py)
- [test_operations_store_checks.py](../../backend/tests_docstore/test_operations_store_checks.py)
- [test_ops_alerts.py](../../backend/tests_docstore/test_ops_alerts.py)
- [test_ops_alerts_hardening.py](../../backend/tests_docstore/test_ops_alerts_hardening.py)
- [test_ops_store_tls.py](../../backend/tests_docstore/test_ops_store_tls.py)
- [test_order_plate.py](../../backend/tests_docstore/test_order_plate.py)
- [test_origin_guard.py](../../backend/tests_docstore/test_origin_guard.py)
- [test_origin_gzip.py](../../backend/tests_docstore/test_origin_gzip.py)
- [test_origin_visitor_ip.py](../../backend/tests_docstore/test_origin_visitor_ip.py)
- [test_outvin_not_set_up.py](../../backend/tests_docstore/test_outvin_not_set_up.py)
- [test_ownership_from_pdf.py](../../backend/tests_docstore/test_ownership_from_pdf.py)
- [test_ownership_report.py](../../backend/tests_docstore/test_ownership_report.py)
- [test_paid_lookups.py](../../backend/tests_docstore/test_paid_lookups.py)
- [test_passkeys_mfa.py](../../backend/tests_docstore/test_passkeys_mfa.py)
- [test_pdf_etag.py](../../backend/tests_docstore/test_pdf_etag.py)
- [test_photo_display_copy.py](../../backend/tests_docstore/test_photo_display_copy.py)
- [test_photo_store_rows.py](../../backend/tests_docstore/test_photo_store_rows.py)
- [test_photo_uploads.py](../../backend/tests_docstore/test_photo_uploads.py)
- [test_projection_pushdown.py](../../backend/tests_docstore/test_projection_pushdown.py)
- [test_push_android.py](../../backend/tests_docstore/test_push_android.py)
- [test_pushdown.py](../../backend/tests_docstore/test_pushdown.py)
- [test_query_indexes.py](../../backend/tests_docstore/test_query_indexes.py)
- [test_r2_storage.py](../../backend/tests_docstore/test_r2_storage.py)
- [test_raw_only.py](../../backend/tests_docstore/test_raw_only.py)
- [test_readiness_shared.py](../../backend/tests_docstore/test_readiness_shared.py)
- [test_recon_photos.py](../../backend/tests_docstore/test_recon_photos.py)
- [test_report_ai.py](../../backend/tests_docstore/test_report_ai.py)
- [test_report_transunion_values.py](../../backend/tests_docstore/test_report_transunion_values.py)
- [test_reports_misc.py](../../backend/tests_docstore/test_reports_misc.py)
- [test_review_hardening.py](../../backend/tests_docstore/test_review_hardening.py)
- [test_rewards_module.py](../../backend/tests_docstore/test_rewards_module.py)
- [test_rewards_races.py](../../backend/tests_docstore/test_rewards_races.py)
- [test_sast.py](../../backend/tests_docstore/test_sast.py)
- [test_saved_cars.py](../../backend/tests_docstore/test_saved_cars.py)
- [test_scan_events.py](../../backend/tests_docstore/test_scan_events.py)
- [test_scan_links.py](../../backend/tests_docstore/test_scan_links.py)
- [test_sec03_field_encryption.py](../../backend/tests_docstore/test_sec03_field_encryption.py)
- [test_sec05_sessions.py](../../backend/tests_docstore/test_sec05_sessions.py)
- [test_sec11_cookie_session.py](../../backend/tests_docstore/test_sec11_cookie_session.py)
- [test_security_console.py](../../backend/tests_docstore/test_security_console.py)
- [test_security_phase1.py](../../backend/tests_docstore/test_security_phase1.py)
- [test_sensitive_reads.py](../../backend/tests_docstore/test_sensitive_reads.py)
- [test_service_history_pdf.py](../../backend/tests_docstore/test_service_history_pdf.py)
- [test_service_history_view.py](../../backend/tests_docstore/test_service_history_view.py)
- [test_session_binding.py](../../backend/tests_docstore/test_session_binding.py)
- [test_session_user_photos.py](../../backend/tests_docstore/test_session_user_photos.py)
- [test_stored_documents.py](../../backend/tests_docstore/test_stored_documents.py)
- [test_stored_documents_bounds.py](../../backend/tests_docstore/test_stored_documents_bounds.py)
- [test_tenancy.py](../../backend/tests_docstore/test_tenancy.py)
- [test_threat.py](../../backend/tests_docstore/test_threat.py)
- [test_trail_complete.py](../../backend/tests_docstore/test_trail_complete.py)
- [test_trust_report_picks.py](../../backend/tests_docstore/test_trust_report_picks.py)
- [test_trust_report_privacy.py](../../backend/tests_docstore/test_trust_report_privacy.py)
- [test_trust_report_seal.py](../../backend/tests_docstore/test_trust_report_seal.py)
- [test_tu_catalogue_year.py](../../backend/tests_docstore/test_tu_catalogue_year.py)
- [test_unique_indexes.py](../../backend/tests_docstore/test_unique_indexes.py)
- [test_user_manager.py](../../backend/tests_docstore/test_user_manager.py)
- [test_valuation_pdf_golden.py](../../backend/tests_docstore/test_valuation_pdf_golden.py)
- [test_valuation_pdf_insights.py](../../backend/tests_docstore/test_valuation_pdf_insights.py)
- [test_value_estimate.py](../../backend/tests_docstore/test_value_estimate.py)
- [test_value_estimate_api.py](../../backend/tests_docstore/test_value_estimate_api.py)
- [test_vin_order_request.py](../../backend/tests_docstore/test_vin_order_request.py)
- [test_vin_report_failure.py](../../backend/tests_docstore/test_vin_report_failure.py)
- [test_vin_report_makes.py](../../backend/tests_docstore/test_vin_report_makes.py)
- [test_vin_validation.py](../../backend/tests_docstore/test_vin_validation.py)
- [test_web_push.py](../../backend/tests_docstore/test_web_push.py)

### Mobile test files

- [accountsForms.test.tsx](../../mobile/__tests__/accountsForms.test.tsx)
- [adminAdvertising.test.tsx](../../mobile/__tests__/adminAdvertising.test.tsx)
- [adminAi.test.tsx](../../mobile/__tests__/adminAi.test.tsx)
- [adminCatalogue.test.tsx](../../mobile/__tests__/adminCatalogue.test.tsx)
- [adminLayout.test.tsx](../../mobile/__tests__/adminLayout.test.tsx)
- [adminOwnershipReport.test.tsx](../../mobile/__tests__/adminOwnershipReport.test.tsx)
- [adminPartnerApi.test.tsx](../../mobile/__tests__/adminPartnerApi.test.tsx)
- [adminPhoneCar.test.tsx](../../mobile/__tests__/adminPhoneCar.test.tsx)
- [adminPhoneReads.test.tsx](../../mobile/__tests__/adminPhoneReads.test.tsx)
- [adminRating.test.tsx](../../mobile/__tests__/adminRating.test.tsx)
- [adminRewards.test.tsx](../../mobile/__tests__/adminRewards.test.tsx)
- [adminRoutes.test.tsx](../../mobile/__tests__/adminRoutes.test.tsx)
- [adminUsers.test.tsx](../../mobile/__tests__/adminUsers.test.tsx)
- [adminVinReportsOpen.test.tsx](../../mobile/__tests__/adminVinReportsOpen.test.tsx)
- [appVisible.test.tsx](../../mobile/__tests__/appVisible.test.tsx)
- [authedPdf.test.ts](../../mobile/__tests__/authedPdf.test.ts)
- [carFeedOnlyDealerUi.test.tsx](../../mobile/__tests__/carFeedOnlyDealerUi.test.tsx)
- [carName.test.ts](../../mobile/__tests__/carName.test.ts)
- [classicVinOrder.test.tsx](../../mobile/__tests__/classicVinOrder.test.tsx)
- [copyZxingWasm.test.ts](../../mobile/__tests__/copyZxingWasm.test.ts)
- [coverDecline.test.ts](../../mobile/__tests__/coverDecline.test.ts)
- [coversGiven.test.tsx](../../mobile/__tests__/coversGiven.test.tsx)
- [dealerGroups.test.tsx](../../mobile/__tests__/dealerGroups.test.tsx)
- [dialog.test.tsx](../../mobile/__tests__/dialog.test.tsx)
- [economyMonitoring.test.tsx](../../mobile/__tests__/economyMonitoring.test.tsx)
- [errorBoundary.test.tsx](../../mobile/__tests__/errorBoundary.test.tsx)
- [estimateTag.test.tsx](../../mobile/__tests__/estimateTag.test.tsx)
- [extrasPanels.test.tsx](../../mobile/__tests__/extrasPanels.test.tsx)
- [features.test.ts](../../mobile/__tests__/features.test.ts)
- [feedback.test.tsx](../../mobile/__tests__/feedback.test.tsx)
- [flatfileUploader.test.tsx](../../mobile/__tests__/flatfileUploader.test.tsx)
- [governance.test.tsx](../../mobile/__tests__/governance.test.tsx)
- [governancePaging.test.tsx](../../mobile/__tests__/governancePaging.test.tsx)
- [historySince.test.tsx](../../mobile/__tests__/historySince.test.tsx)
- [licenseDiskFixture.test.ts](../../mobile/__tests__/licenseDiskFixture.test.ts)
- [liveListings.test.tsx](../../mobile/__tests__/liveListings.test.tsx)
- [marketCount.test.ts](../../mobile/__tests__/marketCount.test.ts)
- [marketEstimateAge.test.tsx](../../mobile/__tests__/marketEstimateAge.test.tsx)
- [marketTab.test.tsx](../../mobile/__tests__/marketTab.test.tsx)
- [noAiWording.test.ts](../../mobile/__tests__/noAiWording.test.ts)
- [noDataSourceNames.test.ts](../../mobile/__tests__/noDataSourceNames.test.ts)
- [operations.test.tsx](../../mobile/__tests__/operations.test.tsx)
- [operationsExplain.test.tsx](../../mobile/__tests__/operationsExplain.test.tsx)
- [operationsNoc.test.tsx](../../mobile/__tests__/operationsNoc.test.tsx)
- [operationsSecurity.test.tsx](../../mobile/__tests__/operationsSecurity.test.tsx)
- [paidLookups.test.tsx](../../mobile/__tests__/paidLookups.test.tsx)
- [photoUploads.test.ts](../../mobile/__tests__/photoUploads.test.ts)
- [photoUri.test.ts](../../mobile/__tests__/photoUri.test.ts)
- [publicBack.test.tsx](../../mobile/__tests__/publicBack.test.tsx)
- [pushOpen.test.tsx](../../mobile/__tests__/pushOpen.test.tsx)
- [pwa.test.tsx](../../mobile/__tests__/pwa.test.tsx)
- [pwaCameraChoice.test.ts](../../mobile/__tests__/pwaCameraChoice.test.ts)
- [pwaCameraScope.test.tsx](../../mobile/__tests__/pwaCameraScope.test.tsx)
- [r3-4-regressions.test.tsx](../../mobile/__tests__/r3-4-regressions.test.tsx)
- [redesignBoard.test.ts](../../mobile/__tests__/redesignBoard.test.ts)
- [redesignCarDialogs.test.tsx](../../mobile/__tests__/redesignCarDialogs.test.tsx)
- [redesignChangeWatch.test.tsx](../../mobile/__tests__/redesignChangeWatch.test.tsx)
- [redesignCoverCar.test.tsx](../../mobile/__tests__/redesignCoverCar.test.tsx)
- [redesignDealOutcomes.test.tsx](../../mobile/__tests__/redesignDealOutcomes.test.tsx)
- [redesignFoundation.test.tsx](../../mobile/__tests__/redesignFoundation.test.tsx)
- [redesignGetCover.test.tsx](../../mobile/__tests__/redesignGetCover.test.tsx)
- [redesignGetCoverModel.test.ts](../../mobile/__tests__/redesignGetCoverModel.test.ts)
- [redesignGive.test.tsx](../../mobile/__tests__/redesignGive.test.tsx)
- [redesignGiveDetail.test.tsx](../../mobile/__tests__/redesignGiveDetail.test.tsx)
- [redesignGiveRefresh.test.tsx](../../mobile/__tests__/redesignGiveRefresh.test.tsx)
- [redesignGiveView.test.ts](../../mobile/__tests__/redesignGiveView.test.ts)
- [redesignGiveWorkflow.test.tsx](../../mobile/__tests__/redesignGiveWorkflow.test.tsx)
- [redesignHistory.test.ts](../../mobile/__tests__/redesignHistory.test.ts)
- [redesignHistoryGiven.test.tsx](../../mobile/__tests__/redesignHistoryGiven.test.tsx)
- [redesignHome.test.tsx](../../mobile/__tests__/redesignHome.test.tsx)
- [redesignLayout.test.tsx](../../mobile/__tests__/redesignLayout.test.tsx)
- [redesignMyCar.test.ts](../../mobile/__tests__/redesignMyCar.test.ts)
- [redesignMyCarResize.test.tsx](../../mobile/__tests__/redesignMyCarResize.test.tsx)
- [redesignNav.test.tsx](../../mobile/__tests__/redesignNav.test.tsx)
- [redesignOwnershipNote.test.tsx](../../mobile/__tests__/redesignOwnershipNote.test.tsx)
- [redesignPasswordChange.test.tsx](../../mobile/__tests__/redesignPasswordChange.test.tsx)
- [redesignProfile.test.tsx](../../mobile/__tests__/redesignProfile.test.tsx)
- [redesignProfileScope.test.tsx](../../mobile/__tests__/redesignProfileScope.test.tsx)
- [redesignProfileSupportMore.test.ts](../../mobile/__tests__/redesignProfileSupportMore.test.ts)
- [redesignPublicPages.test.tsx](../../mobile/__tests__/redesignPublicPages.test.tsx)
- [redesignResetPassword.test.tsx](../../mobile/__tests__/redesignResetPassword.test.tsx)
- [redesignRewards.test.tsx](../../mobile/__tests__/redesignRewards.test.tsx)
- [redesignScan.test.tsx](../../mobile/__tests__/redesignScan.test.tsx)
- [redesignScanWeb.test.tsx](../../mobile/__tests__/redesignScanWeb.test.tsx)
- [redesignSignIn.test.tsx](../../mobile/__tests__/redesignSignIn.test.tsx)
- [redesignSignInResize.test.tsx](../../mobile/__tests__/redesignSignInResize.test.tsx)
- [redesignSubmit.test.tsx](../../mobile/__tests__/redesignSubmit.test.tsx)
- [redesignSuppliers.test.tsx](../../mobile/__tests__/redesignSuppliers.test.tsx)
- [redesignSupport.test.tsx](../../mobile/__tests__/redesignSupport.test.tsx)
- [redesignVehicle.test.tsx](../../mobile/__tests__/redesignVehicle.test.tsx)
- [redesignVinOrderInput.test.tsx](../../mobile/__tests__/redesignVinOrderInput.test.tsx)
- [redesignVinRaw.test.tsx](../../mobile/__tests__/redesignVinRaw.test.tsx)
- [redesignVinReports.test.ts](../../mobile/__tests__/redesignVinReports.test.ts)
- [redesignWebKeys.test.tsx](../../mobile/__tests__/redesignWebKeys.test.tsx)
- [reloadGate.test.tsx](../../mobile/__tests__/reloadGate.test.tsx)
- [reportError.test.ts](../../mobile/__tests__/reportError.test.ts)
- [returnAfterLogin.test.ts](../../mobile/__tests__/returnAfterLogin.test.ts)
- [sast.test.ts](../../mobile/__tests__/sast.test.ts)
- [sastBoundaries.test.ts](../../mobile/__tests__/sastBoundaries.test.ts)
- [savedCars.test.tsx](../../mobile/__tests__/savedCars.test.tsx)
- [scanLegacyPhoto.test.tsx](../../mobile/__tests__/scanLegacyPhoto.test.tsx)
- [scanMetrics.test.tsx](../../mobile/__tests__/scanMetrics.test.tsx)
- [screens.test.tsx](../../mobile/__tests__/screens.test.tsx)
- [secondStep.test.tsx](../../mobile/__tests__/secondStep.test.tsx)
- [securitySettings.test.tsx](../../mobile/__tests__/securitySettings.test.tsx)
- [sessionCookie.test.tsx](../../mobile/__tests__/sessionCookie.test.tsx)
- [sessionDispatch.test.tsx](../../mobile/__tests__/sessionDispatch.test.tsx)
- [signIn.test.tsx](../../mobile/__tests__/signIn.test.tsx)
- [signInClearer.test.tsx](../../mobile/__tests__/signInClearer.test.tsx)
- [sinceRoute.test.tsx](../../mobile/__tests__/sinceRoute.test.tsx)
- [submitPhotoPreviews.test.tsx](../../mobile/__tests__/submitPhotoPreviews.test.tsx)
- [submitReconPhotos.test.tsx](../../mobile/__tests__/submitReconPhotos.test.tsx)
- [tuLatestAnswer.test.tsx](../../mobile/__tests__/tuLatestAnswer.test.tsx)
- [tuQuote.test.ts](../../mobile/__tests__/tuQuote.test.ts)
- [valueEstimate.test.ts](../../mobile/__tests__/valueEstimate.test.ts)
- [vehicleCoverRows.test.tsx](../../mobile/__tests__/vehicleCoverRows.test.tsx)
- [vehicleMediaMerge.test.ts](../../mobile/__tests__/vehicleMediaMerge.test.ts)
- [vin.test.ts](../../mobile/__tests__/vin.test.ts)
- [vinOrderDetailCarFeed.test.tsx](../../mobile/__tests__/vinOrderDetailCarFeed.test.tsx)
- [vinOrderFailure.test.tsx](../../mobile/__tests__/vinOrderFailure.test.tsx)
- [vinReportPdfGuard.test.ts](../../mobile/__tests__/vinReportPdfGuard.test.ts)
- [webTooltips.test.tsx](../../mobile/__tests__/webTooltips.test.tsx)

## 6. CI parity and test design

See exact shard, serial exclusion, mobile ratchet and container contracts in [deployment and release](deployment-and-release.md). The test runner uses isolated PostgreSQL18 per shard; tests sharing database-wide settings must run serial within shard. Reproduce a failure with the same file, Python3.11, locked dependencies, clean synthetic schema; preserve logs and exact commit. CI app import uses placeholder credentials and does not prove runtime TLS. Container smoke separately verifies client TLS. Do not rerun tests using hosted DATABASE_URL. Never run production migrations for coverage.

| Change category | Required negative and positive cases |
| --- | --- |
| New endpoint | Model validation, successful shape, missing/expired/revoked session, wrong role, tenant mismatch, feature disabled, dependency failure |
| Mutation | Stable retry key, timeout after commit, concurrent same key, revocation race, rollback, outbox durability |
| SQL/index | Existing rows incl missing/null, uniqueness race, explain plan, bounded lock, query compatibility, migration interruption |
| Media/report | Unauthorized grant, expired grant, changed ownership, binary limit, malformed input, encryption/decrypt, private cache/304, backup recovery |
| Edge/PWA | API versus HTML route, direct origin denial, rate status, cookie/no cookie, offline shell, stale session/generation, release and cache invalidation |
| Supplier | Fake signed callback, replay, stale timestamp, provider unavailable, duplicate/charged call reconciliation, no real supplier charge in CI |
| Job | Claim race, crash/replay, dead letter, timeout, defer, economy idle, restart |
| UI | Loading/empty/error/success, session switch, device timezone SAST, screen size, accessibility and navigation |

Report pass/fail/skipped and environment separately; do not count a documentation link check as runtime test. Proposed quality gates for this documentation library: validate local links/anchors, Mermaid syntax/render, generated API reference, source references, provider date/unknowns and PR-specific updates. Existing PR checklist is not automated CI enforcement. Release acceptance needs code/CI results plus deployed smoke evidence; no new test runs performed for documentation changes.

## Redis client update (#1429, #1441)

Dependabot moves the Redis client library from 7.4.0 to 8.2.1. CI runs the backend suite against a real Redis service, so [test_live_changes.py](../../backend/tests_docstore/test_live_changes.py) checks the change-event subscription (subscribe, ping and messages) with the new client, and [test_scale_capacity.py](../../backend/tests_docstore/test_scale_capacity.py), [test_scale_trust.py](../../backend/tests_docstore/test_scale_trust.py) and [test_market_queue.py](../../backend/tests_docstore/test_market_queue.py) check the connection pools, TLS trust and queue.

## Server dependency updates (#977, #1256)

Dependabot's server group from 14 December 2026 updates 19 packages, among them Playwright 1.66, FastAPI 0.167, httpx 0.29 and Pydantic 2.14. The full backend suite and the container build check them. One package is held back: with `zxing-cpp` 3.2.2, [test_licence_disc.py](../../backend/tests_docstore/test_licence_disc.py) `test_a_wrong_guess_does_not_starve_the_older_rescues` fails. One rescue decode throws "Codeword length exceeds field maximum", so that licence-disc photo is no longer read from its barcode. `zxing-cpp` stays on 3.1.x (3.1.1 since #1443) in `requirements.in`, `requirements.txt` and `requirements-dev.txt` until that test passes with 3.2.x.

## Server dependency updates (#1428, #1441)

Dependabot's server group from 21 December 2026 updates ten packages: FastAPI 0.168.3, Uvicorn 0.58.0, python-multipart 0.0.36, http-ece 1.2.3, OpenAI 3.73.0, Anthropic 2.22.0, google-genai 3.11.1, botocore 1.45.3, urllib3 2.8.1 and pytest-xdist 3.9.0. It also pins the `requests` extra of `google-auth` and drops `async-timeout`, which nothing on Python 3.11 needs. The full backend suite and the container build check them. `zxing-cpp` 3.2.2 still fails the same licence-disc rescue test, so that update left it at 3.1.0, and [Dependabot](../../.github/dependabot.yml) no longer offers 3.2.x.

## Licence-disc barcode library update (#1443, #1452)

Dependabot moves `zxing-cpp` from 3.1.0 to 3.1.1, a patch release. It fixes an out-of-bounds access in MicroPDF417 and a QR detection fault that 3.1.0 introduced, and matches PDF417 codewords with integer arithmetic. South African licence discs use PDF417. [test_licence_disc.py](../../backend/tests_docstore/test_licence_disc.py) and [test_scan_events.py](../../backend/tests_docstore/test_scan_events.py) pass with both versions, including the rescue decode that fails with 3.2.2. 3.2.x stays held back (#1259).

## App dependency updates (#976, #1256)

Dependabot's app group from 14 December 2026 brings three updates:
- `barcode-detector` 3.2.6, which brings zxing-wasm 3.1.9 with PDF417 and QR decoding fixes;
- `lucide-react-native` 1.90.0, for icons;
- `test-renderer` 1.3.3, used in tests only.

The mobile suite and type check cover them. [copyZxingWasm.test.ts](../../mobile/__tests__/copyZxingWasm.test.ts) checks that the postinstall step still copies the reader WASM, and the web export checks that `dist/zxing_reader.wasm` is served. Licence-disc scanning in the browser uses that WASM. After deployment, scan a real disc once to confirm.

## App dependency updates (#1427, #1441)

Dependabot's app group from 21 December 2026 also bumped `@react-native-async-storage/async-storage` to 2.2.1. CI's Expo compatibility check (`npx expo install --check`) refused it, because Expo 57 pins it to exactly 2.2.0. That bump is reverted, so the update brings only `lucide-react-native` 1.94.0, for icons. The mobile suite, type check and web export cover it. Check that the icons on Home, the car pages and the bottom bars still draw after deployment.

## GitHub Actions updates (#1442, #1452)

Dependabot moves four actions to new major versions: `upload-artifact` 7.0.2, `download-artifact` 8.0.2, `setup-python` 7.1.0 and `configure-aws-credentials` 6.3.3. Each stays pinned to a commit, with its version in a comment.

A pull request exercises only part of this. The [documentation workflow](../../.github/workflows/documentation.yml) runs the new `setup-python` and `upload-artifact`. The web build upload, its download by the publish and archive jobs, and the AWS sign-in run only on `main`. After merging a change to these actions, check the jobs listed in [deployment](deployment-and-release.md#actions-used-by-the-deployment-jobs-1442).

Every action in every workflow is now pinned to a commit (#1459). `checkout` 7.0.1, `setup-node` 7.2.0, `setup-uv` 7.6.0, `gitleaks-action` 3.0.0 and `release-please-action` 5.0.4 followed a moving tag before. The pins are the commits those tags pointed to on 22 December 2026, so nothing changed version. A new workflow step should name a commit, with the version in a comment. Release Please runs only on `main`, so check its next run after the merge.

`test_order_plate` reads a real disc barcode from a stored photo, and refuses to let the test download anything. The earlier test replaced the download, which hid that a stored photo is not an address. It also orders through the endpoint with the disc's VIN matching, differing and unread. One test runs the real decoder with only the text reader stubbed, so a VIN written with spaces is checked end to end.

It also orders with saved barcode text whose VIN is the car's, another car's or missing, and with a Registration that was corrected or copied from another car's text. A VIN saved with a space is covered both ways (#1493).

## Advisory fixes for plist and parse5, Pillow held (#1453)

Three advisories published on 22 December 2026 failed both audit gates. Two are fixed by forcing the patched versions through the app's resolutions: `plist` 5.2.2 (from 3.1.1, read and written by `simple-plist` for the native build settings) and `parse5` 8.1.1 (from 7.3.0, used by `jsdom` in the app tests). Both are now ES modules. Node 22.12 and later load them through `require`, so the app now declares `>=22.12.0 <23` as its Node range. A load check, a `simple-plist` write-and-read round trip and the jsdom app tests passed on the new versions.

The Pillow advisory (`GHSA-rr9w-vmjp-9cg9`) has no fixed release yet. It affects only `ImageMath` integer divide and modulo, which the server never calls. It is held as a dated exception in [the exceptions file](../../.github/audit-exceptions.json) until 31 January 2027, and is removed when Pillow ships a fix. The old `zod` exception is gone, because that advisory no longer appears.

## Background work ends before a test's schema goes (#1660)

`run()` in [test_api_core.py](../../backend/tests_docstore/test_api_core.py) gives each test its own schema and drops it afterwards. Before the drop, `settle()` waits up to 5 seconds for everything the test's event loop still runs, then cancels what is left. A write that was still going, such as an audit record, could deadlock the drop and fail a test whose own checks had passed.

## ws and js-yaml advisories (#1650)

Advisories published on 30 December 2026 failed the app's package check. The lockfile now holds fixed versions inside the ranges already asked for: `ws` 7.5.16 and 8.23.4, `js-yaml` 3.15.3 and 4.3.3. No resolution or exception was needed. Both come in only through build and test tools: Expo's command line, Metro, React Native's developer tools, jsdom, ESLint, `@expo/xcpretty` and the test coverage loader.

## domutils advisories held (#1489)

Two high advisories published on 23 December 2026 affect `domutils` before 4.1.0: `GHSA-42h4-gpjh-8xhf` (`removeSubsets()`) and `GHSA-67qx-9g9r-35qr` (`getFeed()`). The app gets version 3 only through `react-native-svg` and `css-select` 5, and no `react-native-svg` release takes the fixed version yet. `css-select` runs only in that library's CSS loaders. The lint rules and `dependencyBoundary.test.ts` keep those loaders out of the app (#911). Both advisories are dated exceptions in [the exceptions file](../../.github/audit-exceptions.json) until 31 January 2027, and are removed when `react-native-svg` ships a fix.

## node-forge advisories fixed (#1600, #1599)

Two high advisories published on 28 December 2026 failed the app's audit gate on every pull request: `GHSA-9qhm-wq3j-j774` (fixed in `node-forge` 1.5.0) and `GHSA-q5xr-2c22-5qfr` (fixed in 1.4.6). The lock file moves from 1.4.4 to 1.5.0, inside the range the app's resolutions already allow, so no exception is needed. `@expo/cli` and `@expo/code-signing-certificates` are its only users. The app tests and the web build pass with it; they don't exercise native code signing.

## Vehicle condition checks (#965, #1012, #1033)

Exercise the Detailing tab in `extrasPanels.test.tsx` with three services, an empty Other description, legacy Valet and cancelled confirmation. `test_submission_condition.py` covers repeat saves, retained costs, changes to the cover set and rollback if logging a closure fails. `test_trust_report_seal.py` exercises the full service list.

The wheel tests check independent tyre and rim photos, zero and fractional tread, incompatible states, a blank Other description, and repricing after submission. Check a description-only edit and switch between all four tabs before saving. The full inspection report fixture covers 52 items with long descriptions.

`extrasPanels.test.tsx` checks that toggling conditions back preserves their order, costs and photo. `submitPhotoPreviews.test.tsx` verifies that the next step does not request another price. Check old clients, resubmission, supplier retention, audit and malformed reports in `test_extras_panels.py`, `test_panel_photos.py`, `test_submission_condition.py` and `test_trust_report_seal.py`. Exercise price edits and removal alongside unrelated repairs. Check a legacy request changing both a manual and a generated row, and a PDF with both a panel cost and a historical reading.

`extrasPanels.test.tsx` checks each map for overlapping targets and exercises the lamp, seat, steering wheel, three-photo limit and photo-only edit. `test_panel_photos.py` checks ownership, occupied slots, stale revisions, audit rollback and a changed price. `test_trust_report_seal.py` builds a report with every part and verifies that private evidence stays out of the text. For visual checks use an empty inspection and a second edit with existing photos.

## Deal outcome and profit removal checks (#833)

`test_no_profit.py` records a sold deal that still carries a buy-in, then checks that the profit analysis route answers 404 for the owner and for an admin, that the deal outcome counts, the Deal outcomes list and the admin per-dealership roll-up carry no profit field, that a car and the deal reply carry no profit block, and that the buy-in and a stored profit PDF row are still there afterwards. In `mobile/__tests__/`, `redesignDealOutcomes.test.tsx` checks that every bucket shows My Offer and that no Profit column or signed figure appears.

## Dealer sign-in regression checks (#398)

In `mobile/__tests__/`, `redesignSignIn.test.tsx` checks the session notice, validation alert, navigation links, autofill hints, request locking and code step. `redesignSignInSecurityCheck.test.tsx` uses a simulated widget to check delayed feedback, challenge visibility, expiry, failure and token reset. `redesignSignInResize.test.tsx` changes the layout during password entry, sign-in and authenticator setup. It checks that the password visibility choice survives and recovery codes stay visible.

For visual checks, compare a phone and a desktop with passkeys available. Check the waiting state and then the ready state. With reduced motion enabled, the delayed status text should remain readable without the spinner. These checks do not exercise a real authenticator or a hosted challenge.

## Dealer onboarding verification (#968)

Run [the onboarding API scenarios](../../backend/tests_docstore/test_onboarding_api.py) in the isolated PostgreSQL harness. Cover rejected browser starts before persistence, reserved capacity, revision conflicts, draft expiry and replay. Submit one application and leave another in draft, then assert the administrator receives only the submitted ID and dealers receive 403. The [mobile model tests](../../mobile/__tests__/dealerOnboardingModel.test.ts) cover conditional fields and contact normalization. In the [wizard](../modules/dealer-onboarding.md), simulate a stale autosave and check that further writes stop until Reload. Verify a separate web check at final submission.

## Web export check (#1171)

The `mobile-build` job in [ci.yml](../../.github/workflows/ci.yml), whose result the required `mobile` check reads (#1310), runs `yarn build:web`, checks the exported scanner WASM, measures the bundle and validates the Cloudflare asset policy before publication.

The `changes` job checks the [mobile tree](../../.github/scripts/web-export-needed.sh), the Cloudflare web directory and the CI workflow. PRs skip export only when all three are unchanged. Moving files out of the mobile tree triggers export. A failed comparison, a push to main or a manual run also triggers export. [The tests](../../.github/scripts/web-export-needed.test.mjs) cover the mobile path checks.

The export and measurement commands run directly in CI. Validate the [shared headers](../../infrastructure/cloudflare/web/policy.json) with both the PWA tests and the static origin suite. A PR never publishes an archive. The older mobile Vercel build configuration, skip script and its test remain isolated from the development build. Changes to production hosting need a separate decision.

## Docs-only pull requests

A PR whose every changed file is under `docs/` runs no backend or app tests. A move counts both its old and new path (`git diff --no-renames`), so a file moved from code into `docs/` still runs the tests: the `changes` job sets `backend`, `app` and `web` to false, so `backend` passes on the legitimate skip and `mobile` is skipped by its condition, which GitHub counts as passing. Container validation ignores such PRs. Nothing under `docs/` is read by a test or a build. `API_REFERENCE.md` at the repository root is checked by a backend test, so it is not covered by the skip. A push to main or a manual run still runs everything.

History rows go in the PR's own `docs/history/pending/<branch>.tsv` (`<document path><TAB><table row>`, `{version}` for the next version) instead of the end of the table; a slash in the branch name makes a folder (`pending/ci/fewer-runs.tsv`). Open PRs then stop conflicting on the table tail and re-running CI after every `main` merge. A docs-only PR runs [fold_history.py](../../scripts/documentation/fold_history.py), which appends every pending row to the table in its document's last history section and deletes the folded files. It accepts only Markdown files inside `docs/`, and treats two spellings of one path as one document. It writes nothing if any row can't be placed, including a history written as prose. It stages every document in a new temporary file it creates itself (never an existing file or link) before swapping any in. A failure during the swaps themselves names the documents already updated; restore only those (`git checkout -- <path>`) before a re-run, on the clean branch made for the fold. [Its tests](../../scripts/documentation/tests/test_fold_history.py) cover ordering, numbering, nested branch files, path aliases, paths and links outside `docs/`, prose histories, planted temporary files and links, a failed write, a failed swap and the all-or-nothing refusal.

## Development frontend recovery (#1176)

The Python audit job runs the [release tests](../../infrastructure/web-recovery/test_release.py) without AWS authority. They exercise tampering, offline extraction, nested Expo references, 30-release rotation, idempotent retries, refusal of stale or unresolved main revisions before any S3 write, the job token kept off the command line when that check reads the private repository (#1279), failed S3 readback reporting, API rejection, first activation and conditional rollback. A weekly S3 check covers archived bytes. Only a separate approved development deployment can exercise the real alternate site.

## Development web release checks (#1174)

The [workflow](../../.github/workflows/ci.yml) now also exports when the static origin or CI workflow changes. The existing Expo job validates file sizes, essential files, headers and the entry bundle through [validate.mjs](../../infrastructure/cloudflare/web/validate.mjs). A PR only tests the bundle. It cannot use the environment token. On enabled main builds the required public Turnstile site key and development API URL must be in the built JS or retention fails. The matching artifact, `tradeapp-web-${{ github.sha }}`, expires after one day. Only [web-release.yml](../../.github/workflows/web-release.yml) consumes it, once the API of the same commit is live (#1542). A pull request can't run that workflow, so check its first run on `main` after changing it. This is a development export, never a production release.

Run `node --test infrastructure/cloudflare/worker.test.mjs infrastructure/cloudflare/web/origin.test.mjs infrastructure/cloudflare/outside-guest/worker.test.mjs`. The [buyer-confirmation Worker tests](../../infrastructure/cloudflare/outside-guest/worker.test.mjs) (#991) check that only the page, its fonts and its steps are reachable, that Origin and the guest cookie are kept while the gate secret is added and nothing is cached, and that it fails closed without its secret, limiter or visitor IP, or once the limit is reached. The [origin tests](../../infrastructure/cloudflare/web/origin.test.mjs) exercise navigation, missing files, API isolation, content headers and single-range MP4 responses. The gateway suite checks that a service binding receives no session headers or query string. An unbound gateway exercises legacy code and is outside the supported deployment. CI uses mocks for these checks. Real browser, device and rollback evidence is required at [activation](deployment-and-release.md#cloudflare-development-web-origin-1174).

The origin test also loads the generated Worker module with a bare asset response to verify the actual CSP on the shell. It exercises the four static file types through direct script invocation, as well as a range across chunks that cancels the upstream video early. These tests do not substitute for a live service binding test or Safari CPU measurement. See [the activation checklist](deployment-and-release.md#binding-and-header-checks-before-switching-testers).

## Backup NOC release receipts (#1176)

The frontend receipt test uses a simulated read-only S3 client to reject stale verification, mismatched builds, invalid counts, timestamps and malformed reports. The Backup NOC model test checks that two exports sharing the same Git commit require separate digest evidence. The UI never asserts successful failover based on those bytes.

The incident test passes real collector signals through Operations evaluation and confirmation with 16-minute gaps. It checks duplicate observations, two failures, two recoveries, a failed drill during recovery and expiry after a 32-minute gap.

## Cache and read regression checks (#1196)

Run [gateway tests](../../infrastructure/cloudflare/worker.test.mjs) with [origin tests](../../infrastructure/cloudflare/web/origin.test.mjs) for the bound 304 path and rule budget. [PWA tests](../../mobile/__tests__/pwa.test.tsx) block the write until after the page resolves and simulate a failed write. In an isolated database run test_login_guard.py, test_give_cover_lists.py and test_photo_display_copy.py for pending attempts, grouped counts, cancellation and retry. Confirm warm and cold timings separately after release with the same account scope and test car.

## Development web cache checks (#1201, #1202)

[Origin tests](../../infrastructure/cloudflare/web/origin.test.mjs) exercise current file precedence, exclusion of mutable files and loss of an old upload object. [Gateway tests](../../infrastructure/cloudflare/worker.test.mjs) cover private 200 and 304 responses with Origin variance and denial of mixed sensitive variants. The database-backed reconditioning fixture checks the actual image headers, missing grants, different dealerships and session revocation. Verify active gateway bindings separately from the repository test suite.

## Restricted database startup in container CI (#1103)

The [container smoke test](../../.github/workflows/container.yml) covers a missing required query index, owner preparation, restricted pre-deploy verification and an HTTP readiness response under the restricted login. The role and data exist only in the job's disposable database. The [database role tests](../../backend/tests_docstore/test_database_roles.py) also check that a failed prerequisite leaves the last passing timestamp intact and appears as a recorded refusal.

### Development configuration kit (#1197)

CI runs the [kit tests](../../infrastructure/recovery/kit/test.mjs) with disposable keys and renders the CloudFormation template. Checks cover tampering, non-development capture, empty key-ring parts, invalid encodings, conditional upload signing, rejected writes, missing checksums and private failure logging. They exercise no cloud credentials. Verify real IAM conditions separately at activation.

### Web cookie sign-in switch in the web export (#71)

The CI web export (the build that is published to the Cloudflare development web origin from `main`) receives only the `EXPO_PUBLIC_*` settings `ci.yml` names. `EXPO_PUBLIC_WEB_SESSION_COOKIE` is now one of them, read from the repository variable of the same name, so a pull request's export and the published build use the same sign-in transport. It must be `true` only while the API has `WEB_SESSION_COOKIE` on.

## Give Cover on phones (#1454)

[Phone tests](../../mobile/__tests__/nativeDealer.test.tsx) delay Details on current cards, older cards and existing offers. The list image stays mounted and there is no visible detail preview, draft or certificate control until the matching response. Test Cancel, Escape, refusal, an account switch and the pager. Check that the separate Place cover shortcut still preserves an amount only on matching data. [Database tests](../../backend/tests_docstore/test_cover_opening.py) cover access, a stale price and idempotent view recording.

Compare web exports with the same synthetic cars, a 390 by 844 viewport and a 320 ms delay in the detail handler. Sample every animation frame from pointer release. Count frames with a visible detail photo before the gallery page, certificate, cover panel and action bar are all mounted. Exclude the list image and hidden neighbour. Record full-page latency, compressed bytes, detail reads and explicit views separately. Repeat with a slow response and cancel before it arrives.

## Give cover picker (#1159)

For [Give cover preferences](../modules/cover-picks.md), exercise a missing badge, alias, retired make and a make outside the opening twelve using search and collections. Check pass, replacement, Undo and a one-make feed edit that preserves learning. Verify the popularity query ignores sparse cohorts and unavailable names stay out of the response. The [backend regression](../../backend/tests_docstore/test_cover_picks.py) checks separate storage, another-price ordering and reuse of ranking work on unchanged refreshes. The [Jest setup](../../mobile/jest.setup.js) supplies a test player so screen tests can import the native audio hook. Verify the browser plays a short clip for a vote and stays quiet during navigation, drag and mute. Check a native build with Expo Audio on a phone for repeated taps, silent mode and release on close.

## Capacity regression checks (#1304)

Backend shards run with disposable Redis and PostgreSQL. The synthetic workload verifies one upstream read for equivalent requests and full completion for 200 distinct criteria at a maximum of two concurrent reads per site. It exercises overflow, expired ownership, revocation, outage handling and the indexed lookup over 40,000 offers. The [capacity guide](../modules/capacity.md) includes a slower replay command. CI asserts invariants instead of depending on shared runner wall time.
Each shard uses its own loopback port for Redis as well as Postgres.

## Where the heavy CI jobs run (self-hosted runner)

On pull requests, the four backend shards and the app job run on the self-hosted runner `tradeapp-pc` when the repository variable `CI_RUNNER` is set, and on GitHub's runners when it isn't. `main` pushes and dispatches always run on GitHub, because their results gate the deploys and their app job builds the web release ([deployment reference](deployment-and-release.md#self-hosted-ci-runner-owner-17-december-2026)). The tests, commands and pass rules are the same on both. Two differences matter when reading a result:
- **Timing:** the PC runs two jobs at a time, each shard with its own Postgres port. A full push queues for longer than on GitHub, and two shards share the CPU, so `--durations` figures from the PC run slower than GitHub's and are compared only with other PC runs.
- **A failure that names the machine** (a lost connection, a missing runner or a job cancelled mid-step after a reboot) is not a test failure: re-run it, or unset `CI_RUNNER` to go back to GitHub.

**Backfill isolation (#1327).** Run `test_raw_only.py` in the serial phase of its assigned shard. PostgreSQL reports open writes across tables. Parallel inserts can keep the backfill waiting after the test closes its own transaction. Keep the half-second deadline and both assertions intact.

**Speed gates run on GitHub, always (#1324).** `test_dealer_latency.py` and `test_market_snapshots.py` assert wall-clock limits (p95 under 300 ms), which a loaded PC misses with no code change. They run in a fifth matrix shard, `latency`, pinned to `ubuntu-latest` on pull requests too, one file at a time; the four numbered shards skip them. It costs about 2 to 3 GitHub minutes per push.

## Quick local check before every push (#1322)

CI is the full check, but a push that fails a cheap check costs a whole CI run and a review round. [`.githooks/pre-push`](../../.githooks/pre-push) runs [`scripts/prepush.sh`](../../scripts/prepush.sh) before every push, on the files the branch changes against `origin/main`:

- ESLint errors on changed app `.ts` and `.tsx` files (the CI lint ratchet counts errors);
- the changed app test files, plus the rule tests that scan the whole app: no AI wording, no data-source names, silent catches, dependency boundary;
- pyflakes on changed server code, and a compile of changed server test files (they import shared fixtures on purpose, which pyflakes reports as unused). Only what the branch adds counts (#1565): `server.py` and `notification_worker.py` import 91 names for tests and scripts to use, and those stopped every push that touched either file;
- changed server test files, only when `PREPUSH_DATABASE_URL` names a disposable test database;
- the documentation validator.

It takes about a minute. Any failure refuses the push; `SKIP_PREPUSH=1` skips it once, with the reason given in the PR. It doesn't run every test that imports a changed file: shared files such as sign-in pull in most of the suite, and that is CI's job. Enable it once per clone with `git config core.hooksPath .githooks` (relative, so each worktree runs its own branch's checks; a branch without the script is pushed unchecked). Worktrees use the main checkout's backend `.venv`, and need `mobile/node_modules` linked to the main checkout's. Run on #1309's head before its last two fixes, it reported all four problems that CI later found: three lint errors and the silent-catch rule.

## Only the cheap gates on a draft pull request (#1310)

A batch PR collects many small fixes, and each push used to run every check. While a pull request is a draft, the CI, documentation, container, schema-migration and recovery-image workflows skip their test, build and audit jobs. Each of those workflows also runs on `ready_for_review`, so marking the PR ready runs the full set once on its head, and every push after that runs them as before. Pushes to `main`, manual runs and the merge queue are unchanged.

What does run on a draft:

- **`secrets`**, as usual, so a leaked key is still caught as soon as it is pushed.
- **The three required summary jobs: `backend`, `mobile` and `documentation-governance`.** They run under their real names on every pull request event and, on a draft, fail at once with "Draft pull request: the full checks run when it is marked ready". A job skipped by its condition would count as a passing required check, so they never skip. A draft's commit therefore never carries a passing required check: the PR shows these three as failed until it is marked ready.
- **On `converted_to_draft` too.** Converting a ready PR back to a draft runs them again on the same commit, so an earlier pass there is replaced by the failure at once. Only a run on a ready PR, after the real jobs it reads have passed, turns them green again.

On a ready PR each summary job reads the real results: `backend` reads the shards, `mobile` reads the `mobile-build` job (a docs-only change passes both without the heavy work), and `documentation-governance` reads `validate`. A cancelled or failed ready run leaves them failed. If the `ready_for_review` event is lost (GitHub sometimes drops pull request events), the draft failures stay, which blocks the merge; dispatch `ci.yml` and `container.yml` on the branch as for any dropped event.

The other checks (`audit-python`, `audit-mobile`, schema migration, container, recovery image) are not required by the ruleset. On a draft they show as skipped, and marking the PR ready runs them again on its head, so the merge rule's "green CI on the reviewed head" reads their fresh results.

A draft push costs `secrets` plus three one-minute summary jobs on GitHub's runners.

## Dealer API latency checks (#1306)

CI serialises the market burst and authenticated journey tests to reduce interference from concurrent integration tests. The nearest-rank p95 uses at least twenty successful samples. The gate rejects missing measurements, failures and results at or above the threshold. The negative fixture proves a deliberately slow market sample fails. Device timing remains a separate release exercise.

## Ava controls and performance checks (#1639)

Exercise [concurrent admissions and settings rollback](../../backend/tests_docstore/test_ava_platform.py), [single-job estimates](../../backend/tests_docstore/test_inspection_live.py), [dealer isolation](../../backend/tests_docstore/test_ava_learning.py) and [recording navigation](../../mobile/__tests__/recordingTopics.test.tsx). Verify on a device that camera permission is separate from microphone access, stopping releases the camera and a decline leaves the inspection usable. Inspect an older clip with no bookmarks and a newly indexed clip under both switch states. Compare estimated usage with provider evidence before using the dashboard for forecasts. The configured session cap is an admission limit, not a measured throughput result.

## Guided inspection release acceptance (#1352)

The first-party microphone permission test checks both published header configuration and the origin's actual HTML response. The remaining camera, geolocation, payment, USB, frame and content-security restrictions are compared to the existing contract. A recovery shell remains microphone-disabled. Browser transport fixtures exercise denial before media allocation, device denial without a provider request, one explicit startup followed by readiness acknowledgement, confirmed closure, late acquisition after cancellation, and cancellation before readiness. They do not assert that real provider credentials or phone audio are working. Check that the pending microphone stream releases all tracks, cancellation is identified as a user action rather than a network failure, and no second session starts automatically.

For #1450, exercise both modes at a 390 × 844 viewport and on a real phone with consent. Check the recording notice, listening state, explicit finish cue, ordinary form edits and playback. Dictate a missing bonnet badge and an unlocated badge with different costs, plus a service without a price. Check that each amount appears once and no camera or second review interrupts. Test a pre-existing manual price, a duplicate, a withdrawal, a failed upload, another account and an interrupted session. Open the saved draft and then the submitted vehicle. Verify the owner’s audio, then check that another dealership, a public link and a report cannot expose it. Run camera and gallery checks independently. A synthetic recording test cannot establish audible two-way capture on a physical phone.

Inspection startup regression checks (#1352): `origin.test.mjs` asserts the same-origin microphone header in both the emitted asset policy and served HTML without changing other restrictions; `inspectionVoice.test.ts` covers permission/error wording, cancellation and bounded browser promises. Exercise first permission, denial, cancellation, network loss, playback unlock, close, background and the combined photo gate on real iOS and Android browsers/PWAs after rollout.

## Startup and request performance (#1444)

The shared reader test checks checkout count, projections, filters and a subsequent deactivation. The web startup test runs the export step twice to detect duplicate links. Compare cold browser timings separately from warm API timings and use identical logo assets for PDF comparisons.

`test_session_reset` fails when code outside its list changes a session setting, takes a session lock or listens on a connection (#1459). Use `SET LOCAL` and transaction locks, or take the connection with `pool.acquire()` and add the reason to the list. `test_query_indexes` checks that a look-up on an indexed field sends no containment test. `test_pushdown` compares every filter shape with a full scan, with and without indexes. Measure look-ups on wide rows and on a table of about 1,000 cars, because the planner changes its choice with table size.

`test_light_copy` compares the light copy with the record after every kind of write, plain SQL included. It runs the same filters, sorts and projections with and without the copy and expects identical results, and checks that a restricted server refuses a database without it (#1459). When a new large field joins the car record, add it to `docstore.LIGHT` under a new column name.

ID page fixtures include dealership exclusions, repeated IDs, arrays, missing IDs and a NUL-bearing string. The date test places an array beyond the normal page boundary. The phone test checks a partial release at 100 ms and the separate one-second deadline after switching dealership.

For sign-in, distinguish password verification from database waits and the time from API response to the first Home figures. Compare identical hash costs and database delays. For gallery checks use a cold vehicle link, then Next and Previous, recording image priorities, requests and the visible caption. Keep simulated browser timings separate from deployed telemetry.

## Closing the audit's security gaps (#1459)

| Test | What it proves |
| --- | --- |
| `test_public_valuation_module` | Off means 404 everywhere; a bad or old PDF link never reads the photos |
| `test_ipv6_limits`, the two Worker tests | One IPv6 network is one visitor in every limit; the audit trail and the API still get the full address |
| `test_fresh_sign_in` | Each listed admin change is refused with an old sign-in, changes nothing, and passes with a fresh one |
| `test_partner_vin` | Four requests for one VIN pay once; "no data" is remembered, an outage is not; no answer names the supplier |
| `test_account_guesses` | Wrong passwords on account deletion are counted and limited; forgot password answers before it looks |
| `adminStepUp.test.tsx` | The cockpit asks, sends once more under the new session, and cancelling changes nothing |

## Cockpit and administrator phone checks (#1499)

| Test | What it proves |
| --- | --- |
| `test_partner_vin`, `test_dealer_address_lines`, `test_ad_images`, `test_vehicle_options` | A partner month and limit, a cleared dealership field, an advert's own slot and overlapping catalogue saves, on the server |
| `accountsForms`, `adminPartnerApi`, `adminCatalogue`, `adminAdvertising` | Forms keep what was typed, and a save sends only what changed |
| `adminPhoneReads`, `adminPhoneCar`, `adminRoutes`, `adminRewards` | A failed read never looks empty, a car's covers and outcome read as the cockpit's, and other people are sent home |
| `photoCarouselWeb` | In a browser's DOM the photo named is the one on screen after a swipe |

The two advert tests press the cockpit's table, because the phone layout they pressed before could not be opened and is removed. The tests of the deleted people list are gone with it; `adminUsers` covers the live page.

## List, dashboard and replay checks (#1444)

Compare month totals to the document reader, including legacy values. Exercise thumbnail changes, dealer scope and a bucket move. Check that a 200-car phone report starts with a bounded set of cards, then scroll to the end in a browser. Compare replay seeks with filtering at each timestamp and verify only affected desktop rows rerender on focus changes.

## Infrastructure comparison (#1444)

Compare successful Railway requests by deployment and endpoint. Separate conditional photo responses and long-lived change polls. Keep Cloudflare wall time separate from API time and browser paint. Compare builds against synthetic local accounts with identical database delay. Verify quiet renewals, expiry, revocation, report changes during rendering and distinct verification tokens on one connection.

## Sign-in and session restore (#1444)

[Session tests](../../backend/tests_docstore/test_session_access.py) cover proof separation, rollback on audit failure and idle expiry. [Device tests](../../backend/tests_docstore/test_devices.py) exercise ownership, concurrency and revocation. Compare fresh login separately from restore and record browser cache state.

## Loading and response times (#1444)

The [tile tests](../../backend/tests_docstore/test_pdf_image_tiles.py) cover rotated images, out-of-order work and rejection. The [Give Cover list tests](../../backend/tests_docstore/test_give_cover_lists.py) check that Home's Give Cover count equals the Waiting tab's (#1493). The [Home read tests](../../backend/tests_docstore/test_dealer_summary_reads.py) check scope and aggregate parity. Browser comparisons need matched worker state, viewport, CPU and network settings, with first contentful paint and authenticated loading reported separately.

## Give Cover verification (#1444)

[Page tests](../../backend/tests_docstore/test_cover_pages.py) exercise user and scope separation, unaligned offsets, direct SQL deletion, rollback, primary visibility and clock boundaries. For timings, measure authenticated requests with both empty and extensive account history. Include runs with audited writes between requests. Check ordered IDs and totals at a fixed feed age. Report simulated database latency separately from device and network measurements.

[Repeated read cases](../../backend/tests_docstore/test_cover_repeat.py) include real family sign-in, mismatched family, changed ownership, offer placement, revoked permission and logout. They also cover long snapshot tokens, plain and tagged JSON, bounded resets and a transaction already holding a connection. For [gallery testing](../../backend/tests_docstore/test_open_car_fast.py), separate tap-to-first-full-image time from both thumbnail appearance and server metadata latency.

## Read isolation checks (#1444)

Only the exact-hit assertions substitute a stable snapshot identifier. Direct writes, scope changes, rollback and expiry have separate checks. The capacity test requires zero SQL reads for 20 consecutive single-instance polls, checks that rollback preserves the version and rejects it after revocation. Session tests advance time past access expiry and compare new requests, admitted reports and open streams.

On a simulated 390 × 844 Chromium phone with 90 ms latency, 3× CPU slowdown and a synthetic two-minute credential, five paired focus-only returns gave median tap to detail request of 257 ms before and 126 ms after. First full photo paint took 801 ms and 698 ms. A visibility event already triggered an exchange in both builds (125 ms and 128 ms to dispatch). These are local web measurements, with service workers off and a tap about 300 ms after returning.

## Who may call each endpoint (#1502)

[test_endpoint_access_matrix.py](../../backend/tests_docstore/test_endpoint_access_matrix.py) lists every route of the real app, with billing and the optional modules switched on, under the people who may call it (`ACCESS`). A new endpoint fails the test until it is added to that table.

The second test calls every route as 18 kinds of caller, using records that belong to one dealership. The callers cover no session, invalid, expired and revoked sessions, switched-off accounts, dealers, managers, regional, helpdesk and admin roles, and an operator whose second factor is no longer fresh. A caller who is not listed must be refused, must change nothing and must cause no outbound call. It needs PostgreSQL only and takes about 80 seconds locally.

When you add an endpoint, put it in the `ACCESS` group that may call it, and add a sample body or required query value if it needs one to get past validation.

## Counting round trips (#1444)

The `sent` fixture in [conftest.py](../../backend/tests_docstore/conftest.py) records every statement the server sends, `BEGIN`, `SAVEPOINT` and `COMMIT` included. A test clears it, calls a route and asserts how many were sent, so a new query on a busy screen fails its test. [test_open_car_fast.py](../../backend/tests_docstore/test_open_car_fast.py) does this for a car opened by its dealer, a covering dealer and an admin. For the whole picture run [bench_routes](../../backend/scripts/bench_routes.py) with `--compare`.

## Two installable apps from one site (#1554)

`helpdeskInstall.test.tsx` runs in a real page head: it compares what `helpdesk.html` says with what the running app switches to, and checks which install banner each person sees. `helpdeskApp.test.tsx` runs the app's own root layout, session and help desk page for each kind of account. `origin.test.mjs` covers the page, its caching and its manifest at the web origin. The installability of both apps was read from Chrome on the exported build.

Help desk notifications (#1562): `test_helpdesk.py` follows a ticket from opening to reassignment and checks which devices ring, what they show and who can open it. `pwa.test.tsx` runs the worker's tap for both apps. `helpdeskStaff.test.tsx` and `helpdeskApp.test.tsx` check that a tap opens the ticket and keeps a draft.

## Completing a car loaded unseen (#1533)

The [server tests](../../backend/tests_docstore/test_unseen_completed.py) cover the refusals before the deal, for another dealership, for unknown or missing fields and for a repeat; that a failed audit entry saves nothing; that the price, deal and covers do not move and no valuation runs; what a covering dealer sees before and after; who is told, once; that recon, marks and photos saved while unseen are kept, whether the request repeats them or leaves them out, and a further photo can still be added; that an older line with only a name and a photo stays, beside a new line with its own photo; and that covers reopened with the deal stand at their old price and can be accepted. The [app tests](../../mobile/__tests__/completeVehicle.test.tsx) cover the offer and Skip, the three steps and their checks, the exact request, opening with saved details, saved lines that lack an amount or a category, a save held open on a computer and a phone, a photo still being added, leaving with and without answers, and the later button. In a browser, check 1440 x 900 and 390 x 844: Deal done on an unseen car, Skip, the button in Condition & recon, the three steps with a photo of a damaged part, and the completed panel.

## The services due by a car's mileage (#1569)

[test_service_record](../../backend/tests_docstore/test_service_record.py) covers what the server accepts and refuses, who receives the record and what the Trust Report prints. [test_submission_condition](../../backend/tests_docstore/test_submission_condition.py) covers the ticks going when the history is changed to "No Service History", and not coming back. [serviceIntervals](../../mobile/__tests__/serviceIntervals.test.tsx) covers the list, with names as the catalogue has them, the blocks, Change, a car that isn't in the list, Skip, a saved draft, and the wording on the screens that show the result.

## Where a car was loaded (#1563)

[test_loaded_location](../../backend/tests_docstore/test_loaded_location.py) covers an admin's read, every dealer answer of the loading and a covering dealership, a repeated submit, an edit, broken values and the audit trail. It also sends cars from drafts: the first position stays when the car is finished somewhere else, only the dealer who owns the draft gets it, and another car in the same form doesn't, also when the save that says so failed; a draft of another dealership, a second form left open on a draft that took another car, and the next car sent after a lost answer get none of it; no draft answer and no trash entry holds it. [carLocation.test](../../mobile/__tests__/carLocation.test.ts) covers one read per car, the 100 ms limit and later tries, a device call that fails, the browser's answers and the admin wording. [submitLocation.test](../../mobile/__tests__/submitLocation.test.tsx) runs the real Submit form: a draft opened on the last step and midway, one read across a sent draft, none for an edit, a silent device that must not delay the send, a failing device, and a draft save that carries the position once it is known without a save of its own. The web header test expects `geolocation=(self)`. How accurate a real phone is can only be checked by hand.

## Moving people and correcting applications (#1612)

[test_person_move.py](../../backend/tests_docstore/test_person_move.py) reads a person's Deal outcomes, stock and VIN reports, moves them and reads again: nothing of the old dealership may answer. It also covers each refusal (nothing may change), a person without a living dealership, two moves at once, and a move racing the switch-off of the new dealership. [test_list_windows.py](../../backend/tests_docstore/test_list_windows.py) now expects a dealer's own car at another dealership to be absent from Deal outcomes; it used to expect it there.

## Development market link checks (#1672)

The hosted Linux audit job explicitly discovers [renderer tests](../../infrastructure/aws-development/autotrader/test_render.py) alongside the ordinary host suite. It pulls the pinned image, then runs [smoke.sh](../../infrastructure/aws-development/autotrader/smoke.sh) inside a disposable network namespace with a synthetic TLS origin, fresh identities and no published port. A stalled handshake must release its connection. A missing client identity, an unknown client, invalid server trust, an unexpected destination or an unavailable relay must never reach the test origin. One valid exchange must arrive exactly once. The [observer tests](../../infrastructure/aws-development/test_relay_health.py) exercise the expiry check with short and long lived certificates. The backend tests cover the external monitor with each warning independently and without a relay. The [workflow tests](../../infrastructure/aws-development/test_uptime.py) verify that certificate renewal gets its own report, identical warnings stay quiet and a subsequent failure produces a fresh notification.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-16 | #1103 | Describe the restricted database startup regression check. |
| 2026-12-16 | #1159 | Added catalogue and bubble sound checks. |
| 2026-12-16 | 3.11.1 | Test stale reruns and S3 failures in the frontend archive (#1176). |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Added technical implementation, settings, test and maintenance details |
| 2026-12-09 | 3.0 | Expanded source-level contracts, exact configuration, failure and validation details |
| 2026-12-12 | 3.1 | Added “Body panel verification” (#948). Only this section was checked. |
| 2026-12-13 | 3.2 | Updated vehicle condition checks for #965. Review limited to this section. |
| 2026-12-13 | 3.3 | Added dealer sign-in regression checks (#398). Only this section was checked. |
| 2026-12-14 | 3.4 | Added QR producer, consumer and test discovery checks (#911, #578). Review limited to mobile dependency controls. |
| 2026-12-14 | 3.5 | Updated vehicle condition checks for wheel and mechanical findings (#1012). Only this section was checked. |
| 2026-12-14 | 3.6 | Listed the recon photo submit test (#1029). Only that entry was checked. |
| 2026-12-14 | 3.7 | Documented Detailing in the vehicle condition section (#1033). Reviewed this section only. |
| 2026-12-16 | 3.8 | Web export check in the mobile job and the Vercel skip script's test (#1171). Only this section was reviewed. |
| 2026-12-16 | 3.9 | Web export check: folder-scoped diff with its tests; a blank or unreadable build command fails (second review of PR 1172). Only this section was reviewed. |
| 2026-12-16 | 3.10 | Documented retention, configuration checks and origin tests (#1174). Review limited to this section. |
| 2026-12-16 | 3.11 | Added independent policy, direct-invocation and streaming regressions (#1174). |
| 2026-12-16 | 3.12 | Exercise frontend incident confirmation across delayed polls (#1176). |
| 2026-12-16 | 3.13 | Cache and read regression checks (#1196, scoped review). |
| 2026-12-16 | 3.13.1 | Documented Cloudflare export checks (#1174). |
| 2026-12-16 | 3.14 | Development web cache checks (#1201, #1202, scoped review). |
| 2026-12-16 | 3.15 | Added offline kit and template checks (#1197). |
| 2026-12-16 | 3.16 | Web export receives EXPO_PUBLIC_WEB_SESSION_COOKIE (#71). Only this paragraph was checked. |
| 2026-12-16 | 3.17 | test_no_profit added to the inventory (#833). Only this change was checked. |
| 2026-12-16 | 3.18 | Server dependency updates (#977): `zxing-cpp` held at 3.1.0 because 3.2.2 fails a licence-disc rescue test (#1256). Only the new section was checked. |
| 2026-12-16 | 3.19 | App dependency updates (#976): what covers them, and one real disc scan after deployment (#1256). Only the new section was checked. |
| 2026-12-17 | 3.20 | Release tests cover the job token on the private repository's main tip check (#1279). Only that paragraph was checked. |
| 2026-12-17 | 3.21 | CI runs the buyer-confirmation Worker tests (#991). Only the Cloudflare Worker paragraph was checked. |
| 2026-12-17 | 3.22 | Where the heavy CI jobs run: the self-hosted runner and the `CI_RUNNER` switch. Only the new section was checked. |
