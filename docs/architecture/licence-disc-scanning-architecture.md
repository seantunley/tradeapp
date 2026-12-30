# Licence-disc scanning, cross-device handoff and scan telemetry

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference v1.0 | 2026-12-09 | source baseline [7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164).** Source review on PR #766; deployed module availability, actual values and runtime outcomes not verified. [Technical library](technical-reference.md). Source defaults are not deployment evidence.

## Phone scan feedback (#1222)

16 December 2026, compared with `1eacefc`. [ScanRedesign](../../mobile/src/redesign/scan/ScanRedesign.tsx) keeps the decoded-disc message. On supported phone web screens a decorative tick settles beside it over 200 ms when the VIN passes the existing 17-character pattern and there is no outstanding manual check. A printed VIN still requires the dealer's explicit confirmation. A registration alone, an invalid VIN or a pending review gets no tick. This cue indicates scan completion only and makes no ownership or vehicle-history claim.

The [phone motion gate](../../mobile/src/redesign/phoneMotion.ts) leaves desktop, native apps and reduced-motion users on the existing path. The effect receives no VIN, camera image or scan-link data. Parsing, telemetry, the Continue button and handoff remain independent of playback. No new request or camera work occurs. Reverting the cue requires no backend change.

## 1. Source map and runtime paths

[Decoder](../../backend/routes/licence_disc.py), [parser](../../backend/core/licence_disc_parser.py), [scan link routes](../../backend/routes/scan_links.py), [scan telemetry](../../backend/routes/scan_events.py), [web camera](../../mobile/src/redesign/scan/WebDiscCamera.web.tsx), [WASM reader](../../mobile/src/redesign/scan/zxingWasm.web.ts), [scanner screen](../../mobile/src/redesign/scan/ScanRedesign.tsx). Native/web camera and upload share parser semantics but differ in device permissions and barcode reader. No assumption that scan always succeeds or operates offline; manual path remains available.

```mermaid
flowchart TD
 U[Phone or browser] --> C[Camera / upload / manual]
 C --> R{Raw barcode available}
 R -->|Yes| P[Parse South African disc]
 R -->|No| D[Bounded image preparation and PDF417 decode]
 D -->|Read| P
 D -->|No barcode| O[Optional Gemini text OCR]
 O --> P
 P --> V[Validate and review decoded fields]
 V --> S[Submit form or attach disc]
 C --> E[Minimal scan-attempt event]
 D --> F[Server decode outcome event]
 E --> M[Operations scan metrics]
 F --> M
```

### Entry from Get cover on phones (#1062, #1070)

Dealer tabs retain visit history. When Get cover opens Scan, closing the reader or using Android Back returns to Get cover. The camera and one-use gallery request still follow the focus rules below.

On iOS and Android, Continue after a successful scan handoff and Type it both remove the camera visit before opening Submit. Opening the new valuation removes the completed wizard visit the same way. Back then returns to Get cover for a scan started there. Attaching a disc to an existing vehicle and returning to a VIN report keep their own destinations.

### Entry from the TransUnion value lookup (#1231)

