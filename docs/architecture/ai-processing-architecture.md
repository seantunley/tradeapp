# AI provider control, vehicle insights and durable report processing

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference v1.0 | 2026-12-09 | source baseline [7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164).** Source review on PR #766; deployed module availability, actual values and runtime outcomes not verified. [Technical library](technical-reference.md). Source defaults are not deployment evidence.

## Give Cover tyre and recall checks (#1454)

[Result validation](../../backend/routes/submission_ai.py) can use the same fresh vehicle snapshot as the [Give Cover detail](../../backend/routes/cover.py) when the database projection includes every tyre and recall input. It still recalculates each fingerprint. An incomplete projection requires the separate lookup. Market estimates, older fingerprints and mismatches retain the full validation path. [Tests](../../backend/tests_docstore/test_cover_opening.py) change mileage and tyre condition separately and check that only the affected result disappears.

## Recon search isolation (#1414)

[Admission control](../../backend/services/ai_guard.py) assigns background pricing searches their own two concurrent slots, hourly counters and failure breaker. The short-request limit stays at four. Two outstanding searches leave room for two photo or extraction calls when no other work is running. Image hints still use the inspection photo budget. A failed web search cannot open the live inspection breaker. Check the [isolation tests](../../backend/tests_docstore/test_recon_research.py) before rollout.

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

Results include input_fp, prompt_version, generated_at and provider provenance where defined; _result_fp purpose-specific selected inputs, delivered reports and prompt version, current_ai_results hides stale data. The input covers the car's ownership report in its sealed form, so a new encryption key would make every result look out of date. Code that seals a report again therefore gives the current results their new input_fp, for a live car, a car in the trash and one being restored (#1499, `cartrust_files.restamp_resealed` and `restamp_trashed`). A result that was already out of date stays so, and nothing is made or paid for again. For matching fingerprint and prompt, dealer may reuse cached result under 600s; admin regeneration exception. Market estimates marked aged after30d and previous history retained max10. Result schema is per-purpose, not a generic LLM answer; update schema/test whenever new fields added.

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

ai_result_claims _id and id=car:result, token, until epoch; insert unique _id then CAS expired takeover. _one_at_a_time used for tyre and vehicle-insights, including job and user button, and since #1499 for market-analysis and ad-blurb, so two people pressing at once cause one paid call and the second gets 409 at once. The recon and inspection tools have guards of their own. Deadline covers call and save, timeout504, finally deletes only own token; external provider could charge even if local cancellation occurred. _store locks current user and submission, verifies account/home and session epoch, resolves current group scope, reads current input reports and fingerprint, rejects result if replaced order or newer generation. This is stale-save protection, not exactly-once external charge. Do not blindly retry timed-out paid calls.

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

### Made only when picked (#1479)

The ownership callback no longer enqueues this job. Since 23 December 2026 the owner's rule is that the tyre estimate and recall check, the Trust Report's "Tyres and recall analysis", is made only when the dealer picks it in the Trust Report builder.

