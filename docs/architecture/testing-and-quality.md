# Testing and quality assurance

**Living reference — v2.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Assurance layers

```mermaid
flowchart TD
  U[Unit and compatibility tests] --> I[DB and API integration]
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

## 3. Regression evidence by domain
| Area | Backend test files (under tests_docstore) | Mobile test files (under __tests__) |
| --- | --- | --- |
| Auth/MFA | test_mfa_races, test_passkeys_mfa, test_sec05_sessions, test_session_binding | secondStep, sessionCookie, sessionDispatch, securitySettings |
| Tenancy | test_tenancy, test_dealer_groups, test_admin_staff | dealerGroups, redesignProfileScope, adminUsers |
| DB compatibility | test_docstore, test_raw_only, test_pushdown, test_projection_pushdown, test_query_indexes | — |
| Submission/cover/deal | test_api_core, test_deal_expiry, test_buy_in_lock, test_cover_decline | redesignSubmit, redesignGiveWorkflow, redesignDealOutcomes, tuQuote |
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

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |

| 2026-12-09 | 2.0 | Added technical implementation, settings, test and maintenance details |
