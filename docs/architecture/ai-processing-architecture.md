# AI provider control, vehicle insights and durable report processing

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference v1.0 | 2026-12-09 | source baseline [7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164).** Source review on PR #766; deployed module availability, actual values and runtime outcomes not verified. [Technical library](technical-reference.md). Source defaults are not deployment evidence.

## 1. Scope and source-defined provider architecture

AI tools in this baseline support market analysis, tyre estimates, vehicle insights (including recalls), advertising copy and separate vision disc reading. These are application capabilities, not autonomous trading or authoritative valuations/recall confirmations. [submission_ai.py](../../backend/routes/submission_ai.py), [ai_settings.py](../../backend/services/ai_settings.py), [ai_guard.py](../../backend/services/ai_guard.py), [ai_schemas.py](../../backend/services/ai_schemas.py), [admin_ai.py](../../backend/routes/admin_ai.py), [report_ai.py](../../backend/routes/report_ai.py).

```mermaid
flowchart TD
 C[Owner or admin] --> A[AI feature route]
 R[Completed ownership report] --> J[(Durable report_ai_jobs)]
 J --> A
 A --> F[Input fingerprint and current authorization]
 F --> Q[Result claim when applicable]
 Q --> G[Quota and provider breaker]
 G --> P[Configured provider adapter]
 P --> S[Strict result schema]
 S --> W[Locked authorization and freshness recheck]
 W --> D[(Submission result and estimate history)]
 X[Admin AI cockpit] --> Y[(Encrypted provider settings)]
 Y --> P
```

| Provider selector | Integration boundary |
| --- | --- |
| openai_api | Source default, configured OPENAI_API_KEY, per-token API |
| anthropic_api | Admin-configured encrypted key and model, or configured credentials per adapter |
| chatgpt | Source-supported personal testing connection only; never enabled on commercial APP_ENV production + APP_STAGE production, irrespective of switch |
| Vision | Gemini/Google API key, separate model and scan concurrency; not the text provider selector |

Model strings in code are configuration options, not independent confirmation of vendor model availability. Do not store subscription access/refresh tokens in repo, disclose authorization URLs or automate provider sign-in beyond supported terms. Verify actual provider/model/config and permitted commercial use separately. No external service invoked in documentation review.

## 2. Control plane and secret handling

ai_settings id=ai fields provider, models per provider, anthropic api_key_enc/last4/set_at/set_by_email, revision, generation, chatgpt connection account_id/email/plan/connected_at/expires_at/state/generation/token_enc, chatgpt_login transient flow. revision optimistic update prevents two admins silently overwriting provider/model choice, stale409; generation fences stale sign-in/renewal completion and prevents resaving disconnected tokens. AI_TOKEN_ENCRYPTION_KEY comma-separated Fernet keys via MultiFernet; first used for new encryption, old keys decrypt. Required explicit key in APP_ENV production; local fallback derives from JWT secret, not a commercial secret-storage design. AI_CHATGPT_SUBSCRIPTION default allowed outside commercial combination unless off/0/false/no; no bypass for commercial service. OPENAI_API_KEY and AI token key names must be separately managed; actual values unknown.

Admin routes under /api/admin/ai: GET root status; PUT settings; GET models; POST chatgpt/start, complete, cancel, disconnect, retry-revoke; PUT anthropic/key; POST anthropic/remove. Router admin dependency and no-store; operator actions require operator and recent strong auth, complete uses operator_any_age plus flow binding to original admin/session. Admin status returns safe connection state and last4, never token/key ciphertext. See [admin AI UI](../../mobile/src/features/admin-ai/AdminAiScreen.tsx), [chatgpt_auth](../../backend/services/chatgpt_auth.py), [chatgpt_tokens](../../backend/services/chatgpt_tokens.py), [anthropic_client](../../backend/services/anthropic_client.py). Preserve revision and generation fences during any new provider adapter. Recovery reconnects authorized credentials rather than restoring invalid sessions; key rotation needs old decryption generation until cleanup verified.

### Stored credential recovery (14 December 2026, #362)

