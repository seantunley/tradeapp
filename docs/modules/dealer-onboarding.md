# Dealer onboarding (draft implementation)

## Identity and scope

PR #701 implements the intake portion of #968. See the [technical reference](../architecture/technical-reference.md) for the surrounding modules.

Entry points include /onboarding (Expo Router auth group), and the existing /register page links to it. Website CTA should link to the TradeApp hostname over HTTPS, optionally with the existing bounded ref referral code. Do not put contact information or draft capabilities in URLs. Existing anti-framing headers remain intact; iframe embedding is intentionally not enabled. The app's current public registration endpoint and admin approval remain unchanged for legacy clients.

## Architecture

```mermaid
flowchart LR
    Applicant[Applicant] --> Wizard[Public wizard]
    Wizard --> Draft[Draft commands]
    Wizard --> Submit[Access request]
    Draft --> Store[(Access requests)]
    Submit --> Store
    Submit --> Outbox[Notification outbox]
    Admin[Platform admin] --> Review[Admin review]
    Review --> Store
```

## Implementation

[DealerOnboarding](../../mobile/src/redesign/onboarding/DealerOnboarding.tsx) manages step transitions, resets one-use verification state and serializes saves in one window. [Draft commands](../../backend/routes/onboarding.py) and [submission](../../backend/routes/access_requests.py) use the same database lock to protect against simultaneous requests from separate windows. Admins accept or decline an application in the cockpit (#724).

## Data model

The same PostgreSQL docstore access_requests collection holds draft and submitted records. No new dealership or user is created by a public request. Drafts expire after 7 days, with a random 256-bit capability stored only in the app's existing storage abstraction; the server retains a hash and AES-GCM encrypted draft payload bound to the record ID. A revision prevents overwriting another window's draft. Only the capability is stored on the device, not the application fields. Native storage uses SecureStore; the existing web adapter uses browser storage, which is accessible to same-origin script. Clear the capability on discard or confirmation; shared devices should discard drafts. A final submit uses the same record ID and queues the existing notification transactionally; a repeated submit with the same valid capability returns its original reference. Existing final request rate limits remain separate from the draft-start quotas.

Submitted contact details retain the existing access-request schema; additional business/consent fields are encrypted with core.field_crypto and are returned only from admin-authorized detail reads. The existing 180-day application retention mechanism purges submitted applications, their queued email and entity audit entries. Expired draft payloads and audit entries are purged by that same job. Draft command audit paths use a 7-day retention cutoff. Review the privacy policy for the new draft and tax information processing before public launch.

| Wizard field | Destination when an admin accepts the application |
| --- | --- |
| first_name, surname, mobile, role | dealer_info.first_name, last_name, phone, job_title |
| email, referral_code | user.email, referred_by_code (kept only when it matches a dealer) |
| dealership, address, province | dealerships.name, address, province |
| company_reg_no, vat_no | dealerships.company_reg_no, vat_no |
| website, accounts_contact fields | dealership website and accounts_contact |
| registered_name, entity_type, tax_no, registered_address, regions, additional_sites | retained in encrypted application until explicit verified mapping/schema is agreed |
| notification choice, privacy acknowledgement, application declaration, marketing | versioned application record; not automatically copied into user preferences |

Admins find submitted applications in Cockpit > Accounts > Applications, beside ordinary access requests. A full application carries a "Full application" badge (the directory read returns `full_application`) and a Review application button that opens its details. Accept (on the open application, or on the row for a short request) creates the dealership from the application and the applicant's dealer account in one transaction, with the Manager and Give Cover switches the admin chose (Manager is preset for a dealer principal or used car manager). When a live dealership with the same name already exists, the admin may add the person to it instead; a switched-off one must be renamed first. When notification email is ready, the applicant gets a welcome email with a single-use link to choose their password, lasting 3 days (#1130), and no password is shown to anyone. Otherwise the account gets a generated password, returned once for the admin to give the applicant privately. Decline needs a one-line reason, kept on the application, and creates nothing. When email is ready the applicant gets a short, polite note without the reason. Either decision marks the application `accepted` or `declined` with the admin and time, so it leaves the list; a second decision finds it decided (404). An application past its purge date is neither listed nor decidable. An email that already has an account is refused. A dealership name is claimed under one lock shared by acceptance, admin creation and admin rename, and compared ignoring case and spacing, so those paths cannot create the same name twice (legacy per-user dealership repair is outside it). The SA identity number is still added on the person's page. Bank details are deliberately not requested anonymously.

### Supporting documents (#728)

The Supporting documents step takes optional files for three kinds: company registration documents, proof of trading address and other verification documents. [core/onboarding_documents.py](../../backend/core/onboarding_documents.py) holds the rules; the [draft and admin routes](../../backend/routes/onboarding.py) use them, and the wizard's [DocumentsStep](../../mobile/src/redesign/onboarding/DocumentsStep.tsx) uploads.

```mermaid
flowchart LR
    Wizard[Documents step] -->|file bytes and X-Draft-Token| Check[Check and clean]
    Check -->|sealed| R2[(Private R2: applications namespace)]
    Check --> Row[(Application row: file list only)]
    Review[Admin review] -->|admin sign-in, audited| R2
    Row -->|accepted| File[(Dealership file)]
    Purge[Daily retention] --> R2
```

- Storage: each file is sealed with the field encryption key, bound to its object name, and put in the private R2 bucket under `applications/<application id>/<random id>`. No public or signed link exists. The application row keeps only a short list (id, kind, type, size, hash, time), so reading the application or the queue never reads a file. Without the R2 settings the step stays informational and the upload route answers 503; a resumed draft that already holds files still lists them, lets them be removed and counts them on Review, so nothing is sent unseen.
- Checks, on the server, by the file's own bytes: a PDF, JPEG, PNG or WebP of at most 10 MB. Images are decoded and saved again as a plain JPEG at most 2400 px on the long edge, dropping metadata and anything hidden in the file. A PDF is read object by object and refused when it is password-protected or carries active content (scripts, launch, form submission, embedded files, media, XFA, automatic actions). There is no virus scanner (owner's choice, 16 December 2026); these checks and the attachment-only download stand in for one. The app also shrinks photos before upload.
- In the wizard (#1151): on a desktop browser each document kind is also a drop zone, with the same type, size and image-shrinking checks as the file picker (one file per drop; a file dropped beside a zone is ignored rather than opened by the browser). Every upload shows its stage on the button ("Preparing…" while a photo is shrunk, "Uploading N%" with a progress bar while the bytes go, "Checking…" while the server checks the file). Progress comes from XMLHttpRequest upload events; the request is the same bytes-and-header upload as before.
- Limits: 8 files and 40 MB per application, 30 uploads over a draft's life, two files checked at once per server.
- Who: the applicant adds and removes files with the draft's capability while the draft is open (the token travels in the `X-Draft-Token` header, never a URL) and never reads one back. Each upload and removal answers with the whole current list, and the submission names the files the applicant reviewed: if another window added or removed one meanwhile it is refused (409) and the wizard reloads. A submission that leaves the list out or sends null counts as naming no files, so an older client can send only a draft that holds none. The wizard holds Continue and Submit while an upload or removal is on its way. Once the application is sent its files are fixed. Admins download a file from the application review: on the web it is saved through a download link and never shown in a tab, and on a phone it goes to the share sheet. The read is recorded as `onboarding.document_viewed` in its own transaction before any byte is sent, so a file is never sent without its record.
- Retention (owner, 15 December 2026): a discarded draft's files are deleted at once; a declined or undecided application's go with it at the 180-day purge. Accepting moves the list to the dealership's `verification_documents` (the application keeps none, so the dealership alone decides what is kept), and those files stay until an admin removes one from Cockpit > Accounts, the dealership's Verification documents (recorded as `dealership.document_removed`). The daily retention job then deletes any file that no application or dealership names, except under an open draft, where an upload may still be being recorded.

## API and events

```mermaid
sequenceDiagram
    participant UI as Wizard
    participant API as Access API
    participant DB as Access requests
    UI->>API: Start with web verification where configured
    API->>DB: Check quotas and insert sealed draft
    API-->>UI: Capability and revision zero
    UI->>API: Save with capability and revision
    alt Revision differs
        API-->>UI: Conflict, reload before editing
    else Current
        API->>DB: Seal data and increment revision
        API-->>UI: New revision
    end
    UI->>API: Submit with fresh check and current revision
    API->>DB: Promote and enqueue support email atomically
    API-->>UI: Existing record ID as reference
```

The cockpit lists applications through `/api/admin/dealer-directory/applications`, which pages, searches and leaves out drafts. GET `/api/admin/onboarding` still lists up to 200 unexpired submitted applications, newest first. GET `/api/admin/onboarding/{application_id}` requires admin access and records the detail read. POST `/api/admin/onboarding/{application_id}/accept` takes `manager`, `cover_agent` and an optional `dealership_id`, and returns the dealership, the user, `welcome_email` and the one-time password (null when the welcome email was queued); decline returns `applicant_emailed`; a name clash returns 409 with `dealership_id` and `dealership_name` when that dealership can be used. POST `/api/admin/onboarding/{application_id}/decline` takes `reason`. Both lock the application first and record `dealership.created`, `user.created`, `application.accepted` or `application.declined` in the same transaction as the change. No response may be cached.

Documents: POST `/api/access-requests/draft/documents?kind=registration|address|other` takes the file as the body with `X-Draft-Token` and returns the file's listing (201); POST `/api/access-requests/draft/documents/delete` takes `token` and `id`. Draft start and read return `documents` and `documents_available`. The admin detail read returns `documents`; GET `/api/admin/onboarding/{application_id}/documents/{document_id}` sends one file as an attachment with `no-store` and a sandbox policy. For an accepted dealership: GET `/api/admin/dealerships/{id}/verification-documents`, GET `.../{document_id}` and POST `.../{document_id}/delete`.

## Configuration

Use the existing web site key, verification secret and allowed hostnames for the access_request action. The browser must obtain separate tokens for start and submission. Native clients do not show a widget. Where the server secret is absent, the shared sign-in policy skips the check. Verify configuration before enabling traffic.

## Security and privacy

Promotion intentionally retains the digest, draft_ip and draft_created_at until the submitted row expires at 180 days. The digest allows a lost response to be recovered without duplicating a submission or revealing its answers. The start address and timestamp count toward the rolling 24-hour start quota even after promotion. They no longer affect quotas after that window, but remain subject to row retention. Never include the capability in a URL or log. Discard removes the digest and ciphertext immediately and expires its quota marker after one day.

## Performance and scale

Five seconds without changes trigger one pending save. Navigation and Save and exit flush immediately. Matching snapshots skip writes. This reduces encryption, contention and audit traffic while preserving the request trail. Start checks the web token before taking the shared lock. The rolling 24-hour ceiling is eight starts per address and 250 overall. With server verification configured, the last 50 starts require a verified web request. The address limit still applies, including the shared unknown-address fallback. Review the threshold against actual native traffic before launch.

## Reliability and failure

A revision conflict stops editing and automatic retries. Reload fetches the current server copy and replaces unsaved edits. Transient save errors permit a manual retry. A failed local capability write keeps the page open and disables Save and exit. Closing before autosave may lose pending edits.

## Monitoring and operations

Track rate-limit responses, conflict rates, submission failures and outbox retries separately. Check address attribution when unrelated applicants hit the same quota. Inspect retention job outcomes without logging form contents. Do not resend an application to repair an email failure.

## Deployment and recovery

See the [deployment checklist](../architecture/deployment-and-release.md). Keep the API compatible with existing short registrations and existing drafts during a rollback.

## Testing

[Document tests](../../backend/tests_docstore/test_onboarding_documents.py) cover file checks, sealing, limits, access and retention. [API tests](../../backend/tests_docstore/test_onboarding_api.py) exercise verification, quota reservation, concurrent revisions, queue filtering, admin access and idempotent submission. [Model tests](../../mobile/__tests__/dealerOnboardingModel.test.ts) cover validation. Check two windows against one draft and confirm stale saves offer reload only.

## Known limitations and decisions

- Supporting documents are uploaded to private, encrypted R2 (#728, above). No virus scanner for now (owner, 16 December 2026, #1151): the content checks stand in for one; #1151 stays open for it. Never route these documents through public R2 links.
- Platform trading terms are not present in the existing public registration flow. Current declaration concerns the application only; publish approved terms and versioned consent evidence before activation.
- Accept and decline are built (#724). Still open there: a "needs information" state and document checks. Accept and decline email the applicant (#1130).
- Confirm Cloudflare rate limits for /api/access-requests/draft, test public route across PWA/native and deployed environments, review draft expiry and security tests (API tests now exercise capability, replay, revision, expiry, discard, admin access and encryption), and run full CI. No production deployment or origin/CSP changes in this PR.

### Dealer-facing experience upgrade (PR #701)

The applicant starts or resumes a draft explicitly. The application uses one bundled showroom image, a six-step desktop progress rail and a compact phone header with persistent actions. Step changes respect reduced motion. The registration link carries only the referral code. Local South African mobile numbers use the +27 prefix. Explicit international numbers remain supported. The verification checklist asks applicants to prepare documents for later verification.

Navigation saves the target step and current values before moving. Save and exit returns to sign-in only after a successful save with a stored resume key. Return on this device within seven days to continue or confirm discard. A stale save, discard or submission cannot replace or remove a newer revision. Reload the newer draft and explicitly confirm the intended action again. Section edits from Review return directly to Review, which omits blank optional values. Both web registration paths use the existing access request check at final submission and renew the single-use token after each attempt.

No infrastructure changes. Admin workflow enhancements are tracked in #724. Cross-device email resume, verified email, secure upload, applicant confirmation email and live-device accessibility and performance tests remain separate launch gates. The marketing website link is outside this PR.

## Revision history

13 December 2026 — #968 / PR #701. Registered the module, documented quota and retention decisions, and added first-step verification and stale autosave recovery. This describes the branch implementation.

15 December 2026 — #724. Accept and decline in Cockpit > Accounts > Applications: one step creates the dealership and the dealer account from the application, with a one-time password.

15 December 2026 — #728. Supporting documents: optional uploads in the wizard, sealed in private R2, read by admins from the application review; accepted dealerships keep theirs on file until an admin removes them.

15 December 2026 — #1130. Accepting emails a welcome with a set-password link instead of showing a password, when email is ready; declining emails a short note without the reason.

16 December 2026 — #1151. Desktop drag and drop onto each document kind, and upload progress in the wizard. No virus scanner for now (owner).
