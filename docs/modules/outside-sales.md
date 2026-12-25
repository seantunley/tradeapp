# External dealers and outside purchase confirmation

## Scope and evidence

Issue #991 builds on the outside outcome in #645. Source baseline cdb9b451adc12af5d51003ecf72320217d14aa0d. Code and local tests describe the proposed release. Nothing here certifies deployment, provider delivery, proof of ownership or authority to act for a business.

## User journey

The selling dealership’s manager opens **External dealers** in the sidebar, or **More → External dealers** on mobile. Search, add, edit, archive and restore share one private directory. Each entry represents one contact at a business. Adding a contact never creates a user, sends an invitation or gives access. Choose one acting dealership before editing.

Under **Deal done → A dealer outside TradeAPP**, enter the actual sale price in whole rand, choose a reason, optionally link a dealer, then review the details and choose whether to send. Include applicable VAT and exclude separate fees. An outside sale without a contact remains supported. The existing submission stays authoritative. Closing covers, saving a selected buyer snapshot and queuing delivery share one transaction.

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

## External covers before the deal is done (#1478)

A manager can record what an outside dealer agreed to pay while the deal is still open. **Covers received** on the vehicle page has **Add external cover** beside its heading: choose a saved dealer or enter a new one (dealership, contact person, work email, mobile), enter the amount in whole rand and choose whether to ask the dealer to confirm now. Cents typed after a point or comma are dropped, so 250000.50 is recorded as R250 000 (#1499). The agreed price under Deal Done reads the same way. A new dealer is saved in External dealers.

```mermaid
flowchart TD
  Add[Add external cover] --> Row[Cover saved on the open car]
  Row -->|Ask now or later| Email[Email link, then SMS code]
  Email --> Page[Page names who recorded it, the car and the amount]
  Page -->|Yes, I will cover it| Confirmed[Cover confirmed]
  Page -->|Something is wrong| Problem[Reason shown to the manager]
  Confirmed --> Apply[Optional dealer application]
  Confirmed --> Pick[Offered under Deal Done, Who bought it?]
  Problem --> Pick
  Row --> Pick
```

- [The cover routes](../../backend/routes/external_covers.py) are GET and POST /api/submissions/{id}/external-covers, and POST /api/submissions/{id}/external-covers/{cover_id} with the action `amount`, `send` or `remove`, the cover's current revision and, except to remove, the dealer's current `contact_version`. They need a manager of the car's own dealership. A car holds at most 20, one per dealer. A stale revision, a second cover from the same dealer or a car whose deal is no longer open returns 409. Asking for a confirmation while sending is unavailable returns 503 and saves nothing.
- A cover is a row in `outside_sales` with `kind: "cover"`, its own id and the car in `submission_id`. A sale's row keeps the car's id and has neither field. No table or index was added.
- The email, link, SMS code, limits, opt-out and single reply are those of an outside sale. One thing differs: after the SMS code the page shows the recorded amount, because the dealer is confirming the manager's figure. For a sale the buyer still types the price unseen. The email itself never shows the car or the amount.
- The request stops working when the amount changes, the cover is removed, the dealer's details change, the deal is recorded, the car is withdrawn or re-submitted, or a condition change cancels the car's covers (`cover_revision`). The cover then stays on the page as **Vehicle changed** where the car itself changed, and can be sent again. Recording an outcome, by a manager or the 30-day sweep, withdraws every open request in the same transaction, with its link and verified session. Reopening the deal doesn't revive it; the manager asks again.
- A cover belongs to the directory entry version it was given under. Once that entry is edited (**Dealer details changed**) or archived (**Dealer archived**), the amount and earlier reply stay readable, but the cover no longer counts as confirmed or as the highest, and isn't offered under Deal Done. For an edited entry the manager can ask the dealer as they are now, also at the same amount, or take the new details without asking. Each change sends the entry version the manager was shown; a newer one returns 409. A sale marks a cover Bought only when both name the same entry and version.
- External covers are rows of the one covers list, sorted with the others and marked **External** with their status, such as Awaiting reply or Confirmed (owner, 23 Dec 2026). On a computer the word and the status stand under the dealer's name, with a dash for the price change and the phone and open buttons every cover has (#1530). The vehicle page counts them, and one can be its highest cover once the dealer has confirmed it. Everywhere else (lists, dashboards, Cover history, the live feed, ratings, the monthly outside sales report, reports and billing) only TradeAPP covers count.
- When the outcome is recorded, each external cover is offered under **Deal Done**, with the dealer and amount filled in for the manager to check. The price stays editable and nothing is chosen in advance. The sale then follows the outside sale steps above, with its own optional request.
- The deal log shows a cover added, changed, sent, answered and removed. [The vehicle page](../../mobile/src/redesign/vehicle/ExternalCovers.tsx) makes one small read after its covers load and never polls; a reply refreshes an open page through the existing live signal.

[Server tests](../../backend/tests_docstore/test_external_covers.py) and [screen tests](../../mobile/__tests__/externalCovers.test.tsx) cover this, with simulated email and SMS providers.

## Interfaces and storage

- [Directory and reporting](../../backend/routes/outside_dealers.py) require a dealer manager and one acting tenant. The server rechecks active reach and manager permission under write guard. GET /api/external-dealers accepts q, archived and offset. A page has 20 records. POST adds a contact. PUT /api/external-dealers/{contact_id} requires its current version. The server validates email and a South African mobile and deduplicates the normalised email/mobile pair within the tenant. The trading name is searchable. Representative, email and mobile are inside authenticated field encryption.
- [Outcome update](../../backend/routes/submission_edits.py) accepts an optional `outside` object on PATCH /api/submissions/{id}/deal. The new form sends a fixed reason, send flag, expected_version of the deal and expected_revision of any current evidence. Selecting a dealer adds contact_id and contact_version. A recipient is required to send. Older unlinked sales remain readable. Changing financial details or reopening an outcome with evidence requires expected_outside_revision when using the generic PATCH. A stale write returns 409. Reopen or correction retains the earlier decision, amount, reason, dealer reference, manager and timestamps in private history.
- [Sale evidence](../../backend/core/outside_sales.py) stores one current outside_sales sale record per submission, beside any external covers. Its snapshot is sealed separately. The binding covers vehicle identity, dealership, agreed amount, original sale and purchase timestamps and outside outcome. The best eligible cover is captured before closing the covers. GET and POST /api/submissions/{id}/outside-confirmation support inspection and explicit send or withdrawal with revision and request_id. No guest secret appears in a manager response.
- [Guest endpoints](../../backend/routes/outside_guest.py) accept JSON under /api/outside-guest/ with the exact configured Origin. GET renders an inert [guest page](../../backend/routes/outside_guest.html). The page strips the URL fragment before POST exchange. A provider retry regenerates the same signature from the secret, revision and random 256-bit request ID. No usable link goes into the generic outbox.
- [Shared dealer controls](../../mobile/src/redesign/ExternalDealers.tsx) read GET /api/outside-sales for one selected SAST month. The drill-down combines the seller’s current sales with confirmations and shows the difference to the best open cover where known. Sales without a matching current snapshot are unconfirmed. Neither confirmation date nor delivery attempts add a sale. Corrections and reopens supersede old evidence. The report reads one dealership-month on demand. It never polls.

## Access and failure handling

The pre-session has no purchase read permission. POST sms claims the rolling quotas and sends one code on demand. The keyed digest binds it to the request and browser. POST verify blocks another exchange for ten minutes, rotates the secure HttpOnly SameSite Strict cookie and reveals only the two businesses, vehicle description, last four VIN characters and sale date. POST answer compares a whole-rand amount independently with authority acknowledgement or takes a fixed reason. The verified session can answer once. After timeout the buyer can reopen the original unexpired invitation and repeat verification. SMS limits and failed attempts survive this step. The seller receives a generic push. POST stop before verification suppresses further invitations to that email. It cannot be used to suppress an unrelated phone.

| Boundary | Enforcement |
| --- | --- |
| Email and browser | 48-hour link, ten-minute browser sessions, new link supersedes prior credentials, five-minute code |
| Guess and send limits | Five failed verifications, three SMS sends, one minute between sends, daily limits per IP, destination, dealership and overall SMS volume |
| Invitation limits | Rolling 24 hours, two per sale, six per destination, 30 per manager and 60 per dealership |
| Delivery | The email and the SMS code go through the providers an admin set up in Cockpit > Notifications ([send](../../backend/core/outside_sales.py): Postmark or the mail server for email, BulkSMS for SMS), sent directly so no link or code waits in the notification queue. Sending is offered only while both email and SMS can send (`notifications.usable`, judged from one settings read for both); until SMS is set up a sale is saved without a request. Each send decides and sends from one settings read too, so a provider paused or suspended meanwhile is never used, even with valid settings. Provider acceptance is distinct from confirmation. A send the provider certainly did not take retries through the existing leased outbox; a provider settings error also suspends the provider and alerts admins, as the dispatcher does; a refused email shows as failed; a send the provider may have taken counts as sent and is never repeated. The settings (one read for both channels) and the buyer's address are resolved first; if either channel can't send, the invitation is held and retried, with no claim. Only then is the invitation claimed on its record (`sending_at`); only a send the provider proved it never took releases the claim. A claim found on a later try (a crash, a timeout or a failed status write after the provider took the email) counts as sent, so the email is never sent twice. A refusal is final and stays Failed when the outbox runs it again (#1277 review). Invalidated requests stop before dispatch. A message already in transit may arrive with an unusable link. |
| Audit | Contact ciphertext, access fields and binding material are omitted. Deal log exposes outcome labels. Alternative prices are discarded immediately. |

## Manager follow-up and reporting

Open the outside list under Deals done to reach the monthly report. The month uses the original sale date in South Africa. A sale into stock and a no-deal outcome never enter the denominator. The outside share uses all recorded sales to a cover dealer or outside dealer. The confirmed percentage uses all outside sales. Only sales with a known closing cover enter the average difference. The [calculations](../../mobile/src/redesign/outsideMetrics.ts) group repeat contacts by directory ID and keep disputed and failed transactions in Follow up. Provider acceptance, link opening, SMS verification and a confirmed price are distinct. Opening a link alone may also reflect a mail scanner.

From the directory choose History for one dealer. The report requests contact_id in place of a month. It validates the directory entry in the active dealership, reads the associated evidence, then checks the current vehicle outcome and binding in bulk. The UI shows 20 rows at a time. The API returns the full filtered history. Review response sizes as dealership histories grow.

## Optional dealer application

A price match can offer a ten-minute handoff to [dealer onboarding](dealer-onboarding.md). The buyer chooses the link and confirms prefill when starting a new draft. The random fragment is cleared on arrival. Only its keyed digest is stored. The draft transaction consumes it once after the normal quota and browser checks. The draft receives the dealership name, work email and mobile. No vehicle information, price, login, verified email or automatic account is transferred. A saved draft is never silently replaced. The report counts distinct linked buyers for the sale month only after an admin accepts the linked application with the same email. This figure follows current evidence, so a replacement can change a prior month's count.

## Activation and rollback

Before merging, run the development owner preparation and restricted check for the four [outside collections](../architecture/database-collection-register.md). Record the checked shape in the PR. This source change makes no hosted database change.

1. Configure a dedicated HTTPS origin on the API proxy serving only /api/outside-guest/ and its POST routes. Preserve the browser Origin. Bypass page caching, service workers, third-party scripts, redirects and link rewriting. Redact cookies, POST bodies and fragments in operational tooling. Keep email click tracking off.
   Today (development, 17 Dec 2026): the [buyer-confirmation Worker](../../infrastructure/cloudflare/outside-guest/worker.mjs) `tradeapp-outside-dev` at https://tradeapp-outside-dev.infrastructure-040.workers.dev is that origin. It answers only GET on the page and its two fonts and POST on the five steps (anything else is 404), keeps the browser's Origin and only the `__Host-outside` cookie, drops the query string, adds the gate secret and the visitor IP, refuses redirects, marks every reply no-store, limits each visitor IP to 30 requests a minute, and keeps request logs off. It holds the same TRADEAPP_ORIGIN_SECRET as the gateway, so a rotation updates both Workers. Its [tests](../../infrastructure/cloudflare/outside-guest/worker.test.mjs) run with `node --test`. Production needs its own address on the TradeAPP domain.
2. Provision OUTSIDE_CONFIRMATION_ORIGIN as that bare origin and OUTSIDE_CONFIRMATION_SECRET as a separate high-entropy secret of at least 32 random bytes in the service secret store (both set in development on 17 Dec 2026, deploys skipped, the secret generated and piped in without being shown). Protect and retain previous FIELD_ENCRYPTION_KEY keys during rotation. The [key check](../architecture/deployment-and-release.md#protected-data-rollout-and-rollback-14-december-2026-362) covers buyers' contacts and sale snapshots since #1499. Email opt-outs are kept as a keyed fingerprint without the address, so they can only be counted, never moved to the new key: keep the old key while any is left. Switch on email and SMS in Cockpit > Notifications with working Postmark (or mail server) and BulkSMS settings, and check both connections there. Use a test sink and synthetic contacts before any real invitations.
3. After Information Officer review of third-party collection, contractual processing, opt-out and retention, set OUTSIDE_CONFIRMATION_ENABLED=true in the approved environment. The optional OUTSIDE_REGISTRATION_ENABLED=true additionally needs a trusted HTTPS APP_BASE_URL. No account, rewards or marketing subscription are created by a response.
4. To pause, disable confirmation and restart the service. Existing requests are denied while off. Rotate the dedicated signing secret to invalidate outstanding credentials permanently. Retain seller records and contact history according to the approved evidence schedule. Provide operational disposal for stale contacts before live use.

Quota checks discard attempts outside the rolling 24 hours when a key is used. The daily [retention job](../../backend/routes/access_requests.py) also removes keys with no attempts in that window, even when invitations are disabled. Email opt-outs remain in force. A failed SMS counts towards the three attempts on a link. The buyer sees how many attempts remain or when to ask the seller for another link.

## Purchase invitation email (#1298)

The buyer receives a branded email naming the selling dealership. It explains the 48-hour deadline, how to report an unexpected request or stop further requests, and that no account or payment is needed. The single review link appears once in each format. No price or vehicle details appear in the invitation. The logo travels with the email and the security code stays on its separate channel.

## Code limits for IPv6 visitors (#1459, in review)

The limit on confirmation codes per visitor, and the guest Worker's own limit, count an IPv6 visitor by their /64 network instead of the full address. The limit per phone number is unchanged. The Worker part starts when that Worker is next released by hand.

## Dealer list and monthly sales report on phones (#1343)

In **External dealers**, open **Dealer list** to search saved buyers, edit a contact or switch to archived dealers. The list shows only the last four digits of the mobile number. Tap a dealer name to see sales for that contact. Open **Sales history** to see monthly sales to external buyers across the selected dealership, including confirmation and follow-up status. These tabs correspond to **Directory** and **Outside sales** on desktop. The buyer picker inside **Deal done** keeps its existing controls and dealership scope.

## Verification

[Postgres integration tests](../../backend/tests_docstore/test_outside_sales.py) exercise isolation, mismatches, simultaneous responses, replay, sender configuration, changed price, archiving, expiry, replacement, opt-out, lockout, stale corrections, re-verification and an accepted application using simulated providers. [Navigation tests](../../mobile/__tests__/redesignNav.test.tsx) check the manager-only tools. The previous and revised monthly reports use the same synthetic fixtures at [390](../design/outside-sales/compare-390.jpg), [1280](../design/outside-sales/compare-1280.jpg) and [1440](../design/outside-sales/compare-1440.jpg). The product uses native dealer sheets and an isolated browser document for guests. A hosted test must still verify proxy rules, real inbox handling, sender acceptance and the registration destination.

## Alert centre and a switch for every push (#449, #1282)

The buyer's reply push ([guest](../../backend/routes/outside_guest.py)) carries the dealer's own switch (`outside_reply`) and links to the car (`/vehicle/<id>`). It is also kept in the dealer's alerts. Nothing else in the confirmation changes. Details: [notifications](../architecture/notifications-architecture.md#alert-centre-built-449).


### Directory and outside-sales controls (#1381)
Directory and outside-sales selectors use the shared dealer control palette on desktop and phone. Filter selection uses mint blocks and inactive options use gunmetal; longer labels can wrap. Existing query values, dealership scope, confirmation links, sale and audit semantics are unchanged.

### The buyer's page is https only (#1503)

The buyer-confirmation worker sends a page opened over `http:` to https, and refuses everything else sent over `http:`, and anything over TLS older than 1.2. Links in SMS and email already use https.

## Fewer database round trips (#1444)

The [covers from outside buyers](../../backend/routes/external_covers.py) on a car are read at the same time as the car's access check. A refused check answers nothing of them.

## Trust Report front page, Find anything and moving numbers (#1546, in review)

A manager can find a saved external dealer from any page with the app's search box. [`POST /api/find`](../../backend/routes/find.py) matches the business name within the one dealership the manager is working in, and returns the name and ID only; the sealed contact details are not opened. Choosing a result opens [External dealers](../../mobile/src/redesign/ExternalDealers.tsx) with that dealer's sales on top. Archived dealers and other dealerships' directories are not found, and a manager viewing all dealerships must choose one first.
