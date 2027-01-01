# TradeApp notifications

## Development hosting on 31 December 2026

Email and SMS remain paused in Cape Town. Both SMTP and Postmark check the approved test address at the final send. BulkSMS checks the approved number. Missing or malformed settings deny delivery. Direct push and WhatsApp are blocked, including direct saved-search sends. The lease and wake-up queries select only AWS-marked rows across all channels, so in-app matches and deferred audit entries can complete. Never mark the imported queue for replay.

The owner checks **Accounts → Applications** daily. Keep email paused so **Accept** shows the generated password. Channel readiness alone cannot prove that the recipient is permitted. See the [manual follow-up and reset procedure](../modules/aws-development.md#staff-procedure-while-applicant-messages-are-paused). Production remains separate.

[Current architecture, verification and recovery](../modules/aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Earlier reference and implementation details

> **Proposed design for [#866](https://github.com/seantunley/tradeapp/issues/866) · 14 December 2026.** [PR #1000](https://github.com/seantunley/tradeapp/pull/1000) contains a design and [screen mockups](../design/notifications-mockups/README.md). It changes no running service. The source baseline is [main at 6962591](https://github.com/seantunley/tradeapp/tree/696259143489a71a2989e093f2ef1ac125f3da9a). Only the first table describes current code. All stages, API examples, limits and diagrams below it are proposed.

## 1. Identity and scope

The `notifications` module will give features one way to request an email or SMS. Keep the existing transactional outbox. Separate a request to send from provider acceptance and confirmed delivery. A dealer who receives two cover offers needs both alerts. A worker that loses the reply for one message must not charge for another copy.

**Providers (owner, 14 and 15 December 2026).** Email goes out through **Postmark's HTTPS API** by default ([#1127](https://github.com/seantunley/tradeapp/issues/1127)), because Railway blocks outbound SMTP below its Pro plan. TradeAPP's own **outgoing mail server over SMTP** stays as the other choice, for a Pro plan; an admin picks one of the two in the cockpit, and there is no automatic failover between them. Every email goes through the chosen provider: queued messages through `notify.v1`, and emails sent at once (password resets, sign-in holds, regional invitations, the older outbox's email, support and report emails) through `dispatch.send_email_now`, with the same layer switch, pause, channel switch and suspension checks. Resend was removed on 17 December 2026 ([#1297](https://github.com/seantunley/tradeapp/issues/1297)). SMS goes through **BulkSMS**. Section 6 describes the settings, and section 13 lists what plain SMTP cannot report compared with an email API.

Start with email and SMS. Keep push and saved-search WhatsApp working through their current senders until they move over. The in-app inbox ([#449](https://github.com/seantunley/tradeapp/issues/449)), additional providers and grouped digests come later. Marketing, bulk campaigns and inbound conversations are outside this design. Receiving opt-outs is essential to SMS.

### Stage 1 · on main, switched off

What exists in `backend/notifications/` and the cockpit, and how it differs from the target below:

| Part | Built | Simplified compared with the target |
|---|---|---|
| Entry point | `notify(event, user_id=, channel=, key=)` writes the outbox row (`notify.v1`) and its delivery row in one transaction. A repeated key is one message. `NOTIFICATIONS_ENABLED` (default false) blocks every event except the cockpit test. | Recipients are users only. There is no fan-out and no priority lane. |
| Catalogue | Three events with fixed wording and allowed variables (#1130): `admin_test`, `dealer_welcome` (accepting an application; its button is a dedicated single-use set-up link (`routes/auth.issue_setup_link`) that lasts 3 days, made by the sender at send time so the queue never holds it; it waits as `no_app_url` without an https `APP_BASE_URL` and is skipped as `setup_not_pending` once the account no longer waits for its first password) and `application_declined` (to the applicant, who has no account: recipient `{"application": id}`, read from `access_requests` while inside its retention and not discarded, an open draft's from the address sealed on it (#727); the admin's reason is never included). Every email is rendered into one branded layout ([layout](../../backend/notifications/layout.py)): inline TradeApp logo, responsive card, action button where needed and team signature; plain text is escaped, so no template or data adds markup. Accept and Decline queue their email in the same transaction only when `notifications.ready("email")` (layer on, channel on, provider readable and not suspended) and, for Accept, an https `APP_BASE_URL`; otherwise Accept returns a one-time password as before. `welcome_email` means queued, not delivered; Reset password on the person's page is the admin's recovery and ends the set-up. | Templates (#1130 part D): an admin edits the subject, heading, message and button label of each dealer email in Cockpit > Notifications > Templates, inside the fixed layout and footer. One row per edited template in `notification_settings` (`template:<event>:<channel>`: draft, published wording with its version, the last 10 published versions, revision), so no table is added. The server checks every save, test and publish: only the variables the event offers (no format specs, conversions or attribute access), braces paired, one-line subject, heading and button, lengths, and the wording rules (no AI wording, no supplier names, matched as whole words). Previews are rendered by the server with sample values. A test goes only to the admin, marked [Test], shares one budget of five an hour with the provider tests (one lock, `_test_slot`), and its button opens the app's home page. The welcome email's button stays the code's, and a fixed notice after its message gives the link's real lifetime and what to do when it has run out; no admin can remove it. A button label takes no values. Sending reads only `published.parts` of the one row, kept 60 s in the single worker and cleared there on publish; a message already queued takes the wording published when it is sent. Every change needs step-up, compares the template's revision and is audited in the same transaction. | No SMS or push wording to edit yet: no editable event goes by SMS, and push wording stays in code. |
| Dealer choices | Profile, Preferences shows a Push and an Email switch per item (#1130 part E). An item sent by both has its own email switch (`notification_email`), which follows the push switch until the dealer sets it; every push has its own switch (owner, 17 Dec 2026, #1282): the covering dealer's outcomes are `cover_accepted` and `cover_lost` (declined, or cancelled after a condition change), each push and email, replacing the email-only `cover_outcome` (a dealer who had turned it off keeps both emails off, copied at start-up by `carry_over_cover_outcome`), and `outside_reply` is push only (`valuation_declined` went with the admin's "Cannot Offer", #1614). A switch stops the push and the email, never the alert centre entry (#449). `notifications.email()` reads the switch when queueing and dispatch reads it again before sending (`switched_off_by_user`). The route returns `email_follows` so the app shows an unset email switch moving with push (review of PR 1140). "Vehicles waiting for my cover" (`cover_wanted`) is one linked switch: it stops every saved-search alert, whichever of push, email or WhatsApp each search uses. WhatsApp is offered only when it can reach the dealer (#1613). | No SMS column or SMS consent yet: no alert goes by SMS today. The weekly summary keeps one switch for push and email. |
| Settings | `notification_settings` holds the revision, pause, channel switches, sources, health, and secrets sealed by generation. New values are checked against the provider before saving. A blank secret keeps the stored one only for the same host, port, security and username (or token id), so a stored secret is never sent to a server or account named in the request. Re-saving the same source never lifts a suspension; only a passing check does. Each check also keeps its own time (`checked_at`, #1499). The cockpit shows it as "Last check", with the date when that isn't today, and "Check connection" stays available after a pass. Switching to the Railway variables is explicit and audited. | There are no candidate and active generations: a failed check saves nothing, so the working values stay. The seal context is provider, purpose and generation, without the environment or settings id the target lists: safe while each environment has its own `FIELD_ENCRYPTION_KEY`. |
| Email provider choice (#1127) | `channels.email.provider` is `postmark` or `smtp`. A row without a stored choice keeps the mail server if one was already installed in the cockpit or set completely in Railway (an upgrade never moves email on its own), and otherwise reads as Postmark; the first settings change records that choice. An admin changes it with a confirmed, audited settings change (`email_provider`), refused while email is on unless the chosen provider is installed and not suspended. Waiting messages follow the current choice; a test message keeps the provider it was queued for. Removing the provider in use switches email off; removing the other one leaves email alone. | No automatic failover between the two, by design (one account per channel). |
| Adapters | Postmark adapter (#1127): one `POST /email` per message with the server token, `GET /server` as the non-sending check, fixed host so a stored token can only go to Postmark, open and link tracking off, the delivery id in `Metadata`. Postmark's `ErrorCode` decides: token, sender, pending account and stream errors suspend email; an inactive recipient or invalid message is refused; `429` and `503` retry; a `500` or a lost reply is held. SMTP adapter: pinned public address, TLS required, separate `MAIL`, `RCPT` and `DATA` steps, `354` as the point of no return, one session per message, one 15 s budget for every step before `354`. BulkSMS adapter: non-sending profile check, one request per message, no deduplication id. | There is no batch session reuse, no IMAP bounce reading, no Postmark bounce or delivery webhook and no BulkSMS callbacks. Postmark email therefore also ends at `accepted`. |
| Dispatch | `sending` is committed before the adapter runs. A transient failure retries. A configuration failure suspends the provider and raises one alert. A refusal fails. Anything that may have reached the provider is held `uncertain`. The destination is read again at send time and compared by a keyed fingerprint (HMAC under a key derived from the field encryption key) of the whole normalised address or number, so any change skips the message. New rows use the first key; a row is matched under every listed one, so changing the key doesn't skip what was already queued (#1499). `destination_kid` notes which key it was, never the key, so the [key check](deployment-and-release.md) can say how many waiting messages still need an earlier one (`on_earlier_key`). A message that runs out of attempts is marked `dead` in the log. A test message is pinned to the settings source and generation it was queued under, and is skipped if they change. | The delivery row records the outbox's attempt number (`notify_outbox.attempt()`), so the two counts never drift. When the outbox gives up on a row, its `ON_DEAD` hook closes the delivery too: `dead` (`outbox_gave_up`) if it was waiting, `uncertain` if it was mid-send (#1038). There are no `notification_attempts`, budgets, suppressions or receipts tables yet. The alert is an ERROR log plus an audit event. |
| Delivery log | `notification_deliveries` holds the masked destination, a reason code and 20 history entries. It is listed with a keyset cursor and purged daily after 180 days. | Shown in the cockpit (next row). |
| Cockpit API | Settings, credentials, check, test (five an hour, counted under a per-admin lock so parallel requests cannot exceed it) and deliveries, all with step-up and audit. | No template, retry or preference routes. |
| Cockpit screen | Cockpit > Notifications ([admin-notifications](../../mobile/src/features/admin-notifications/AdminNotificationsScreen.tsx)), built from the mockups. Channels and providers: email and SMS switches, Postmark, mail server and BulkSMS settings panels, the email provider choice ("Use for email", #1127) ("Check connection and save", blank secret kept, remove), check connection, test send with one request id per dialog, switching between the cockpit and Railway settings, and pause all sending. Every change is confirmed, sends the settings revision, and asks for a passkey or authenticator code when the server wants one. Delivery log: channel and status filters on the server, 50 rows a page, and one row's history read only when it is opened. A deferred message with an attempt (its try reached the provider and failed on the settings) shows Failed, and its timeline step after the hand-over reads Failed with a note that it goes again once the settings work; one that never tried shows Waiting (#1281). Side-by-side comparisons are in [notifications-cockpit](../design/notifications-cockpit/README.md). | No overview figures, templates, limits, dealership column, "new" pill, uncertain count on the tab, or retry for dead messages: none has an API yet. The cockpit is wide web only (1024 px and up), like the rest of the cockpit, so the mockup's 390 px views have no screen. |

### Today · source-verified at `6962591`

| Area | Source and behaviour |
|---|---|
| Outbox | [notify_outbox](../../backend/core/notify_outbox.py) inserts a unique `_id` inside a savepoint. The caller supplies the encompassing transaction. `after_commit` wakes the loop. A sweep claims up to 20 rows one by one with a 120 s lease, a 30 s sender timeout and a 15 s normal interval. `kick()` can also initiate a drain. Backoff starts at 30 s and doubles to 1 h. The tenth unsuccessful attempt marks a row dead and attempts a direct support email. |
| Sender contract | The registered `sender(to, payload)` receives neither row id nor lease token. True marks `sent`, including some no-op push paths. `Failed` is final, `Defer` gives back the attempt and `Retry` can narrow the payload. A sender can read its attempt number with `notify_outbox.attempt()`, and a channel can register an `ON_DEAD` hook that runs once when a row is marked dead (#1038). Missing senders raise an error and consume attempts. [Saved searches](../../backend/core/saved_searches.py) and [weekly summaries](../../backend/core/weekly_summary.py) register their own senders. |
| Email | [send_email](../../backend/core/util.py) sends at once through [send_email_now](../../backend/notifications/dispatch.py) and the provider chosen in the cockpit. It returns false, without sending, while the layer is off, sending is paused, email is switched off or the provider is suspended or not set up, and when the provider refuses; a provider's own text never reaches the log. The older outbox's senders pass `queued=True` and get [send_email_queued](../../backend/notifications/dispatch.py) instead: Retry for a known non-submission, Failed for a refusal, held for an unknown outcome or the worker deadline. The text part keeps each link's address. [Resets](../../backend/routes/auth.py), [sign-in holds](../../backend/core/login_guard.py), [regional invitations](../../backend/routes/regional_managers.py), [feedback](../../backend/routes/support.py) and [public report emails](../../backend/routes/public_valuation.py) use it. Other callers already queue email. |
| SMS | [scan_links](../../backend/routes/scan_links.py) uses `dealer_info.phone` and sends at once through `outside_sales.send`, with the cockpit's BulkSMS settings, pause and SMS switch (#1610). The 30-minute link is returned even when the SMS fails. `sent` describes acceptance. The sender enforces no queue-level opt-out. |
| Preferences | [account](../../backend/routes/account.py) returns `preferences` (each item's main switch: push, or email for an email-only item), `email` (the separate email switch of an item sent by both, #1130 part E, stored in `notification_email`; until the dealer sets it, it follows the push switch) and `catalog`, whose items name their `channels`, any channel they `always` use, and `linked` for one switch over both (the weekly summary). The [Profile client](../../mobile/src/redesign/profile/usePrefs.ts) shows Push and Email columns (locked cells say "Always in the app" or "Not by email") and writes individual booleans; an older app writes only `preferences`, which keeps its meaning. The layer reads the email switch when it queues and again when it sends. There is no SMS column until an SMS alert exists. [Push filtering](../../backend/core/notifications.py) skips only explicit false. Weekly summaries query explicit true. Saved searches also check the selected channels of each search. |
| Recipients | [Payer notices](../../backend/billing/notices.py) include a billing address, eligible managers and pricing agents, with duplicate addresses removed. The owner, [support](../../backend/routes/access_requests.py) and [audit recipients](../../backend/core/audit_reports.py) need not have an app user id. [Vouchers](../../backend/routes/rewards.py) have a redemption-specific destination. |
| Delivery | There is no unified per-provider receipt record. [Log scans](../../backend/core/log_scans.py) map `sent` to `delivered` and only revisit open notices. [Access request cleanup](../../backend/routes/access_requests.py) deletes the email copy using `email_outbox_id`. Both contracts need migration. |
| Credential handling | [field_crypto](../../backend/core/field_crypto.py) binds ciphertext to a field. `reveal` returns `None` for missing and unreadable values. [AI settings](../../backend/services/ai_settings.py) use a different encryption scheme. [Configuration](../../backend/core/config.py) reads one comma-separated `FIELD_ENCRYPTION_KEY` variable. |

## 2. Architecture

### Components and trust boundaries

```mermaid
flowchart TD
  subgraph Request["Feature transaction"]
    F["Feature change"] --> N["notify and authorise"]
    N --> O[("notify_outbox")]
    N --> L[("Delivery record")]
  end
  subgraph Worker["Leased worker"]
    W["Claim and recheck"] --> R["Render and reserve"]
    R --> A["Record attempt"]
    A --> P["Send outside transaction"]
  end
  O --> W
  C["Admin controls"] --> S[("Settings and templates")]
  S --> W
  A --> L
  P --> E["Email or SMS provider"]
  E --> H["Verify and reconcile SMS receipt"]
  H --> L
  P --> U["Commit result under lease"]
  U --> L
  U --> O
```

The API authorises the business operation and records each eligible intent inside that transaction. It performs no provider call. An outbox write failure rolls back the corresponding change. A remote outage leaves a committed intent visible to operations. Public callback routes accept bounded events only. They cannot choose a destination, start a send or change a tenant. The cockpit controls routing through audited, revision-checked admin endpoints.

### Send sequence

```mermaid
sequenceDiagram
  participant F as Feature
  participant D as Postgres
  participant W as Worker
  participant P as Provider
  participant H as Receipt handler
  F->>D: Commit change, keyed intent and queued delivery
  D-->>W: Wake after commit
  W->>D: Claim and recheck eligibility
  W->>D: Reserve budget and record attempt under lease
  W->>P: Send once outside the database transaction
  alt Acceptance confirmed
    P-->>W: Accepted with provider message id
    W->>D: Commit acceptance and outbox status under lease
  else Outcome uncertain
    W->>D: Hold for reconciliation on the same account
  end
  P-->>H: Status event may arrive before the send reply
  H->>D: Verify, deduplicate and match the attempt
```

## 3. Implementation

```text
backend/notifications/
  __init__.py          notify(event, recipients, data, *, key, dealership_id): the only public entry point
  catalogue.py         EVENTS: each event's audience, allowed and default channels, SMS allowed or not,
                       quiet-hours rule, template ids. Expose only legacy keys to older clients
  preferences.py       per-event, per-channel choices, SMS consent and opt-out, effective() for the API
  templates.py         load, render (sandboxed, no code), wording lint, SMS segment count
  settings.py          notification_settings: revision checks, credential lifecycle, source selection
  router.py            pick a provider per channel: health, durable budgets, safe retry decisions
  deliveries.py        notification_deliveries: write, status updates, retention purge
  webhooks.py          FastAPI router: /api/notifications/webhooks/{provider}
  admin.py             FastAPI router: /api/admin/notifications/* (settings, credentials, test send, templates, log)
  channels/
    base.py            Channel and Provider protocols, Message, SendResult and typed failures
    email/smtp.py      outgoing mail server adapter (stdlib smtplib run in a worker thread, TLS required)
    sms/bulksms.py     BulkSMS adapter (moves scan_links._sms here)
    push/native.py     wraps push_direct and web_push (stage 4)
    whatsapp/meta.py   wraps saved_searches._whatsapp (stage 4)
    inbox/store.py     in-app inbox for #449 (stage 4)
```

### Notification contract

`notify(event, recipients, data, *, key, dealership_id)` derives channels from a server-side catalogue. The catalogue owns audiences, required or optional delivery, defaults, allowed variables, expiry, quiet hours and permitted templates. External callers cannot supply a destination, a provider, a tenant scope or arbitrary HTML. The API returns opaque ids and counts by disposition.

- Use a stable **occurrence** as `key`. For example, two changes to the same cover need distinct revision ids. A replay of the same change retains its id. Security requests, billing events and scans use their own request or transition ids. Scope the unique key to a canonical tuple of environment, authorised tenant or system scope, event, occurrence, recipient reference and channel. Keep raw addresses, tokens, random retry ids, provider and template version out of this identity.
- Resolve typed references for users, payer contacts, configured operational recipients, public submissions and redemption destinations. Deduplicate equivalent addresses per occurrence before insertion. Use opaque stable references and keyed contact fingerprints. Keep contact details out of ids. Preserve the business event's recipient set. A changed address must never inherit queued private content.
- Keep payloads to approved variables and references. Select the immutable live template id when each row is created. Insert its `queued` delivery in the same transaction only if `enqueue` inserted the outbox row. A duplicate returns the existing id without changing its state. A crash cannot leave one row without its counterpart. Log exclusions separately as bounded counts.
- Resolve only necessary fields from the authoritative source again at dispatch. Check account status, tenant membership, role, resource visibility, event revision, original destination binding and suppression. Use the appropriate rule for a locked account's own security alert. Recheck saved-search eligibility, weekly-summary scope, payer relationship and winner-only notifications. Skip stale recipients without redirecting to their replacements.

### Claimed work and provider results

Extend `_deliver(row, token)` with a versioned dispatch path for these rows. Keep the existing two-argument `SENDERS` contract and retry-payload behaviour for other channels, including reward processing. A generic true/false result cannot describe expiration, ambiguous acceptance or a verified receipt.

1. Claim a due row under the existing lease. Load the delivery and any unfinished attempt. Reconcile an unfinished attempt before considering fresh work.
2. Check deadline and eligibility on every attempt, including admin retries. Check channel and provider status, SMS opt-out, quiet hours and current settings revision. Defer to a specific next eligible time with the attempt returned. If that time reaches expiry, mark `expired`. Render only eligible messages.
3. Select a healthy account, calculate the final segment cost, then reserve capacity and persist an attempt in one short transaction conditional on an unexpired matching lease, unmodified policy and current consent. A single active attempt per delivery prevents overlapping sweeps and `kick()` from spending twice. Commit before network I/O.
4. Call `send(message, credentials, provider_request_id)` with the time left inside the 30 s worker deadline. Return a typed outcome with provider id if supplied, charged units if known and a bounded error code. No raw provider response, recipient or template body reaches `last_error` or the logs.
5. Commit attempt, budget adjustment, delivery and outbox changes together under the same lease. A stale worker cannot complete a newer lease or overwrite a verified receipt. On crash, cancellation, timeout or lost commit, the next worker finds the durable attempt and applies section 9. Keep external I/O outside the transaction.

### Alert centre (built, #449)

Every notification a dealer is sent by push is also kept in their alert centre for 90 days, whatever their switches say (owner, 17 Dec 2026). [alerts](../../backend/core/alerts.py) `record(user_ids, data, key)` writes one row per dealer in `alerts`; its `_id` is `<user>:<key>`, so a second copy or a retry of the same notice adds nothing. It is called before any switch is read, in three places:

- `notify_outbox.enqueue` for the `push` channel, in the same savepoint as the outbox row, keyed by the outbox key: covers repriced after a decline, declined, accepted, cancelled after a condition change, closed because the covering dealer's account was deleted (to the car's owner, #1499), and an outside buyer's reply;
- `core.notifications.send_push` and `send_push_gated`, with a fresh key (a direct send is never retried): new, raised and reduced covers. If `send_push_gated` can't read the switches it pushes nobody (fails closed); the alert is already kept (review of #1288);
- the saved-search scan (`queue_alerts`), for a new car and for an edited one (#1499), keyed `search:<car>` by the car's first version and opening the current one (`/cover/<version>`), filed under the dealer's home dealership, for every dealer who may see the car (`may_see`: a live, unlocked cover agent outside the car's dealership or group) and has a matching search with alerts on, whatever `cover_wanted` or the search's channels say. Only then does the scan read `cover_wanted` and queue a message per channel; the sender reads it again (`may_receive`) before sending, so a switch turned off in between stops the message, not the alert (review of #1288). A dealer is alerted once about a car, whatever the version: when an edited car matches, `alerts.moved` points the alert they have at the current version without making it unread, and no message is queued. A dealer who gave a cover on an earlier version was told about the edit when that cover was cancelled, so the scan skips them too.

Each row names the dealership its news is about (`dealership_id`): the car's dealership for news to its owner (new, raised, reduced and repriced covers, an outside buyer's reply), the covering dealer's dealership for news about their cover (accepted, declined, cancelled). A saved-search match is filed under the dealer's home dealership at the scan, and its queued push carries that dealership through retries. A message is personal only when its sender marks it `personal: true`: the rewards notices and a dealer's own weekly summary. A manager's weekly summary holds dealership or group totals. It is built from their reach when it is sent, and names whose totals they are (`audience`: the kind and dealership ids). `GET /api/push/events/{id}` opens it only while the reader's `weekly_summary.scope_of` is still exactly that, so a manager who loses a branch or is demoted can't reopen old totals. A personal alert is filed under the dealer's home dealership. Everything else is trading news, and needs a dealership the recipient still reaches. Without one it is not kept and not pushed: an old cover without its agent's dealership, or a payload or push event from before the field existed. It fails closed, as the trading email does. The phone notification follows the same rule. `push_direct.send` pushes trading news only to those who still reach its dealership when it goes (`notifications.recipients.reaches`). `GET /api/push/events/{id}` returns its details only while the recipient's current scope still includes that dealership (review of #1288). The count, the list and "Mark all read" cover only the dealerships the dealer reaches now (`tenancy.dealership_scope`, one lookup per request, as `notifications.recipients.reaches`), so a dealer who leaves a branch stops seeing its alerts, and sees them again, unread as they were, if they return.

They all read only the last 90 days, and every one of them registers the 90-day expiry before it reads, so a restarted server that reads before it writes still purges old rows. `k` (the UTC time as fixed-width ISO text, then the row id) is the cutoff, the order and the page cursor in one string, so Postgres counts, sorts and pages, and alerts at the same instant page without a gap (review of #1288). The panel shows "Mark all read" from the server's unread total, not from the 30 rows loaded; the count drops at once, and a failed write puts back the old count and reloads the list, unless the session or dealership has changed meanwhile: then the late answer is dropped and the badge is read afresh for the new session.

The weekly summary is not an alert. A row holds `user_id`, `kind` (`cover`, `up`, `down`, `accepted`, `lost`, `valuation`, `match`, `outside`; the app picks the icon), `title`, `message`, `action_url`, `created_at` (UTC, a datetime for the 90-day expiry) and `read`. The text is the push's own, already sent to that dealer. The app opens only an app path (`/…`), and the screen it opens checks access again.

The app ([alerts](../../mobile/src/features/alerts/alerts.ts), [panel](../../mobile/src/redesign/AlertsPanel.tsx)) shows the unread count beside Alerts in the desktop sidebar (under Valuation History) and on a bell beside Help on phones. The count is one request (`GET /api/alerts/unread`) when the app starts, comes back to the front, opens the panel, or receives a push: the service worker posts `tradeapp-push` to open windows. However many badges are on screen (the sidebar and each top bar), they share one focus and push watch and the count is read once per event, and once per session or dealership change (#1345). When the last badge goes, the watch stops and the next badge to mount reads again, since a push in between went unheard; a failed read is also tried again by the next badge. Only the newest read may set the count or mark it unread again, so an older answer arriving late (from before the gap) is dropped. Nothing polls. The panel lists 30 at a time by SAST day, newest first; opening one marks it read and goes to its car; "Mark all read" clears the count. On phones the panel is full screen and is padded by the device's safe-area insets, so its header and close button sit below the status bar and its last line above the home bar (#1336). On a computer it closes with its own button, Esc or a click anywhere outside it, the menu included (#1587).

The sign-in and session answers already carry the count (#1444), so the first badge of a session makes no request. It is the same count, for the same dealership scope, as `GET /api/alerts/unread`. An older server sends none and the app asks.

```mermaid
flowchart LR
  E[Cover, valuation or outside-sale change] --> Q{Push notice}
  Q -->|recorded first| A[(alerts, 90 days)]
  Q --> S{Dealer's switch on?}
  S -->|yes| P[Web push to the PWA]
  S -->|no, or unreadable| N[No push, no email]
  P -->|service worker message| C[App reads the unread count]
  A --> L[Alerts panel: list, mark read]
```

Limits: a dealer who changes dealership keeps their own earlier alerts (the cars they link to check access when opened). With push off and the tab left open in front, the count updates at the next focus, not live.

## 4. Data model

Prepare new collections and indexes in [startup](../../backend/core/startup.py) before producers run. Use the existing docstore transaction, primary keys and partial unique indexes where applicable. These records extend one queue.

| Collection | Contract and indexes |
|---|---|
| `notify_outbox` | Existing id, lease, attempts and schedule. Add version, event occurrence, recipient kind and reference, authorised scope, template id, minimal data references and absolute `expires_at`. Preserve legacy names. New names require compatible readers before use. |
| `notification_settings` | One `notifications` document, plus one `template:<event>:<channel>` row for each template an admin has edited (#1130). Revision, per-channel switches, provider order, account identity, fixed adapter id, sender, source, encrypted bundles, health policy, limits and quiet hours. An update compares and increments the expected revision. Keep admin actor id and installation time. |
| `notification_templates` | Target, not built: today an edited template is a row in `notification_settings` (#1130). Immutable published `event/channel/locale/version`, default `en-ZA`. Draft and publish use revision checks. A unique partial index permits a single live version for each event, channel and locale. Retire and publish atomically. Retain versions referenced by outstanding work. |
| `users.notification_email` | Built (#1130 part E): the dealer's separate email switch per item sent by push and email, beside `notification_preferences` (main switches). A missing key follows the main switch. Written only by the caller's own preferences route. |
| `notification_deliveries` | Unique outbox id, event, scope, opaque recipient ref, masked destination, channel, template, status, reason, created/updated times, segments, cost estimate and purge time. Keep at most 20 sanitised history entries. Indexes: see "How the indexes are built" below. |
| `notification_attempts` | Unique delivery and sequence. Account, provider, request key, first submission time, request fingerprint, reservation, outcome and optional provider message id. Enforce unique non-null message ids within provider and account for one-recipient sends. A safe repeat reuses the same provider request identity. Keep previous attempts for late callbacks. |
| `notification_receipts` | Unique provider, account, event id and item identity. Store minimum verified evidence and bounded unmatched receipts for reconciliation. An untrusted hint never establishes delivery. Index match keys and expiry. |
| `notification_budgets` | Atomic counters per recipient, provider account and global time window, with an idempotent reservation per attempt. Keep window expiry and outstanding reservations through reconciliation. |
| `notification_suppressions` | Keyed destination fingerprint, channel, reason, effective time and consent version. Opt-out overrides all accounts sharing that number. Only a newer verified, explicit opt-in for that destination can reopen it under the applicable policy. Other accounts require their own new opt-in. |

### How the indexes are built

`docstore.create_index` builds **only unique indexes**; for a non-unique one it returns early, because the table's GIN index already answers equality look-ups (`backend/docstore/__init__.py`, `create_index`). GIN does not serve a sorted cursor or a `<` range, so the B-trees this design needs come from the existing `QUERY_INDEXES` registry in [query_indexes.py](../../backend/query_indexes.py), which builds a B-tree on a field's string value with `CREATE INDEX CONCURRENTLY` in the background after start-up. Stage 1 adds:

| Table | `QUERY_INDEXES` fields | Serves |
|---|---|---|
| `notification_deliveries` | `created_at`, `purge_at` | The admin log's 50-row keyset page (`created_at` descending, `id` as tie-breaker read from the same rows) and the daily purge's `purge_at < now` range. A status or scope filter combines the `created_at` B-tree with the GIN equality match. |
| `notification_attempts` | `submitted_at` | Reconciling held and pending attempts oldest first. |
| `notification_receipts`, `notification_budgets` | `expires_at` | Bounded expiry purges. |
| `notify_outbox` | `next_at` | The due-work read, which sorts by `next_at` and today has no B-tree (not in `QUERY_INDEXES` at `6962591`). |

Composite B-trees such as `(status, created_at, id)` are not supported by `QUERY_INDEXES` today. They are added only if the pilot's query plans show the single-field index plus GIN filter is too slow, by extending `query_indexes.py` with multi-field expression B-trees; that change is then its own PR with before-and-after timings.

Unique constraints use `create_index(..., unique=True)`. Its partial filter accepts only `$type`, `$exists: true` or scalar equality, so the unique non-null provider message id is `create_index([("provider", 1), ("account", 1), ("provider_message_id", 1)], unique=True, partialFilterExpression={"provider_message_id": {"$type": "string"}})`, and the single live template version uses scalar equality on `status: "live"`.

### Preferences and consent

Keep the existing boolean map and its index. A nested object in `notification_preferences` would bypass the explicit false check for push and miss the true-only weekly sweep. Add independent fields on `users`. This example describes a user who wants cover emails only.

```json
{
  "notification_preferences": {"cover_offer_received": true, "weekly_summary": false},
  "notification_channels": {"cover_offer_received": {"push": false, "email": true, "sms": false}},
  "notification_revision": 8,
  "sms_consent": {"state": "off", "contact_version": 2, "verified_at": null, "opted_in_at": null}
}
```

- A legacy false disables the optional event. A true or missing key only permits channels already supported for that event, subject to existing defaults. Weekly summary remains opt-in. Preserve saved-search channel selection as an additional constraint. New optional channels, especially SMS, start off. Never convert a legacy true into SMS consent.
- A legacy off write clears that event's SMS choice and disables optional sends. Turning the event back on cannot restore SMS. A versioned channel write updates only the touched fields and the legacy master atomically. A master is on when an eligible optional channel is selected. Preserve explicit false channel choices. Required email is controlled by server policy and is never exposed as an editable legacy key.
- Deploy compatible readers for push, saved search and weekly selection before accepting split preferences. Select weekly candidates via the boolean index and enforce per-channel eligibility again before sending. A rollback retains those readers while split settings exist.
- Bind verified contact, SMS consent and choices to the same canonical number fingerprint and contact version. Record purpose, notice version, source and opt-in/out times. Contact changes invalidate prior verification, challenges and consent in the same write. A later number holder inherits no rights.

### Retention

Daily purge uses indexed UTC deadlines and bounded batches. Keep masked delivery metadata, attempt metadata and processed receipt ids for at most 180 days, or less where the source record requires it. Unmatched callback metadata expires after 24 hours. Remove send material as soon as it is terminal or expired. Never retain raw callbacks, reset links, verification codes or voucher contents in the log. Expire challenges separately. Preserve the access-request cleanup link and purge dependent rows together.

Retain a minimal opaque deduplication marker for the full source replay window, independent of the delivery log. Reject older replays by source age or version. Keep active suppression evidence separately from delivery history so a purge cannot resubscribe anyone. Approve a separate consent, suppression and audit retention schedule before release.

## 5. API and events

Use the current authenticated user and acting scope. Reject unsupported fields and event/channel combinations, disallow changes to required routes, limit request size and apply per-session and per-destination limits. Return 403 for a failed role or strong-auth check, 409 for a stale revision, 422 for invalid data and 429 for throttling.

| Method and path | Access and behaviour |
|---|---|
| `GET /api/notifications/preferences` | Signed-in user. Return the existing boolean `preferences` and `catalog`. Add channel choices, locked reasons, effective SMS state, masked number and revision for a compatible client. |
| `PUT /api/notifications/preferences` | Preserve the existing `{"preferences":{"cover_offer_received":false}}` body and boolean response. Keep per-key updates. |
| `GET /api/alerts` (built, #449) | Signed-in user, their own alerts about dealerships they reach now: 30 newest first, the unread count and `next` (the cursor for `before`, null on the last page). |
| `GET /api/alerts/unread` (built, #449) | Signed-in user. `{"unread": n}`: one count, for the badge. |
| `POST /api/alerts/read` (built, #449) | Signed-in user. `{"ids": [...]}` (at most 100) marks those read, `{}` marks every unread one; only the caller's own, since the user is part of the filter. Returns the unread count. |
| `PATCH /api/notifications/preferences` | Signed-in user. Compare revision and contact version. Accept a sparse channel patch, for example `{"revision":8,"contact_version":2,"channels":{"cover_offer_received":{"email":false}}}`. SMS activation requires a current verified number, explicit recorded consent and a permitted event. Return fresh effective choices. |
| `POST /api/notifications/sms/verify` and `/verify/confirm` | Signed-in user, server-resolved profile number. A user-requested challenge and its one-time confirmation prove possession only. Confirming cannot grant consent or change MFA. |
| `POST /api/notifications/sms/consent` | Signed-in user. Grant requires an explicit decision for the current verified contact and purpose. Withdrawal takes effect immediately without a challenge, even with stale settings. Invalidate previous grants and prevent an older save restoring them. |
| `GET /api/admin/notifications/settings` | Admin. Allowlisted source, masked suffix, timestamp, revision, channel state and health only. |
| `PATCH /api/admin/notifications/settings` | Admin and recent strong authentication. Validate revision, limits, approved senders, routing and activation. No credential fields or arbitrary provider addresses. |
| `PUT /api/admin/notifications/providers/{id}/credentials` and `DELETE` on the same path | Admin and recent strong authentication. Stage or remove one whole credential bundle with revision check, explicit resulting source and audit. |
| `POST /api/admin/notifications/providers/{id}/test` | Admin and recent strong authentication. Queue one fixed test to the operator's verified, allowed destination, under caps and SMS rules. Pin this account and require a unique request id. |
| `GET /api/admin/notifications/templates`, `POST /api/admin/notifications/templates/{id}/draft`, `/preview` and `/publish` | Admin. Preview sample data only. Publish requires recent strong authentication, successful validation, revision check and audit. |
| `GET /api/admin/notifications/deliveries` | Admin. Up to 50 rows. Opaque cursor over descending `(created_at, id)` bound to channel, state, event, dealership and date filters. Detail exposes a redacted timeline. |
| `POST /api/admin/notifications/deliveries/{id}/retry` | Admin and recent strong authentication. Require a reason, expected revision, request id and server-side eligibility. Section 9 governs which rows can retry. |
| `POST /api/notifications/webhooks/{provider}` | Provider-specific verification and reconciliation only, as in section 7. No arbitrary routing. |

### Migration inventory

| Event family | Audience and acceptance condition |
|---|---|
| `cover_offer_received`, `cover_accepted`, `vehicle_priced` | Keep the current dealership boundary. Only the selected covering agent receives a win. A new revision is a new occurrence. Require authorised access to see amounts. |
| `cover_wanted`, `weekly_summary` | Intersect current saved-search choices with the profile. Keep the summary opt-in, weekly identity and manager scope. No weekly SMS. |
| `scan_link` | A **requested-now** message, like the verification code. It needs **no SMS opt-in**: `sms_consent` starts off for everyone, so requiring it would remove scan-by-SMS from every dealer at migration. It goes only to the requesting dealer's own profile number (`dealer_info.phone`, resolved on the server, never typed in the request) and is refused while that number has an active STOP suppression. It ignores quiet hours, since today it works at any hour and the link expires after 30 minutes. It is claimed ahead of scheduled and bulk work (see Dispatch in section 8). Keep cooldown, per-user and dealership quotas, 30-minute expiry and manual link fallback. Recheck that the link still waits for the same user and dealership. Return `sent: false` while queued with a separate `sms_status`. Migrate status readers before enabling async sending. |
| `sms_verification`, `password_reset`, `account_security` | Preserve generic recovery responses and single-use expiry. Use a challenge or reset reference and generate the protected content only for dispatch. Do not redirect a reset to an edited email. Existing sign-in factors stay unchanged. |
| `dealer_welcome`, `application_declined` (built, #1130) | Queued in the accept or decline transaction only when `ready("email")`. The welcome's set-password link is made by the sender at send time (3 days, single use) and never stored in the queue; without `APP_BASE_URL` it waits as `no_app_url`. The decline note goes to the application's own address and never carries the admin's reason. |
| `application_received`, `application_needs_info`, `application_resume`, `application_email_code` (built, #724, #727) | To the applicant (recipient `{"application": id}`), queued with the submission, the admin's question or the applicant's own ask, only when `ready("email")`. The receipt carries only the AP- reference. The question email never carries the question: its link (`application_reply`, 14 days) and the resume link (`draft_resume`, 24 hours, single use) are made at send time by `core/onboarding.issue_link`, only a hash is kept, and the secret goes in the URL fragment (`/application-reply#token=`, `/onboarding#resume=`). The code (`secret: email_code`, 15 minutes, five tries) is made at send time too and its wording is not editable. A link or code no longer needed (draft sent, application decided, address changed) is skipped as `no_longer_needed`, and so is one whose queued request id (`data.request`, no secret) is not the application's newest ask or question, or whose request another delivery already claimed: only the claiming delivery's own retries may mint again. Fixed notices give each lifetime. An open draft's address is the one sealed on it when the applicant asked. |
| `cover_offer_received`, `cover_changed`, `cover_declined`, `cover_won`, `cover_cancelled_condition`, `feed_ending` (email built, #1130 part C) | Email **beside** the existing push, which is unchanged. `notifications.email()` queues in the same transaction as the cover write, decline or outcome, so the email exists only if the change commits; its key carries the cover's locked version and it has its own `email:` key space, so it never collides with the push's outbox key. A cover renewed after a decline or a condition cancellation is a new offer, even at the same price. Every one names the dealership it is about and the recipient must still reach it at queueing and at sending (`recipient_moved`, see security-architecture). These are `catalogue.TRADING`: one without its dealership is never queued, and a queued one without it is skipped (`no_scope`). The condition email names the change (`{change}`: condition, or details when the car was edited and loaded again, #1117) and opens the replacement car. A new cover and a price change (raised or reduced) go to the car's dealer and honour their "New cover on my vehicles" switch; a decline, a win and a condition cancellation go to the covering dealer, with no switch. `feed_ending` goes to the car's dealer the day before the car leaves the live feed ("My car is leaving the live feed" switch, on unless switched off): the hourly `feed_ending_email` job reads nothing while the layer is off, otherwise only the open cars in the feed, and skips cars already emailed for that end, in pages of 500 and at most 20,000 cars a pass. The email expires at the car's feed end, and dispatch asks `feed_ending.still_due()` before sending: a car sold, withdrawn, relisted or moved first is skipped (`no_longer_needed`), and the count of active covers is read again then, so the email shows it as at sending. The subject says "soon", since the end may fall the same day. Dispatch reads the dealer's switch again before sending (`switched_off_by_user`). Every email's button opens the car in the app (`APP_BASE_URL` plus a checked path). Covers have no timer, so the feed email says the covers stay valid. |
| `access_request`, `feedback`, `audit_report`, `audit_finding` | Resolve approved operational destinations and check operator scope. Keep purge references and migrate notice tracking. Never send a failure alert through a recursive copy of the failing job. |
| `billing_*` | Preserve the current payer, manager, pricing-agent and owner routing and per-occurrence deduplication. Keep invoice, due, overdue, hold, reinstatement, payment and owner events distinct. No change to the billing switch or pricing. |
| `reward_voucher`, `public_report` | Honour the authorised redemption destination or the seller on the priced submission. Verify current document version, recipient and access before creating a link. A queued report is still awaiting acceptance. Preserve the separate user-initiated WhatsApp handoff. |

## 6. Configuration

### Provider keys

The 14 December cockpit decision recorded in [CLAUDE.md](../../CLAUDE.md) permits encrypted notification provider credentials. The original issue requested Railway-only storage. Keep the sealing key outside the database and keep the exception limited to email and SMS credentials and webhook secrets. The AI settings screen is a UX precedent. Its cryptography is separate.

| Setting | Scope, default and effect |
|---|---|
| `NOTIFICATIONS_ENABLED` | Proposed deployment flag, false initially. Gates new producers. A deploy or restart changes it. It cannot erase consent, resume paused work or select a second sender for a queued event. |
| `FIELD_ENCRYPTION_KEY` | Existing secret. A comma-separated key ring with the first key used to encrypt. Require explicit keys for cockpit installation in every hosted environment. Keep historical keys available for recovery. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `EMAIL_FROM_ADDRESS`, `EMAIL_FROM_NAME` | Proposed server source for the outgoing mail server. Only the password is secret. `SMTP_SECURITY` is `starttls` (port 587) or `tls` (port 465). Used only when that source is selected, and only as a complete set. `EMAIL_FROM_ADDRESS` and `EMAIL_FROM_NAME` already exist. |
| `POSTMARK_SERVER_TOKEN`, `POSTMARK_MESSAGE_STREAM`, `POSTMARK_REPLY_TO` (#1127) | Railway source for Postmark. Only the token is secret. With `EMAIL_FROM_ADDRESS` (and optional `EMAIL_FROM_NAME`) they make a complete set; the stream defaults to `outbound`. Used when Postmark was never installed in the cockpit, or when an admin switched to them. |
| `BULKSMS_TOKEN_ID`, `BULKSMS_TOKEN_SECRET` | Existing secret pair. Resolve one complete account. Never combine sources. |
| `NOTIFICATION_WEBHOOK_BASE` | Proposed public HTTPS base, validated against approved origins. A validated `APP_BASE_URL` may supply the base. No credentials in URLs or access logs. |
| Cockpit settings | Proposed hot changes. Explicit account source, sender identity, priority, enabled channels, dispatch pause, quiet hours, budget windows and allowlisted test recipients. Bump the revision atomically. All new routes start disabled. |

For a provider that has never been configured in the cockpit, permit the existing environment source. After installation, a missing component, unreadable ciphertext or failed validation blocks the provider and alerts the operator. Do not quietly switch back to an old token. An explicit, confirmed, audited source change can select the complete server bundle. Removing an installed key disables the provider by default. An existing uncertain send stays tied to its original account.

### Postmark (default email provider, #1127)

Postmark sends over HTTPS (`https://api.postmarkapp.com`), which Railway allows on every plan. Checked against Postmark's API reference on 15 December 2026 ([Email API](https://postmarkapp.com/developer/api/email-api), [Server API](https://postmarkapp.com/developer/api/server-api), [error codes](https://postmarkapp.com/developer/api/overview#error-codes)).

| Field | Rule |
|---|---|
| Server API token | From the Postmark server's API Tokens tab (a server token, not the account token). Sealed with `field_crypto`, write-only, like the SMS token. Sent only in the `X-Postmark-Server-Token` header to Postmark's fixed host, so a blank token on re-save keeps the installed one whatever else changes. |
| From name and address | The address must be on a domain verified in Postmark (DKIM and Return-Path records) or a confirmed sender signature. "Check connection" cannot prove this; only the test email does. |
| Reply-to | Optional. |
| Message stream | `outbound`, Postmark's default transactional stream, unless the owner made another. |

**Check and test.** "Check connection" reads the server record (`GET /server`) and keeps nothing from the answer, which lists the server's tokens. It sends nothing and costs nothing. "Send test email" sends one message through Postmark even while SMTP is the chosen provider, so Postmark can be proved before switching to it.

**Retries.** Postmark has no idempotency key, so a request that may have reached it (a `500`, or a lost reply after the request left) is held `uncertain` and never resent automatically. Only a refused connection, `429` or `503` is retried.

**Cost.** One HTTPS request per email and no polling. Postmark charges per message; the check and the settings view cost nothing.

### Outgoing mail server

The outgoing mail server is the other email provider, selectable instead of Postmark (#1127). It is **one SMTP account, with no backup server and no automatic failover**. When it cannot take mail, email waits; it is never moved to another server or to the Railway variables on its own. Switching to the Railway variables is a manual, confirmed and audited admin step (owner, 14 December 2026). A second cockpit account would be a later decision of its own.

| Field | Rule |
|---|---|
| Host | A public DNS name. Every resolved address is checked before connecting: loopback, private, link-local and metadata ranges are refused, so the setting cannot be used to reach internal services. The adapter connects to the exact address that passed the check (no second lookup, so a short-lived DNS record cannot redirect it) and verifies the certificate against the configured host name (`server_hostname`). |
| Port and security | `587` with STARTTLS or `465` with implicit TLS. Port 25 and unencrypted connections are refused. The server certificate is verified against the host name. Authentication happens only after TLS. |
| Username and password | The password is sealed with `field_crypto`, write-only, like the SMS token. The username is shown in full. |
| From name and address, reply-to | The from address must be on a domain the owner controls. The cockpit shows a reminder to publish SPF, DKIM and DMARC for it, because a server that fails them lands in spam. The reply-to is optional and shown in both email forms, Postmark and the mail server; emptying it clears it (#1614). |
| Bounce address | Optional envelope sender (`Return-Path`). Bounce notices from receiving servers go to this mailbox. It must be on the from address's domain (another domain breaks SPF alignment for DMARC) and must be accepted by the mail server: many hosted servers (Microsoft 365, Google Workspace) refuse or rewrite an envelope sender that is not the signed-in mailbox. "Check connection" cannot prove this; only the test email does. Stage 1 does not read the mailbox (section 13). |

**Check and test.** "Check connection" opens a session, completes TLS and login, then quits without sending. "Send test email" sends one fixed message to the admin's own verified address through this account only. Both need recent strong authentication and are audited. A candidate password becomes active only after a successful check.

**Hosting precondition (provider observation, 14 December 2026).** Railway's docs say outbound SMTP is available only on the Pro plan and above, and the service needs a redeploy after upgrading ([Railway outbound networking](https://docs.railway.com/networking/outbound-networking)). The same page recommends HTTPS email APIs even on Pro, and Railway's forum has Pro users whose SMTP to some servers still timed out. So Pro is necessary but not proven sufficient: "Check connection" against the owner's server is the proof. On a lower plan the check fails with a connection timeout, and the cockpit reports that as "server unreachable", never as a wrong password. If the backend is not on Pro, the upgrade is a monthly cost this design creates. The current plan is not confirmed in this PR; the owner decides whether to accept that cost.

Seal each value with `field_crypto` and authenticated context including environment, settings id, provider, stable account id, credential purpose and generation. Check the installed state separately from `reveal`. Separate candidate and active generations. A failed rotation leaves the known working generation intact. Use a non-sending check only where supported. Otherwise leave the candidate inactive until a controlled test succeeds. Verify webhook credentials independently. Rotate with a bounded overlap for in-flight callbacks. Rehearse key recovery before retiring any historical key.

## 7. Security and privacy

- **Administrative controls.** Validate role and a fresh passkey or authenticator step using the [security operator pattern](../../backend/routes/security_operators.py). A password-only development session cannot install live credentials. Use synthetic adapters in that state. Validate fixed account and sender choices server-side. Keep secret input out of browser storage, analytics, exception text, audit diffs, response models and queue payloads. Only the install handler accepts new secret values. Only dispatch and receipt verification open the stored values they need. Audit actor, action, revision, source, result and masked suffix.
- **Consent.** A verification code is a narrowly limited response to a user's explicit request. Bind it to user, session, contact version and purpose. Use six random digits, a ten-minute maximum lifetime, keyed validation, a one-minute resend delay, five guesses and atomic consumption. Supersede old challenges. Enforce number, user and global caps before sending. Block suppressed numbers. A code request never enables other SMS. Invalidate a pending grant on STOP. Apply suppression again just before submission and cancel unsent retries. Already accepted messages cannot be recalled.
- **Opt-out before release.** The in-app off switch and a tested inbound STOP path must work before any real SMS feature is enabled. Require a reply-capable route or keep SMS off. Do not promise STOP with a non-replying sender. Pause optional SMS if inbound processing cannot be trusted. Apply a verified STOP to the canonical number across users, dealers and provider accounts. Ignore duplicate opt-outs. Require controlled, verified re-enrolment to remove suppression. No automatic reactivation on provider or number change.
- **Templates.** Limit variables by event, role and channel. Escape HTML and headers, reject control characters and arbitrary links, use approved link builders, prohibit scripts, expressions, external loads and raw HTML in previews. Check text, HTML and SMS for restricted wording, SAST times and required opt-out text. Keep the preview isolated and use fictional data. Leave sensitive vehicle amounts and security information behind authenticated screens where appropriate. For a user-selected message include preference access.
- **Email has no delivery reports.** SMTP ends when the server answers `250` to the message: that is `accepted`, and the delivery log stops there. There is no webhook, so no email receipt route is built. Bounces arrive later as notices to the bounce mailbox. Each message carries a `Message-ID` derived from its delivery id (`<delivery-id@from-domain>`), so an operator can match a bounce notice to its log row by hand.
- **Mail server connection.** Never send credentials before TLS. Never log the SMTP conversation, the recipient or the body. Store only the reply code and a fixed reason (`auth_failed`, `tls_failed`, `recipient_refused`, `server_busy`, `timeout`). Never pass the server's reply text to a dealer.
- **Webhook limits.** Limit request bytes, batch size, processing time and rate for the SMS callbacks. Verify before mutating state. A replay returns success without a second effect.
- **SMS callbacks.** The [BulkSMS guide](https://www.bulksms.com/developer/webhooks/) describes array payloads, empty registration probes, duplicates and unordered events. A provider header, matching id or secret in a URL alone is insufficient evidence. Use an authenticated ingress or independently confirm status through the provider account. Unverified input cannot change delivery or consent, trigger a paid lookup or cause a send. For unsigned callbacks, reconcile through a bounded read of known pending ids. It is scheduled only while unconfirmed BulkSMS ids exist and stops when none remain, so an idle system lets Neon suspend. Require a verified inbound mechanism for STOP. Process each item idempotently. Never acknowledge a durable update before it commits. Quarantine unknown or conflicting account and message identities with minimal metadata.

## 8. Performance and scale

| Choice | Speed and cost trade-off |
|---|---|
| Transactional intent and delivery | Two small writes per eligible recipient and channel buy durability and a visible queued state. Cap fan-out and move large audience expansion to an existing internal outbox job. Reuse business projections and fetch only missing eligibility fields. |
| Settings revision | Invalidate local caches after commit. Check a small revision on claim and compare it at reservation across workers. Reload changed settings only. Keep decrypted secrets out of the cache. A process-local cache cannot enforce a global pause. |
| Dispatch | Reuse the normal sweep and economy wake-up. No new idle polling. Process due work in bounded batches. Each row carries a priority: `requested_now` (verification codes, sign-in and reset messages, `scan_link`) is claimed before `normal`, then `bulk` (weekly summary, billing runs), so a person waiting on a phone is never behind 20 slow email sends. A pass with requested-now work claims it first and limits each bulk send's timeout so the batch cannot hold it for long. Measure backlog age and provider latency before introducing concurrency. |
| Budgets | Start at 10 SMS segments per person and per destination per SAST day, 200 total per rolling hour, and 30 emails per recipient per rolling hour. Apply a configured provider rate and a separate total email ceiling before enabling the channel. Reserve atomically across workers and test sends. An unknown outcome holds its reservation. |
| Text cost | Measure the final encoded template including substitutions and STOP. Count GSM extension characters and concatenated or Unicode parts. Reject oversized output before spend. Store the tariff in cents per segment at submission. Report estimated cost separately from provider-confirmed spend. Account for email plan limits too. |
| Quiet hours | Defer optional SMS between 20:00 and 07:00 Africa/Johannesburg. Requested-now messages bypass quiet hours under their own limits: the verification code and the `scan_link`, both asked for by the person at that moment and useless later. Expire time-limited content that cannot arrive in time. |
| Mail sessions | One SMTP session per message: connect, TLS, login, one message, quit. The 30 s worker deadline is per message, as the outbox applies it today. Every step before the `354` reply shares one 15 s budget (no single step over 8 s), and the body and final reply get 6 s each, so the whole session fits inside the deadline: a slow but working server gives up before `DATA` as "not submitted" (safe to retry), instead of reaching the deadline and being held. TLS and login cost roughly a second per email, which is fine at pilot volume; reusing one session across a batch is considered only if the pilot measures it as the bottleneck, because it would put many messages under one deadline. Python's standard `smtplib` runs in a worker thread, so no new dependency is added and the event loop never blocks. Email costs nothing per message on the owner's own server, but the server may cap messages per hour; the email budget is set below that cap. |
| Per-message writes | The request path adds two small writes (outbox row and delivery row). Over its whole life one delivered message costs about 6 to 8 writes for email (outbox row, delivery row, claim, attempt, up to three budget counters, the result commit) and 8 to 10 for SMS, which adds the receipt and its status update; email has no receipts. The pilot measures writes per delivered message against the figure for its channel. |

The existing sweep is sequential. At an assumed one second per send, 20 eligible messages would occupy a sweep for about 20 seconds before scheduler delay. A 30-second provider timeout could occupy a whole batch for ten minutes. These examples cover provider waits alone. Measure actual queue delay, p50/p95 provider time, queries, bytes, accepted requests, duplicates and segments per event in a fake-provider load test. No measured capacity claim is made here.

## 9. Reliability and failure

### Delivery state

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> deferred: policy or budget
  deferred --> queued: eligible again
  queued --> skipped: no longer authorised
  queued --> expired: deadline passed
  deferred --> expired: deadline passed
  queued --> sending: attempt reserved
  sending --> accepted: provider acknowledgement
  sending --> uncertain: reply or worker lost
  uncertain --> accepted: acceptance confirmed
  uncertain --> queued: confirmed unsent and eligible
  sending --> queued: safe retry
  sending --> failed: permanent refusal
  sending --> dead: safe attempts exhausted
  dead --> queued: authorised recovery
  accepted --> delivered: verified receipt (SMS)
  accepted --> bounced: verified bounce (SMS)
  accepted --> failed: verified delivery failure (SMS)
  accepted --> complained: complaint (SMS)
  delivered --> complained: later complaint
```

This diagram describes delivery status. The transitions after `accepted` apply to SMS only: email has no receipts and ends at `accepted` (section 7). Queue status remains a separate contract. `queued` and `deferred` map to `pending` with a due time. A `deferred` delivery whose reason came from a try at the provider failed on the provider's settings after the hand-over; the delivery log shows it as Failed, not Waiting, though it goes again once the settings work (#1281). A delivery waiting on a hold (paused, channel off, provider needing attention, not set up, unreadable or changed settings) says Waiting even when an earlier try counted an attempt (#1277 review). While the provider stays suspended for the same error, the sweep after `WAIT_S` leaves the failed message's own reason in place instead of replacing it with `needs_attention`, so the log keeps saying Failed; messages that never tried still wait with `needs_attention`. `sending` holds the lease. `accepted` maps to outbox `sent`, even when a later receipt reports a bounce. Hold uncertain work: the delivery is `uncertain` and the outbox row is `failed` with `last_error` "held: <reason>", so the sweep never claims it again (this is the one meaning of "held" in this document); `skipped` and `expired` for exclusions, and `failed` or `dead` for terminal dispatch failures. Update all readers before writing these states. A late acceptance cannot regress a confirmed outcome. Store adverse evidence even after delivery and suppress further affected sends pending review.

### One attempt count (built, #1038)

The outbox keeps the only attempt count. While a sender runs, `notify_outbox.attempt()` gives that try's number, and the delivery records it when it moves to `sending`. The last-try decision (`dead` after `MAX_ATTEMPTS`) uses the same number. A try that stops before `sending` (the delivery changed meanwhile, or a database error) still counts once in both. When the outbox marks a row `dead` for any reason, its `ON_DEAD` hook closes the delivery: `dead` with `outbox_gave_up` if it was waiting, `uncertain` if it was caught mid-send. The hook receives the count the last try ended on, so the closed delivery and the outbox row end on the same number. A delivery that is already closed is left as it is; one that changed meanwhile is logged as not closed, and the support email about the outbox row still goes.

### Retry decision

| Last known result | Next action |
|---|---|
| Definitely not submitted | Release unused reservation. Retry a transient failure with existing bounded backoff and jitter on the same account. A configuration failure suspends the provider instead of retrying. A provider-wide outage can open a breaker for future work. |
| Destination invalid, rejected permanently, opted out or expired | Record the reason and stop. No automatic retry, failover or admin resend. Correct the source and request a fresh eligible event where appropriate. |
| Timeout after submission, ambiguous 5xx, cancelled request or crash after reservation | Hold as `uncertain`. Never switch accounts. Reconcile first. A repeat is permitted only with a proved same-account duplicate guarantee, identical request, unchanged recipient permission and time remaining in both windows. Otherwise require evidence of non-acceptance before requeue. |
| Provider accepted, delivery pending | SMS only; email ends at `accepted`. Persist the provider id, wait for receipts or reconcile. Missing receipts do not authorise another send. A complaint, hard bounce or STOP cannot trigger a resend. |
| Dead after safe attempts | A privileged operator can request a bounded recovery only for proven unsent, still-valid transient failures. Atomically compare state and revision, recheck policy and retain all prior attempts. Concurrent actions collapse to one. No retry button for reset links, codes, expired scans, uncertain or accepted sends. |

**SMTP has no idempotency key.** A server that has received the whole message may still lose the connection before its `250` reply, and resending then delivers a second copy. So the adapter never calls `smtplib.sendmail()`, which runs `MAIL`, `RCPT` and `DATA` in one call and whose `SMTPServerDisconnected` cannot say which stage was reached. It calls `ehlo`, `starttls`, `login`, `mail()`, `rcpt()` and the `DATA` command as separate steps and records the stage before each one. **The point of no return is the server's `354` reply to `DATA`.** From then on the body may be with the server, so anything other than a final reply is `uncertain`. This is more conservative than "end of the body": a connection that drops halfway through the body is also held.

| Where the session stopped | Kind | Outcome |
|---|---|---|
| Connection refused, connect or read timeout, or dropped connection, before `354` | Transient | Definitely not submitted. Retry the message with backoff. |
| `4xx` reply to `MAIL FROM`, `RCPT TO` or `DATA` | Transient | Not submitted. Retry with backoff. |
| TLS handshake or certificate failure, STARTTLS not offered, `535` or any other login failure, `5xx` to `MAIL FROM` (sender not allowed) | Configuration | Not submitted, but it will not fix itself, and retrying every message can get the mailbox locked. Email is **suspended**: this message and everything queued wait (`Defer`, no attempt counted), the cockpit shows "Needs attention" with the reason, and the operator alert (section 10) fires once. Nothing is retried until an admin saves corrected settings and "Check connection" passes. |
| `5xx` on `RCPT TO` | Permanent | Recipient refused. `failed`, no retry. |
| `5xx` to `DATA` before `354` | Permanent | Message refused. `failed`, no retry. |
| After `354`: body being sent or sent, no final reply (timeout, dropped connection, worker lost) | Unknown | `uncertain`, held. No automatic resend. An admin decides after checking the mail server's own log for the `Message-ID`. |
| After the body: `4xx` final reply | Transient | The server said it did not take the message. Safe to retry with backoff. |
| After the body: `5xx` final reply | Permanent | Refused. `failed`, no retry. |
| After the body: `250` | Done | `accepted`. |

**The 30 s worker deadline.** The adapter runs `smtplib` in a worker thread, and a thread cannot be cancelled. When the deadline fires the thread may still be inside `data()` and may still finish. So the order is fixed:

1. Before the thread starts, the delivery row is committed as `sending` with the attempt number.
2. On `250` the dispatcher commits `accepted` (compare-and-set on `sending` and that attempt).
3. On a transient or configuration result it commits the matching state. Only these outcomes, decided from a stage reached *before* `354`, can release the row for another attempt.
4. On the deadline, a cancellation, or any unexpected error, the dispatcher commits `uncertain` and the outbox row ends `failed` with reason `held`, so the sweep never claims it again.
5. If the worker died before step 2, 3 or 4, the next claim finds the delivery still `sending` and marks it `uncertain` without sending.

A late result from an abandoned thread is discarded: nothing awaits it, and every state change is a compare-and-set on `sending`, which the row has already left. An email therefore counts as sent only on a `250`, and is sent again only when the stage proves the server never had it.

[BulkSMS JSON v1](https://www.bulksms.com/developer/json/v1/) must pass an account-level contract test for `deduplication-id`, scope and retention before enabling automatic replay. Treat `userSuppliedId` as correlation only. Provider keys never deduplicate across providers.

Open a provider circuit after five transient failures in two minutes. After five minutes permit one bounded probe on an eligible new item. Close on success or reopen on failure. Never send a paid message just to probe. A configuration error suspends that provider until corrected (for email, see the table above). A breaker never frees an uncertain delivery. There is no automatic failover for email or SMS: each channel has one installed account, and switching it to the Railway variables is a manual, audited admin step.

## 10. Monitoring and operations

**Postmark monitoring, revision 2 (#1141, 15 December 2026).** Source on `4490e8f` plus this change, verified locally with simulated responses. [Operations → Email](operations-control-centre.md#email-and-postmark-1141) counts each attempted submission once after recipient and payload validation. Only a valid success code and message identifier advance the last acceptance. Known recipient and message refusals remain refused in the delivery log and are counted separately on the wall. Account errors, throttling, ambiguous replies and transport errors count against provider health. These measurements cannot trigger a retry or change a delivery state. Local validation failures never reach the provider and remain in the notification log. The connection check has a separate counter. Inbox delivery, bounces and opens are outside this measurement.

Show oldest **due** work separately from scheduled quiet hours, paused channels and missing setup. Distinguish accepted, confirmed, uncertain, failed, skipped, expired and dead. Compute an SMS delivery rate using confirmed deliveries divided by the same cohort of accepted messages. Email shows an **acceptance rate** only, because the mail server reports nothing after acceptance. Display pending receipts and the reporting interval. Use SAST for shown times and UTC for durable deadlines.

Proposed alerts cover oldest due work over 15 minutes, an open circuit over 30 minutes, missing credentials, blocked opt-outs and accumulating uncertain sends. Log a durable incident with a bounded reason and raise it via an independent monitored path. Keep unresolved incidents visible when email is down. A failed escalation must never enqueue its own copy. The cockpit offers investigation by opaque reference, safe recovery where eligible and no message-body export.

## 11. Deployment and recovery

| Stage | Release gate |
|---|---|
| 1 · Compatibility | Add collections, readers, an explicitly registered versioned handler and a dispatch pause that uses `Defer`. Keep producers off. Update log scans to track acceptance, later receipts, adverse outcomes and unknown states without leaving notices queued forever. Update purge links, dashboards and clients before changing emitted values. Deploy compatible readers to every worker, including overlapping releases. |
| 2 · Email pilot | Install the mail server settings, pass "Check connection" and a test email, template review, operations and a test-only destination allowlist. Exercise outage, restore and rollback with fake adapters. Assign one producer per event behind a rollout switch. Begin with a low-risk email. Keep routing for billing and sensitive mail unchanged until their respective acceptance tests pass. |
| 3 · SMS pilot | Require working opt-out, verification, consent, suppression, expiry, quota accounting, callback reconciliation and manual scan-link fallback. Prove sender reply capability and cost on the intended route. Enable selected events only. |
| 4 · Remaining producers | Migrate the inventory one family at a time. Verify current recipients, privacy, deduplication, expiry, delivery status and retention before retiring each old sender. Add push and saved-search WhatsApp adapters, later the inbox and secondary providers. |

**Rollback.** Pause dispatch through the compatible handler first. Stop new producers, allow active leases to finish or reconcile them, and check counts by state. Use one durable routing decision per occurrence so that flipping a switch cannot regenerate queued messages on the legacy path. Cut back future events only where the legacy sender still enforces current suppression, recipient and expiry rules. Otherwise leave that channel paused. Do not fall back to inline SMS after withdrawal.

The oldest safe rollback build understands every active channel, state and preference. A pre-migration binary retries unknown senders as failures. Do not start one against pending new rows. Drain or isolate work with compatible tooling and preserve deduplication markers before any such downgrade. During a restore keep external dispatch disabled, reconcile the backup with provider evidence and later opt-outs, recover all required keys, then release only valid unsent work in bounded batches. Recovery time and data-loss tolerance remain unmeasured.

## 12. Testing

Use synthetic contacts and fake providers in `backend/tests_docstore/`. These are implementation acceptance tests, not completed checks on this design PR.

| Scenario | Required evidence |
|---|---|
| Duplicate and distinct occurrences | A rolled-back change leaves neither row. Two concurrent inserts produce one delivery. Two legitimate revisions on one vehicle produce two. A missing template or adapter cannot trigger an unintended fallback. |
| Mixed versions | Old Profile reads and writes retain booleans. Missing and false preferences do not add channels. Weekly selection, search choices and push respect split opt-outs across upgrades and rollback. |
| Contact and tenant change | A new number, dealership switch, removed membership, lost manager role, consumed reset, changed public-report version or expired scan cancels the original attempt. Test payer and support addresses without user ids. |
| Consent | Verify without opting in. Race a stale grant and a queued send against STOP. Check replay, rate limits, challenge expiry, shared numbers, saved preferences and independent opt-out when SMS is paused. |
| External failure | Stop at each step before and after provider acceptance, including cancellation and a lost commit. Confirm one accountable reservation, no blind retry, no cross-provider repeats and correct handling of the deduplication deadline. Exercise stale leases, competing workers and admin clicks. |
| Mail server | A fake SMTP server covering refused connection, TLS failure, login failure, `5xx` to `MAIL FROM`, `4xx` and `5xx` on `RCPT TO`, `4xx` and `5xx` to `DATA`, a dropped connection after `354`, `4xx` and `5xx` final replies, a worker deadline inside `data()`, and `250`. Confirm which cases retry, suspend email, fail or hold, and that nothing fails over. Refuse private addresses, port 25 and plaintext login. Confirm no password, recipient or body in logs or stored errors. |
| Receipts and reporting | Exercise invalid signatures, clock skew, empty arrays, mixed batches, duplicate, early, unordered and wrong-account events. Confirm that complaints survive late success and no callback creates a send. Verify audit notice summaries and tied pagination timestamps. |
| Privacy and operations | Reject invalid roles, stale revisions and weak authentication. Exercise secret rotation, corrupt ciphertext, redaction, template escaping and purge, including every linked access-request copy. Verify independent alerting while mail is unavailable. |
| Performance and rollback | Include multipart SMS, concurrency at caps, burst and idle runs, queue age, manual scan fallback, pause, upgrade, mixed queues and an isolated restore. Verify no paid work on a page refresh or status poll. |
| Cockpit screen (built) | `mobile/__tests__/adminNotifications.test.tsx`, with the backend mocked. The settings view shows no secret. The mail server panel sends port 465 for TLS, keeps a blank password as null, and splits "Name <address>" into its two fields. A failed check shows the server's reason and keeps the panel open. A step-up answer shows the identity prompt instead of an error. A channel switch is confirmed and carries the revision. SMS cannot be switched on before it is set up. A test send carries one request id. The delivery log reads one page, filters on the server, and reads a record only when a row is opened. Opening two rows quickly shows the second, even when the first answer lands later. A "Load more" still running when the filter changes is dropped, error included, and Load more waits for the new first page. A save refused because another admin saved first (409) reads the settings again and shows a fresh form with the secret cleared, without re-sending the old draft; if that read fails, the screen marks its copy out of date, so every settings panel (closed and reopened, or the other provider) stays read-only until "Load current settings" works, and a refresh only rebuilds the panel that asked for it. A confirmed change (channel switch, pause, source switch) refused the same way marks the copy out of date too: a banner offers "Load current settings", and until a read works no confirmed change, save or removal is sent; if that reload fails, a toast says so. While a provider save is on its way the panel can't be closed (Cancel, backdrop or close request), so its answer, success or 409, only ever lands on the panel that sent it. |

## 13. Known limitations and decisions

### Using the owner's mail server instead of an email API

| Lost compared with an email API | Consequence and mitigation |
|---|---|
| Delivered, opened and clicked events | Email status ends at `accepted`. The cockpit says "Accepted by mail server", never "Delivered". |
| Bounce and complaint webhooks | Bounces go to the bounce mailbox as notices; nothing marks the log row automatically and no address is suppressed automatically. A later stage can read that mailbox over IMAP, match the `Message-ID` and record `bounced`. Spam complaints are not reported at all. |
| Idempotency key | A dropped connection after the body was sent is held as `uncertain`, never resent automatically (section 9). |
| Provider dashboard and sending reputation | Deliverability depends on the owner's server and domain records (SPF, DKIM, DMARC). |

Gained: no third-party email account or per-message fee, and mail leaves from the owner's own domain and server. Railway must be on the Pro plan for SMTP to connect, and even then only "Check connection" proves the route (section 6).

The delivery policy deliberately favours investigation over a possible second charge when acceptance is unknown. Before enabling real traffic, establish the SMS provider account's duplicate window, authenticated SMS receipts and STOP path, approved pricing and retention, test destinations, alert destination and a mixed-version rollback rehearsal. The preview rates and prices are illustrative. No active provider configuration, credentials or working delivery channel are asserted by this PR.

## Email presentation

Catalogue messages, guest invitations and direct mail share the TradeApp header and team signature. The renderer escapes catalogue fields and preserves published wording. Direct callers supply escaped HTML fragments, sent at once or through the older outbox; both go through `dispatch._prepare`, so both are branded. A caller may give its own text part (the regional invitation does), which gets the same sign-off. The plain text alternative keeps action links and the team sign-off. The guest invitation omits the repeated link in its HTML footer.

The server downsizes the packaged app logo once per process. Postmark carries the PNG as an inline attachment and SMTP pairs it with the HTML in a related MIME part. The preview alone uses a data URL. There is no hosted image request. Clients hiding images can still read the brand in the alternative text and signature.

## Avoiding duplicate delivery work (#1302)

An empty feed-expiry pass finishes before querying delivery history. Commits wake the existing notification worker. Multiple commits can share that wake-up because the durable rows retain the individual notices, leases and retry state. Mixed batches can run one ordered push stream alongside one ordered stream for other channels. Transactional and fallback drains stay serial. Later arrivals wait for the next pass. Verify by committing during a send, then inspecting each row’s delivery outcome.

## Operating a separate delivery worker (#1304)

The external worker registers all senders and the failed-delivery hook before claiming work. API commits keep their transactional outbox record. A process boundary prevents an in-memory wake, so external delivery sweeps every 15 seconds. Allow the current delivery to finish during shutdown, then inspect uncertain sends before replaying anything.

## What a push shows on the phone (#1399)

A push used to show only "TradeAPP / You have a new update. Open TradeAPP to see it." (PR #3 R3-2). Since 20 Dec 2026 (owner's decision) it shows what happened and the car, no more: a fixed label for what happened (`push_direct.SAFE_TITLES`: "New Cover Offer", "Cover raised", ...; a saved-search match shows just "New match", because the search's name is the dealer's own text) and, when its link names a car (`/vehicle/`, `/cover/` or `/submission/` and an id), "On TA-000016. Tap to see it." from one projected read of the car's `reference`. Who covered and for how much stay in the message, which is still stored as a push event and fetched by the signed-in app, never sent to the phone. Any title not on that list, or no title, gets the generic line; a reference that isn't in the TA-000016 form is left out. `push_direct.lock_screen` builds both lines; the same text goes to web push, Android and iOS. Cost: one small read per push event, not per device. A person's devices are sent to side by side, up to 20 at once, within 20 seconds in all; one that hasn't answered is tried again on its own (#1499).

## Startup and request performance (#1444)

The alert inbox reads a descending text page by k with one extra record to detect the next page. Scope, recipient, cursor and unread state retain their existing semantics.

## Sign-in and session restore (#1444)

Push registration binds the token to the current owner and session handle. Remote revocation removes matching registrations transactionally. Legacy registrations without handles require re-registration for device-specific removal.

## Ownership service hours (#1449)

The push preference `ownership_ready` covers vehicle and VIN orders plus vehicles with open covers. The outbox uses one key per order and recipient. An agent who withdraws cover before delivery loses that notification. The push contains a route and generic text. Owner details stay in the signed-in view. See the [service calendar and checks](../modules/ownership-hours.md). The alert names what was bought (#1479): "Finance history ready" when the car's order is for finance history alone, otherwise "Ownership history ready". The time the data arrived is stamped as before, and a repeated callback sends nothing more.

## NOC alerts (#1468)

`noc_alerts` is an administrator's preference with separate push and email switches, both on by default. The settings route now leaves out entries meant for administrators when anyone else asks. Each message has the key `noc-alert:<panel>:<sequence>` (email adds the recipient), so the notice queue sends it once.

`push_direct.SAFE_TITLES` gained one "needs attention" and one "back to normal" label for each panel, and one for the test. `push_direct.ring` sends a fixed label to given devices without storing a push event. Only the NOC alerts for Operations and Backups use it, and only when the business database can't take the notice. It rings the devices side by side, up to 20 at once and within 20 seconds in all, and each one once (#1499). Security sends no email here, because each serious finding already has one. See [the module](../modules/noc-status.md).

## Fewer database round trips (#1444)

The [alert](../../backend/core/alerts.py) for a push is one insert. A queued push stores it under the outbox's own savepoint, so a second copy of the same notice adds nothing and spoils nothing. The alert list and its unread count are read at the same time. The owner's push about a new, raised or reduced cover is queued with the cover, as the one about a re-priced cover already was. The alert is there as soon as the cover is, and the push follows the owner's switches.

## Condition added to a car a dealer covered (#1533)

When a car loaded unseen is completed after its deal, `tell_completed` ([condition_covers.py](../../backend/core/condition_covers.py)) tells the dealers whose covers stood until that deal, in the save's own transaction: a push ("Vehicle condition added", kept in the alert centre as `update`) and the email `cover_completed`. Both open the car at `/cover/{id}`. The text names the car and says the deal has not changed; it carries no amount, no condition and no dealership name.

- **Switch.** `cover_completed`, "Condition added to a car I covered", with its own push and email choices, on unless switched off.
- **Once.** The keys carry the car, its condition revision and the cover, and the save itself is refused a second time.
- **Recipients.** Active people who still act for the dealership the cover was given for, as for a cancelled cover. The email is a `TRADING` event: its dealership is checked again when it is sent.

## After the UX check of 25 December 2026 (#1536)

Emails, texts and push titles spell the brand "TradeApp". [The layout](../../backend/notifications/layout.py) recognises both spellings when it adds its signature, so a message queued or edited before the change still gets one signature. A provider is set up in the cockpit's one pop-up instead of a side sheet.

## Help desk staff (#1562)

Tickets notify staff through a channel of their own, `helpdesk_push`, in [the outbox](../../backend/core/notify_outbox.py). The `push` channel would also keep an alert, and staff have the queue instead of an alert centre. One row carries everyone the event concerns; its key is the ticket event's, so it is queued once. At delivery the worker keeps only staff who are still active, then applies the switch `helpdesk_tickets`, and sends as any push does. The five labels are in `push_direct.SAFE_TITLES`. The event is marked `personal`, because staff have no dealership to check, and holds only the ticket's number and address.

`GET /api/notifications/preferences` gives help desk accounts only their own switch, and nobody else sees it. Who is told about what is in the [help desk module](../modules/helpdesk.md).

## An admin's own mobile number (#1610)

The cockpit's test SMS goes to the admin's own mobile number. An admin sets it in My details, opened from their name in the cockpit menu. `PATCH /api/auth/me` saves it and records the change without the number. Without one the test is refused with 422 and says where to add it.

## Revision history

| Date | Change | Source |
|---|---|---|
| 2026-12-14 | Initial design and mockups | #866, PR #1000 at `3c22730` |
| 2026-12-14 | Reviewed against the outbox and current callers. Separated acceptance from delivery, protected preference migration, bounded retry and rollout, revised dealer and admin flows. | PR #1000 review, proposed |
| 2026-12-14 | Independent review fixes: `scan_link` is a requested-now SMS (no opt-in, no quiet hours, claimed first); indexes come from `QUERY_INDEXES` B-trees because `docstore.create_index` builds only unique ones; per-message write budget; BulkSMS reconciliation runs only while ids are pending. | PR #1000 review 6325540332, proposed |
| 2026-12-14 | Email moves from Resend to the owner's outgoing mail server over SMTP (owner, 14 Dec 2026): SMTP adapter, cockpit mail-server settings, check and test, what SMTP cannot report, Railway Pro precondition. SMS stays on BulkSMS. | #866, proposed |
| 2026-12-14 | Review fixes for the SMTP change: one mail account with no automatic failover; login, TLS and sender-refused errors suspend email instead of retrying; the point of no return is the `354` reply to `DATA`, with rows for `4xx` and `5xx` final replies; the worker deadline inside `data()` holds the row `uncertain`; connect to the checked address; bounce address on the from domain; one SMTP session per message; SMS-only receipt transitions marked; Railway Pro dated as a provider observation. | PR #1031 |
| 2026-12-14 | Stage 1 built (in review): `backend/notifications/` with `notify()`, the `notify.v1` outbox handler, SMTP and BulkSMS adapters, sealed cockpit settings, the delivery log and its admin routes, switched off by default. Added the "Stage 1" table that says what is built and what is simplified. | #866 |
| 2026-12-14 | Re-review notes on #1031, carried into stage 1: one 15 s budget for every SMTP step before `354` (6 s each for the body and final reply), so a slow server is "not submitted" rather than held at the deadline; one meaning of "held" (delivery `uncertain`, outbox `failed` with "held: <reason>"). | #866 |
| 2026-12-14 | Review fixes on #1034: keyed destination fingerprint, stored secret reused only for the same server and account, a suspension lifted only by a check, `dead` in the log after the last attempt, an atomic test limit, test messages pinned to their settings, and the seal context noted. | #866 |
| 2026-12-14 | One attempt count: the delivery records the outbox's attempt number, and the outbox's `ON_DEAD` hook closes a waiting delivery when it gives up. | #1038 |
| 2026-12-15 | Postmark becomes the default email provider (owner, 15 Dec 2026), since Railway blocks SMTP below Pro: Postmark adapter, server token installed in the cockpit, Railway variables as a manual source, the admin's choice between Postmark and the mail server, and tests pinned to their provider. | #1127 |
| 2026-12-15 | Review fixes: an upgraded row keeps an installed or Railway mail server as the email provider until an admin switches, and the first change records the choice; Postmark success needs ErrorCode 0 and a well-formed MessageID, anything else after a 200 is held; scope note that legacy `send_email` still uses Resend until stage 4. | PR #1128 review |
| 2026-12-14 | Cockpit screen built from the mockups: channels and providers, the settings panel and the delivery log, with the differences from the mockups listed in the Stage 1 table. | #866 |
| 2026-12-15 | Branded email layout; welcome email with a set-password link when an application is accepted, and a short note when one is declined; applicant recipients; `ready()`. | #1130 |
| 2026-12-15 | Cover emails beside the push (new cover, raised or reduced, declined, won, cancelled after a condition change) and the day-before email when a car leaves the live feed, with its hourly job and the dealer's new switch; dispatch rechecks the switch. | #1130 |
| 2026-12-15 | Review fixes: cover emails queued in the cover's own transaction; every cover and feed email bound to its dealership and checked again when sent; the feed email expires at the feed end, is checked again before sending and says "soon"; the hourly scan goes in pages with a budget. | PR #1138 review |
| 2026-12-15 | Re-review fixes: the request's own reach check for trading emails and a required dealership binding (`no_scope`); the feed email's cover count read at sending; the condition email names the change and the vehicle-edit cancellation (#1117) is reconciled. | PR #1138 re-review |
| 2026-12-15 | Templates: admins edit the wording of each dealer email (draft, preview, test to yourself, publish, versions, restore), checked by the server against the variables and wording rules, stored as rows beside the settings row. | #1130 |
| 2026-12-15 | Review fixes: one five-an-hour budget for template and provider tests; the welcome email's button locked and its link notice fixed after the message; button labels take no values. | PR #1139 review |
| 2026-12-15 | Separate push and email choices in Profile; the covering dealer's outcome emails get their own switch. | #1130 |
| 2026-12-15 | Review fixes: `email_follows` in the preferences reply and the app keeping following email switches in step with push; `cover_wanted` shown as one switch for every saved-search alert. | PR #1140 review |
| 2026-12-15 | Counted message refusals separately from provider failures without changing send outcomes. | #1141 |
| 2026-12-16 | Applicant events: `application_received`, `application_needs_info`, `application_resume`, `application_email_code`; applicant recipients beyond declined; applicant links in the URL fragment. | #724, #727 |
| 2026-12-17 | The outside-sale purchase confirmation sends its email and SMS code through these providers, directly and outside the queue, only while `ready()` holds for both channels. | #991 |
| 2026-12-17 | Delivery log: a send that failed on the provider's settings shows Failed, not Waiting. | #1281 |
| 2026-12-17 | `notifications.usable(channel, doc)` judges one settings read, for `ready()` and for outside-sale sends; a held delivery says Waiting whatever its attempt count; an outside-sale invitation is claimed before its send and never sent twice. | #1277 review |
| 2026-12-17 | A failed send keeps its own reason while its provider stays suspended for it; an outside-sale invitation resolves settings and address before its claim, is held while either channel can't send, and a refusal stays final. | #1293 review |
| 2026-12-17 | Alert centre: every push kept 90 days in `alerts`, three `/api/alerts` routes, the sidebar item and phone bell. Every push has its own switch: `cover_accepted`, `cover_lost`, `valuation_declined`, `outside_reply` (replacing `cover_outcome`). | #449, #1282 |
| 2026-12-17 | Second review round: alerts filed under the dealership their news is about and shown only within the dealer's current reach; `k` cursor so count, sort and paging run in Postgres (5,000 alerts: count 222 ms to 17 ms, page 487 ms to 34 ms) with no gap at ties; a match opens its own car; late answers from a previous session dropped. | PR #1288 review |
| 2026-12-17 | Review fixes: a saved-search match is kept as an alert at the scan, whatever `cover_wanted` says; `send_push_gated` fails closed when switches can't be read; count, list and Mark all read share the 90-day cutoff and register the expiry first; the panel follows the server's unread total. | PR #1288 review |
| 2026-12-17 | Third review round: a phone notification about trading goes only to a dealer who still reaches its dealership, and its details stop opening once they don't; trading news with no known dealership is neither kept nor pushed; personal alerts keep the home dealership. | PR #1288 review |
| 2026-12-17 | Fourth review round: a message is personal only when marked `personal: true` (rewards, weekly summary); anything else without a dealership, including payloads and push events from before the field existed, is withheld at send and open; the saved-search push carries its alert's dealership through the outbox. | PR #1288 review |
| 2026-12-17 | Fifth review round: only a dealer's own weekly summary is personal; a manager's dealership or group totals carry their `audience` and open only while the reader still has that view. | PR #1288 review |
| 2026-12-17 | Resend removed: emails sent at once go through the chosen provider with the same switches (send_email_now). | #1297 |
