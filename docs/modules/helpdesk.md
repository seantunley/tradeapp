# TradeAPP Helpdesk

## Identity and scope

Issue #1472, merged. Source baseline `68de03873c40303bd7e9ca97561c0d8fc99c305c`. This describes the code. Hosted permissions, email delivery and activation remain unverified.

Dealers use Support for conversations, bug reports and feature requests. A signed-out visitor can ask for access assistance. Dedicated staff work in the helpdesk after the normal sign-in challenge. Existing feedback, support contact details and account recovery remain available separately.

## Architecture

```mermaid
flowchart TD
  Dealer[Signed-in dealer] --> Scope[User and dealership check]
  Visitor[Locked out] --> Limits[Form check and quotas]
  Staff[Support sign-in] --> Gate[Role and MFA]
  Gate --> Scope
  Limits --> Write[Ticket transaction]
  Scope --> Write
  Write --> Store[Queue and private history]
  Write --> Audit[Audit trail]
  Write --> Outbox[Notification outbox]
  Outbox --> Delivery[Recipient check and delivery]
  Gate --> Review[Manager review]
  Review --> Issues[Engineering issues]
```

An admin corrects a help desk user's name and mobile number with Edit in Accounts > Platform admins (#1610). A security operator corrects the email they sign in with under Manage, with a reason (#1611). That ends their sessions and stops password links already sent to the old address. Reset two-factor removes the user's passkeys and authenticator app after a lost phone (#1611).

[Support](../../mobile/src/redesign/support/HelpCentre.tsx) and [the staff queue](../../mobile/src/features/helpdesk/DeskWorkspace.tsx) use one [ticket API](../../backend/routes/helpdesk.py). [Authentication](../../backend/core/helpdesk_access.py) restricts support accounts to this workspace and their own sign-in settings. Security operators provision separate accounts in [platform users](../../mobile/src/features/admin-users/DeskStaff.tsx).

## Implementation

The [category selector](../../mobile/src/features/helpdesk/TicketSelect.tsx) keeps all nine options on the dealer form and only the three access options on the signed-out form. Changing category keeps the draft. The same control shows queue counts, priority, status and assignment in the staff workspace. Automatic status leaves the status out of the request so the existing reply rules apply. Managers confirm an assignment with Save assignment. Dealer replies and internal notes keep separate, visible controls and drafts.

New requests enter the unassigned queue. Agents can claim unassigned tickets and work on them or on their own assignments. A manager can assign, unassign and intervene across the queue. A reply normally sets Awaiting dealer for staff and Awaiting your reply for the requester. A dealer response returns the ticket to Open. Resolving and closing need a written outcome. The dealer can reopen either state. Priorities are low, normal, high and urgent. New and open tickets become overdue after 24 hours after creation, a reply or an explicit status change. Priority and assignment remain internal and preserve that deadline, even when a claim moves a new ticket to Open. The clock is elapsed time, independent of office hours.

```mermaid
sequenceDiagram
  participant Staff
  participant API
  participant DB
  participant Worker
  Staff->>API: Send reply with ticket version
  API->>DB: Lock account and ticket
  alt Stale version
    API-->>Staff: Reload and review
  else Current and authorised
    API->>DB: Save event, ticket, audit and notices
    DB-->>API: Commit together
    API-->>Staff: Updated thread
    Worker->>DB: Claim notice and check recipient
    Worker-->>Worker: Deliver or retain for retry
  end
```

## Data model

[Storage](../../backend/core/helpdesk.py) uses three owner-prepared collections. `helpdesk_tickets` carries queue state, ownership and a protected subject and contact snapshot. `helpdesk_events` stores each version, action, protected author and message. `helpdesk_images` stores a protected reference under the event ID. The shared media sweep and recovery checks follow its server-generated image_ref. Binary screenshots use the encrypted R2 store. If R2 is unavailable, send the message without a screenshot. The key rotation job can rewrap all three. Visibility and parent references are checked against the protected content. The initial ciphertext fingerprint identifies the version captured at creation.

Internal events advance only the staff revision and timestamp. They never appear in dealer history or notices. Ticket headers, alert references and audit metadata remain after closure. No automatic deletion interval is introduced. Confirm retention, erasure handling and privacy notice coverage before hosted use. The public abuse limits count address and source digests, which are still sensitive metadata.

## API and events

All paths below are relative to `/api/helpdesk`. The [request models](../../backend/routes/helpdesk.py) reject extra fields. For example, a signed-in dealer sends `{"category":"bug","subject":"Photo preview","message":"Rotating the phone closes the photo."}` to POST `/tickets`.

| Operation | Caller and result |
| --- | --- |
| POST /public | Anonymous access, password or MFA assistance only. Generic confirmation, no account lookup or ticket read permission. |
| POST /tickets | Dealer ticket creation. An optional `Idempotency-Key` header (up to 100 characters) makes a repeat safe: the ticket's id is made from the dealer, the key and the message, so the same message sent again returns the ticket already opened, also at the daily limit (#1499). The app keeps one key per draft until it gets an answer. Send text as JSON. With an image, both creation and replies use multipart fields named `fields` (JSON) and `screenshot` (binary). |
| GET /tickets | Own branch and requester, or staff queue. View filter, offset and 30 rows per page with counts. |
| GET /updates and /agents | Staff receive a last-change timestamp or available assignees. |
| GET or POST /tickets/{id} | Authorised thread read or versioned change. Staff can correct the category with the priority (#1613). A conflict returns 409. A different dealer sees 404. |
| GET /tickets/{id}/attachments/{event} | Private JPEG with a fresh scope check and an audit entry. |
| POST /tickets/{id}/issue, /preview, /link, /unlink or /sync | Managers create, preview the number and title, assign or replace a link, remove a link or check status. Link changes are internal events. Removing a link leaves the issue intact. |
| GET or POST /staff and PUT /staff/{id} | Security operators list, create or change dedicated users. Writes require recent strong authentication and a reason. |

`helpdesk.changed` records the version, event ID and resulting state. `helpdesk.viewed` records a staff detail view and `helpdesk.screenshot` records an image read. `security.helpdesk_created` and `security.helpdesk_changed` cover staff access. Dealers receive alerts and pushes for visible support updates, plus email on creation and visible staff changes. Their own requests and replies do not generate push notifications or unread alerts. All active agents get new-ticket email. Replies notify the assignee and managers, or the team if unassigned. The configured support mailbox is the fallback when no agents are active at creation.

## Configuration

Use the existing field encryption keys, audited database, notification worker, sign-in and web form check. [Engineering issues](../../backend/routes/helpdesk_issues.py) require a server-only `HELPDESK_GITHUB_TOKEN` scoped to Issues read and write on seantunley/tradeapp. The owner controls repository visibility independently. Issue submission makes no repository visibility request. No code or workflow write access is needed. Replace through the deployment secret store and revoke the old credential after verification. Without this setting the helpdesk works and issue requests return 503.

## Security and privacy

[Account creation and changes](../../backend/routes/helpdesk_staff.py) enforce the operator role under lock and revoke sessions after changes. Helpdesk users require a second factor even on development. A ticket never resets credentials or MFA. Use the established identity verification and recovery procedures. Anonymous requests remain unverified even if the address belongs to a dealer. Only generic status mail goes to that address. Browser submissions use the support form challenge. Native callers rely on quotas, as browser headers cannot prove client identity.

A dealer needs both the original user and dealership scope. Private notes stay out of dealer results, screenshots and delivery. A fresh manager-authored issue title and description go through [review](../../mobile/src/features/helpdesk/IssueActions.tsx). The app supplies only the category label alongside those fields. The filter rejects common identifiers, links and credentials. People and dealership names still require human review. Keep screenshots, dealer correspondence, internal notes and account data out of the repository.

## Performance and scale

Only the foreground staff workspace checks the latest timestamp once per minute. The queue uses indexed time fields, grouped counts and bounded result pages. A single thread reads its event history on demand. Images are fetched separately. The server accepts one single-frame JPEG or PNG per message up to 2 MiB and 12 megapixels, then re-encodes it. The server writes the cleaned JPEG through the shared media store. Only the reference and integrity metadata go into the database. Watch the size of long conversations and image storage before increasing limits. Public intake allows five per address, two per email and 200 overall per rolling day. Dealers may create ten tickets per rolling day. Replies and reopening stop at sixty dealer events in that period, including initial messages.

## Reliability and failure

A failed audit write rolls back the action. The notification outbox uses its existing leases and retry limits. A worker checks the recipient again before sending. A missed device notification leaves the in-app alert available. An inactive assignee can be replaced by a manager.

A manager request commits an internal issue claim before sending. A definitive refusal releases it. An uncertain outcome blocks automatic resubmission. Check the repository and use Link existing to reconcile the number. If no issue exists, create one manually after confirming the first attempt has ended and link that number. The API refuses redirects and pull requests. Check issue refreshes open or closed state on demand. A manager verifies the fix and resolves the dealer ticket separately, so an engineering closure cannot silently close support.

## Monitoring and operations

Monitor new, overdue, unassigned and waiting counts. Investigate a failed email through the notification outbox by event reference, without copying private text. Check ticket and staff audit events separately. Staff on the wrong queue should verify their role, selected filter and current session before changing assignments.

## Deployment and recovery

Apply the database owner job and restricted startup check for the reviewed shape before release. Deploy compatible API and notification worker code together, then the client. Provision dedicated staff through a security operator, enrol MFA and verify a synthetic case. On rollback disable helpdesk accounts and stop new intake first. Drain pending helpdesk notices with a compatible worker. Keep the tables, key history and audit evidence. Restore them together from the same backup point and reconcile external issue numbers before resuming.

## Testing

[Ticket tests](../../backend/tests_docstore/test_helpdesk.py) cover isolation, concurrent claims, images, failure rollback, delivery checks, uncertain issue creation and private linking. [Identity tests](../../backend/tests_docstore/test_helpdesk_staff.py) exercise enrolment, revocation and privilege boundaries. [Dealer](../../mobile/__tests__/supportTickets.test.tsx) and [staff](../../mobile/__tests__/helpdeskStaff.test.tsx) tests exercise the user flows. Use synthetic accounts and simulated provider responses locally.

## Known limitations and decisions

Issue status checks are manager-initiated. A dealer sees the support resolution, never an engineering issue link. Public help is a one-way intake channel. Staff verify identity before discussing account details through an approved channel. There is no inbound email parser or automated account action.

## Fewer database round trips (#1444)

The [queue](../../backend/routes/helpdesk.py) reads its page and its counts at the same time. The latest-change timestamp is always read before them: a ticket that changes while they are read is newer than the timestamp, so the next check finds it.

## After the UX check of 25 December 2026 (#1536)

The desk's own wording spells the brand "TradeApp". Queues, replies and permissions are unchanged.

## Installed as its own app (#1554)

In a browser the help desk installs separately from TradeApp, as "TradeApp Helpdesk" with a headset icon, and opens straight on the queue. Staff sign in and out at `/helpdesk`. Someone signed in with a dealer or admin account is told which account it is and can switch or open TradeApp. Roles, the second step, queues and the API are unchanged. See [the web app's architecture](../architecture/pwa-architecture.md) for how one site offers two apps, and why they share one sign-in on a device.

## Correcting a ticket's category (#1613)

Category sits beside Priority in the staff reply form. A change uses the same version check and adds a staff-only line to the ticket's history, such as "Category changed from general to bug". The dealer sees the corrected category, with no notice. A dealer can't change it.

Only a bug or a feature request can hold an engineering issue. While one is linked, or its creation is not settled, the ticket can move between those two and nowhere else: any other category would leave a link that nobody could check, replace or remove. A manager removes the link first. The label on the GitHub issue is not changed. An unverified request never offers an engineering issue, whatever its category.

## Notifications for staff (#1562)

Staff can have notifications on each phone or browser they use, beside the emails they already get. [The ticket's own write](../../backend/core/helpdesk.py) queues one notice for everyone it concerns:

| What happened | Who is told | What a locked phone shows |
| --- | --- | --- |
| A dealer opens a ticket | All active staff | New support ticket |
| A signed-out visitor asks for sign-in help | All active staff | New sign-in help request |
| A dealer replies, or reopens a ticket | The assignee and the managers; everyone while it is unassigned | A dealer replied, Ticket reopened |
| Somebody else assigns a ticket | The new assignee only | Ticket assigned to you |

Taking a ticket yourself, a priority change and a private note notify nobody. The notification shows the label and "Tap to see it.", never the subject, message, dealer or ticket number. A tap opens the ticket in the help desk's app, at the top of All tickets. A ticket that is already open is read again, so a new reply shows, and what the agent has typed stays. When a ticket changes without a tap, nothing moves: a note above the reply box says so and offers Reload latest, which also keeps the typed text. Only a saved change empties the forms.

Opening another ticket keeps what is typed too: a reply, a private note, a chosen priority or status and a manager's unsent issue wait on their own ticket until the agent comes back or saves. They are only in the memory of [the open page](../../mobile/src/features/helpdesk/DeskWorkspace.tsx). Signing out, another account or closing the page drops them, so a private note never reaches someone else.

Staff turn a device on from the banner or in **Settings**, which also has one switch, "Support tickets", for all their devices. The server stops sending to a device that hasn't registered for 30 days, so the app registers it again at every start and sign-in. In the iOS and Android apps, allowing notifications in **Settings** registers that phone at once. On an iPhone in a browser, the help desk must be on the Home Screen first. Who may still be told is read again when the notice is sent, so a suspended or removed person gets nothing. Emails are unchanged, and the switch does not stop them.

## Revision history

| Date | Change |
| --- | --- |
