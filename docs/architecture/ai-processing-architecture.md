# AI provider control, vehicle insights and durable report processing

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference v1.0 | 2026-12-09 | source baseline [7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164).** Source review on PR #766; deployed module availability, actual values and runtime outcomes not verified. [Technical library](technical-reference.md). Source defaults are not deployment evidence.

## Recon search isolation (#1414, in review)

[Admission control](../../backend/services/ai_guard.py) assigns background pricing searches their own two concurrent slots, hourly counters and failure breaker. The global limit stays at four. Two outstanding searches leave room for two live calls when no other work is running. Image hints still use the inspection photo budget. A failed web search cannot open the live inspection breaker. Check the [isolation tests](../../backend/tests_docstore/test_recon_research.py) before rollout.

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

## Admin sign-in link failures (#323)

On the admin AI settings screen, the sign-in page link that fails to open from a tap is reported. The automatic open after starting sign-in stays silent: a blocked tab is expected and the page shows the link.

## Reading current results (#1302)

For a tyre or recall result with a current input fingerprint, read its input fields afresh. A mismatch falls through to the legacy record and report check. Report-dependent results still require their source reports. Verify that changing an input hides the old result and that a valid older fingerprint still works. Viewing a result makes no new paid request.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial source-depth module reference and acceptance criteria |
| 2026-12-16 | 1.1 | Admin sign-in link failures reported (#323). Only this section was checked. |

## Private cost dashboard · #1169

The [cost meter](../../backend/core/running_costs/tokens.py) sees SDK usage on text and disc calls through [llm_compat](../../backend/llm_compat.py). It counts actual API input, cached tokens, cache writes and output, including reported reasoning once. Unmeasured responses increment a gap counter. Subscription calls can supply a token sample for production forecasts. Commercial deployments ignore subscription fees. The request only enqueues counts. Database time no longer occupies an admission slot. A worker crash can lose the unflushed batch. The active AI settings and admission checks remain independent of this forecast. See the [running costs reference](../modules/running-costs.md) for the data flow, controls and verification steps.

## Development inspection assistance · #1350 (PR #1349 in review)

The development inspection endpoints use `OPENAI_INSPECTION_API_KEY` independently of the selected subscription or text provider. Audio-only GPT-Live-1.2 uses authenticated WebRTC and a server sideband; GPT-5.2 extracts reviewed condition proposals and assesses still-photo views. The provider safety identifier is a stable hash of the internal actor ID passed in the documented body field. The shared admission guard governs startup and text/photo calls; terminal audio duration is metered separately. A candidate waits for its semantic decision before staging; confirmed non-vehicle results reject the candidate. See [Inspection assistance](../modules/inspection-assistance.md).


Inspection uses separate atomic hourly counters in the existing ai_usage collection. Default fixed beta budgets for photo/condition requests are 90 per user, 360 per dealership and 1,800 overall; voice starts have 6/24/120 respectively. Existing text and disc quota keys and environment defaults are unchanged. At most two of the four shared in-flight request slots can be used by inspection startup/text/photo calls; ongoing WebRTC supervision retains its separate local two-session cap. No schema change or new variable. The counters count admitted attempts, not successful vehicles.


### Confirmed non-vehicle rejection (#1353, proposed)

On development phone web/PWA, new standard photo candidates stay in the bounded in-memory check queue after local quality validation, outside the accepted draft and upload staging. The dealer can continue condition work and capture other slots. A confirmed `not_vehicle` result rejects the candidate (no slot replacement, no original upload); a prior accepted image stays in place. A repeat of a rejected JPEG digest in the same form is rejected locally without another paid call, even for another slot. Exact duplicate candidates also reject before paid processing. Other angle/framing warnings, uncertain responses and provider outages remain advisory/manual fallback as before; the gate is not proof of vehicle identity and is not a server-side integrity guarantee. The normal validation refuses advancement/submission while a candidate is pending or a required slot remains empty. Draft saving includes accepted photos only. No automatic retries, no analysis of restored photos, and no changes to desktop/native or evidence capture. Device tests and provider accuracy remain unverified.

## Guided conversation and photo handoff (#1356)

The development test on 18 December showed successful voice and readiness calls but no condition extraction request. The server does not record audio or conversation content. The live configuration now requests low speech eagerness and brief, patient turn-taking; actual interruption behaviour still needs device testing. Timestamped speaker-labelled fragments are retained in memory within the current form (bounded 12,000 characters and 2,000 fragments), including dealer fragments received while the session is stopping. Guide questions provide context but cannot count as dealer observations unless confirmed. Explicitly ending for review makes one bounded extraction request for the transcript; camera/background pauses do not extract, and an explicit retry remains available. The response validates individual panel/condition rows, preserves detailing notes and returns unresolved observations rather than silently dropping malformed findings. The dealer reviews and explicitly applies new marks to the ordinary body/condition/Detailing form; existing manual assessments are not overwritten. No recording, raw logs, automatic submission or commercial activation.

In the photo stage the expected missing slot is authoritative. A recognized explicit guide request for that slot opens a mint camera/gallery modal; tapping the button is necessary for browser permission. The modal stays on the same slot while checking or after rejection, and shows the next required slot only when the form contains an accepted photo. A bounded application-generated context update informs the voice session about checking, rejection or the next view; the voice service never opens the camera or decides acceptance. If the camera backgrounds the app, existing privacy teardown stops audio and the dealer restarts explicitly. No extra photo analysis calls, paid retries or new dependencies. Provider low-eagerness and context events follow the documented Live API; live behaviour and exact cue recognition require phone verification.

The reviewed apply can add compatible new conditions to an existing part without overwriting manual repair costs, readings, notes or photos. A conflicting cost, measurement, description or all-clear is left unchanged and flagged for manual reconciliation. A dealer-edited transcript retains its original speaker labels across voice restarts. At the transcript bound the client ends voice for review rather than continuing to discard speech. Extraction output is capped at 4,000 tokens for the complete condition review, with the original quota and a single automatic call per transcript; photo checks retain their previous token limit. Source-level changes only, with actual phone and provider verification outstanding.

Review correction (#1356): opening the camera/gallery or hiding the phone stops voice without automatically extracting the growing transcript. Auto preparation is reserved for the dealer's explicit end-and-review action, finishing all required photographs, or the transcript safety bound. Reopening voice is optional; the captured conversation stays in memory, and manual Prepare remains available. A photo-context error identified by the nested provider error.client_event_id does not terminate voice. The browser sends at most 24 bounded photo context updates per session and supports straight and curly apostrophes in view requests. Compatible duplicate part findings are combined server-side, with conflicting costs/notes/measurements flagged rather than replaced.

## Natural guided inspection (#1360)

The development phone guide accepts complete, allowlisted conversational cues for navigation, section-reviewed or skipped progress, provisional spoken findings, corrections, withdrawal, damage-photo offers and a spoken recap. The low-eagerness conversation stays natural; exact cues synchronize UI best-effort and never open device hardware, certify condition or write a report by themselves. Unrecognized speech remains in the bounded speaker-separated transcript for the existing validated final extraction. A compact provisional recon panel counts each known part once, replaces corrected amounts instead of summing them, and separates spoken values from actual form costs. Completeness is a walkthrough checklist, not an all-clear; skipped and unreviewed sections remain visible and mandatory photo validation is unchanged.

An explicit damage-evidence action selects the actual part and condition. A new mark is recorded only after a successful picker result with a confirmed condition; repair costs and measurements still require review. Existing assessments remain, unused part slots are selected (maximum three), normal evidence staging is reused, and cancelled or stale auth/form results are dropped. Standard photo checks are unchanged. A manual break uses the same bounded muted peer as photo handoff; no new paid connection is initiated automatically. A replacement session receives up to 80 prior user/assistant messages within the existing 12,000-character conversation budget plus validated current section, five section statuses and next view. The backend constructs the trusted progress context itself; no client developer roles or arbitrary instructions are accepted in this input. No durable transcript/audio persistence. The explicit spoken-summary action asks the existing live session for a brief recap and then the dealer ends voice for review, or ends immediately. No additional paid extraction per cue or camera pause; only explicit end/review prepares the final validated findings. No new dependency, schema, quota or commercial activation. Real-phone speech-cue, resume and provider checks remain outstanding.

## Inspection assistant modes (#1362)

Both personalities use the same development-only audio session, authentication/tenant gates, five-minute duration, quota, photo validation, bounded in-memory conversation, final extraction and explicit Apply. Guided Inspection uses flexible natural transitions and confirmations, rather than repeated status announcements. The parser recognizes the prior cues and additional conversational equivalents, e.g. "We've covered bodywork", "Let's look at the interior next", and "I've got the left front door down for scratches". Cues remain best effort and do not certify condition or save findings. The dealer can always navigate the checklist manually.

Inspection Note-Taker is separately selected by a validated guided/notes enum in POST /api/inspection/voice. The passive voice prompt explicitly prohibits questions, stage directions, suggested checks, missing-section reminders and unsolicited photos or recaps. The app independently suppresses stage/coverage/photo cues, live guided recon and outstanding-item reminders in notes mode; it does not send next-photo or guided summary context to this personality. The dealer dictates in any order; both sides of the conversation stay collapsed. Ending voice prepares the same validated report, including specific body, mechanical, interior, tyre/rim, detailing and recon observations and corrections; ambiguous *stated* findings can be flagged for quiet optional review. Omissions remain the dealer's responsibility. Mandatory submission fields and standard photo checks still apply in the ordinary form, not as note-taker prompts. Photos and evidence remain available in that form.

Mode preference is local to the account on this device, stored with the existing storage wrapper as an enum only, shared by mounted phone Profile and inspection selectors. Default is guided; no cross-device preference sync or server schema changes. Switching is permitted before/after a voice session, not during capture or extraction; an active session retains its starting mode. Switching does not discard the in-form transcript, auto-start another session or alter form data. The phone profile setting is feature-gated, and no production activation or native/desktop inspection changes are included. The passive prompt is shorter and no extra per-turn supplier/extraction call is introduced. Real device/provider behavior remains to be verified; prior dev-only untrusted resume history and client context boundary limitations still apply.

## Guided photo result handoff (#1364)

After a camera or gallery capture the spoken guide used to receive an instruction to wait while a check was pending, followed by another instruction giving the next view. Instruction delivery does not guarantee speech, and the previous wait can remain apparent. The app now tracks the attempted required slot and uses its actual accepted form value (not the camera return, upload, or voice output) to select the next view. After capture has returned and voice is listening, the terminal accepted/rejected/cancelled outcome sends one bounded spoken commentary event, with the next required view or same-view retry; the last accepted slot announces completion. Checking remains a silent progress instruction. The camera sheet also shows the deterministic captured count and next view, and its next capture action does not require any voice acknowledgment. Rejected or pending candidates cannot advance; the existing advisory fallback, photo queue, session cap and manual break mute are unchanged. No additional photo analysis, paid session or extraction is initiated. Speaking the confirmation uses the existing live session. The Live provider documents session.commentary.append for information spoken aloud, not guaranteed playback (https://developers.openai.com/api/docs/guides/live-conversations). Its errors retain the local capture flow. This extends the existing dev-only client context limitation to client-supplied commentary; validate and control both kinds of update on the server before commercial rollout. The reported incident could not be matched to current Railway inspection request logs; the source-level defect is confirmed but actual device/provider reproduction and verification remain outstanding. Added mocked acceptance, rejection, cancel, final-photo and transport regressions. This applies to Guided Inspection only; the Note-Taker sends no photo updates.


## Quiet Note-Taker and general damage (#1366)

Owner feedback after live testing: short acknowledgments interrupted dictation at pauses, and an identified right rear rim described as damaged was presented as an unresolved subtype question. Recent Railway logs recorded successful voice start/ready and one condition extraction; no raw conversation is persisted, so exact utterances and the original provider response cannot be replayed. The Live session already uses the lowest documented speech_eagerness, low. Note-Taker treats breaths, hesitations and ordinary thinking pauses as part of the dealer's turn. It may give one short, varied acknowledgment after unmistakably long silence following new observations (a conversational target of at least 10 seconds), without repeating it during that silence. Explicit requests for acknowledgment or recap and explicit completion can receive a natural immediate reply. If uncertain it stays quiet; if interrupted it stops without resuming its interrupted response. Both reconnect summary and manual resume instruction preserve this quiet behavior. Guided voice prompt unchanged. The 10-second target is prompt guidance, not a measured or enforced silence timer: the Live voice service controls turn detection. This is not a guarantee against interruptions, and real-phone testing is required.

The existing single condition extraction preserves a nonspecific damage description on a precisely identified part in Other (e.g. right_rear_rim, Other, Damaged) rather than inventing a subtype or demanding more detail. The strict server result boundary normalizes the exact generic Damage/Damaged state only for known parts permitting Other, with no existing extra conditions or description, then runs the same schema validator. It never guesses location, cost, condition severity or diagnosis. Specific stated damage still maps to existing exact states; genuinely unknown parts and conflicts remain reviewable. Extraction prompt avoids redundant unresolved messages about an already mapped finding. Form application remains explicit. No new provider calls, sessions, dependencies, schema or production activation; ordinary validation unchanged. Regression tests cover prompt and resume policy, generic damage, unknown location, invalid costs and existing one-call deduplication.

### Natural spoken closing review

When the dealer explicitly finishes the whole inspection, the Note-Taker recaps only actual stated observations, costs and corrections, asks once if that is everything, and waits for the answer. Additions or corrections return the conversation to dictation; silence or completion of one part does not end it. On confirmation, she asks the dealer to tap **Finish and review notes**. The dealer retains the explicit session-end and Apply controls and can finish directly without a recap. No guided checklist, missing-item prompt, automatic session close or extra extraction request. Closing recap is part of the existing live conversation, so it consumes ordinary voice output within existing limits, without a new supplier call. Prompt-level behavior is not a verified live transcript; tests exercise the closing instructions and simulated transcript/app control boundary. Actual conversational delivery requires phone verification.


## Note-Taker spoken readiness (#1368)

Owner feedback after testing #1367: the passive mode did not audibly confirm that it was listening when Start listening was pressed. After successful server readiness acknowledgement, a new Note-Taker connection requests exactly one short spoken welcome through the existing session commentary event: "Hi, I'm Ava, your automotive valuation assistant. I'm listening. Take your time." A reconnect with prior conversation uses a short welcome back. It does not send the greeting if the dealer has already provided a nonblank input transcript fragment, if paused, hidden, stopped or cancelled, or if readiness fails. Repeated session-start events cannot trigger another greeting. Both personalities identify as Ava (Automotive Valuation Assistant). Guided mode introduces Ava in its first natural reply of a new inspection rather than adding an automatic startup event; the Note-Taker introduces Ava in its existing readiness event. Reconnects do not repeat the full introduction. Phone labels display Ava; the existing guided and note-taking modes, no-valuation boundary and controls remain unchanged (#1373). The listening indicator remains the authoritative connection status; speech delivery is best-effort and existing audio playback controls remain available. No new paid session, HTTP request, extraction or dependency; the greeting uses ordinary voice output and one event within the existing 24-update budget. Retain the existing development-only security boundary, natural pauses and end-of-inspection recap and explicit Finish/Apply. Mock transport and prompt regressions cover success, duplicate events, early speech, cancellation, failed readiness and guided isolation. Actual audible delivery still requires phone testing.
