# External dealers and outside purchase confirmation

## Scope and evidence

Issue #991 builds on the outside outcome in #645. Source baseline 696259143489a71a2989e093f2ef1ac125f3da9a. Code and local tests describe the proposed release. Nothing here certifies deployment, provider delivery, proof of ownership or authority to act for a business.

## User journey

The selling dealership’s manager opens **Settings → External dealers** or **More → External dealers** on mobile. Search, add, edit, archive and restore share one private directory. Each entry represents one contact at a business. Adding a contact never creates a user, sends an invitation or gives access. Choose one acting dealership before editing.

Under **Deal done → A dealer outside TradeAPP**, choose or add a buyer, enter the actual sale price in whole rand, review and choose whether to send. Include applicable VAT and exclude separate fees. An outside sale without a contact remains supported. The existing submission stays authoritative. Closing covers, saving a selected buyer snapshot and queuing delivery share one transaction.

Use the completed vehicle to check the request, select a corrected buyer, withdraw or replace a link. A mismatch needs manual reconciliation. A fresh request after a response requires a correction. The guest cannot modify a sale. The optional application link starts normal dealer onboarding with no automatic access or transfer of guest credentials.

## Architecture

```mermaid
flowchart TD
  Directory[Private external dealer directory] --> Review[Manager reviews outside sale]
  Review --> Sale[Save sale and close covers]
  Sale --> History[Outside sales by sale month]
  Sale --> Send{Send requested}
  Send -->|Yes| Queue[Transactional outbox]
  Send -->|No| Saved[Sale recorded without invitation]
  Queue --> Email[Private email link]
  Email --> SMS[Buyer requests SMS]
  SMS --> Confirm[One verified guest response]
  Confirm -->|Amounts match| Match[Buyer confirmed]
  Confirm -->|Different or disputed| Check[Needs review]
  Match --> History
  Check --> History
  Match --> Apply[Optional dealer application]
```

## Interfaces and storage

- [Directory and reporting](../../backend/routes/outside_dealers.py) require a dealer manager and one acting tenant. The server rechecks active reach and manager permission under write guard. GET /api/external-dealers accepts q, archived and offset. A page has 20 records. POST adds a contact. PUT /api/external-dealers/{contact_id} requires its current version. The server validates email and a South African mobile and deduplicates the normalised email/mobile pair within the tenant. The trading name is searchable. Representative, email and mobile are inside authenticated field encryption.
- [Outcome update](../../backend/routes/submission_edits.py) accepts the optional outside object with contact_id, contact_version, expected_version and send on PATCH /api/submissions/{id}/deal. The existing manager check and submission lock remain in force. A stale version returns 409. Existing requests without this object continue to work.
- [Sale evidence](../../backend/core/outside_sales.py) stores one current outside_sales record per submission. Its snapshot is sealed separately. The binding covers vehicle identity, dealership, agreed amount, original sale and purchase timestamps and outside outcome. The best eligible cover is captured before closing the covers. GET and POST /api/submissions/{id}/outside-confirmation support inspection and explicit send or withdrawal with revision and request_id. No guest secret appears in a manager response.
- [Guest endpoints](../../backend/routes/outside_guest.py) accept JSON under /api/outside-guest/ with the exact configured Origin. GET renders an inert [guest page](../../backend/routes/outside_guest.html). The page strips the URL fragment before POST exchange. A provider retry regenerates the same signature from the secret, revision and random 256-bit request ID. No usable link goes into the generic outbox.
- [Shared dealer controls](../../mobile/src/redesign/ExternalDealers.tsx) read GET /api/outside-sales for one selected SAST month. The drill-down combines the seller’s current sales with confirmations and shows the difference to the best open cover where known. Sales without a matching current snapshot are unconfirmed. Neither confirmation date nor delivery attempts add a sale. Corrections and reopens supersede old evidence. The report reads one dealership-month on demand. It never polls.

## Access and failure handling

The pre-session has no purchase read permission. POST sms claims the rolling quotas and sends one code on demand. The keyed digest binds it to the request and browser. POST verify consumes the invitation on successful verification, rotates the secure HttpOnly SameSite Strict cookie and reveals only the two businesses, vehicle description, last four VIN characters and sale date. POST answer compares a whole-rand amount independently with authority acknowledgement or takes a fixed reason. The verified session can answer once. The seller receives a generic push. POST stop before verification suppresses further invitations to that email. It cannot be used to suppress an unrelated phone.

| Boundary | Enforcement |
| --- | --- |
| Email and browser | 48-hour link, ten-minute browser sessions, new link supersedes prior credentials, five-minute code |
| Guess and send limits | Five failed verifications, three SMS sends, one minute between sends, daily limits per IP, destination, dealership and overall SMS volume |
| Invitation limits | Rolling 24 hours, two per sale, six per destination, 30 per manager and 60 per dealership |
| Delivery | Provider acceptance is distinct from confirmation. Failed attempts use the existing leased outbox and retry policy. Invalidated requests stop before dispatch. A message already in transit may arrive with an unusable link. |
| Audit | Contact ciphertext, access fields and binding material are omitted. Deal log exposes outcome labels. Alternative prices are discarded immediately. |

## Activation and rollback

1. Configure a dedicated HTTPS origin on the API proxy serving only /api/outside-guest/ and its POST routes. Preserve the browser Origin. Bypass page caching, service workers, third-party scripts, redirects and link rewriting. Redact cookies, POST bodies and fragments in operational tooling. Keep email click tracking off.
2. Provision OUTSIDE_CONFIRMATION_ORIGIN as that bare origin and OUTSIDE_CONFIRMATION_SECRET as a separate high-entropy secret of at least 32 random bytes in the service secret store. Protect and retain previous FIELD_ENCRYPTION_KEY keys during rotation. Verify the existing email sender and SMS credentials. Use a test sink and synthetic contacts before any real invitations.
3. After Information Officer review of third-party collection, contractual processing, opt-out and retention, set OUTSIDE_CONFIRMATION_ENABLED=true in the approved environment. The optional OUTSIDE_REGISTRATION_ENABLED=true additionally needs a trusted HTTPS APP_BASE_URL. No account, rewards or marketing subscription are created by a response.
4. To pause, disable confirmation and restart the service. Existing requests are denied while off. Rotate the dedicated signing secret to invalidate outstanding credentials permanently. Retain seller records and contact history according to the approved evidence schedule. Quota rows prune older timestamps when a key is used again. Provide operational disposal for dormant keys and stale contacts before live use.

## Verification

[Postgres integration tests](../../backend/tests_docstore/test_outside_sales.py) exercise isolation, mismatches, simultaneous responses, replay, sender configuration, changed price, archiving, expiry, replacement, opt-out and lockout using simulated providers. [Navigation tests](../../mobile/__tests__/redesignNav.test.tsx) check the manager-only tools. Visual comparisons use synthetic fixtures at [390](../design/outside-sales/compare-390.jpg), [1280](../design/outside-sales/compare-1280.jpg) and [1440](../design/outside-sales/compare-1440.jpg). The product uses native dealer sheets and an isolated browser document for guests. A hosted test must still verify proxy rules, real inbox handling, sender acceptance and the registration destination.
