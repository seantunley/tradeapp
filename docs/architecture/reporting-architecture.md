# Reports, PDF generation and document integrity

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Give Cover vehicle details (#1454)

[Give Cover](../../backend/routes/cover.py) reads up to 50 matching report orders and an owner Trust Report presence marker in the vehicle snapshot. The marker contains no PDF. The response still applies the covering dealer's report allowlist and removes other agents' offer entries. The initial price editor and metadata checks receive no orders. A separate permission check protects certificate delivery.

## Document lifecycle

```mermaid
flowchart LR
  U[Authorized request] --> E[Entitlement and scope]
  E --> S[Supplier or stored data]
  S --> B[PDF builder]
  B --> V[Versioned stored document]
  V --> M[DB or R2]
  V --> D[Permission-checked delivery]
  D --> A[Audit event]
```

Report routes include CarTrust, Kredo, vehicle/VIN and submission PDFs. Stored_documents versions by submission, kind, audience and version; storage adapter supports DB or sealed R2. Original photo evidence is distinct from display copies. See [PDF sealing](../deployment/pdf-seal.md); a seal/digest is not automatically a qualified digital signature.

Record per report: origin, version inputs, entitlement/payment condition, permitted fields per audience, supplier timestamp, storage format, fingerprint/seal semantics, reissue procedure and audit event. Test repeat generation, wrong tenant, wrong audience, supplier failure, corrupted PDF and media recovery. Do not expose paid reports via public object URLs. Sources: [stored documents](../../backend/core/stored_documents.py), [PDF seal](../../backend/core/pdf_seal.py), [submission PDF routes](../../backend/routes/submission_pdfs.py), [media](media-architecture.md). Live report availability not verified.


## 2. Generation and authorization contracts

Reports opens the existing order list on phones and desktop. Opening a list cannot trigger an order. The Get Cover header still opens the owner’s Trust Report preview, and the seller’s reports visible through Give Cover are read-only. The separate cover certificate still requires eligibility.
| Report family | Implementation |
| --- | --- |
| Valuation | routes/submission_pdfs.py and pdf_valuation; owner snapshot can include pending watermark; original photos |
| Profit analysis | Removed (#833): dealers no longer record a buy-in, so there is no profit analysis PDF. `/submissions/{id}/profit-analysis.pdf` returns 404 and nothing builds the stored kind `profit`. Rows of that kind stored earlier stay as they are, and nothing serves them. |
| Reconditioning | pdf_documents/reconditioning; route in submission_pdfs |
| Supplier reports | routes/vehicle_reports.py, cartrust_reports.py, vin_reports.py, services/cartrust_store.py; provider order and disclosure scope |
| Trust seal | core/pdf_seal.py; certifies no changes allowed, self-checks before return |
Versioned document audience owner or agent:<id> is part of storage identity. Never serve owner's document to agent. Fingerprint includes inputs, builder version and builder code/assets hash. The stored copy is reused only if matching; reload current account, scope and all inputs just before serving. Changed car or lost access rejects, not stale PDF. PDF responses private,no-store,max-age=0. Source core/stored_documents.py and routes/submission_pdfs.py.

```mermaid
sequenceDiagram
 participant U as Requester
 participant R as Report route
 participant S as Stored documents
 participant D as DB or R2
 U->>R: Authorized report request
 R->>S: Kind, audience, fingerprint, builder
 S->>D: Find matching version
 alt Not reusable
 S->>S: Bounded build and sign where required
 S->>D: Persist version within caps
 end
 S->>R: Recheck current user and inputs
 R-->>U: Private PDF or refusal
```

## 3. Exact configuration and capacity
| Variable | Default / purpose |
| --- | --- |
| STORED_DOCUMENTS_ENABLED | Off; build fresh unless on |
| STORED_DOCUMENTS_MAX_BYTES | 10 MiB; larger served unstored |
| STORED_DOCUMENTS_MAX_VERSIONS | 5 per car/kind/audience |
| STORED_DOCUMENTS_MAX_PER_CAR | default versions ×8×2 = 80 |
| STORED_DOCUMENTS_MAX_CAR_BYTES | 50 MiB, at least single max |
| STORED_DOCUMENTS_MAX_TOTAL_BYTES | 2 GiB DB, 20 GiB configured R2 |
| STORED_DOCUMENTS_MAX_BUILDS | 4 per process |
| STORED_DOCUMENTS_MAX_WAITING | 4 × max builds = 16 |
| MEDIA_STORE / R2 variables | Private storage, sealed object |
| PDF_SEAL_P12_BASE64 / PDF_SEAL_PASSWORD | PKCS#12 signing key and cert / passphrase |
| PDF_SEAL_ALLOW_UNSIGNED | Local/test or explicit hosted noncommercial exception; not commercial |
Admission wait 30 s, caller build timeout 120 s; build keeps slot until actually ends. Unique submission/kind/audience/version index, per-key in-process lock, commit row lock and total-cap lock; oldest pruning. Stored PDF records move with submission to trash and return within bounds. No unlimited archive. If signing configured but malformed, expired or unverifiable, fail closed. Certificate trust depends on issuing CA; signing time is server clock, no trusted timestamp. Do not claim qualified electronic signature.

Test test_stored_documents, test_stored_documents_bounds, test_pdf_etag, test_trust_report_seal, test_trust_report_privacy, test_valuation_pdf_golden, test_report_transunion_values, mobile authedPdf/vinReportPdfGuard. Verify deployed cert validity/trust, R2 coverage, audience isolation and version invalidation after brand change. No real customer PDF downloaded.


### Checking recovered documents (#277, 14 December 2026)

`core/recovery_check.py` verifies stored PDF length, header and full SHA-256 against the recovered row. An object pointer must match that digest and the bytes must authenticate under the complete object name. It reads non-empty `pdf_key` and `certificate_key` fields in `result_data` on every VIN order, including those in trash, regardless of the report type. For external report attachments it checks the hash of the sealed file and opens the inner envelope under the report or certificate kind. No download, rebuild or new report purchase runs. Signature trust and the actual readability of a rendered report remain separate drill steps.

## 4. Stored document version and build pipeline

[core/stored_documents.py](../../backend/core/stored_documents.py) keeps generated versions when STORED_DOCUMENTS_ENABLED is on. Its default is off. The submission, kind and audience identify a series. Owners and individual covering dealers have separate series. The newest kept copy whose fingerprint matches is reused after a SHA-256 check, even when a newer copy was built for another choice (#1649). Retention limits are unchanged. The stored fingerprint includes BUILDER_CODE, the first 16 hexadecimal characters of a SHA-256 over renderer code and artwork.

### Owner report originals (#925 and #439)

[Submission PDFs](../../backend/routes/submission_pdfs.py) use [pdf_inputs](../../backend/core/photo_store.py) after the ownership check. The media-v1 fingerprint identifies each main photo, licence disc, recon photo and applicable submitter picture by its original content key, exact prefix and position. It includes the other report inputs, including the certificate identity, covers, selected offer, expiry and edition. Mixed and older records use the full rebuild with inline values taking priority. Normalising those values preserves the fingerprint across a lossless move or restore. Older versions rebuild on first use.

Owner valuation and reconditioning downloads recheck the current user and fingerprint even when storage is off. The bounded build queue applies in either mode. An unchanged stored owner report needs no original reads on the manifest path. A miss loads the captured originals once and checks their hashes before rendering. Missing or mismatched content stops the build. A covering dealer continues to receive the separate allowlisted view with display copies. The once-per-car capture point stays after successful owner report preparation.

```mermaid
sequenceDiagram
 participant R as Authorized route
 participant P as Document store
 participant B as Bounded builder
 participant D as Docstore
 R->>D: Authorize and read owner inputs and manifests
 R->>P: sub_id, kind, audience, fingerprint, build, recheck
 P->>P: Acquire per-key lock
 P->>D: Find latest matching verified copy
 alt No matching copy
   P->>B: Admit build and verify captured originals
   B-->>P: Rendered document
   P->>D: Transaction: lock parent and recheck scope/data
   P->>D: Recheck matching copy then total lock
   P->>D: Insert version and prune
 else Matching copy
   P->>R: Reload user and recheck data fingerprint
 end
 P-->>R: Current authorized PDF or error
```

Logical row fields: id, submission_id, kind, audience, version, fingerprint (fp:BUILDER_CODE), dealership_id, dealer_id, created_at, requested_by {id,role}, size_bytes, sha256, stored {inline pdf_b64 or storage ref per adapter}. Reload_user verifies current account/session/tenant after build and route recheck recomputes audience/fingerprint; mismatch409, absent404, lost access refusal. Per-key process lock, bounded waiting, 30s admission; build slots4, waiting16 default, caller timeout120s, task shielded and holds slot until actual work including thread ends. Do not cancel thread and immediately admit more builds. Parent submission locked first in transaction; repeated match prevents duplicate version across processes; TOTAL_LOCK stored-documents-total acquired after parent, version latest+1, store bytes, prune, total footprint check. External R2 write not transactional; sweep orphan cleanup. Over individual max serves authorized built PDF without storing, logs. Total cap _Full rollback and serve without storing after prior recheck, logs. Earlier wording "never served unless stored" is too strong; these are explicit exceptions.

| Bound | Source default |
| --- | --- |
| STORED_DOCUMENTS_MAX_BYTES | 10 MiB |
| STORED_DOCUMENTS_MAX_VERSIONS | 5, min1 |
| STORED_DOCUMENTS_MAX_PER_CAR | max(versions, default versions×8×2) =80 |
| STORED_DOCUMENTS_MAX_CAR_BYTES | max(individual,50 MiB) |
| STORED_DOCUMENTS_MAX_TOTAL_BYTES | 2 GiB PostgreSQL /20 GiB R2 |
| STORED_DOCUMENTS_MAX_BUILDS | 4, min1 |
| STORED_DOCUMENTS_MAX_WAITING | 16 default, min1 |
| ADMISSION_WAIT / BUILD_TIMEOUT | 30/120s |
| PRUNE_BATCH | 200 |

Footprint calculation base64 4×ceil(size/3) used in total check; not exact physical R2/DB billed size. Projection reads sizes, not bytes. Prune newest created_at/version first, keep newest per kind/audience within count and per-car total, delete excess permanently; restore also prunes and may temporarily exceed total, logs and prevents further stored builds. R2 sweep includes trash. It lists the store without a lock and deletes 200 files at a time under it, reading the references again before each batch, so it no longer holds up photo saves while it lists (#1499). No unlimited permanent report-version guarantee.

## 5. Certificate seal and supplier ownership reports

[pdf_seal.py](../../backend/core/pdf_seal.py) TradeAPPSeal certified signature, no changes allowed; PKCS12 base64 plus password from PDF_SEAL_P12_BASE64/PDF_SEAL_PASSWORD (names present). Invalid configured certificate, malformed key/password or invalid dates raises SealError; no silent unsigned fallback. seal validates own result before returning; unsigned only allowed local dev/test or approved non-commercial hosted PDF_SEAL_ALLOW_UNSIGNED. Commercial service requires seal. Signature integrity not CA trust or trusted timestamp (clock local); see [seal deployment runbook](../deployment/pdf-seal.md). Key rotation affects identity/fingerprint; preserve older trust chain and keys per approved escrow policy.

[cartrust_store.py](../../backend/services/cartrust_store.py): callback top-level SAFE_META allowlisted by shape; all other content sealed, top-level links/IDs dropped; recursively strip URL fields/text links before sealing JSON; supplier original binary PDF/certificate remain whole and sealed (printed links/IDs can remain). Only admin original/certificate reads, dealer sanitized allowlist through cover_view; no dealer ID/passport/contact/address/link disclosure. Derived ownership_summary sealed. MAX_PDF_BYTES=10MiB, sealed callback cap2MiB. Historic plain reports need migration cartrust-seal-466, lease120s, step200, page100, renew20, pass pause5s, clean pass after600s; fenced resumable including trash, invalid cases surfaced (max200 listed). Prior plaintext backups remain until expiry; do not certify retroactive encryption. Links expire after hour per source comments; do not retain signed link to retry later. Callback transport HMAC, dedupe and certificate retry in [API](api-architecture.md). Report rendering privacy test: owner vs blind agent, admin original vs sanitized PDF, sealed key missing, stale fingerprint, build timeout concurrency, cross-user download, failed store capacity, old version prune, invalid certificate and tamper. No live reports downloaded or test suite executed.

## Current Trust Report editions (#909)

Checked against [main at `6256543a`](https://github.com/seantunley/tradeapp/commit/6256543a) on 16 December 2026. The [submission PDF routes](../../backend/routes/submission_pdfs.py) separate editions and audiences before reusing a stored copy.

| Edition | Read path and scope |
| --- | --- |
| Trust Report | The owner requests `valuation.pdf`. The customer copy omits the owner's offer and other dealers' cover amounts. |
| Trust Report + Offer | The owner requests `valuation-with-offer.pdf`. A saved My Offer is required. The edition includes that amount and its recorded time. |
| Dealer File | The owner requests `valuation-dealer-file.pdf`. The selected edition can include the saved offer, the cover summary permitted to that dealership and, for its managers, the external covers it recorded (#1635). The page carries a confidentiality mark. |
| Covering dealer's Trust Report | An eligible cover agent requests `trust-report.pdf` under Give Cover. It uses the cover-safe view and the existing ownership cleaner when allowed. It has a distinct agent audience in storage and no owner report charge. |

The owner variants reload current access and render inputs before delivery. Reusable copies can be served without fetching original photos when the photo manifest is unambiguous. Ambiguous legacy inputs use the full path. A required ownership-history result still in progress returns 409 before document delivery. Owner editions share a once-per-car [billing key](billing.md#3-charges). The cover-agent path and public shared page have their own permissions and disclosure rules. There is no profit endpoint: it was removed with the buy-in (#833).

## Owning dealer Trust Report combinations (#940)

Each Generate PDF action selects one existing route under `/api/submissions/{id}/`. A customer copy never includes a cover schedule.

| Purchase Offer | Covers Received | Route | Audience |
|---|---|---|---|
| Off | Off | `valuation.pdf` | Customer |
| On | Off | `valuation-with-offer.pdf` | Customer |
| Off | On | `valuation-dealer-file.pdf?include_offer=false` | Internal |
| On | On | `valuation-dealer-file.pdf` | Internal |

**External Covers** (#1635) is a third switch, for managers of the car's dealership only, and always makes the report internal. It adds `include_external=true` to the Dealer File route, and `include_covers=false` when Covers Received is off. The server checks both again: 403 for anyone who isn't a manager, 409 when the car has no external covers, 400 when neither kind is asked for. The page lists each external cover's dealership, person, time, status and price, never a phone number or an email address. Which covers were listed is part of the stored copy's fingerprint, so a changed cover gives a new file.

In the [Trust Report builder](../../mobile/src/redesign/vehicle/OwnerTrustReport.tsx) a saved
Purchase Offer is read-only. The switch controls inclusion in the PDF. When no positive offer
is recorded, the switch explains why it is disabled. An authorised manager can choose **Add offer**.
Saving records My Offer on the vehicle and switches it on for the report. Any further price changes
belong on the vehicle page. A recorded buy-in remains separate from the offer.

The server reads saved values and authorises the request. Dealer Files carry the confidentiality mark in the reserved space below the header on every page before sealing. The renderer is part of the stored document code hash. Existing cached PDFs rebuild once on next use after that hash changes. The edition and offer inputs remain in the fingerprint. Billing capture remains once per vehicle. The displayed preview time records when the browser received the file, which can differ from the time of sealing.

## Vehicle condition in the Trust Report (#965, #1012, #1033)

The [Trust Report](../../backend/pdf_valuation/panels.py) groups recorded services in DETAILING after the mechanical findings. It shows the service, any price and the redacted Other description. Service instructions and photo links stay off this section. Older manual Valet lines remain in ordinary recon.

After the three illustrated views, numbered text rows list Tyres & Rims and Mechanical in editor order. Tread appears in millimetres. The renderer applies the cover view’s contact filter to Other descriptions before wrapping. Email addresses and long digit runs become `[hidden]` in the PDF. The original description stays on the inspection. Descriptions wrap as plain text within the measured width, including unbroken words. Groups containing descriptions use at most six rows per block. Inspection photos and the eight mobile selector images are excluded.

`backend/pdf_valuation/panels.py` groups the numbered map and ordered conditions with their recon costs after vehicle details. Where a historical measurement exists, the conditions line includes it in µm even when the panel has a rand cost. Unseen vehicles and empty inspections skip this section. Invalid legacy panel data omits the map with a log warning so report generation can continue. The reconditioning total sums the ordinary and linked rows once. The renderer caches only static artwork and layout, and the fingerprint includes these assets. Private panel photos stay out of the report.

The renderer groups marks by exterior, cabin and dashboard. It renders only views with findings and splits long groups into blocks of up to twelve items with continuous numbering. Each illustrated block uses the same coordinates as the app. The report fingerprint includes both new WebP assets so artwork changes invalidate cached renders.

### The condition block (#1037)

[The vehicle section](../../backend/pdf_valuation/vehicle.py) prints the condition as the dealer recorded it, never as a score. The weighted score out of 10 is gone: the form's ratings capped it at 9.0, and damage never changed it.

- **Overall condition** is `overall_condition`, the dealer's own word, marked "As rated by the dealer". A car without a stored word gets no headline, and none is derived.
- **Mechanical, Cosmetic, Interior and General** print the stored 1 to 10 ratings as Poor (up to 3), Fair (up to 6) or Good, the same cut-offs as the app's `pillOf`.
- **Faults marked** counts the parts that the sections below list with a fault. All-clears, measurements on their own and detailing services are not counted. Invalid stored marks leave the row out, as they leave out the panel sections.
- **Reconditioning** is the total that the Reconditioning section prints, from the same function.
- A car that nobody rated, such as a public lead, gets neither "None marked" nor "None listed". An unseen car has no condition block.

The stored ratings and their other readers, such as the market estimate, are unchanged. The dealer edits the overall word and the four ratings in one place, the condition step of the Submit form that Edit opens.

## Recon images in exports (#609)

Only an opted-in vehicle detail read supplies display links. [The photo store](../../backend/core/photo_store.py) reconstructs original values for owner reports and for edit and re-submit. Temporary grants stay out of the stored document inputs. Cover reports continue to filter display values through the existing image allowlist. Check both the original and display paths when changing recon line binding.

## The car's model in reports (#1020)

The "Model" row of the Trust Report and the headings of the factory options and history reports use `model_name` in [car_name.py](../../backend/core/car_name.py). A catalogue model that lists several generations prints as the car's own model ("GOLF", not "GOLF 4 / 5 / 6/ 7/ 8"). When the derivative doesn't say one listed model's whole name, the list prints whole.

## Other inspection findings (#1450)

`backend/pdf_valuation/panels.py` groups valid uncatalogued marks under **OTHER FINDINGS** after detailing in the Trust Report. This keeps their descriptions visible even when the drawing has no corresponding part. Contact redaction applies to free text. A priced mark contributes one derived recon line. If the redacted area and description exceed 60 characters, the line uses the stable panel label. Private inspection audio and playback links stay outside the PDF.

## Recon photos sent by upload (#1029)

Reports read a recon photo in the same way however it was sent. [The photo store](../../backend/core/photo_store.py) gives an uploaded photo the same manifest entry, with the original the app uploaded and one display copy. The uploaded original has had its camera and location data removed. Photos sent inside the submission keep their exact bytes, as before.

A photo store change on 16 December 2026 leaves report inputs as they were. Uploads and submissions now store their files before taking the sweep lock, behind a short-lived hold (#923); a report still reads only the manifest entries the swap commits, so it never sees a held file. Cloudinary was removed the same day (#148): no photo link is fetched for a report unless its host is named in `IMAGE_URL_HOSTS` (none by default), and a cover report never shows a photo link, only photos from the store.

## Diagnosing a slow Trust Report (#1043)

Operations counts requests for `GET /api/cover/submissions/{sub_id}/trust-report.pdf` using the route template. Compare completed 15-minute windows, request volume, 4xx responses, server errors and p95. For a delay, open the live route series and inspect the file storage SDK time over the same period. Storage also serves other workflows, so simultaneous changes cannot identify a specific report or missing image.

No PDF, image, report identifier, ownership field or dealer information is sent to the Worker analytics query. This diagnostic path neither generates another report nor relaxes the normal report permissions, original-photo checks or delivery rules.

## Title holders beside owners (#1087)

The Trust Report's ownership table lists owners and title holders, newest first, with a Type column (Owner or Title holder); it prints at most 40 rows. The Ownership Report PDF shows the status as, for example, "Current title holder". The owner count and last change of ownership count owners only. A stored zero stays zero; a summary without a count counts owner rows only.

## Ownership in the covering dealer's Trust Report (#1124)

`GET /api/cover/submissions/{sub_id}/trust-report.pdf` builds the covering dealer's copy from the allowlisted cover view, which keeps only the ownership report's status. [The route](../../backend/routes/submission_pdfs.py) now passes the car's stored `reports.kredo_cartrust` to the builder, so the copy prints the same Ownership history table and Ownership report pages as the loading dealer's copy, through the same cleaner: names, dates and status shown; identifiers and contact details hidden; no links; the supplier's PDF never appended (owner, 15 Dec 2026). The record also feeds the copy's fingerprint, so a stored copy made before the report arrived is rebuilt. The cover detail response and shared links are unchanged. Speed and cost: no extra read (the route already reads the whole record) and no supplier call.

## Recovery of stored reports (#1158)

A stored PDF is eligible for mirror reads only under its complete content hash. The verifier authenticates the named object, checks its size and SHA-256, and validates its association with the restored submission. The API reopens the sealed bytes under the same name and checks the PDF signature and digest. Existing document authorisation remains in force. Report creation, signing and storage stay on the normal write path.

See [development recovery](../modules/development-recovery.md) for configuration, verification and rollback.

## Report inputs and display cache isolation (#1196)

The [display copy reader](../../backend/core/photo_store.py) coalesces concurrent display_bytes calls only. Building a report still resolves its own input manifest and content fingerprint. The original file reads, stored report audience checks and the cover report allowlist remain independent. For verification, warm the display URL, replace a photo and check that the next report uses the changed input fingerprint even when the earlier display bytes remain in memory.

## No price on ordered reports (#848, in part)

A report a dealer ordered never prints what it cost, as the billing rule says (reports show no prices). The car report's footer (`pdf_documents/report.py`) reads "Delivered via TradeAPP · Order ID: …" with no "Report Cost", and the VIN reports page PDF (`pdf_documents/vin_report.py`) has no COST row. `REPORT_PDF_VERSION` in `routes/vehicle_reports.py` moved to 2026-12-16, so stored car reports are rebuilt when next opened; VIN report PDFs are built on each download. Moving these builders onto the Trust Report design is the rest of #848, still open. Test: `tests_docstore/test_report_pdf_no_price.py`.

### No supplier cost in the Trust Report (#1500)

The Trust Report's Ordered reports table (`add_report_index` in `pdf_valuation/history.py`) lists the report, its status and its date. It used to add a Cost column when an order carried `cost_zar`, which is what TradeAPP paid the supplier. New report orders no longer store that amount, and orders that already hold it never print it. `VALUATION_PDF_VERSION` moved to 2026-12-23, so a stored Trust Report is rebuilt once when it is next opened. Test: `tests_docstore/test_report_pdf_no_price.py`.

## Ownership report without its ownership section (#1114)

A car's ownership report delivered with no ownership section gets a 15-minute service-hours check, one eligible automatic reorder free to the dealer and a second service-hours check. The hold is a record on the report, open until the check closes it, so the completed vehicle report remains available to the dealer, cover page and PDFs throughout. If the owners are still missing at the end, the hold closes, the available report remains visible, and staff are alerted to query the supplier. The flow and its limits are in the workflow and integrations architecture documents. The checks are done by one job (`cartrust_reorder`, started with the server and shown in the operations console). Each pass reads the open holds that are due, in one small projected query paged by id, and in economy mode the job sleeps until the earliest is due, so an idle database stays asleep. Outside economy mode (production) the job reads every minute even when no hold is open: one small query, and it does not keep a database awake that is never asleep. Each check runs as its own task, so a cancelled or failed check ends only itself; the job's own cancellation (the server shutting down) still ends the job and its running check. The job does not depend on any one request or timer, so a hold is never left waiting for a restart. A standalone VIN order keeps its 30-minute hold. For vehicle submissions, completed PDFs are available during the hold; standalone VIN orders continue to use the bounded hold.

## Report delivery and its named event (#326)

A delivered VIN report or vehicle report writes its `report.ordered` event in the transaction that stores the result and its charge. A completion dropped because the order was cancelled meanwhile records nothing.

## List photo and sign-in tab order (#1275, #1276)

Lists and reports that show a car's list photo now show its Front Quarter photo when there is one (#1275), the same photo the car's gallery opens on.

## Dealer copies and VIN order summaries (#1302)

The covering dealer's first copy is separate from the owner's editions. The server keys it by agent and a fingerprint including the filtered vehicle, reports, display manifest, legacy inline inputs, repair positions and projection code. The new key retires older covering copies on first access. Access and input checks still run before returning a saved PDF. A changed record fails the final check. On a miss, the renderer restores validated display images once and applies the dealer projection before building the document. Owner report preparation is unchanged.

The VIN list and order form use a summary projection. A successful order still stores the complete answer before returning its confirmation. A repeated request ID still identifies the original order. Only the individual report view needs the contents and records a view.

Apart from the Trust Report sheet, which opens a link of its own, the app opens report PDFs through [one helper](../../mobile/src/utils/guardedPdf.ts). Since #1499 the admin phone's valuation and reconditioning PDFs use it too. In a browser it takes the tab at the press and says so when the browser refused it. On a phone the admin's PDF opens in the browser, or is offered for sharing when that fails. A refusal is told in plain words. Only an account on hold gets the server's own message.

## Opening stored reports under load (#1304)

PDF rendering and image preparation have separate bounded executors. Integrity checks and fingerprint work use their own slot so an unchanged private report avoids the full render queue. Authorisation and matching still run. Changed builder code can invalidate earlier fingerprints once. Compare the first authorised open with a repeat on identical inputs, then change an input and verify the previous version is withheld.

## Private TradeApp Cover Certificate (#1379)

Covering users receive a separately fingerprinted, private `valuation:cover-certificate` edition (audience `cover:<dealership_id>:<user_id>`). The legacy Give Cover Trust Report route is an equally protected alias and never delivers the original. Both routes require a bearer session and active submitted cover. The renderer includes dealership name, submitting user, value and latest cover timestamp with a private-use notice. Certificates are generated on demand with zero additional persisted PDF bytes per user or revision, using the bounded build queue and existing media cache. Rechecks include the full document fingerprint and current cover identity/version; no storage lookup or insertion. The owner edition is not modified; no supplier reorder. Downloaded files cannot be recalled.

## Startup and request performance (#1444)

The shared report canvas caches one compressed copy of the bundled header artwork by filename, modification time and size. Each document registers its own image and transparency references. No customer data, document or signing state enters the artwork cache. A two-document raster comparison checks the ReportLab image integration on upgrades. The wordmark fallback still handles an unavailable image.

## Admin Home month to date (#1444)

The South African calendar boundary, report catalogue labels, last supplied order name and first appearance for tied counts are preserved in the database aggregation. The original document calculation remains available for legacy values.

## PDF input consistency (#1444)

The owner report reads submitter details, dealership and both sets of image descriptors in one database statement per preparation. A stored hit or a build still requires a fresh check. The renderer loads the specific originals named in its fingerprint and retains the legacy inline fallback.

For the photo grid and recon thumbnails, the JPEG decoder reduces oversized originals before orientation. Each tile is cropped and scaled in one pass. The PDF still uses 900-pixel-wide tiles and leaves the original uploads unchanged.

## Report inputs and the light copy (#1459)

A report still reads the full car record, photos and stored supplier reports included. Only finding the car changed: it uses the ID index on the light copy. The Deal Outcomes screen reads its rows from the copy and its photos separately. The figures, buckets and percentages are worked out as before.

## Ownership service hours (#1449)

The valuation PDF labels pending ownership and invites the reader to generate a fresh copy later. It avoids a countdown that would become stale and omits a final owner count while the check remains pending. The new PDF version invalidates existing cached renders. Standalone VIN downloads use the same wait as the order detail. See the [service calendar and checks](../modules/ownership-hours.md).

## Reports of an edited car (#1499)

A dealer who edits a car loads it again as a new version. The bought reports belong to the car, so while the VIN is unchanged [report_carry.py](../../backend/core/report_carry.py) moves them to the new version, in the transaction that saves it:

- the stored reports, their `report_orders` rows and `trust_report_sections`;
- an ownership order still on its way, whose report then arrives on the new version, because it is matched by the order's own reference;
- the tyres and recall analysis, made or still to be made. The Trust Report prints it only while it is for the car's present details, as before.

An answer that was paid for but couldn't be saved is kept on its order (next section), so it moves too. The market estimate and the advert text stay behind, because they are made for one version's details. With another VIN nothing moves. The old version keeps its reports, and the dealer is told which ones. A car edited before this change keeps its reports on its old version.

VIN Reports orders belong to the dealer, not to a car, so an edit doesn't touch them. An ownership order from that page whose answer was lost stays in the list as not confirmed (`vin_ownership.progress`) and is completed by its report.

The admin route `/api/admin/report-orders` and its file are removed. An admin still sees every VIN Reports order on that page.

Tests: [test_vehicle_edit.py](../../backend/tests_docstore/test_vehicle_edit.py) and [test_paid_order_kept.py](../../backend/tests_docstore/test_paid_order_kept.py).

## Reports that were paid for but couldn't be saved (#1499)

The delivery, the charge and the audit event are one transaction, so when it fails nothing is delivered. The supplier has been paid by then. The answer is therefore kept, in up to three tries, in the `answer` field of the order's own row, and the row's status becomes `interrupted`. No table, column or index was added.

| Report | Where the answer is kept | What delivers it |
| --- | --- | --- |
| Factory options and service history on a car | The car's `report_orders` row | The next order for that car and report |
| Accident and claims on a car | The car's `report_orders` row, made at that moment for a first order. After a refresh the row stays `delivered`, with the report the car has | The next order for that car and VIN, or the next refresh (from a day after the report the car has) |
| Any VIN Reports order except ownership | The `vin_report_orders` row | The next order by the same person for the same dealership, VIN and report |

- **What is kept** is what the finished report would hold, stored the same way: for accident and claims the cleaned list, for service history the supplier's answer as the finished order stores it. Nothing more is kept in plain text than a finished report has.
- **No screen, list, report or PDF shows it.** `shown_orders` and `SHOWN_FIELDS` in [report_catalog.py](../../backend/core/report_catalog.py) leave it out for a car, for its owner and for covering dealers. VIN Reports leaves the field out of every read. The audit trail records it as it records a finished report's contents.
- **On VIN Reports** the order reads as failed: "The report came back but couldn't be saved. Please order it again: it won't be charged twice." An order cut off more than 10 minutes ago reads as failed too, with "Nothing was charged. Please order it again." (`_ended` in [vin_reports.py](../../backend/routes/vin_reports.py)). Both used to read "Processing" for good.
- **It has no end date.** An answer waits until that report is ordered again, however long that takes.
- **If all three tries fail**, the answer is lost, the server log says so, and a new order is a new call.

Ownership reports arrive by callback and have rules of their own: see [orders without an answer](../modules/ownership-hours.md#orders-without-an-answer-1499).

## The Trust Report's picked reports (#1479)

The owner decided this on 23 December 2026. When the owning dealer builds the Trust Report in the [builder](../../mobile/src/redesign/vehicle/OwnerTrustReport.tsx), they tick which reports it includes. The choices are Accident, Tyres and recall analysis, Ownership, Spec data, Finance history and Service history, and a **Run all** control ticks every one still open. Purchase Offer and Covers Received are unchanged. The screen shows no prices.

The rules live in [core/trust_sections.py](../../backend/core/trust_sections.py). The two routes are in [submission_pdfs.py](../../backend/routes/submission_pdfs.py).

| Route | What it does |
| --- | --- |
| `GET /api/submissions/{id}/trust-report/sections` | A status read for the car's own dealership. Each report is `included`, `arriving`, `available` or `unavailable`, with a plain reason. It never orders or charges anything. |
| `POST /api/submissions/{id}/trust-report/sections` with `{"sections": [codes]}` | Orders the ticked reports. It returns the same view plus `errors` (code to the dealer's message). It refuses admins with 403, runs once per car at a time (the `trust_report_order` claim) and is blocked while the dealership is on hold. |

How each pick is met:

- **Unavailable.** Without a valid 17-character VIN, only tyres can be added. Spec data needs a spec report for the make, taken in the order of `SPEC_ORDER`: Porsche, Ferrari, the general factory options (about 40 makes, only where configured), BMW and MINI, then the Mercedes family. Service history needs a Jaguar or Land Rover.
- **Already on the car.** The report is reused, with no supplier call. A reused ownership, finance or tyres result that isn't bought yet is charged once, in the same write that adds it.
- **Accident, spec or service.** The report's existing order route runs on the server, with its own checks, claim, delivery and charge (`capture.report`). An order that was cut off or couldn't be stored is offered again and doesn't hold the PDF (`shown_orders`, #1499).
- **Ownership and finance history.** These come from one supplier call. Finance history is the ownership data's title holders (#1087).
  - An existing order, on its way or delivered, gets the pick added to its `sections` (`add_sections` in [cartrust.py](../../backend/routes/cartrust.py)). A delivered one is charged there, in the same write.
  - Otherwise the existing ownership order flow and claim run, marked with `sections`. The same happens when an accepted order wasn't delivered within 24 hours: the row is offered again, for everything the first order was for (#1499).
  - An order that was sent and never answered shows "Ordered, but not confirmed yet. We are checking it." and can't be ordered again until staff settle it.
  - The ownership callback charges `ownership_report` when the order's `sections` include ownership. It re-reads them after its completion has locked the row.
  - `finance_history` is charged only when a bank or finance house is on record (`trust_sections.charge_finance`), in the write that brings the first one. When none is found, the dealer isn't charged.
- **Tyres and recall analysis.** This is now made only when picked, never after the ownership callback. One job per car (`<car>:picked` in `report_ai_jobs`; the row ID is the claim) runs in the background. Results already on the car are reused only while they are for its present details, as the PDF requires. That is decided on the car's locked row, in the transaction that charges them. Otherwise they are made again, and charged on delivery only if the car's Trust Report didn't have them yet. The job is marked done, the section is added to the car and `tyres_recall` is charged in one transaction.

What the PDF prints:

- **Always:** car details, photos, condition, panels, service and reconditioning, the TransUnion values and the market estimate.
- **Only when bought:** the report sections. The car stores them in `trust_report_sections`. That is a union: a later order adds sections and never removes them.
- **Left out for one PDF** (#1649, owner, 31 December 2026). The dealer can switch off a report the car has. The app sends `leave_out=<code>`, once per report, on any of the three dealer routes.
  - Page one then says "Reports left out by the dealer: Accident.", so a missing report never reads as a clean one. It doesn't say what the report found.
  - Only a report the full copy would print is left out and named. A tyres and recall analysis that went out of date is not: the PDF is then the same as the full copy. An unknown code gets a 422.
  - The choice is part of the stored copy's fingerprint, and going back to an earlier choice serves its kept copy. Nothing is stored on the car, ordered or charged.
  - The covering dealers' copy has no such option.
- **What counts as bought:**
  - every accident, spec or service order delivered on the car, however it was ordered;
  - the ownership order's `sections`;
  - for a car without the field (from before this change), its factory options copy and its tyres and recall analysis too. An ownership order from before carries no `sections` and counts as both ownership and finance. Existing Trust Reports therefore print as before.
- **Bought as finance history alone**, the ownership report stays closed to dealers. The car's page shows it as not ordered, its PDF returns 404, and the dealer view (`ownership_report_view`) holds title holders only. Ordering the ownership report later opens the one held, with no supplier call and one charge.
- **Bought as the ownership report alone**, the title holders stay closed to dealers (`trust_sections.finance_withheld`). The dealer view lists owners only. The downloaded ownership report leaves out every section, column, row and labelled line about finance or a title holder, whatever its section is called: "Financial Interest", "Financed by", "Settlement", a bank's name and the like. A label on a line of its own ("Title Holder:") takes its value with it, up to the next label or owner, even when the value is bold or in a larger type: the reader joins such a value to its label before it looks for headings. An owner whose own name holds such a word stays (`without_finance` in [cartrust_ownership.py](../../backend/services/cartrust_ownership.py), shared with the Trust Report). If nothing else is left, it answers 422. Adding Finance history opens them from the data held, with no supplier call and one charge.
- **Shown whole:** an ownership order from before this change, a VIN reports page order (it has no separate Finance history to buy), and everything an admin opens.
- **The tyre estimate and recalls** in the downloaded ownership report print for a dealer only when that report is bought.
- **The covering dealers' copy** prints the same sections and stays free. The sections are part of its fingerprint.
- **Finance history** prints only when bought. Its names pass through the ownership cleaner (`person_text`), and the same rule (`without_finance`) leaves everything about finance out of the ownership page without it. The ownership history without finance lists owners only.
- **While a picked report is on its way** the PDF waits. The history wait returns 409, as before. A pending tyres job returns 409 with "This report is in progress: the tyres and recall analysis is still being made."

Charges follow the billing rule. Each is recorded only for what the dealer received, once, in the delivery's write, and never for an admin. Finance uses `capture.record("finance:<car>", "finance_history", …)` and tyres uses `capture.record("tyres:<car>", "tyres_recall", …)`. Both are recorded only while billing is on. The Trust Report fee is still `capture.trust_report` at the first build.

**Speed and cost.**
- The pick list reads a narrow projection, `trust_sections.PROJECTION`. It reads no photos, payloads or results, only their presence and status, and at most 50 order rows of two fields.
- A paid call happens only on the dealer's Order and generate PDF, never on opening. Each paid call goes through its report's existing claim. Ownership and finance share one supplier call.
- The builder polls only the small sections read, every 20 seconds for at most 15 minutes, while a tyres job runs.
- There is no new table, index or setting.

Tests: [test_trust_report_picks.py](../../backend/tests_docstore/test_trust_report_picks.py), the finance cases in `test_trust_report_privacy.py`, the `picked_sections` golden case in `test_valuation_pdf_golden.py`, the picked job in `test_report_ai.py` and the callback charges in `test_cartrust_callback.py`.

## Odd text in a PDF, and repeated VIN reports (#1510)

- [SafeParagraph](../../backend/pdf_safety.py) prints text as plain characters when ReportLab can't read it as markup. It now also covers markup that ends in an `IndexError`, such as `<para></para>`, so a typed note can't stop a report from being built.
- `GET /api/reports/catalog` is removed. No screen used it. The reports a car can have come from the Trust Report's own pick list.
- The same VIN report ordered again within a day opens the stored one ([billing](billing.md)).

## Fewer database round trips (#1444)

The Trust Report's [pick list](../../backend/routes/submission_pdfs.py) reads the car, its reports and the state of its tyre check in one statement: two round trips instead of four, sign-in included. What may be picked, what is charged and the check when the report is made are the same.

## Finding stored ownership reports to derive again (#1444)

Each server start derives again every completed ownership report that an older version derived. [`_cars_due`](../../backend/routes/cartrust_reports.py) asks for a page of those car IDs through the car's index, and [`rederive_stored_ownership`](../../backend/routes/cartrust_reports.py) then reads and checks each report by itself, as before. The search used to open every car in full, photos and stored PDFs included. Its cost now follows the number of completed ownership reports, not the number of cars. Reports ordered on their own, without a car, use the general filter as before.

## Ownership report files and a new encryption key (#1499)

A stored ownership report file is named by the hash of its sealed bytes. Sealing it with a new key therefore makes a new file.
[`cartrust_files.reseal`](../../backend/services/cartrust_files.py) stores that file, reads it back and changes the car, the VIN
order and the trash entry that name it in one transaction. The report inside is the same, so the texts and prices already made
from the car stay current and are not made again. That also holds for a car in the trash, and for one that is restored before
or after the move. A report file that won't open is passed by and reported, and the other files still move. No supplier is
called.

## Names and dates on the printed documents (#1499)

- **One dealership name.** The Trust Report's [header](../../backend/pdf_valuation/header.py) prints the same present name as its dealership block. The valuation layout version moved on, so a stored report with the older name is built again when it is next opened.
- **The archive date.** An archived car's report gives the day the car left the lists, worked out by [the same rule](../../backend/core/deals.py) as the lists. It used to print the day the car was loaded or priced.
- **The panel.** The [reconditioning sheet](../../backend/pdf_documents/reconditioning.py) names the panel on each panel line, as the Trust Report does.
- **Invoice details.** The dealer's own [invoice details PDF](../../backend/routes/account.py) prints names, addresses and notes exactly as typed, including `&` and `<`.

## After the UX check of 25 December 2026 (#1536)

The valuation PDF is the "TradeApp Trust Report" in its title, terms, seal and file name (owner, 25 Dec 2026). Only the spelling changed in the terms. Stored versions keep the name they were built with.

## Photos in reports of a car completed after its deal (#1533)

A report built after the car is completed reads its recon photos from the same manifest as before. Those saved while the car was unseen stay with their lines in the [photo store](../../backend/core/photo_store.py), so they are printed beside the ones added on completion. Inspection photos are not printed. The details are part of what a report is built from, so the next request builds a new version; one already stored does not change.

## The services in the service book (#1569)

When the dealer ticked the services due by the car's mileage, the [Trust Report](../../backend/pdf_valuation/service.py) prints "Services done" and, when any are missing, "Not in the book" with the service history, in the words the app uses. Nothing is printed when the dealer skipped them. The record is part of what a report is built from, so a stored version doesn't change and the next request builds a new one.

## Whose cars Deal outcomes and VIN reports show (#1612)

[Deal outcomes](../../backend/routes/stats.py), [Stock](../../backend/routes/stock.py) and [VIN reports](../../backend/routes/vin_reports.py) show a person's own rows only at the dealerships they belong to now, as My Valuations does. Before, a row they made was found by their id alone, so it would have followed them when they were moved ([tenancy](tenancy-architecture.md#moving-a-person-to-another-dealership-1612)). Admins see everything, as before.

## A warranty nobody answered (#1613)

The Trust Report prints "Not answered" for a factory warranty with an empty status. The older yes/no field beside it is read only for a car saved before the status existed, so an unanswered warranty no longer prints as "Expired / None". Stored PDF versions stay as they were printed.

## A VIN the police assigned (#1632)

`vin_cell` in [vehicle.py](../../backend/pdf_valuation/vehicle.py) prints the same **Police Assigned VIN** badge and note as the app under a VIN that starts with AAPV, in every edition of the Trust Report. The rule is `police_vin` in [vin.py](../../backend/core/vin.py). The older valuation cache gets a new fingerprint for these cars only, so `VALUATION_PDF_VERSION` did not change. Stored copies follow the builder's code as always. Reports sold by a supplier are not changed.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-16 | #909 | Verified current Trust Report editions, audiences and billing boundary against the cited source. |
| 2026-12-14 | 3.5 | Recon images in exports in review for #609. Scope limited to this change. |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Added technical implementation, settings, test and maintenance details |
| 2026-12-09 | 3.0 | Source-depth implementation, configuration, sequence/state and failure contracts |
| 2026-12-12 | 3.1 | Mapped the four builder choices and dealer marking in review (#940). Only this section was checked. |
| 2026-12-12 | 3.2 | Added “Body panels in the Trust Report” (#948). Only this section was checked. |
| 2026-12-13 | 3.3 | Updated vehicle condition in the trust report for #965. Review limited to this section. |
| 2026-12-14 | 3.4 | Updated the owner report pipeline and disabled-storage checks in review for #925 and #439. |
| 2026-12-14 | 3.5 | Covered stored PDF and report attachment verification for isolated copies (#277). Only this section was checked. |
| 2026-12-14 | 3.6 | Updated vehicle condition in the trust report for wheel and mechanical findings (#1012). Only this section was checked. |
| 2026-12-14 | 3.7 | Added “The car's model in reports” (#1020). Only this section was checked. |
| 2026-12-14 | 3.8 | Added “Recon photos sent by upload” (#1029). Only this section was checked. |
| 2026-12-14 | 3.9 | Checked the add-only purchase offer flow in the report builder (#1024). |
| 2026-12-14 | 3.10 | Documented Detailing in the vehicle condition section (#1033). Reviewed this section only. |
| 2026-12-14 | 3.11 | Trust Report workflow evidence (#1043). Only this change was reviewed. |
| 2026-12-14 | 3.12 | Added “The condition block” (#1037). Only this section was checked. |
| 2026-12-15 | 3.13 | Title holders in the Trust Report and Ownership Report tables (#1087). Only this change was reviewed. |
| 2026-12-15 | 3.14 | Ownership in the covering dealer's Trust Report (#1124, in review). Only this section was checked. |
| 2026-12-15 | 3.15 | Recovery of stored reports for development (#1158). |
| 2026-12-16 | 3.16 | Report inputs and display cache isolation (#1196, scoped review). |
| 2026-12-16 | 3.17 | No price on ordered car and VIN report PDFs (#848, in part). Only this section was checked. |
| 2026-12-16 | 3.18 | Ownership report without an ownership section: a durable hold from delivery, one automatic re-order, the start-up sweep of every open hold (#1114, review). Only this change was reviewed. |
| 2026-12-16 | 3.19 | The profit analysis PDF and its stored-document kind removed (#833). Only this section was checked. |
| 2026-12-16 | 3.20 | Report inputs after photo writes moved outside the sweep lock (#923) and Cloudinary removed (#148). Only this paragraph was checked. |
| 2026-12-16 | 3.21 | Report delivery records its named event in the same transaction (#326). Only this section was checked. |
| 2026-12-17 | 3.22 | List photo order (#1275). Only this section was checked. |
