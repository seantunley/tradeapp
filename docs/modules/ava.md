# Ava inspection tools and platform controls

## Scope

Source review for [#1639](https://github.com/seantunley/tradeapp/issues/1639) on the changes to base `cca4d1f5`. Deployment, provider entitlement, device compatibility and achievable capacity require separate verification. [Inspection assistance](inspection-assistance.md) still owns spoken observation capture and the dealer reviews the ordinary form. [Private recordings](inspection-recordings.md) retain their original access rules.

## Control and data flow

```mermaid
flowchart TD
    Admin[Admin Cockpit] -->|Change one switch with a reason| API[AVA administration]
    API --> Gate{Current operator and revision}
    Gate -->|Authorised| TX[Commit settings and audit event together]
    Gate -->|Refused| Stop[Keep previous settings]
    TX --> Settings[(Operations settings)]
    Settings -->|Five flags| App[Dealer application]
    App -->|Explicit start| Sessions[Shared admission]
    Sessions -->|Own ticket| Voice[Supervised live session]
    Settings -->|Check privileged actions| Voice
    Voice -->|Aggregate counts| Metrics[Daily usage]
    Metrics --> Admin
    App -->|Approved terminology| Terms[Private correction lookup]
    App -->|Finished audio with optional bookmarks| Media[Private recording service]
```

The [Cockpit routes](../../backend/routes/ava.py) expose `GET /api/admin/ava` to administrators. The response includes the operator indicator, switches, revision, live capacity and 30 local calendar days of aggregate usage. A dealer receives just the five switches from `GET /api/inspection/features`. Both responses use private, no-store caching. The [AVA page](../../mobile/src/features/admin-ava/AdminAvaScreen.tsx) refreshes every 30 seconds while active. It offers today, seven-day and 30-day totals. A failed refresh warns that the readings may be stale and disables changes.

A security operator with fresh strong authentication can `PATCH /api/admin/ava` with one `feature`, a boolean `enabled`, the current integer `revision` and a trimmed 5–240 character `reason`. Keep personal information out of the reason. The server locks administrative changes, confirms the operator again and checks the revision. A stale edit returns 409. A changed value and the named `ava.settings` event commit together. An audit failure aborts the edit. Repeating the current value at the current revision leaves the revision unchanged.

[Platform defaults](../../backend/core/ava_settings.py) enable all five tools when the settings row is absent. A saved row enables only explicitly true values. The [dealer client](../../mobile/src/features/ava/settings.ts) starts with the tools hidden and shares one small request between subscribers. It refreshes on session or foreground changes and once a minute while active, with a 15-second reuse window. A transient failure preserves the last switches for this sign-in. Authentication failures, unavailable endpoints and a change of sign-in hide them. Switches do not confer dealer, microphone, camera or recording access. Server-side inspection calls remain restricted to the configured development environment.

| Switch | Dealer action and result |
| --- | --- |
| `live_video` | Allow the rear camera for this session, then share it during the inspection. Ask about a visible detail and dictate the finding personally. |
| `recon_voice` | Ask about one supported repair. A recognised question can return a spoken estimate without saving a price. |
| `cross_checks` | Review discrepancies in Recon and final review. Suggestions are local, advisory and require no network request for the checks themselves. |
| `learning` | Correct a newly dictated Other item and optionally request the same suggestion next time. |
| `recording_intelligence` | Search bookmarked topics and jump to an approximate point in an authorised recording. |

## Form checks

The tyre check appears in Recon. The other checks appear on the last step of the form.

[Local comparisons](../../mobile/src/features/ava/checks.ts) skip unseen vehicles. The condition step flags a tyre marked for replacement without a recorded cost when no positive Tyres recon line exists. Final review also compares last service mileage with the odometer, checks resprays against the paint answer and asks about an Excellent rating alongside recorded damage or structural accident history. A respray alone does not establish an accident. These checks neither save changes nor block submission.

## Live capacity, privacy and price requests

[Session admission](../../backend/services/ava_sessions.py) reserves one of 128 fixed keys in `ai_usage` before provider setup. One short database transaction serialises admission. Active reservations count across workers, including those above a newly lowered cap. The default maximum is 10 active platform sessions for up to ten minutes each and four per dealership. One inspector can hold only one active session. Excess starts return 429 without queuing. The existing hourly quotas and circuit breaker also apply. No database connection stays open for the conversation.

Each slot holds digests of the inspector, acting dealership and random ticket, plus expiry, readiness and camera timing state. `POST /api/inspection/voice/ready` can reach another worker. A stale or foreign ticket cannot release a replacement slot. Closure releases the matching slot. The server renews a 60-second lease on successful supervision checks. A new start from the same sign-in asks a ready call to close before replacement. Another worker sees the request at renewal. Until release or expiry, a retry can return 429. A ready ticket can only be claimed once, including for the greeting. This bounds database admission after a crash. It cannot prove that the provider stopped billing. Check missing usage before raising limits. See [server configuration](../architecture/configuration-register.md).

[Camera sharing](../../mobile/src/features/submit/inspectionCamera.ts) negotiates at most one send-only video section, only after opt-in for that session. The client asks for camera access when the dealer presses Share camera with Ava. It requires the rear camera and checks the reported facing mode before and after server authorisation. A front-facing or unidentified camera is stopped before attachment. Capture targets 640 × 480 at six frames per second, capped at ten. The client reports the ticket and active state to `POST /api/inspection/voice/video` and waits for admission before attaching the track. Stopping releases the hardware. A camera failure leaves dictation available. Video goes to the live provider. TradeApp saves neither the video nor stills from that stream. Ordinary inspection photographs remain separate.

The ticket also belongs to the sign-in family or original legacy bearer. The server rechecks account access, acting dealership, session validity and video entitlement before delivering an answer and at 15-second intervals. A denial closes immediately. A timeout or connection failure during an established call gets one more check. Two consecutive failures close the call. Initial access must always be confirmed. See [private inspection media](../architecture/data-governance.md#ava-permissions-and-private-inspection-media-1639) for the security boundary.

[Live recon](../../backend/services/inspection_live.py) recognises a bounded set of explicit English questions from recent dealer speech when the provider requests a delegation. For example, “How much to respray the bonnet?” identifies one operation and part. A dictated amount, an ambiguous question or a visual suggestion cannot initiate an estimate through this path. A session handles up to six distinct delegations and one outstanding calculation. The service checks the switch and reloads the session and dealership before using [local recon calculation](recon-estimates.md) with research disabled. It allows three seconds for the lookup and one for reply delivery. Only the repair scope, amount and confidence go back as pricing evidence. Missing or indicative results are unavailable. The dealer chooses what to record. A provider response is never proof of vehicle condition.

## Private correction learning

[Correct an Ava item](../../mobile/src/redesign/submit/AvaCorrections.tsx) opens after a new eligible single Other condition. Only then does `POST /api/inspection/learning/suggestions` check those short descriptions in one indexed vocabulary read. Selecting a part offers a move. The [form checks](../../mobile/src/features/submit/avaLearning.ts) preserve the current cost and reject changed descriptions, readings, mixed findings, attached photos or an occupied destination. A generic destination uses a free slot in that section.

The dealer explicitly opts in before reuse. [The service](../../backend/routes/ava_learning.py) stores up to 50 mappings per signed-in user and acting dealership. It matches case and spacing variants of the exact phrase within its original part or Other category. It keeps a scoped digest and canonical target, without the raw label, price, vehicle or conversation. The digest supports equality checks and should still be treated as private. A suggestion always requires a dealer action. No model is trained or prompted with this vocabulary.

`PUT /api/inspection/learning` uses a revision and the dealership write guard to approve, replace or forget a match, or clear the vocabulary. A conflicting revision or full vocabulary returns 409. The dealer can reopen the control to refresh. Governance records the action and revision, with the fingerprint map masked. A saved correction failure leaves the form editable.

## Usage, recovery and verification

The Cockpit page and mobile guided inspection load on demand. In local web exports against base `cca4d1f5`, gzip level 6, the shared web chunk moved from 552,305 to 545,901 bytes. The entry chunk grew by two bytes and the Submit chunk grew by 834 bytes. Opening the phone guide now needs a 13,669-byte chunk on first use. The dashboard chunk is 3,058 bytes. These are local build sizes measured with the same dependencies and compression settings. They do not measure mobile network latency or provider capacity.

[Daily counters](../../backend/services/ava_metrics.py) coalesce allowed numeric fields per worker into one settings row per South African day. They count starts, failures, platform and dealership capacity refusals, restart requests, missed checks and resulting stops, duplicate attempts, duration coverage, estimated video time, pricing requests and results, recording uploads, indexes and saved corrections. They contain no session text or vehicle identifiers. The read window is 30 days. Missing or uncertain writes can undercount usage. A process exit may lose buffered events. Dashboard estimates are operational readings. Reconcile charges against [running costs](running-costs.md) and provider evidence.

In production the admin dashboard remains available even when the voice service is disabled. The live gauge warns at 80% and shows full capacity at 100%. Each admission records peak reserved slots using a daily maximum across workers, including setup. Check today, seven days and 30 days. Investigate platform refusals separately from the dealership limit. Review interrupted checks, forced stops, setup failures and incomplete metering before increasing capacity. Switch changes and quota rows remain audited. Slot renewals and daily aggregates are operational records.

At the configured estimates, ten minutes of continuous audio costs USD 0.50, or USD 0.70 with ten minutes of video. Ten fully occupied slots project to USD 30 or USD 42 per hour respectively. These estimates exclude text, storage and other charges. Hourly start quotas still apply. Production voice activation requires a separate rollout decision.

No new table or provider credential is required. Deploy the API before clients that send indexed audio. Disable affected tools and let active sessions drain before rolling back. Retain stored clips and approval history. Verify a stale administrative revision, a failed audit write, simultaneous starts across workers, late camera permission, a switched dealership and a legacy audio clip. Automated coverage includes [platform controls](../../backend/tests_docstore/test_ava_platform.py), [live price requests](../../backend/tests_docstore/test_inspection_live.py), [private corrections](../../backend/tests_docstore/test_ava_learning.py) and [topic navigation](../../mobile/__tests__/recordingTopics.test.tsx). These checks do not establish real-device performance or a hosted load limit.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
