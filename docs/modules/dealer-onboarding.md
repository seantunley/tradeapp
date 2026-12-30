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

Admins find submitted applications in Cockpit > Accounts > Applications, beside ordinary access requests. A full application carries a "Full application" badge (the directory read returns `full_application`) and a Review application button that opens its details. Accept (on the open application, or on the row for a short request) creates the dealership from the application and the applicant's dealer account in one transaction, with the Manager and Give Cover switches the admin chose (Manager is preset for a dealer principal or used car manager). The admin can correct the email and the dealership name in the form first, or add the person to an existing dealership (#1612, below). When a live dealership with the same name already exists, the form offers it; a switched-off one must be renamed first. When notification email is ready, the applicant gets a welcome email with a single-use link to choose their password, lasting 3 days (#1130), and no password is shown to anyone. Otherwise the account gets a generated password, returned once for the admin to give the applicant privately. Decline needs a one-line reason, kept on the application, and creates nothing. When email is ready the applicant gets a short, polite note without the reason. Either decision marks the application `accepted` or `declined` with the admin and time, so it leaves the list; a second decision finds it decided (404). An application past its purge date is neither listed nor decidable. An email that already has an account is refused, and its application is listed as such (#1612, below). A dealership name is claimed under one lock shared by acceptance, admin creation and admin rename, and compared ignoring case and spacing, so those paths cannot create the same name twice (legacy per-user dealership repair is outside it). The SA identity number is still added on the person's page. Bank details are deliberately not requested anonymously.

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

### Needs information, receipt, resume link and email check (#724, #727)

```mermaid
stateDiagram-v2
    [*] --> draft: start
    draft --> new: submit (receipt email)
    new --> needs_info: admin asks a question
    needs_info --> new: applicant answers once (answered)
    needs_info --> needs_info: admin asks again (newest link only)
    new --> accepted
    new --> declined
    needs_info --> accepted
    needs_info --> declined
    declined --> new: admin reopens (before the purge date)
```

