# Inspection assistance

## Identity and scope

TradeAPP Engineering owns the development inspection assistant (#1350, #1450). This reference describes source behaviour. [Technical library](../architecture/technical-reference.md). The ordinary inspection form remains the dealer’s source of truth. The [private recording](inspection-recordings.md) is a separate playback copy.

## Optional recon hints (#1414)

An explicit [repair hint](../../mobile/src/redesign/submit/ReconPhotoHint.tsx) sends a resized binary JPEG of the selected panel photo. The shared [web image helper](../../mobile/src/features/submit/standardPhotoChecks.ts) retains the existing defaults for inspection checks. A hint uses a separate 768 pixel limit. Gallery uploads remain independent of the optional action. The inspection photo and condition pool keeps two concurrent slots while background price searches have separate admission and failure controls.

## Architecture and contracts

```mermaid
flowchart TD
  A[Recon form] --> P{Voice enabled}
  P -->|Yes| Q[Read device mode and refresh account in parallel]
  Q --> B[Choose mode on closed card]
  B --> R[Keep chosen mode through recording notice]
  B -->|New choice or retry| Y[Save mode in background]
  R --> T[Explicit start and voice ticket]
  P -->|No| S[Manual inspection]
  T --> U{Fresh session ready}
  U -->|Yes| V[Claim daily greeting on account]
  U -->|Resume| W[Keep current section]
  V --> X[Wait for speech]
  W --> X
  X --> C[Guided walkthrough]
  X --> D[Note-Taker]
  C --> M[Follow dealer language and switches]
  D --> M
  M --> E[Explicit finish]
  E --> F[Extract English dealer findings once]
  F --> G[Validate wording, marks and prices]
  G --> H[Merge into editable form]
  C --> I[Private audio capture]
  D --> I
  I --> J[Attach saved clip to this vehicle]
  A --> K[Separate photo controls]
  K --> L[Normal photo workflow]
```

The development [inspection API](../../backend/routes/inspection.py) requires active dealers to select one dealership for voice, photos and extraction. Account preferences also work in All dealerships and apply only to the signed-in dealer. An explicit [start](../../mobile/src/redesign/submit/GuidedInspection.tsx) requests microphone access. The audio offer with an optional send-only video section is limited to 60,000 characters within a 131,072-byte request. A server-side supervisor attaches to the session. The response carries the answer, a duration cap and an opaque readiness ticket. The browser acknowledges the ticket for the same dealer after the session-start event. Unacknowledged sessions have a 20-second deadline. A session lasts at most ten minutes from creation. The supervisor waits for terminal usage and allows one recovery attachment to the same session. It cannot guarantee closure after a process crash.

## Dealer-led starts (#1634)

[Profile](../../mobile/src/redesign/profile/InspectionAssistantSetting.tsx) lets a dealer choose a first name, a one-word nickname or no spoken name, the starting language, pace and confirmation detail. Guided and Note-Taker modes share a [preference store](../../mobile/src/features/submit/inspectionModePreference.ts). Recon reads the app configuration each time the card appears. The closed card shows “Checking availability…” while it waits. The dealer can choose a mode before opening the recording notice. Opening the notice keeps that mode for the session. If a retry or restored form opens it before settings are available, it keeps the first usable mode once voice is enabled.

The device read allows up to 500 ms before falling back to Guided. A saved account mode takes precedence when it arrives, unless the dealer has already made a choice. The account read runs in parallel with a three-second timeout. Writes time out after eight seconds. A mode save runs in the background and never blocks starting the session. Tapping the saved mode again skips the write. A device-only choice can still be saved. A failed mode save leaves the choice available across form steps until a successful retry or an authentication change. Other edits require Save. If the account read fails, Profile keeps the mode selector and offers a separate retry for greeting and voice settings. [Screen tests](../../mobile/__tests__/inspectionPreferenceScreens.test.tsx) exercise both screens with the shared store, including delayed replies.

[Session settings](../../backend/services/inspection_preferences.py) use the authenticated dealer, never a name from the voice request. The voice service receives the selected greeting name and optional year registered, make and model as a separate user message. These labels carry no instruction authority. A spoken name can occur in the private recording and transcript. The notice explains this before recording. No derivative, registration, VIN or report lookup is needed. Dealer speech can still contain identifying details. The account retains choices and the last start date, without a vehicle or conversation history.

A fresh personalised session claims the local date at ticket acknowledgement. The conditional user update covers concurrent devices and dealerships. Before 12:00 in South Africa the salutation is “Good morning”, from 12:00 “Good afternoon” and from 18:00 “Good evening”. Later starts use “Hi”. A failed date write or two-second timeout also falls back to “Hi” and logs a generic warning. The browser sends the time-specific variation silently before enabling audio input. The day counts even if the dealer dictates immediately or disconnects after acknowledgement. Reopening retained notes supplies bounded history and skips the claim.

Test a greeting, then a second start on another device with the same account. Test immediate dictation, a missing first name and the no-name choice. In guided mode ask what remains, correct a side, quote “two and a half grand” for a repair and request a read-back. Check for one R2,500 line on the corrected part. A noisy or conflicting statement can prompt one short question. Note-Taker leaves dictation uninterrupted. These are model instructions, so check spoken behaviour on real phones before rollout. The existing validation and dealer review remain necessary.

## Language and report checks (#1556)

Submit and the API reject a remaining “Check description” number in any description or detailing note, including a panel-prefixed accessory. Drafts preserve these entries. Correct the wording in the form before submitting. An Other finding on a tyre exposes the description field without changing the tread or cost. A second dictation that cannot identify an existing named item keeps the first entry intact and shows the proposed amount under Captured observations for review.

Common workshop terms are checked first. The API also uses a [local word index](../../backend/scripts/build_inspection_words.py) generated offline from the English SCOWL dictionary and the bundled vehicle catalogue's makes and models. The modified dictionary's [licence and attribution](../../backend/services/inspection_words.LICENSE) accompany the compressed index. To refresh it, run `python backend/scripts/build_inspection_words.py` with the pinned Hunspell input files and review the regenerated data. The API loads the index when first needed and reuses it (about 9 MB per process after loading). No word lookup sends dealer text elsewhere.

Shared English and Afrikaans words such as “glad” in “Band is glad” can hide untranslated text. The API asks the dealer to check these descriptions and keeps the price. Ordinary English such as “Bull bars bent” stays intact. The vocabulary check recognises doesn’t, won’t, isn’t, don’t, can’t and hasn’t with straight or curly apostrophes. It preserves the original English wording and still checks the rest of the description. It cannot distinguish every word shared between languages or verify the meaning of a translation.

Both modes ask Ava to follow the dealer's last clear language or mix. The targets are English, Afrikaans, isiZulu, isiXhosa, isiNdebele, Sepedi, Sesotho, Setswana, siSwati, Tshivenda and Xitsonga. A borrowed car part name or a short answer need not change the conversation. Automatic mode starts in English without language evidence. An explicit starting language applies to an ambiguous opening. Resume uses the form's recent turns. The recording and transcript stay in the original languages.

The [language rules](../../backend/services/inspection_languages.py) supply the same short section and finish phrases to the session and browser. Only complete guide statements can trigger these controls. If a paraphrase is missed, select the section or tap Finish. Live finding previews still depend on recognised English confirmations. Final extraction uses the conversation even if a preview was missed.

The extractor translates into English during the existing request. The server checks free descriptions after resolving aliases and fallback labels. If wording cannot be verified, a numbered English reminder replaces that field. The form keeps valid conditions, prices and tread readings. The fixed choices it fills are in [options.ts](../../mobile/src/features/submit/options.ts); the retired Extras fitted list is no longer one of them (#1586). The dealer can check captured observations and edit the description. The screen counts these entries separately from observations that could not be added. Two different reminders still count separately even if they have the same English wording.

Before rollout, have fluent speakers test each language in both modes on a phone. Check accents, noisy forecourts, switching languages, interruptions, a skipped section and an explicit finish. Try “Die boot badge is weg, R700”, then “No, maak dit nine fifty”. Expect a single missing badge on the boot at R950. Withdraw it and check that it disappears. Confirm no repair is recorded for “geen duik nie”. The automated checks use simulated responses and do not establish spoken accuracy.

## One finish, one editable form (#1450)

The [voice connection](../../mobile/src/features/submit/inspectionVoice.ts) uses the selected mode for the session. Both modes wait for the dealer to greet Ava or begin observations. The guided sequence has five sections – bodywork, interior, tyres and rims, mechanical and detailing. Skipping a section records progress only. The guide never certifies an untested section. Note-Taker leaves the order to the dealer. A pause in speech is not a finish instruction. The optional acknowledgment after a long silence is prompt guidance, with no guaranteed timing.

A tap on Finish or the closing cue after an explicit request to end the inspection stops the session. Both modes skip the spoken recap, approval of the transcript and separate Apply step. Guide replies provide context for short answers. They cannot create findings on their own. The transcript is limited to 12,000 characters. A reconnect can supply up to 80 recent turns and the current coverage, without a photo task. Hiding the page stops listening. The voice connection asks the browser to keep the screen on while a session is open (#1486), because a locked phone hides the page. It asks again after the camera or gallery closes and lets go when the session ends. A phone that refuses may still lock: an iPhone needs iOS 18.4 or later when TradeAPP runs from the home screen. The power button always locks the phone and ends the session. After an interrupted connection, the dealer can return to the notes still held by the form. Never treat a paused conversation as a completed inspection.

The [form merge](../../mobile/src/features/submit/guidedInspection.ts) validates the extraction response, checks the session and form, and applies compatible findings against current values. A conflicting price or observation must not overwrite a manual choice. A failed extraction keeps the notes available to retry or enter manually. The ordinary submission checks still apply. Finish does not place a cover or submit a vehicle.

## Notes that are not in the form yet (#1499)

The words heard or typed stay with the form while the dealer moves to another step, together with the section reached and the marks. Coming back to Condition opens the notes with "Your notes are still here. Resume or finish to fill the form." Continue from Condition, Submit and Save draft ask first when notes are waiting, and offer to go to them or carry on without them. They stay in the memory of that form only. They are not part of a draft or a submission, so another car, a reload or closing the app drops them. The private recording is kept as before. An app-initiated sign-out keeps them for the same person with the rest of the form.

## Mapping observations

| Dealer observation | Editable result |
| --- | --- |
| Bonnet dent | Bonnet with the supported dent condition |
| Boot lid badge missing, R1,000 | Boot lid with an Other description for the badge and R1,000 against that repair |
| Badge missing | Other exterior, with no assumed parent panel or price |
| Park brake handle clip missing | Other interior, keeping the specific clip description |
| Major service requested | Other mechanical item, without a diagnosis or invented price |

The server maps explicit locations and aliases before using a generic slot. It preserves a subcomponent issue without treating the parent panel as needing replacement. [Submission rules](../../backend/models/submission.py) allow 12 independent Other slots in each of four sections. Each stores a short printable description of up to 120 characters. Details of a cleaning service use the existing detailing controls. The server validates each finding independently. Invalid or conflicting observations cannot invalidate all remaining marks. Unknown accessory names do not require a part ID from the dealer. A stored description can inform future catalogue work. It does not train a model or automatically add a new part.

Numbered Other slots keep separate prices and evidence. The client reuses a matching description or chooses a free slot without displacing existing evidence. Only an explicitly supplied valid amount can add a recon cost. Generic slots are excluded from [automatic repair pricing](recon-estimates.md). Review the saved condition entries before submitting because they can appear in a report, unlike the private audio.

## Separate photographs

[Shared photo checks](../../mobile/src/features/submit/hooks/useStandardPhotoChecks.ts) run on new standard mobile web/PWA camera shots in either inspection mode. Gallery and desktop file selections skip every inspection check, including duplicates, and cancel any previous camera verdict for the slot. Native standard camera shots require landscape. Local resolution, orientation, blur and exposure checks run before upload. A small binary JPEG is queued for advisory review of required angle, framing, obstruction and suitability; the original upload waits for the candidate decision, while other inspection work continues. No automatic retries or checks of restored photos, evidence photos, desktop or native semantic capture. Exact duplicate candidates are rejected locally and recent shaped results cached in memory per user/dealer. The provider path may fail without blocking ordinary inspection.

## Configuration, privacy and cost

The development API reads `OPENAI_INSPECTION_API_KEY` independently of the subscription and text configuration. Cockpit indicates presence only. Credentials stay on the server. The condition extractor receives minimised text and treats it as untrusted. Its response is validated independently of the recording upload. The server does not add raw transcript text or SDP to submissions. The new recording contains voices and may include background speech. See [recording scope, retention and access](inspection-recordings.md) before enabling the workflow.

Voice and optional live camera sharing use GPT-Live-1.2, stills and extraction use GPT-5.2. [Public model pricing](https://developers.openai.com/api/docs/models/gpt-live-1.2) checked 18 December 2026: $0.05/min active audio and $0.02/min standby. The cost book adds estimated camera time while sharing. [Running costs](running-costs.md) stores confirmed terminal duration and missing readings separately from token usage, using the active rate as a conservative estimate if the provider reports only total seconds. Model pricing and projections are estimates, not invoices. The current book is aggregate, not a vehicle-attributed ledger.

### Keyboard and assistive input (#1385)

The mode selector exposes a labelled radio group. Each rating is a separate group whose selected state is explicit on the web. Tab enters the current choice or the first unselected option, and the arrow keys move within that group. Selecting a mode does not start microphone capture. Disabled modes remain unavailable during saving. Changing Overall preserves manual ratings.

The drawing on the start screen is decoration only, so screen readers skip it on the web and in the app.

## Verification and recovery

Contract tests: [inspection](../../backend/tests_docstore/test_inspection.py), [running costs](../../backend/tests_docstore/test_running_costs.py), [photo quality](../../mobile/__tests__/photoQuality.test.ts), [standard checks](../../mobile/__tests__/standardPhotoChecks.test.ts), [proposals](../../mobile/__tests__/guidedInspection.test.ts). No test result or live deployment is asserted here. After approval and development deployment, exercise real iOS and Android phone browsers/PWAs, local bad photos, semantic wrong-angle and duplicate photos, manual fallback, permissions, spoken corrections, network loss, lock/background and teardown, and compare terminal usage to the provider. Confirm current API project entitlement; investigate any unconfirmed closure before broader rollout. Test worker restarts and cross-worker routing. Removing the dedicated key and redeploying disables provider beta while preserving ordinary inspection and local checks. No production activation is included.


## Isolated development admission budgets

Hourly limits count admitted attempts in `ai_usage`. Photo and condition work allows 90 starts per user, 360 per dealership and 1,800 overall. Voice allows 6, 24 and 120 respectively. Photo and condition requests can use two of the four short-request slots. [Live admission](../../backend/services/ava_sessions.py) uses separate shared reservations across workers.

See [Ava tools](ava.md) for the optional Show Ava camera, advisory cross-checks, read-only spoken repair prices and personal correction suggestions. A new Other condition can move only to an unoccupied part. Reusing its wording requires separate approval. The dealer reviews all changes in the existing form.
A failed create without a returned session ID does not create a terminal usage record; ambiguous provider creation failures still require invoice reconciliation.

CI regression correction: standard local exposure rejects mean luminance below 25 when over 90% of sampled pixels are below 50. Textured dark paint remains eligible. Non-phone-web photo controls preserve the old picker argument contract. Scope tests cover quality rejection, evidence bypass and stale results. Real-device evidence is still required.

## Camera safeguards

New standard mobile web camera candidates stay outside accepted photos until the quality and view checks finish. A confirmed non-vehicle result rejects that candidate while retaining any previous accepted photo. Angle or framing issues and service outages are advisory. Pending or missing required images still prevent submission. A changed image, account or form invalidates stale responses. The camera workflow is independent of the voice session and survives removal of the voice service.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-18 | 1.0 | Initial inspection assistance reference (#1350, 8b7d904). |
