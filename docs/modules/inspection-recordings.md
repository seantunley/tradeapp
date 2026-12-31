# Inspection recordings

## Purpose and scope (#1450)

A dealer can replay the conversation behind a vehicle’s [inspection findings](inspection-assistance.md). Both Guided inspection and Note-taker use the same capture and playback path. The recording can contain nearby voices and personal information. Tell participants before recording and use the manual form when recording is inappropriate. The recording stays private to the uploader while staged or drafted. After submission, eligible dealers at the vehicle’s owning dealership can play it.

## Lifecycle

```mermaid
sequenceDiagram
    participant App as Dealer browser
    participant API as TradeApp API
    participant Store as Private media store
    participant DB as Document store
    App->>API: Upload one finished clip
    API->>Store: Stage original bytes
    API->>DB: Register uploader and temporary hold
    API-->>App: Recording ID, mode and creation time
    opt Save draft
        App->>API: Save draft with recording IDs
        API->>DB: Claim holds into private draft media
    end
    App->>API: Submit vehicle with recording IDs and optional draft ID
    API->>DB: Transfer references to vehicle media in the submission transaction
    App->>API: Request playback
    API->>DB: Check current access and membership of recording in record
    API->>Store: Read one original
    API-->>App: Private audio response
```

### Capture and recovery

- On supported phone web/PWA sessions, `mobile/src/features/submit/inspectionRecording.ts` mixes the dealer microphone and Ava’s incoming WebRTC audio through Web Audio. MediaRecorder requests 48 kbit/s, roughly 1.8 MB for five minutes before container overhead. Actual bitrate depends on the browser. Pause and resume use the same clip.
- `useInspectionAudio.ts` sends the finished blob with the dealership selected at capture. An upload has a 90-second timeout. Form and login changes invalidate late responses. The draft carries opaque IDs only.
- One failed upload can be retried in memory or explicitly discarded while keeping the form entries. Leaving or reloading can lose unsaved audio. There is no offline recording queue. An unsupported browser or a full recording list leaves manual inspection available.
- The web player in `mobile/src/redesign/vehicle/InspectionAudio.tsx` opens on demand from Condition or the owner’s Recon view. It requests the complete clip, checks size and type and creates a temporary browser URL. Closing, switching clips or leaving the focused view stops playback and revokes the URL. Browser codec support determines playback compatibility.

### Service boundary

`backend/routes/inspection_recordings.py` requires an active dealer in the selected dealership. View-all access is excluded. Listing, fetching, updating or deleting a recorded draft requires the original user acting at the same dealership. A draft restored from the trash, with or without a recording, follows the same rule for the dealership it was put there from (#1612). Upload requires the development inspection feature. Reading a saved recording uses current authorisation independently of the AI provider key.

| Request | Access and result |
| --- | --- |
| `POST /api/inspection/recordings?mode=guided` or `mode=notes` | Send raw WebM or Ogg with Opus, or MP4 audio, up to 16 MiB. The server checks container and audio signatures, without decoding the entire clip. Returns `id`, `mode` and `created_at`. |
| `GET /api/inspection/recordings/{recording_id}` | Only the uploader at the same dealership can play an unexpired staged clip. Include `draft_id` for a saved draft. |
| `GET /api/submissions/{sub_id}/recordings/{recording_id}` | Recheck the vehicle, owning dealership and matching media entry on each play, including History. Cover access alone grants no playback. |

Each worker reserves two slots for uploads and two separate slots for playback. The server allows 75 seconds to receive a recording and returns 408 on timeout. Busy requests return 503. Unrecognised audio returns 415. A missing or inaccessible clip returns 404 on playback. Playback uses `private, no-store` and `nosniff`. A dealer who can play audio can potentially retain a copy. There is no public media link.

Scanning a licence disc or changing to manual entry preserves the recordings alongside the existing condition entries. Resetting the form clears its references. Opening a draft replaces them with the draft’s own list. Removing or transferring the final recording also releases the draft’s dealership restriction. The draft still belongs to the same user.

### Persistence and retention

The server generates 32-character lowercase hexadecimal IDs and constructs the media entries. A draft or submission can supply up to 12 distinct `inspection_recording_ids`. A submission taking clips from a saved draft supplies `inspection_recording_draft_id`. An expired, foreign or previously consumed reference fails the claim with 409. Resubmission can also inherit prior recordings for the same vehicle.

Staged references use the existing upload expiry (`PHOTO_UPLOAD_HOURS`, default 24 hours). Saving a draft or vehicle transfers the references to that record’s lifecycle. The staging timeout no longer removes them. The existing media sweeper, trash and backup paths apply to private originals. See [collection register](../architecture/database-collection-register.md). The owning dealer detail response carries summaries only. The audio stays outside photos, public reports, price research and model training.

## Verification and release

Use [service regressions](../../backend/tests_docstore/test_inspection_recordings.py) to check the API. Before rollout, verify both modes on supported phones with permission granted and denied, pause/resume, recovery after upload failure, draft reopen, vehicle playback and dealership switching. Confirm with a second account that a covering dealer cannot read the clip even with the exact IDs. Review the recording notice, dealership access and retention settings before enabling wider capture. Live device checks remain outstanding.

## Fewer database round trips (#1444)

Opening a car reads its recordings with the rest of the car's page. [add_summaries](../../backend/routes/inspection_recordings.py) takes those rows when they are given and reads them itself otherwise. Only the owner's dealership gets a summary, as before.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
