# Dealer onboarding (draft implementation)

Entry points: /onboarding (Expo Router auth group), and the existing /register page links to it. Website CTA should link to the TradeApp hostname over HTTPS, optionally with the existing bounded ref referral code. Do not put contact information or draft capabilities in URLs. Existing anti-framing headers remain intact; iframe embedding is intentionally not enabled. The app's current public registration endpoint and admin approval remain unchanged for legacy clients.

## Data and lifecycle

The same PostgreSQL docstore access_requests collection holds draft and submitted records. No new dealership or user is created by a public request. Drafts expire after 7 days, with a random 256-bit capability stored only in the app's existing storage abstraction; the server retains a hash and AES-GCM encrypted draft payload bound to the record ID. A revision prevents overwriting another window's draft. Only the capability is stored on the device, not the application fields. Native storage uses SecureStore; the existing web adapter uses browser storage, which is accessible to same-origin script. Clear the capability on discard or confirmation; shared devices should discard drafts. A final submit uses the same record ID and queues the existing notification transactionally; a repeated submit with the same valid capability returns its original reference. Existing final request rate limits remain separate from the draft-start quotas.

Submitted contact details retain the existing access-request schema; additional business/consent fields are encrypted with core.field_crypto and are returned only from admin-authorized detail reads. The existing 180-day application retention mechanism purges submitted applications, their queued email and entity audit entries. Expired draft payloads and audit entries are purged by that same job. Draft command audit paths use a 7-day retention cutoff. Review the privacy policy for the new draft and tax information processing before public launch.

| Wizard field | Current destination at verified admin activation |
| --- | --- |
| first_name, surname, mobile, role | dealer_info.first_name, last_name, phone, job_title |
| email, referral_code | user.email, referred_by_code |
| dealership, address, province | dealerships.name, address, province |
| company_reg_no, vat_no | dealerships.company_reg_no, vat_no |
| website, accounts_contact fields | dealership website and accounts_contact |
| registered_name, entity_type, tax_no, registered_address, regions, additional_sites | retained in encrypted application until explicit verified mapping/schema is agreed |
| notification choice, privacy acknowledgement, application declaration, marketing | versioned application record; not automatically copied into user preferences |

The admin Dealers screen can view applications and details, then use its established creation/invitation workflow. SA identity number and password are handled only at the existing admin activation stage. Bank details are deliberately not requested anonymously.

## Remaining production gates

- Supporting documents step identifies required documents; file upload is intentionally disabled until a verified, scoped upload grant, quarantine/malware scanning, private encrypted R2 namespace, authorized download and retention/reconciliation are implemented. Never route these documents through anonymous uploads or public R2 links.
- Platform trading terms are not present in the existing public registration flow. Current declaration concerns the application only; publish approved terms and versioned consent evidence before activation.
- Add admin workflow state (verified, needs information, rejected, activated), pagination, explicit approved application-to-dealership mapping and notifications to the applicant.
- Confirm Cloudflare rate limits for /api/access-requests/draft, test public route across PWA/native and deployed environments, review draft expiry and security tests (API tests now exercise capability, replay, revision, expiry, discard, admin access and encryption), and run full CI. No production deployment or origin/CSP changes in this PR.

## Dealer-facing experience upgrade (PR #701)
Welcome/start and explicit same-device resume/discard choice; six-step desktop orientation and mobile sticky navigation; required-field completion; reduced-motion-aware transitions; save the target step and current values before advancing or going back (revision checked); failed saves keep the user on the current step and offer retry/reload. The final submission remains idempotent. Review allows inline edits to basic text fields, section edits for conditional fields, and explains the verification timeline. Document checklist explains purpose and allows continuing without upload. Optional accounts and website fields are collapsible. Do not promise a verification SLA before one is agreed. No new infrastructure or admin workflow added; admin enhancements tracked in #724. Cross-device email resume, verified email, secure upload, applicant confirmation email and live-device accessibility/performance tests remain separate launch gates. Website referral links are supported; actual marketing website CTA is not deployed here.