- **Needs information (#724).** On a full application's review page an admin chooses Ask for information and writes a question (up to 1,000 characters). The application becomes `needs_info`, is listed with a "Needs information" badge (the list's status filter: All open, New and answered, Needs information) and can still be accepted or declined. Each question is kept in `info_requests` (`id`, `asked_at`, `asked_by`, the question sealed as `message_enc`). When notification email is ready the applicant gets "We need a little more information" in the same transaction; the email never contains the question. Its button opens `/application-reply#token=<secret>`: the secret is made when the email goes out (notifications/dispatch), only its hash is kept (`reply_grant_hash`, 14 days), and asking again replaces it. The link is bound to its question (`reply_request` names the newest question; `reply_grant_for` the one a link answers): an email for an earlier question still in the queue is skipped, never sent with a link to the newer question, and a link stops working once a newer question is asked. Files the applicant uploaded for an unanswered question that was replaced stay with the answer in progress: the new question's reply page shows them, and the applicant can remove them before sending. The page reads the question, takes one answer (up to 2,000 characters) and, where private storage is on, extra documents under the same rules and limits as the draft's (`reply_documents` until sent, then added to `documents`). Sending seals the answer on the question (`reply_enc`, `replied_at`, `document_count`), returns the application to `new` with `last_reply_at` (listed as "Answered"), ends the link and emails support a short note with only the reference. A decision also ends the link. The review page shows every question and answer in order. Without email the status still changes and the admin is told to contact the applicant.
- **Receipt (#727).** Every request and application sent while email is ready queues one `application_received` email (key `received:<id>`, so a repeated submit never queues a second) with the short reference `AP-` and the first eight characters of the id. No other detail is in it. The submit response says `receipt`, and the confirmation screen then says the reference was emailed. Support's email and the cockpit use the same reference, and the cockpit search finds an application by it.
- **Continue on another device (#727).** From the wizard, Continue on another device saves the draft and emails the address saved in it a link to `/onboarding#resume=<secret>`, made at send time, single use, 24 hours (`resume_grant_hash`). It is asked for with the draft's capability only, so it never recovers a draft for someone who doesn't hold it, and nobody can learn whether an address has a draft. Using it gives the draft a new capability and stores it on the new device; the old device's copy stops working. The link is bound to the address it went to (`resume_grant_fp`): saving a different address revokes, in the same write, every link and code sent to the old one, the saved contact and its confirmation, so changing the address back never revives them. A used link or code also spends its request, which can't be minted again. Opening it proves the applicant reads that address, and only that one. Each ask has a request id (`resume_request`, `code_request`, no secret): only the newest ask's email gets a working link or code, and only the delivery that claims it first (`resume_claim`, `code_claim`); an older email still in the queue or a duplicate is skipped. Using a link is a conditional update, so two tabs can't both use it. The address is sealed on the draft (`contact_email_enc`) only while the draft is open and removed when it is sent or discarded.
- **Email check (#727, off).** With `ONBOARDING_EMAIL_VERIFICATION=true`, the contact step and Review show Confirm your email address: a six-digit code (made at send time, a keyed hash kept, 15 minutes, five tries) is emailed to the saved address, and a full application can't be sent until the address it names is confirmed (422). Changing the address needs a new confirmation. The review page says whether the applicant confirmed it (`email_verified_fp`, a keyed fingerprint). Short access requests are not covered.
- **Limits.** Codes and resume links together, counted as emails over the last 24 hours: five per draft, a minute apart; five per email address and ten per caller across all drafts. Each send is kept as its own entry on its draft (`email_send_log`: time, keyed address fingerprint, caller), so changing the saved address or asking from another draft never hides an earlier send; the limits are read under the shared lock every send takes. The log stays with the application, including after a decision; when the purge deletes an application with sends from the last 24 hours, those entries move to a `send_log` row holding only them, deleted once the last is a day old; such rows never count as applications for the submission limits. The daily run also drops the send log from kept applications once all its entries are a day old. Links and codes go in the URL fragment or the email body only, never a query string, a log or the queue. The page wipes the fragment from the address bar as soon as it reads it.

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
    alt Revision differs, and not after this window's own lost answer
        API-->>UI: Conflict, reload before editing
    else Current
        API->>DB: Seal data and increment revision
        API-->>UI: New revision
    end
    UI->>API: Submit with fresh check and current revision
    API->>DB: Promote, enqueue support email and applicant receipt atomically
    API-->>UI: Short AP- reference and whether a receipt was queued
```

Applicant commands on POST `/api/access-requests/draft` besides start, read, save and discard (#727): `send_link` and `send_code` (with `token`) answer `{"sent": true}`, 422 without a valid saved email, 429 past a limit and 503 when email can't go out; `verify_email` (`token`, `code`) answers the draft (400 with the reason when the code is wrong, run out or for an older address); `resume` (`grant`, no `token`) answers the draft and its new `token`, 404 once used or expired. Start and read return `email_verification` and `verified_email`. POST `/api/access-requests/reply` takes `action` `read` or `send`, `token`, `message` and `document_ids`; files go to POST `/api/access-requests/reply/documents?kind=` with `X-Reply-Token` and `/api/access-requests/reply/documents/delete`. POST `/api/admin/onboarding/{application_id}/request-info` (admin, full applications) takes `message` and returns `status` and `applicant_emailed`. The admin detail read adds `status`, `reference`, `history` and `email_confirmed`; the list adds `answered` and a `status` filter. Events: `application.info_requested` and `application.info_received`, each in the same transaction as its change.

The cockpit lists applications through `/api/admin/dealer-directory/applications`, which pages, searches and leaves out drafts. GET `/api/admin/onboarding` still lists up to 200 unexpired submitted applications, newest first. GET `/api/admin/onboarding/{application_id}` requires admin access and records the detail read. POST `/api/admin/onboarding/{application_id}/accept` takes `manager`, `cover_agent`, an optional `dealership_id` and an optional corrected `email` and `dealership`, and returns the dealership, the user, `welcome_email` and the one-time password (null when the welcome email was queued); decline returns `applicant_emailed`; a name clash returns 409 with `dealership_id` and `dealership_name` when that dealership can be used. POST `/api/admin/onboarding/{application_id}/decline` takes `reason`. Both lock the application first and record `dealership.created`, `user.created`, `application.accepted` or `application.declined` in the same transaction as the change. No response may be cached.

Documents: POST `/api/access-requests/draft/documents?kind=registration|address|other` takes the file as the body with `X-Draft-Token` and returns the file's listing (201); POST `/api/access-requests/draft/documents/delete` takes `token` and `id`. Draft start and read return `documents` and `documents_available`. The admin detail read returns `documents`; GET `/api/admin/onboarding/{application_id}/documents/{document_id}` sends one file as an attachment with `no-store` and a sandbox policy. For an accepted dealership: GET `/api/admin/dealerships/{id}/verification-documents`, GET `.../{document_id}` and POST `.../{document_id}/delete`.

## Configuration

Use the existing web site key, verification secret and allowed hostnames for the access_request action. The browser must obtain separate tokens for start and submission. Native clients do not show a widget. Where the server secret is absent, the shared sign-in policy skips the check. Verify configuration before enabling traffic.

`ONBOARDING_EMAIL_VERIFICATION` (Railway variable, not a secret): `true` requires the email check above; unset or false is the default (owner, 16 December 2026: configurable, off for now). It needs notification email working, or applicants can't get a code and full applications can't be sent. Receipts, resume links and the question emails use the notification layer and go out only when it is ready; `APP_BASE_URL` must be an https address for the links.

## Security and privacy

Promotion intentionally retains the digest, draft_ip and draft_created_at until the submitted row expires at 180 days. The digest allows a lost response to be recovered without duplicating a submission or revealing its answers. The start address and timestamp count toward the rolling 24-hour start quota even after promotion. They no longer affect quotas after that window, but remain subject to row retention. Never include the capability in a URL or log. Discard removes the digest and ciphertext immediately and expires its quota marker after one day.

## Performance and scale

Five seconds without changes trigger one pending save. Navigation and Save and exit flush immediately. Matching snapshots skip writes. This reduces encryption, contention and audit traffic while preserving the request trail. Start checks the web token before taking the shared lock. The rolling 24-hour ceiling is eight starts per address and 250 overall. With server verification configured, the last 50 starts require a verified web request. The address limit still applies, including the shared unknown-address fallback. Review the threshold against actual native traffic before launch.

## Reliability and failure

A revision conflict stops editing and automatic retries. Reload fetches the current server copy and replaces unsaved edits. Transient save errors permit a manual retry. When the answer to a save is lost, the server may already hold it under a newer revision. The wizard numbers its saves, so the next save, discard or Submit follows its own earlier one instead of being told that another window changed the draft (#1499). A change from another window still stops editing. A failed local capability write keeps the page open and disables Save and exit. Closing before autosave may lose pending edits.

## Monitoring and operations

Track rate-limit responses, conflict rates, submission failures and outbox retries separately. Check address attribution when unrelated applicants hit the same quota. Inspect retention job outcomes without logging form contents. Do not resend an application to repair an email failure.

The daily retention job also clears inactive [outside sale](outside-sales.md) quota keys after application cleanup. Its returned request count excludes these keys.

## Deployment and recovery

See the [deployment checklist](../architecture/deployment-and-release.md). Keep the API compatible with existing short registrations and existing drafts during a rollback.

## Testing

[Follow-up tests](../../backend/tests_docstore/test_onboarding_followups.py) cover "needs information" and the one answer, the receipt, the resume link and the email check (#724, #727); [link tests](../../mobile/__tests__/onboardingLinks.test.ts) cover reading a secret from the fragment. [Document tests](../../backend/tests_docstore/test_onboarding_documents.py) cover file checks, sealing, limits, access and retention. [API tests](../../backend/tests_docstore/test_onboarding_api.py) exercise verification, quota reservation, concurrent revisions, queue filtering, admin access and idempotent submission. [Model tests](../../mobile/__tests__/dealerOnboardingModel.test.ts) cover validation. Check two windows against one draft and confirm stale saves offer reload only.

## Known limitations and decisions

- Supporting documents are uploaded to private, encrypted R2 (#728, above). No virus scanner for now (owner, 16 December 2026, #1151): the content checks stand in for one; #1151 stays open for it. Never route these documents through public R2 links.
- Platform trading terms are not present in the existing public registration flow. Current declaration concerns the application only; publish approved terms and versioned consent evidence before activation.
- Accept, decline and "needs information" are built (#724), and accept and decline email the applicant (#1130). Admins check documents by opening them from the review page; there is no separate per-document "checked" mark. The receipt, the resume link and the optional email check are built (#727); browser and native end-to-end tests of the emailed links are still to add.
- Confirm Cloudflare rate limits for /api/access-requests/draft, test public route across PWA/native and deployed environments, review draft expiry and security tests (API tests now exercise capability, replay, revision, expiry, discard, admin access and encryption), and run full CI. No production deployment or origin/CSP changes in this PR.

### Dealer-facing experience upgrade (PR #701)

The applicant starts or resumes a draft explicitly. The application uses one bundled showroom image, a six-step desktop progress rail and a compact phone header with persistent actions. Step changes respect reduced motion. The registration link carries only the referral code. Local South African mobile numbers use the +27 prefix. Explicit international numbers remain supported. The verification checklist asks applicants to prepare documents for later verification.

Navigation saves the target step and current values before moving. Save and exit returns to sign-in only after a successful save with a stored resume key. Return on this device within seven days to continue or confirm discard. A stale save, discard or submission cannot replace or remove a newer revision. Reload the newer draft and explicitly confirm the intended action again. Section edits from Review return directly to Review, which omits blank optional values. Both web registration paths use the existing access request check at final submission and renew the single-use token after each attempt.

No infrastructure changes. Admin workflow enhancements came in #724; cross-device email resume, verified email and the applicant receipt in #727 (above), secure upload in #728. Live-device accessibility and performance tests remain a separate launch gate. The marketing website link is outside this PR.

## Accepting an application and the send limits (#1459)

Accept makes a dealer account, so it needs the administrator's passkey or authenticator code from the last 10 minutes. The cockpit asks before the Accept form opens, because the check makes a new session and that would close the form. Declining and asking for more information do not need it. The limits on starting and sending applications count an IPv6 visitor by their /64 network.

## Putting an application right (#1612)

[Applications](../../mobile/src/features/admin-users/Applications.tsx) and its [Accept form](../../mobile/src/features/admin-users/ApplicationDecision.tsx) let an admin correct what an applicant got wrong:

- **Email and dealership name.** Both are shown in the Accept form and can be changed before the account is made, so the link goes to the corrected address. They are checked as the application was (a valid email; 2 to 120 characters on one line), the corrected values are saved on the application, and `application.accepted` lists the names of the corrected fields in `corrected`, never the values. A different email that already has an account is refused. An outside sale counts as converted only when the account uses the address the buyer was invited at.
- **An existing dealership.** Add to an existing dealership opens a [picker](../../mobile/src/features/admin-users/DealershipPicker.tsx) that finds a switched-on dealership by name. It reads up to six matches from the dealer directory, and nothing until something is typed. The server checks the chosen dealership under its lock, as before.
- **Already has an account.** An application whose email belongs to an account, of any kind and also an archived one, is listed with that badge and the reason. Accept is unavailable and Decline works. Until #1612 it was left out of the list, so nobody saw it.
- **Declined.** The Declined filter lists declined applications with their date and reason until the purge date. Reopen puts one back to `new` and records `application.reopened`. Declining erases none of the applicant's details (only the link of an unanswered question stops working), so a reopened application is whole. The purge date does not move, and past it an application is neither listed nor reopened. Reopening emails nobody. An application declined a second time emails its note again.
- A full application is the only kind that can be asked for more information. The page now says so.

Tests: [test_onboarding_decisions.py](../../backend/tests_docstore/test_onboarding_decisions.py), [test_dealer_directory.py](../../backend/tests_docstore/test_dealer_directory.py) and [applications.test.tsx](../../mobile/__tests__/applications.test.tsx).

## Purchase confirmation handoff (#991)

An optional purchase fragment opens the ordinary application. [DealerOnboarding](../../mobile/src/redesign/onboarding/DealerOnboarding.tsx) clears the fragment and offers to prefill a new draft or enter details manually. The buyer must choose to start. Existing drafts keep their original data. The [draft handler](../../backend/routes/onboarding.py) accepts a one-use grant with start after the usual checks. Only dealership, email and mobile transfer. The email remains unverified and every normal submission and acceptance check still applies. The same application ID and email must reach acceptance for [outside sales](outside-sales.md) to count an approved buyer.

## Verification recovery and monitoring (#1470)

The start screen waits for the saved-draft lookup and a fresh verification response before enabling Start application. Recovery reloads only verification. It preserves purchase prefill, referral details and the current form. No draft request occurs during a retry. Resuming a saved draft and completing intermediate steps requires no background challenge.

The review step mounts a new check before Submit application. Its response is consumed once. If verification fails, the dealer can retry in place without losing uploaded documents or entering information again. In Security NOC, Start application identifies the initial draft check. Access requests includes final submission.

## After the UX check of 25 December 2026 (#1536)

The application form, its emails and the answer page spell the brand "TradeApp". Steps, documents and retention are unchanged.

## Revision history

16 December 2026 — #991. Added optional purchase prefill and attribution after admin acceptance.

13 December 2026 — #968 / PR #701. Registered the module, documented quota and retention decisions, and added first-step verification and stale autosave recovery. This describes the branch implementation.

15 December 2026 — #724. Accept and decline in Cockpit > Accounts > Applications: one step creates the dealership and the dealer account from the application, with a one-time password.

16 December 2026 — #724, #727. "Needs information" with the applicant's one answer and documents, the receipt email with an AP- reference, the one-time link to continue on another device and the optional email check (off).

15 December 2026 — #728. Supporting documents: optional uploads in the wizard, sealed in private R2, read by admins from the application review; accepted dealerships keep theirs on file until an admin removes them.

15 December 2026 — #1130. Accepting emails a welcome with a set-password link instead of showing a password, when email is ready; declining emails a short note without the reason.

23 December 2026 — #1499. The wizard's own save after a lost answer is no longer taken for a change in another window. Only that behaviour was checked.

16 December 2026 — #1151. Desktop drag and drop onto each document kind, and upload progress in the wizard. No virus scanner for now (owner).