`services/ai_settings.py` distinguishes an absent credential from a stored value that fails authentication. The administrator status can report an unreadable connection. A failed read cannot silently empty a revocation queue. The database maintenance command checks the stored API credential, connected access and refresh pair, pending sign-in and outstanding revocations together. It preserves the original authenticated JSON bytes, revision counters, leases and unrelated preferences. No external request or new sign-in is needed for verification.

## 3. Admission, budgets and output contracts

| Setting / limit | Default / scope |
| --- | --- |
| AI_LIMIT_USER_HOUR | 30 |
| AI_LIMIT_DEALERSHIP_HOUR | 120 |
| AI_LIMIT_TOTAL_HOUR | 600 |
| MAX_IN_FLIGHT | 4 per process, no wait queue |
| BREAK_AFTER / BREAK_SEC | 5 provider failures, 120s pause |
| MAX_PAUSE_SEC | 900s cap provider retry-after |
| KEEP_HOURS | 48, opportunistic prune |
| AI_REFRESH_COOLDOWN_SEC | 600s for matching dealer result; admin may regenerate |
| CALL_DEADLINE_S / CLAIM_S | 240s / 300s on per-result claim paths |
| MARKET_ESTIMATE_MAX_AGE_DAYS / HISTORY_KEEP | 30 days / 10 prior estimates |
| MAX_REPORTS | 200 report input bound |

ai_usage id scope:key:UTC-hour, n, scope,hour. _reserve increments user/dealership/overall counters in one transaction, any limit refusal rolls all back. Accepted attempts count even provider failure; calls refused by breaker or process slot do not reserve quota. Breaker provider state and in-flight counter local, not distributed; shared DB quotas across replicas. Provider 429 opens bounded Retry-After pause, successes do not clear active pause. No guarantee quotas map to actual token cost or external charged amounts. Text AI tools require owner (or admin), not blind cover agent. Inputs are vehicle data/market values/specs and selected reports, treated as untrusted data via system guard; prompt instructions do not guarantee prompt-injection immunity. Validate output JSON object against purpose-specific exact field/type/range/length schema, required/nonempty fields; invalid502 and no result save. Market estimate range source bounds R1,000–R50,000,000; do not mistake estimate for accepted TU quote. See [ai_schemas.py](../../backend/services/ai_schemas.py). Provider errors should use own safe wording, no echo of input.

| Route under /api | Result |
| --- | --- |
| POST /submissions/{id}/market-analysis | Market estimates and context; owner/admin |
| POST /submissions/{id}/tyre-estimate | Estimated tyre costs; result claim |
| POST /submissions/{id}/vehicle-insights | Vehicle/recall insights; result claim |
| POST /submissions/{id}/ad-blurb | Advertising text |
| GET /admin/submissions/{id}/market-estimates | Admin previous estimate history |

Results include input_fp, prompt_version, generated_at and provider provenance where defined; _result_fp purpose-specific selected inputs, delivered reports and prompt version, current_ai_results hides stale data. For matching fingerprint and prompt, dealer may reuse cached result under 600s; admin regeneration exception. Market estimates marked aged after30d and previous history retained max10. Result schema is per-purpose, not a generic LLM answer; update schema/test whenever new fields added.

## 4. Claim and stale-result protection

```mermaid
sequenceDiagram
 participant A as Authorized user or report job
 participant C as Result claim
 participant P as Provider
 participant D as Database
 A->>D: Check owner and current result inputs
 A->>C: Insert car:result claim or CAS expired
 alt Claim held
   C-->>A: 409 already being made
 else Claim owned
   A->>P: Admitted paid call
   P-->>A: Structured output
   A->>D: Lock user then submission and re-evaluate
   D->>D: Compare session, scope, fingerprint and fence
   alt Inputs and access still current
     D-->>A: Commit result
   else Changed or revoked
     D-->>A: Refuse stale save
   end
   A->>C: Release matching token
 end
```

ai_result_claims _id and id=car:result, token, until epoch; insert unique _id then CAS expired takeover. _one_at_a_time used for tyre and vehicle-insights, including job and user button. Do not assert every AI route uses same claim. Deadline covers call and save, timeout504, finally deletes only own token; external provider could charge even if local cancellation occurred. _store locks current user and submission, verifies account/home and session epoch, resolves current group scope, reads current input reports and fingerprint, rejects result if replaced order or newer generation. This is stale-save protection, not exactly-once external charge. Do not blindly retry timed-out paid calls.

