# Inspection assistance

## Identity and scope

TradeAPP Engineering owns inspection assistance (#1350, #1347, PR #1349, in review as of 18 December 2026). This is a source-based development beta, not deployment evidence. [Technical library](../architecture/technical-reference.md). The ordinary inspection form and Trust Report remain authoritative.

## Architecture and contracts

```mermaid
flowchart TD
  A["Phone browser or PWA"] --> B["Local photo gate"]
  B --> C["Existing upload"]
  B --> D["Advisory photo check"]
  A --> E["Explicit voice start"]
  E --> F["Authenticated inspection API"]
  E --> G["Audio-only WebRTC"]
  F --> H["Provider sideband"]
  G --> H
  H --> I["Terminal usage"]
  I --> J["Private running costs"]
  A --> K["Review transcript"]
  K --> L["Validated condition proposals"]
  L --> M["Explicit apply to draft"]
  D --> F
  K --> F
```

[Backend routes](../../backend/routes/inspection.py) reject non-development and unauthorized dealer identities. Voice accepts at most 65,536 input bytes, requires an audio-only SDP offer, returns the SDP answer, session cap and an opaque readiness ticket. Readiness is acknowledged by the same user/dealer after the frontend session-start event. The supervisor closes unacknowledged sessions at the 20-second startup deadline and caps the session at five minutes from creation. It waits for terminal usage, makes one bounded recovery attachment to the same provider session on failure, and releases the local slot. No automatic recreation of a paid session. Two local concurrent sessions; cross-worker and crash reconciliation remain unverified. The browser stops media on exit and network failure and closes the peer; closing can remain unconfirmed if the provider cannot be reached.

[Voice transport](../../mobile/src/features/submit/inspectionVoice.ts) uses microphone permission only after explicit activation. Dealer transcript review precedes condition extraction, which validates allowed part/state, explicit recon amounts and measurements. The client applies only new marks; the user retains control over submit. No automatic cover request, valuations or condition certification.

[Shared photo checks](../../mobile/src/features/submit/hooks/useStandardPhotoChecks.ts) run on new standard mobile capture candidates in either inspection mode. Local resolution, orientation, blur and exposure checks run before upload. A small binary JPEG is queued for advisory review of required angle, framing, obstruction and suitability; the original upload waits for the candidate decision, while other inspection work continues. No automatic retries or checks of restored photos, evidence photos, desktop or native semantic capture. Exact duplicate candidates are rejected locally and recent shaped results cached in memory per user/dealer. The provider path may fail without blocking ordinary inspection.

## Configuration, privacy and cost

The development API reads `OPENAI_INSPECTION_API_KEY` from Railway, independently of the subscription/text configuration. Cockpit reports presence, not validity. The key is never sent to the browser or written into the repository. No inspection raw photo, SDP or transcript is persisted by the inspection module; provider store is false. Photos and final condition information follow the existing submission pipeline on explicit dealer action. User-visible errors omit supplier names; provider safety identifier is a hash of the internal actor ID. No new schema or dependencies.

Voice uses audio-only GPT-Live-1.2, stills and extraction use GPT-5.2. [Public model pricing](https://developers.openai.com/api/docs/models/gpt-live-1.2) checked 18 December 2026: $0.05/min active audio and $0.02/min standby. The distinct video rate is not used. [Running costs](running-costs.md) stores confirmed terminal duration and missing readings separately from token usage, using the active rate as a conservative estimate if the provider reports only total seconds. Model pricing and projections are estimates, not invoices. The current book is aggregate, not a vehicle-attributed ledger.

## Verification and recovery

Contract tests: [inspection](../../backend/tests_docstore/test_inspection.py), [running costs](../../backend/tests_docstore/test_running_costs.py), [photo quality](../../mobile/__tests__/photoQuality.test.ts), [standard checks](../../mobile/__tests__/standardPhotoChecks.test.ts), [proposals](../../mobile/__tests__/guidedInspection.test.ts). No test result or live deployment is asserted here. After approval and development deployment, exercise real iOS and Android phone browsers/PWAs, local bad photos, semantic wrong-angle and duplicate photos, manual fallback, permissions, spoken corrections, network loss, lock/background and teardown, and compare terminal usage to the provider. Confirm current API project entitlement; investigate any unconfirmed closure before broader rollout. Test worker restarts and cross-worker routing. Removing the dedicated key and redeploying disables provider beta while preserving ordinary inspection and local checks. No production activation is included.


## Isolated development admission budgets

Inspection uses separate atomic hourly counters in the existing ai_usage collection. Default fixed beta budgets for photo/condition requests are 90 per user, 360 per dealership and 1,800 overall; voice starts have 6/24/120 respectively. Existing text and disc quota keys and environment defaults are unchanged. At most two of the four shared in-flight request slots can be used by inspection startup/text/photo calls; ongoing WebRTC supervision retains its separate local two-session cap. No schema change or new variable. The counters count admitted attempts, not successful vehicles.
A failed create without a returned session ID does not create a terminal usage record; ambiguous provider creation failures still require invoice reconciliation.

CI regression correction: standard local exposure rejects mean luminance below 25 when over 90% of sampled pixels are below 50. Textured dark paint remains eligible. Non-phone-web photo controls preserve the old picker argument contract. Scope tests cover quality rejection, evidence bypass and stale results. Real-device evidence is still required.

React lifecycle correction: current photo snapshots synchronize after commit, and the guide uses rendered button components rather than invoking a renderer with ref-capturing actions. Admission and quality checks are unchanged.


### Confirmed non-vehicle rejection (#1353, proposed)

On development phone web/PWA, new standard photo candidates stay in the bounded in-memory check queue after local quality validation, outside the accepted draft and upload staging. The dealer can continue condition work and capture other slots. A confirmed `not_vehicle` result rejects the candidate (no slot replacement, no original upload); a prior accepted image stays in place. A repeat of a rejected JPEG digest in the same form is rejected locally without another paid call, even for another slot. Exact duplicate candidates also reject before paid processing. Other angle/framing warnings, uncertain responses and provider outages remain advisory/manual fallback as before; the gate is not proof of vehicle identity and is not a server-side integrity guarantee. The normal validation refuses advancement/submission while a candidate is pending or a required slot remains empty. Draft saving includes accepted photos only. No automatic retries, no analysis of restored photos, and no changes to desktop/native or evidence capture. Device tests and provider accuracy remain unverified.

Review correction (#1353): a superseded request does not create a cached unavailable verdict; a later explicit retake is checked again. A completed verdict may be retained within the same form/auth scope even if the slot was replaced, so a confirmed non-vehicle digest remains blocked. No automatic retries. Each slot retains at most 24 completed distinct decisions; once full, new unverified candidates use the existing manual-review fallback, as do genuine provider outages. This is not fail-closed validation when the service cannot verify a photo. Queue work is serial (each provider request has a 32-second deadline), so rapid captures may wait for earlier candidates; other condition work remains usable. A small copy leaves the device for processing, disclosed before capture.

Confirmed non-vehicle feedback takes precedence over all advisory issues and uses fixed wording that distinguishes the rejected new candidate from any retained accepted photo. Duplicate feedback likewise identifies the rejected replacement (#1353).

### Voice startup and mobile visual correction (#1352)
The prior development static header denied microphone access even after a dealer pressed Start. Permit first-party microphone access while preserving explicit browser consent, audio-only WebRTC and existing provider-side quota/session supervision. The phone guide uses mint primary actions, gunmetal panels, inline vector artwork and progress, status for permission, connection, readiness, listening and ending, actionable safe error wording and a user-gesture playback recovery control. A browser permission promise has a 20-second bound; offer and ICE phases are bounded; startup HTTP has a 40-second bound and the existing readiness deadline. A late stream is stopped if cancelled. No provider call is made before microphone acquisition/negotiation, no automatic session retries or background recording. If the camera backgrounds the page, voice ends and the dealer can restart explicitly. A rejected required photo remains outside staging without resetting the guide. No production or subscription changes; actual provider and physical-device verification remain required.

A deliberate stop before the ready acknowledgement receives a cancellation message, not a failed-start warning. The S3 recovery shell remains microphone-disabled; its manual inspection path is unchanged. Review requires actual 390 × 844 branch-render screenshots for the closed hero, listening and photo stages alongside the design reference; these are not yet available in this environment.

## Guided conversation and photo handoff (#1356)

The development test on 18 December showed successful voice and readiness calls but no condition extraction request. The server does not record audio or conversation content. The live configuration now requests low speech eagerness and brief, patient turn-taking; actual interruption behaviour still needs device testing. Timestamped speaker-labelled fragments are retained in memory within the current form (bounded 12,000 characters and 2,000 fragments), including dealer fragments received while the session is stopping. Guide questions provide context but cannot count as dealer observations unless confirmed. Explicitly ending for review makes one bounded extraction request for the transcript; camera/background pauses do not extract, and an explicit retry remains available. The response validates individual panel/condition rows, preserves detailing notes and returns unresolved observations rather than silently dropping malformed findings. The dealer reviews and explicitly applies new marks to the ordinary body/condition/Detailing form; existing manual assessments are not overwritten. No recording, raw logs, automatic submission or commercial activation.

In the photo stage the expected missing slot is authoritative. A recognized explicit guide request for that slot opens a mint camera/gallery modal; tapping the button is necessary for browser permission. The modal stays on the same slot while checking or after rejection, and shows the next required slot only when the form contains an accepted photo. A bounded application-generated context update informs the voice session about checking, rejection or the next view; the voice service never opens the camera or decides acceptance. If the camera backgrounds the app, existing privacy teardown stops audio and the dealer restarts explicitly. No extra photo analysis calls, paid retries or new dependencies. Provider low-eagerness and context events follow the documented Live API; live behaviour and exact cue recognition require phone verification.

The reviewed apply can add compatible new conditions to an existing part without overwriting manual repair costs, readings, notes or photos. A conflicting cost, measurement, description or all-clear is left unchanged and flagged for manual reconciliation. A dealer-edited transcript retains its original speaker labels across voice restarts. At the transcript bound the client ends voice for review rather than continuing to discard speech. Extraction output is capped at 4,000 tokens for the complete condition review, with the original quota and a single automatic call per transcript; photo checks retain their previous token limit. Source-level changes only, with actual phone and provider verification outstanding.

Review correction (#1356): opening the camera/gallery or hiding the phone stops voice without automatically extracting the growing transcript. Auto preparation is reserved for the dealer's explicit end-and-review action, finishing all required photographs, or the transcript safety bound. Reopening voice is optional; the captured conversation stays in memory, and manual Prepare remains available. A photo-context error identified by the nested provider error.client_event_id does not terminate voice. The browser sends at most 24 bounded photo context updates per session and supports straight and curly apostrophes in view requests. Compatible duplicate part findings are combined server-side, with conflicting costs/notes/measurements flagged rather than replaced.

Development-only security limitation: the voice data channel permits session.instructions.append. An altered client could send arbitrary instructions, not only the intended photo-status text, and the client-side 24-update cap is not a security boundary. The existing server-issued identity, five-minute supervisor, local slots and hourly voice-start quotas bound exposure but do not enforce inspection-only content. Treat this as a development beta risk; before commercial activation require server-controlled, validated context updates (or remove this capability) and independent security review. No production permission is granted by this change.

## Guided photo voice continuity (#1358)

The owner observed successful speech and photo capture but the voice guide ended after opening the first camera. The previous visibility handler intentionally stopped voice on all hidden events, including the app's own photo picker. The guided camera/gallery action now marks a specific in-flight picker and synchronously disables all microphone audio tracks (transmits silence) and mutes remote playback before the picker opens. Only this known picker is allowed to keep the same connection while hidden, with a 60-second local pause deadline and the unchanged five-minute server session deadline. The physical microphone track may remain allocated while muted; no new recording or transcript is stored. On picker completion AND visible foreground, check the original connection and live tracks, allowing up to eight seconds for temporary ICE recovery, then restore audio. Unrelated backgrounding, auth/form change, close, expiry or terminal connection failure still stops and releases tracks. If the OS destroys the peer or ends the track, no automatic paid reconnect is made; the photo modal provides an explicit Resume voice guide action and retains findings and photo progress. Photo checks still govern advancement and background pauses do not trigger extraction. No quota, dependency, production or server changes. Mock transport and screen regressions cover muted capture, hidden completion, visible resume, same-session use, ended track and ordinary background teardown. Device verification remains outstanding.

Both sides of the conversation and editable transcript are now hidden by default in a compact Captured observations disclosure. The dealer can expand it to inspect or correct the retained text; findings, progress, actions and important warnings remain visible without streaming text. Expansion is independent of capture and does not initiate a paid request. Screen regression covers hidden conversation and recovery after a lost picker connection.