- `report_ai.request(car, actor)` inserts one row per car, `<car>:picked`, with `client_guid` empty and the picking dealer as `ordered_by_id` and `ordered_by_role`. The row ID is the claim, so two requests make one job.
- A failed or finished row is restarted by one compare-and-set on its status. A pending one is left alone and its status returned. A restarted job makes only a result that is no longer current, so nothing is paid for twice.
- The same drain, lease, attempts and backoff run it. The guard checks the picking dealer's current access, not an order, and a removed car fails the job.
- **Reused only while current.** The pick list counts the two results only while each one's `input_fp` matches the car's present details (`submission_ai.analysis_current`), the same rule that decides what the PDF prints. When the derivative, year, mileage or tyre condition changes, the analysis is offered again. The check uses the fields the pick list already reads. Only a result from before per-field fingerprints (prompt version 6 or older) needs the whole car.
- At delivery both results are checked again, with the car's row locked. If the car changed while they were made, the job goes back to pending with the normal back-off, and nothing is delivered or charged.
- At delivery, one transaction under the job's lease does three things: marks the job done, adds `tyres` to the car's `trust_report_sections` and charges `tyres_recall` (`capture.record("tyres:<car>", …)`). It charges only while billing is on, and never for an admin. A car whose Trust Report already has the analysis is not charged again when it is remade (`charge` on the job row). That includes cars from before the pick list.
- When the dealer edits the car, a pending job moves to the new version as `<new car>:picked`, and finished results move with the car while its VIN is unchanged (#1499). An edit waits (423) while a job holds its lease. The charge keeps the key of the version the reports were first bought on.
- Rows queued by ownership reports before this change still run as before, with no charge. Cars that already have both results keep them, and a later pick reuses them without a paid call while they are current.

## 6. Operations, governance and verification

Inspect app operator status, provider breaker and quota, job lease/attempts/last_error, source fingerprint and current report, authorization and schema refusal. Do not bypass provider breaker or repeated billing through blind retries. Separate source-generated AI content from verified supplier data in UI/reports. Review approved input data, retention, vendor processing location and output safety before new purposes; no direct evidence of vendor retention settings. Test [test_ai_hardening.py](../../backend/tests_docstore/test_ai_hardening.py), [test_ai_provider.py](../../backend/tests_docstore/test_ai_provider.py), [test_ai_prompt_inputs.py](../../backend/tests_docstore/test_ai_prompt_inputs.py), [test_ai_sdk_contract.py](../../backend/tests_docstore/test_ai_sdk_contract.py), [test_report_ai.py](../../backend/tests_docstore/test_report_ai.py): wrong owner, revoked session, edited input/report, invalid schema, quota concurrency and rollback, breaker and provider errors, duplicate job/claim, failed lease, stale order, commercial subscription refused, token revocation and redaction. Source inventory only, no new tests or paid calls executed. See [integrations](integrations-architecture.md), [background](background-processing.md), [security](security-architecture.md), [reporting](reporting-architecture.md), [governance](data-governance.md).

## Admin sign-in link failures (#323)

The settings screen says whose requests the ChatGPT subscription serves: every user's, on the connected administrator's plan, for testing. It used to say that administrator's own requests only. A refresh that fails says that the settings shown may be out of date (#1499).

On the admin AI settings screen, the sign-in page link that fails to open from a tap is reported. The automatic open after starting sign-in stays silent: a blocked tab is expected and the page shows the link.

## Reading current results (#1302)

For a tyre or recall result with a current input fingerprint, read its input fields afresh. A mismatch falls through to the legacy record and report check. Report-dependent results still require their source reports. Verify that changing an input hides the old result and that a valid older fingerprint still works. Viewing a result makes no new paid request. The list photo and its revision (`thumbnail_rev`, #1459) are no inputs, so making a list photo again never makes a result look out of date or paid for again.

## Fewer database round trips (#1444)

Opening a car checks whether its stored results are still current. That check now uses the car the request has just read, and reads it again only when the request itself changed the car's market values. The reports the results are checked against are one statement instead of six ([submission_ai](../../backend/routes/submission_ai.py)). When results are made, what they are made from and what they cost are unchanged.

## After the UX check of 25 December 2026 (#1536)

The cockpit's AI screen shows its dates in the cockpit's one style, such as "5 Dec 2026, 11:24", from [dates.ts](../../mobile/src/features/admin-shell/dates.ts). Providers, prompts and jobs are unchanged.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial source-depth module reference and acceptance criteria |
| 2026-12-16 | 1.1 | Admin sign-in link failures reported (#323). Only this section was checked. |

## Private cost dashboard · #1169

The [cost meter](../../backend/core/running_costs/tokens.py) sees SDK usage on text and disc calls through [llm_compat](../../backend/llm_compat.py). It counts actual API input, cached tokens, cache writes and output, including reported reasoning once. Unmeasured responses increment a gap counter. Subscription calls can supply a token sample for production forecasts. Commercial deployments ignore subscription fees. The request only enqueues counts. Database time no longer occupies an admission slot. A worker crash can lose the unflushed batch. The active AI settings and admission checks remain independent of this forecast. See the [running costs reference](../modules/running-costs.md) for the data flow, controls and verification steps.

## Development inspection assistance (#1450)

The [inspection language policy](../../backend/services/inspection_languages.py) asks the live model to follow the dealer's language, including mixed English and Afrikaans, in guided and passive conversations (#1556). On reconnect, the last clear dealer language comes from bounded prior turns. Translation into English shares the existing final extraction call. The server checks free wording after normalisation, including recovered legacy descriptions. A term outside the workshop vocabulary requires manual review. The [dealer's settings](../../backend/services/inspection_preferences.py) can supply the starting language, pace, detail and an optional greeting name (#1634). The greeting and vehicle labels travel as untrusted user data, separate from server instructions. New sessions wait for speech. The guide can clarify ambiguity and report progress on request. Dictation remains passive. The extractor ignores introductions and groups repeated findings. No separate classifier or translation request is added.

The [inspection routes](../../backend/routes/inspection.py) use a dedicated development credential. GPT-Live-1.2 carries the audio conversation over WebRTC. The server sideband supervises closure and usage. Guided mode addresses the next area of the vehicle, while Note-Taker follows the dealer’s order. Neither mode requires a spoken review. Dealers can opt into live camera sharing separately. Camera advice and spoken price estimates are excluded from the instructions for recording confirmed findings.

On finish, GPT-5.2 receives minimised transcript text for structured extraction. The server constrains permitted marks and states, normalises accessories on known panels and allocates labelled Other slots for unfamiliar items. User statements are untrusted data. Assistant suggestions alone cannot authorise a mark. Deterministic checks reject unsupported prices, duplicate conflicts and safety certification. The normal form remains editable. Refer to [inspection mapping](../modules/inspection-assistance.md) for the failure path.

[Private audio](../modules/inspection-recordings.md) is stored independently. Playback does not reopen a session or call an extraction provider. Separate still-image checks run on standard camera captures. Their usage is distinct from condition text processing and voice duration.


Hourly limits count admitted attempts in `ai_usage`. Photo and condition work allows 90 starts per user, 360 per dealership and 1,800 overall. Voice allows 6, 24 and 120 respectively. Photo and condition requests can use two of the four short-request slots. [Live admission](../../backend/services/ava_sessions.py) uses separate shared reservations across workers.

[Private corrections](../../backend/routes/ava_learning.py) match a short Other description and source part within one inspector and dealership. The server stores a digest and a bounded target ID. Reuse requires explicit selection. These phrases never become shared prompts or model training data.


### Confirmed non-vehicle rejection (#1353, proposed)

On development phone web/PWA, new standard photo candidates stay in the bounded in-memory check queue after local quality validation, outside the accepted draft and upload staging. The dealer can continue condition work and capture other slots. A confirmed `not_vehicle` result rejects the candidate (no slot replacement, no original upload); a prior accepted image stays in place. A repeat of a rejected JPEG digest in the same form is rejected locally without another paid call, even for another slot. Exact duplicate candidates also reject before paid processing. Other angle/framing warnings, uncertain responses and provider outages remain advisory/manual fallback as before; the gate is not proof of vehicle identity and is not a server-side integrity guarantee. The normal validation refuses advancement/submission while a candidate is pending or a required slot remains empty. Draft saving includes accepted photos only. No automatic retries, no analysis of restored photos, and no changes to desktop/native or evidence capture. Device tests and provider accuracy remain unverified.