## 5. Durable ownership report job

report_ai_jobs id/_id=submission_id:client_guid, submission_id, client_guid, status pending/done/failed, attempts, next_at, lease_token, lease_until, created_at, done_at/failed_at, last_error. Enqueue inside callback transaction via savepoint, duplicate _id ignored, after_commit wake; no report application without intended job if caller couples them. Drain due pending sorted next_at, batch10, CAS token and lease, lease600s, increment attempts on claim. Sequential tyre_estimate then vehicle_insights, each shared claim, guard checks current completed order, current authorizing user, current matching result and fence; skip already current results. Max4 claims, FINAL401/403/404 fail; otherwise backoff60×2^(attempt-1) capped3600s, token-fenced result update. Every60s normal, economy wake until due. Job crash consumes attempt; external calls may be charged before save. Failed job logged, manual tools remain available.

```mermaid
stateDiagram-v2
 [*] --> Pending: Ownership report commit
 Pending --> Claimed: Due and lease CAS
 Claimed --> Done: Current results handled
 Claimed --> Pending: Retry or expired lease
 Claimed --> Failed: Permanent refusal or attempts exhausted
 Done --> [*]
 Failed --> [*]
```

Done means worker returned successfully (possibly skipped already-current or no longer-needed work); does not imply both results are newly generated. Recovery reconcile actual report order and current result before replay, disable real external calls in restore drill.

## 6. Operations, governance and verification

Inspect app operator status, provider breaker and quota, job lease/attempts/last_error, source fingerprint and current report, authorization and schema refusal. Do not bypass provider breaker or repeated billing through blind retries. Separate source-generated AI content from verified supplier data in UI/reports. Review approved input data, retention, vendor processing location and output safety before new purposes; no direct evidence of vendor retention settings. Test [test_ai_hardening.py](../../backend/tests_docstore/test_ai_hardening.py), [test_ai_provider.py](../../backend/tests_docstore/test_ai_provider.py), [test_ai_prompt_inputs.py](../../backend/tests_docstore/test_ai_prompt_inputs.py), [test_ai_sdk_contract.py](../../backend/tests_docstore/test_ai_sdk_contract.py), [test_report_ai.py](../../backend/tests_docstore/test_report_ai.py): wrong owner, revoked session, edited input/report, invalid schema, quota concurrency and rollback, breaker and provider errors, duplicate job/claim, failed lease, stale order, commercial subscription refused, token revocation and redaction. Source inventory only, no new tests or paid calls executed. See [integrations](integrations-architecture.md), [background](background-processing.md), [security](security-architecture.md), [reporting](reporting-architecture.md), [governance](data-governance.md).

## Photo view check (#1036)

[photo_view.py](../../backend/services/photo_view.py) asks the text provider chosen in the cockpit which view of the car one uploaded photo shows. It runs only with `PHOTO_VIEW_CHECK=record` and only records the answer: no photo moves and no dealer sees a result.

| Rule | How |
| --- | --- |
| One check per photo | A row keyed by the display copy's content hash is inserted before anything is sent. A failed check is not repeated |
| What is sent | A 640 px JPEG made from pixels, and fixed text. No metadata, name, reference or dealership. A number plate in the photo stays visible |
| Agreed answer | `view`, `front_points` and `usable`, each from a fixed list. Anything else is a failed check |
| Limits | 120 photo checks per user per hour, counted apart from that user's other requests. They share `AI_LIMIT_TOTAL_HOUR` and the provider pause. One runs at a time, for at most 30 seconds |
| ChatGPT subscription | Takes pictures for this purpose only (`SUBSCRIPTION_IMAGES`), and only where the subscription is allowed at all. The commercial service always refuses it |

Measured on 14 December 2026 with 100 stored photos, judged by eye: all 23 badly filed photos were found and none of the other 77 was flagged. The request had been corrected on those same photos, so new photos must confirm it before any photo is moved automatically.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial source-depth module reference and acceptance criteria |
| 2026-12-14 | 1.1 | Added “Photo view check (#1036)”. Only this section was checked. |