The value lookup sheet on Home opens Scan with `returnPath: "tuLookup"`. The scan is left under the target `tuLookup` (`scanTarget` in `features/scan/discScan.ts`), and Use these details goes back (`router.back()`, or Home when there is no history) instead of replacing the route. Home reopens the sheet when it is focused again and reads the disc with `takeScannedDisc(owner, "tuLookup")`: the VIN and the licence number, never the register number. Home reads the stash only after its own Scan disc, so a scan left for another screen is never removed. For every caller other than Submit (a VIN report, a car's disc, the lookup), Type it goes back to the caller instead of opening Submit, and the decoded sheet's button reads "Use these details".

Get cover offers three independent starts. Scan licence disc opens the existing reader. Enter manually opens the submission wizard directly. Upload photo sends a one-use request from `getcover/GetCoverApp.tsx` to `scan/ScanRedesign.tsx`. The route carries only a selector. The request in `scan/galleryRequest.ts` is local to the running app, expires after 30 seconds and is bound to the authentication generation. A restored route or a copied URL alone cannot trigger the photo picker. Scan links, return paths and existing submission scans cannot consume it.

On native phones, Scan opens the picker after focus settles. Cancellation leaves Upload photo and Use camera available. In phone browser tabs and the installed PWA, the Get cover button opens the file chooser immediately to retain browser user activation. Cancelling stays on Get cover. A later selection, loss of focus, or a change of account or dealership invalidates a pending choice. After selection, only the current request holds the image in memory. Consumption, expiry, replacement or an authentication generation change releases the pending image.

While this upload visit is active the camera stays off. Once focused, Scan consumes the request once and uses the same resizing, disc decode and VIN review as a manual upload. Losing focus, switching account or dealership, or rescanning invalidates pending reads. Browser cross-device handoff keeps its existing behaviour. No photo bytes, registration number or VIN are added to the navigation parameters.

Verify that opening the picker does not ask for camera access, that replaying a consumed request does not pick another image and that a late picker result after a switch cannot populate the new session. Exercise cancellation, camera fallback and permission denial on iOS and Android, including installed web apps and browser tabs, before release.

## 2. Decode mechanics and limits

| Control | Source default / behaviour |
| --- | --- |
| PDF417 | zxing-cpp server, raw barcode parser; client web ZXing WASM |
| Base64 input | <=15,000,000 chars; raw or image required |
| MAX_PHOTO_PIXELS | 50 million before processing |
| WORK_EDGE | 2400 px long edge |
| DECODE_BUDGET_S | 6 s; stop starting new views after budget, running view can finish |
| DECODE_SLOTS / QUEUE / WAIT | 2 concurrently, 6 waiting, 3 s wait |
| OCR_TIMEOUT_S | 20 s including preparation/admission/provider. The waits for a turn inside it use `asyncio.timeout`: on Python 3.11 `asyncio.wait_for` could drop this limit when both ended together, so the dealer waited for the whole provider call (#1456) |
| TOPUP_TIMEOUT_S | 8 s register number top-up on barcode success |
| AI_READS | 4 concurrent vision reads |
| GEMINI_API_KEY / GOOGLE_API_KEY | either enables text reader; provider configuration separate from text AI |
| REGISTER_NO | separate eNaTIS format three letters, three digits, letter |

Server prepares working RGB image, bounded worker thread; tries barcode first including rotations/tilts, edge-based orientations and candidate cropped regions, darkening pass variants. The budget is not total HTTP deadline; ongoing read can exceed it. If no usable barcode and Gemini disabled ->422 with specific unavailable-reader message; invalid image, oversize and busy distinct outcomes, not all no_read. If OCR enabled, shrink image, use bounded text read; schema instructs return JSON only, null if illegible, no fabrication. VIN, engine number, plate, register identifier, expiry, vehicle descriptors are distinct fields. Never copy plate into register number; validate and allow user correction. A VIN read from the printed text loses its spaces before the 17-character check, so one written in groups is kept (#1459). A shorter one, or one with I, O or Q, is still dropped. OCR estimate is not authoritative ownership/identity proof. A barcode success may request optional bounded register top-up; timeout returns available barcode data without top-up. Read [licence_disc.py](../../backend/routes/licence_disc.py) for exact transformations and error mappings. No raw customer scan image inspected.

| Endpoint (under /api) | Contract |
| --- | --- |
| POST /vehicles/license-disk/decode | Signed-in; LicenseDiskDecodeRequest raw or image_base64; parser result or refusal |
| PATCH /submissions/{sub_id}/license-disk | Attach parsed disc to existing authorized submission; consult route's checks rather than reusing decode permission. The reply is the car without its photos and without the fields only admins see (`core/cover_view.ADMIN_ONLY`, #1595) |
| POST /public/license-disk/decode | Separate anonymous quota20/IP/day; see [public valuation](public-valuation-architecture.md) |
| POST /scan-links | Dealer, specific acting dealership, link and delivery result |
| GET /scan-links/{id} | Owner and acting dealership, status/expiry only |
| POST /scan-links/{id}/disc | Same user, dealership still in current scope, conditional one-time write |
| POST /scan-links/{id}/take | Owner and exact acting dealership; one-time disc result and dealership_id |
| POST /scan-events | Signed-in, closed telemetry schema,204 |
| GET /operations/scan-metrics | Admin aggregates 7/30 days |

### Reading another disc into the same form (#1493)

Each disc read into Get cover replaces the one before it. [useVehiclePicker](../../mobile/src/features/submit/hooks/useVehiclePicker.tsx) stores the new barcode text, or clears the old text when only the print was read. A Registration that came from the earlier disc is replaced by the new plate. It is emptied when the new disc gives no plate, unless both discs show the same VIN. A plate the dealer typed stays. This covers a photo on the computer, the phone scanner and a scan link, so a car saved with another car's disc is corrected by scanning its own.

A disc from another car no longer mixes with the car in the form (#1499). Scanned from Get cover or Home, it opens a form of its own, and the car that was open goes to its own draft. Read inside the form (Re-scan, or a photo or scan link on the computer), it fills in the registration, VIN, make and colour of the new disc. The model, derivative, years, fuel, gearbox and body type are emptied, and the dealer is asked to check the mileage, photos and condition. `anotherCar` decides by the VIN first and then by the plate. A VIN typed by hand that differs on the same registration is taken for a typing slip. The scanner hands the disc over through the app's own store, and the address carries no registration or VIN.

### Reading a disc into a report order (#1499)

One disc is one car on the report order form too. [afterDisc](../../mobile/src/redesign/vin/model.ts) compares the disc with the form: by VIN, or by plate when either VIN is missing. For the same car, or a form with no VIN and plate yet, the typed mileage, make and any plate the disc doesn't give stay. For another car the VIN, plate, mileage and make all start again from the new disc, so the first car's details can't go out on a paid order for the second. The report picked stays picked. The office form follows the same rule. When the form is still open behind the scanner, [ScanRedesign](../../mobile/src/redesign/scan/ScanRedesign.tsx) goes back to it instead of opening a second one.

## 3. Cross-device handoff state and concurrency

```mermaid
sequenceDiagram
 participant D as Desktop dealer
 participant A as Scan link API
 participant S as BulkSMS
 participant P as Phone same user
 D->>A: Create for selected dealership
 A->>A: User then dealership advisory locks
 A->>A: Insert waiting link
 A->>S: Optional SMS
 A-->>D: URL, sent, masked recipient, expiry
 P->>A: Sign in and post decoded disc
 A->>A: CAS waiting to scanned
 D->>A: Poll status
 A-->>D: scanned and expiry, no disc
 D->>A: Take disc
 A->>A: CAS scanned to consumed and clear disc
 A-->>D: One disc and dealership_id
```

scan_links id UUID hex, user_id, dealership_id, status, disc, created_at/expires_at ISO, purge_at datetime, scanned_at/consumed_at when relevant. LINK_MINUTES=30, COOLDOWN_SECONDS=60, USER_QUOTA=5, DEALERSHIP_QUOTA=20 (count currently live rows including consumed), purge300s. APP_BASE_URL absolute http(s), BulkSMS set up and SMS switched on in Cockpit > Notifications (#1610), and dealer phone needed for SMS; fallback URL returned when not sent. SMS occurs after DB insert; sent boolean not proof human received, failed send still consumes link/quota. Do not send SMS during tests. Phone login required even with unguessable ID; link is not authentication. Phone may be acting for another dealership in same still-authorized group, but post predicate requires owner and current scope including link's dealer. Desktop poll/take exact acting dealership, group all refused. DiscIn accepts short string fields license_number20,VIN20,engine30,register20,expiry20,make60,model80,colour40,raw license_disk_data4000; extra ignored, VIN or plate required for useful input. Disc contains sensitive vehicle identifiers; purge and access restrictions required.

```mermaid
stateDiagram-v2
 [*] --> Waiting
 Waiting --> Scanned: Atomic post before expiry
 Scanned --> Consumed: Atomic take and clear data
 Waiting --> Expired
 Scanned --> Expired
 Consumed --> Expired
 Expired --> [*]: Purge
```

Status check and CAS predicate include expiry. Unauthorized/nonexistent404; expired/used410; take waiting409; unusable own post422. Competing takes one winner; response lost after consumption cannot safely re-read disc (create/rescan rather than bypass one-time rule). No persistent cross-device offline queue. Retention job and TTL are not exact instantaneous deletion promises; expiry independently enforced.

## 4. Privacy-preserving telemetry and measurement

scan_events client schema strict extra forbid: result live/photo/upload/ocr/manual/cancelled; optional ms_to_result integer0–3,600,000; platform web/ios/android; browser chrome/safari/firefox/edge/samsung/other or null; optional stream WIDTHxHEIGHT with dimensions1–8192. Server adds id,user_id,dealership_id,at UTC. No VIN/plate/image permitted in event fields. Identity metadata still personal. scan_event_quota id=user:UTC hour, count, hour; same transaction under per-user lock increment and event insert, <=120/hour else429. Hourly purge removes old quota and events older35d; economy scheduling may defer actual purge.

Server decode events origin server, no user/platform, result barcode/ocr/no_read/invalid_image/too_large/busy/timeout/ai_unavailable/error, pass,decode_ms,megapixels; process-local queue max200, write timeout2s, logged failures, and a shutdown that writes what is queued for up to 2 s and then stops the writer, asking again after 5 s if the request was missed (#1539). Telemetry loss possible on overload/restart; not durable business audit. Metrics group SQL counts, 7/30 day windows, median sample cap2000, distinguish success live/photo/upload/ocr from manual/cancelled and server route outcome; do not combine server and client counts as distinct scans or claim comprehensive telemetry. Decoder public shim may not pass metrics collector. See [operations control centre](operations-control-centre.md).

## 5. Verification and troubleshooting

Validate camera permission denial, WASM asset missing, native/web browser variants, glare/rotation/cropped/oversize synthetic disc, barcode vs OCR and wrong plate/register field, queue/timeout accounting, no OCR key, corrected attach permission, exact user/dealer scope, concurrent link create and post/take, expired link, loss of take response, SMS unavailable, telemetry field rejection, quota and purge, median/count separation. Tests: [test_scan_links.py](../../backend/tests_docstore/test_scan_links.py), [test_scan_events.py](../../backend/tests_docstore/test_scan_events.py), [redesignScan.test.tsx](../../mobile/__tests__/redesignScan.test.tsx), [redesignScanWeb.test.tsx](../../mobile/__tests__/redesignScanWeb.test.tsx), [scanMetrics.test.tsx](../../mobile/__tests__/scanMetrics.test.tsx). No execution or device/browser proof. Inspect camera/decoder error first, confirm WASM build, distinguish no_read from busy/AI unavailable, offer manual correction rather than unbounded retries. Never disclose raw disc or OCR prompts containing actual customer images in tickets. See [PWA](pwa-architecture.md), [media](media-architecture.md), [security](security-architecture.md).

## Scanning failures that are reported or explained (#323)

A scanned disc that can't be read back from storage on the form that asked for it is reported. Scan measurements, a frame the reader can't decode, a refused zoom and a missing still frame stay silent, each with its reason in the code (`silent-ok`): none of them stops a scan.

## Admitting photograph work (#1302)

Check the encoded length before requesting a decoder slot. Decode the data URI and extract the barcode on the same bounded worker. This avoids a second large buffer per queued request on the API loop. A failed barcode still follows the existing text-reading policy. Test malformed base64, oversized photos, saturation and cancellation.

## Bounding image decoding (#1304)

Licence-disc decoding shares the bounded image executor with other image transformations. A burst can produce a temporary busy response before decoding. Check the image queue and rejection counts alongside scan outcomes. Preserve the existing input checks and avoid duplicate paid requests on retry.

## After the UX check of 25 December 2026 (#1536)

The texted scan link now reads "TradeApp: scan the licence disc here". The link, its 30 minutes and the sign-in check are unchanged.

## Where a car was loaded (#1563)

Attaching a disc to a saved car returns the car without its `loaded_location`, for every role. A disc scanned on a phone for a form open on a computer doesn't bring the phone's position: the car keeps the position of the device that has the form.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial source-depth module reference and acceptance criteria |
| 2026-12-14 | 1.1 | Added native gallery entry, lifetime and device checks (#1062). Review limited to this change. |
| 2026-12-14 | 1.2 | Recorded the return to Get cover from Scan after the navigation fix in #1064. |
| 2026-12-14 | 1.3 | Documented the native handoff to Submit and Back from the newly submitted vehicle (#1064). |
| 2026-12-14 | 1.4 | Documented the phone browser and PWA chooser, cancellation and lifetime of the selected image (#1070). |
| 2026-12-16 | 1.5 | Entry from the TransUnion value lookup, and Type it back to the caller (#1231). Review limited to this change. |
| 2026-12-16 | 1.6 | Scanning catches reported or explained (#323). Only this section was checked. |
