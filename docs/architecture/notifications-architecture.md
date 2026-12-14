# Notifications: the communication layer (proposed design)

> **Status: proposed, not built.** This is the design for issue [#866](https://github.com/seantunley/tradeapp/issues/866), written 14 December 2026 against `main` at `696259143489a71a2989e093f2ef1ac125f3da9a`. Every "Today" statement below was checked against that code; everything else is a **target**. The screens are mockups in [docs/design/notifications-mockups](../design/notifications-mockups/README.md), not app code.

## 1. Identity and scope

| | |
|---|---|
| Module ID | `notifications` (target package `backend/notifications/`) |
| Job | One place through which every outgoing message to a person is sent: email and SMS first, then push, WhatsApp and the in-app inbox (#449) without reworking the core. |
| Owner decisions it follows | #866 (11 Dec 2026, one outbox for SMS and email), billing notices (#862, 12 Dec 2026: ship on the current sender, move onto this layer once built), the wording rules in `CLAUDE.md` (no AI wording, no supplier names, times in SAST), and the 8 December design principle. |
| Evidence status | `source-verified` for every "Today" row (commit above); `proposed` for everything else. |
| Builds on | [core/notify_outbox.py](../../backend/core/notify_outbox.py) (durable outbox, leases, retries, dead letters), [core/job_loop.py](../../backend/core/job_loop.py), [core/field_crypto.py](../../backend/core/field_crypto.py), [routes/account.py](../../backend/routes/account.py) (`NOTIFICATION_PREF_KEYS`). It does **not** add a second queue. |
| Out of scope for stage 1 | Marketing or bulk campaigns, inbound SMS conversations, digests that merge several notices into one. |

### Today (source-verified at `6962591`)

| Piece | Where | What it does |
|---|---|---|
| Durable outbox | `core/notify_outbox.py` | One row per event key, written in the business transaction; a worker claims with a lease, sends outside the transaction, backs off 30 s doubling to 1 h, marks `dead` after 10 attempts and emails `SUPPORT_EMAIL`. Channels are a name-to-function registry (`SENDERS`): `push`, `email`, `reward_award`, saved-search channels. |
| Email | `email_direct.py`, `core/util.send_email` | Resend, one recipient, HTML only, no idempotency key. Settings `RESEND_API_KEY`, `EMAIL_FROM_ADDRESS`, `EMAIL_FROM_NAME` in Railway. Some callers queue through the outbox (billing, access requests, audit reports); others call it directly. |
| SMS | `routes/scan_links.py` `_sms` | BulkSMS, called inline from the request, scan link only. `BULKSMS_TOKEN_ID`, `BULKSMS_TOKEN_SECRET` in Railway. No outbox, no retry, no delivery record. |
| WhatsApp | `core/saved_searches.py` `_whatsapp` | Meta Cloud API template for saved-search alerts, through the outbox. |
| Push | `push_direct.py`, `web_push.py`, `core/notifications.py` | FCM, APNs, Web Push, gated by `filter_recipients_by_pref`. |
| Preferences | `users.notification_preferences` | One boolean per event key (`cover_offer_received`, `cover_wanted`, `vehicle_priced`, `weekly_summary`, ...). Not per channel. |
| Delivery record | none | The outbox row's `status: sent` means "the provider accepted it", not "the person got it". No provider message id, no bounce or delivery report. |
| Templates | inline | Each feature builds its own subject and HTML string. |

## 2. Architecture

The design keeps the outbox's proven contract (written with the change, at-least-once, lease-fenced, never dropped) and puts three things in front of it and one behind it:

- **In front:** an event catalogue, preference and consent checks, and templates, so a feature says *what happened* and never *how to send it*.
- **Behind:** a channel and provider layer with per-provider health, rate limits and failover, plus a delivery log fed by provider webhooks.

```mermaid
flowchart LR
  subgraph Request["API request, one Postgres transaction"]
    F["Feature code: cover, billing, scan link"] --> N["notifications.notify"]
    N --> C["Event catalogue"]
    N --> P["Preferences and consent"]
    N --> O[("notify_outbox rows")]
  end
  subgraph Worker["Outbox worker, off the request path"]
    W["drain: claim with lease"] --> T["Render template"]
    T --> R["Provider router"]
    R --> E1["Email: Resend"]
    R --> E2["Email: second provider, later"]
    R --> S1["SMS: BulkSMS"]
    R --> S2["SMS: second provider, later"]
    R --> X["Push, WhatsApp, Inbox: later stages"]
  end
  O --> W
  ST[("notification_settings")] --> R
  TP[("notification_templates")] --> T
  R --> L[("notification_deliveries")]
  WH["Provider webhooks"] --> L
  A["Admin cockpit: Notifications"] --> ST
  A --> TP
  A --> L
```

### Trust and process boundaries

- **Request path:** `notify()` only reads the in-process catalogue and the recipient's preferences (already loaded with the user in most callers) and inserts outbox rows. No provider call, no template render, no network. A provider outage can never fail a dealer's request.
- **Worker:** the single API worker's existing `notify_outbox` loop. It is the only code that holds decrypted provider credentials, and only in memory, for the length of a send.
- **Webhooks:** public, unauthenticated routes that prove each delivery themselves (section 7) and only ever write status onto an existing delivery row.
- **Cockpit:** admin-only routes behind the existing admin auth and MFA; credentials are write-only through them.

### Send sequence

```mermaid
sequenceDiagram
  participant Feat as Feature code
  participant Out as notify_outbox
  participant Wk as Outbox worker
  participant Rt as Provider router
  participant Pv as Provider
  participant Log as notification_deliveries
  Feat->>Out: notify(event, recipients, data, key) inside the business transaction
  Note over Feat,Out: Commit. after_commit wakes the worker
  Wk->>Out: claim due row (lease token, attempts + 1)
  Wk->>Wk: re-check preference, consent, quiet hours, caps
  Wk->>Rt: rendered message, idempotency key
  Rt->>Pv: send to the healthiest enabled provider
  Pv-->>Rt: accepted, provider message id
  Rt->>Log: status sent, provider, message id, segments
  Wk->>Out: mark sent under the same lease token
  Pv-->>Log: webhook: delivered, bounced or failed
```

## 3. Implementation

```text
backend/notifications/
  __init__.py          notify(event, recipients, data, *, key, dealership_id): the only public entry point
  catalogue.py         EVENTS: each event's audience, allowed and default channels, SMS allowed or not,
                       quiet-hours rule, template ids. Replaces NOTIFICATION_PREF_KEYS (kept as an alias)
  preferences.py       per-event, per-channel choices; SMS consent and opt-out; effective() for the API
  templates.py         load, render (sandboxed, no code), wording lint, SMS segment count
  settings.py          notification_settings: load once, cache by revision, encrypt and decrypt credentials
  router.py            pick a provider per channel: priority, health (circuit breaker), rate limit, failover
  deliveries.py        notification_deliveries: write, status updates, retention purge
  webhooks.py          FastAPI router: /api/notifications/webhooks/{provider}
  admin.py             FastAPI router: /api/admin/notifications/* (settings, credentials, test send, templates, log)
  channels/
    base.py            Channel and Provider protocols, Message, SendResult, Permanent and Transient errors
    email/resend.py    Resend adapter (moves email_direct.py's code here)
    sms/bulksms.py     BulkSMS adapter (moves scan_links._sms here)
    push/native.py     wraps push_direct and web_push (stage 3)
    whatsapp/meta.py   wraps saved_searches._whatsapp (stage 3)
    inbox/store.py     in-app inbox for #449 (stage 4)
```

### Contracts

```python
class Provider(Protocol):
    id: str                      # "resend", "bulksms"
    channel: str                 # "email", "sms"
    async def send(self, msg: Message, creds: Credentials, idem_key: str) -> SendResult: ...
    def parse_webhook(self, headers, body: bytes, secret: str) -> list[StatusUpdate]: ...

@dataclass
class SendResult:
    provider_message_id: str | None
    segments: int = 1            # SMS parts billed; 1 for email
```

- A provider raises `Transient` (timeout, 5xx, 429) to let the router try the next provider or retry later, and `Permanent` (invalid number, hard bounce, 4xx refusal) to mark the row `failed` without retrying, which maps onto the outbox's existing `Retry` and `Failed`.
- Adding a channel is a new folder under `channels/` plus catalogue entries. Adding a provider is one adapter file plus a row in settings. Nothing in features, the outbox or the worker changes.
- `notify()` writes **one outbox row per recipient per channel**, keyed `"{event}:{subject id}:{recipient}:{channel}"`, so one bad phone number never holds up the email, and a duplicate event is a no-op through the outbox's primary key.
- The row stores the **recipient's user id, not the address**. The worker resolves the current email or phone just before sending (as saved-search alerts already re-check `may_receive`), so a changed number or a deactivated user is honoured, and the queue holds less personal data.
- Rendering happens in the worker, at send time, from the template version recorded on the row, so a template edit never changes a message that is mid-retry.

### Order of work inside the worker for one row

1. Claim (existing lease code).
2. Resolve recipient; drop with `skipped: no_address` if none.
3. Re-check preference, SMS consent and opt-out, quiet hours (defer, not fail), per-recipient and global caps (defer).
4. Render the template version on the row.
5. Router picks a provider; send with the row id as idempotency key.
6. Write the delivery row and mark the outbox row under the same lease token.

## 4. Data model

All three tables are docstore collections (JSONB `doc` per row), created in `core/startup.py` like `notify_outbox`, with indexes trimmed for the queries they serve.

### `notification_settings` (one document, id `"notifications"`)

| Field | Type | Notes |
|---|---|---|
| `revision` | int | Bumped on every change. A change must name the revision it was made from, else 409 (same rule as `ai_settings`). The worker caches the document and re-reads only when the revision moves. |
| `channels.email.enabled`, `channels.sms.enabled` | bool | Master switch per channel. Off means queued rows defer (not fail), as `Defer` does for rewards. |
| `channels.<ch>.providers[]` | list | `{id, enabled, priority, from_address, from_name, sender_id, reply_to, region}`; non-secret. |
| `channels.<ch>.providers[].credentials` | object | `{api_key_enc, secret_enc, webhook_secret_enc, last4, set_at, set_by_email, fingerprint}`. Sealed with `field_crypto` (AES-256-GCM, field-bound). Never returned by any API. |
| `limits` | object | `sms_per_recipient_per_day` (default 10), `sms_global_per_hour` (default 200), `email_per_recipient_per_hour` (default 30), provider send rates. |
| `quiet_hours` | object | SMS only: `{start: "20:00", end: "07:00", tz: "Africa/Johannesburg"}`; security and sign-in codes ignore it. |
| `test_recipients` | list | Admin's own addresses for "Send test". |

### `notification_templates`

`_id = "{event}:{channel}:{locale}:v{n}"`; fields `event`, `channel`, `locale` (`en-ZA`), `version`, `status` (`draft`, `live`, `retired`), `subject`, `text`, `html`, `sms`, `variables[]`, `updated_by`, `updated_at`. One `live` version per event, channel and locale (unique partial index). Publishing a draft retires the previous live version; old versions are kept for rows still in retry and for the audit trail.

### `notification_deliveries`

| Field | Notes |
|---|---|
| `id` | the outbox row id (one delivery per outbox row; a resend after failover updates the same row) |
| `event`, `channel`, `provider`, `template_id` | what was sent and how |
| `user_id`, `dealership_id` | for the admin filter and tenancy |
| `to_masked` | `s•••@dealer.co.za`, `082 ••• 4471`; the full address is never stored here |
| `provider_message_id` | indexed, for webhooks |
| `status` | `queued`, `sent`, `delivered`, `bounced`, `complained`, `failed`, `skipped`, `dead` |
| `history[]` | `{status, at, detail}`; capped at 20 entries |
| `segments`, `cost_units` | SMS parts and the admin-set unit cost, for the daily summary |
| `purge_at` | `created_at` + 180 days; a daily purge deletes due rows (same pattern as `scan_links`) |

Indexes: `provider_message_id`; `(created_at desc)` for the log; `(status, created_at)` for the failure filter; `purge_at`.

### Preferences (on `users`, extending today's field)

```json
"notification_preferences": {
  "cover_offer_received": {"push": true, "email": true, "sms": false},
  "weekly_summary": false
}
"sms_consent": {"opted_in_at": "...", "opted_out_at": null, "source": "profile", "phone_verified_at": "..."}
```

A bare boolean (today's shape) still means "every channel", so no migration is needed and old clients keep working. SMS is **off by default** for every event and needs a verified mobile number; email and push keep today's defaults.

## 5. API and events

| Method and path | Who | Purpose |
|---|---|---|
| `GET /api/notifications/preferences` | signed-in user | Unchanged shape plus `channels` per key and `sms` state. Old clients ignore the new fields. |
| `PUT /api/notifications/preferences` | signed-in user | Accepts `{key: bool}` (today) or `{key: {channel: bool}}`. Per-key `$set`, as today. |
| `POST /api/notifications/sms/verify` | signed-in user | Sends a 6-digit code to the profile number; `.../confirm` records `phone_verified_at` and consent. |
| `GET /api/admin/notifications/settings` | admin | Settings without secrets (`last4`, `set_at`, health). |
| `PATCH /api/admin/notifications/settings` | admin | Non-secret changes with `revision`. |
| `PUT /api/admin/notifications/providers/{id}/credentials` | admin + fresh MFA | Write-only; seals and stores; returns `last4`. Audited. |
| `POST /api/admin/notifications/providers/{id}/test` | admin | Sends a fixed test message to `test_recipients` through that one provider; never through failover. |
| `GET/POST /api/admin/notifications/templates[...]` | admin | List, draft, preview with sample data, publish. Publish runs the wording lint. |
| `GET /api/admin/notifications/deliveries` | admin | Paged log (50 per page, keyset on `created_at`), filters: channel, status, event, dealership, date. |
| `POST /api/admin/notifications/deliveries/{id}/retry` | admin | Puts a `dead` or `failed` row back to `pending` with attempts reset; audited. |
| `POST /api/notifications/webhooks/{provider}` | provider | Verified status updates (section 7). |

Stage 1 events (from today's senders): `cover_offer_received`, `cover_accepted`, `vehicle_priced`, `weekly_summary`, `scan_link`, `access_request`, `billing_invoice`, `billing_reminder`, `billing_hold`, `support_dead_notice`, `account_security` (sign-in code, password changed). Each lists its channels; for example `scan_link` is SMS only, `account_security` ignores opt-outs on email but not on SMS.

## 6. Configuration

### Decision (owner, 14 December 2026)

Issue #866 said provider keys live in Railway only. On 14 December 2026 the owner chose instead to **install provider keys from the cockpit, encrypted in the database**, with Railway variables kept as the fallback. This amends the "secrets live only in the environment" rule for notification provider credentials only, the same way the AI provider key already works. The design is a **layered store**, the same model the AI provider key already uses (`services/ai_settings.py`):

| Layer | Holds | Why there |
|---|---|---|
| **Railway variables** (unchanged) | `FIELD_ENCRYPTION_KEY` (the key that seals everything below), and optionally `RESEND_API_KEY`, `BULKSMS_TOKEN_ID`, `BULKSMS_TOKEN_SECRET`, `EMAIL_FROM_ADDRESS` as a fallback | The master key must never be in the database it protects. The env values keep today's deployments working and are the break-glass path if the database copy is wrong. |
| **Neon, `notification_settings`, sealed** | Provider API keys and webhook secrets installed from the cockpit | Admins can install and rotate a key without a redeploy or an engineer. AES-256-GCM, bound to its field, key outside the database, rotation through the existing `FIELD_ENCRYPTION_KEYS` list. Neon is encrypted at rest and backed up with point-in-time recovery, so a key survives a container rebuild. |
| **Neon, `notification_settings`, plain** | Switches, provider order, sender name and id, limits, quiet hours | Not secret, needs to change without a redeploy, audited by revision. |
| **Neon, `notification_templates`** | Message wording | Versioned, reviewable, not code. |

Resolution order for a credential: cockpit value if set, else the Railway variable, else the provider is "not configured" and its rows defer. The cockpit shows which source is in use ("Installed in TradeAPP" or "From server settings").

**The alternative considered, Railway only:** the same design works with the credentials field left empty; the cockpit would then show each key's status and source with no Install button. It was not chosen because changing a key would need a redeploy and an engineer.

### Why not elsewhere

- **Git or `.env` committed:** banned; the repo is public.
- **A separate secrets manager (Vault, Doppler, AWS Secrets Manager):** another paid service, another outage to plan for, and the worker would call it on start-up; nothing else in TradeAPP uses one. Revisit if staff numbers or compliance needs grow.
- **Cloudflare R2:** for files, not small hot settings; adds latency to every cache miss.

### Variables (target)

| Name | Scope | Secret | Default | Notes |
|---|---|---|---|---|
| `NOTIFICATIONS_ENABLED` | Railway | no | `false` | Master switch for the new layer; off keeps today's senders. |
| `FIELD_ENCRYPTION_KEY(S)` | Railway | yes | none in production | Existing; required to install credentials. |
| `RESEND_API_KEY`, `EMAIL_FROM_ADDRESS`, `EMAIL_FROM_NAME` | Railway | key yes | existing | Fallback for the email provider. |
| `BULKSMS_TOKEN_ID`, `BULKSMS_TOKEN_SECRET` | Railway | yes | existing | Fallback for the SMS provider. |
| `NOTIFICATION_WEBHOOK_BASE` | Railway | no | `APP_BASE_URL` | Public base for provider webhooks. |

## 7. Security and privacy

- **Credentials:** write-only. Install needs a fresh MFA step (the existing `step_up: mfa` pattern in `routes/security_operators.py`), is recorded in the audit log with the admin and `last4`, and never returns the value. Decryption happens only in the worker. Logs and errors never include a key, a full address or a message body; a provider's error text is reduced to a code before it is stored.
- **Webhooks:** Resend deliveries are verified with the Svix headers (`svix-id`, `svix-timestamp`, `svix-signature`, HMAC-SHA256 under the `whsec_` secret, older than 5 minutes refused) and de-duplicated on `svix-id`. BulkSMS sends no signature, so its webhook URL carries a long random secret in the path, compared in constant time, and its updates are only accepted for message ids we created. Either way a webhook can only move an existing delivery's status forward; it can never create or send anything.
- **POPIA and SMS consent:** SMS needs explicit opt-in and a verified number, records when and how consent was given, honours opt-out at once (a `STOP` reply through BulkSMS's inbound webhook in stage 2, and the Profile switch from stage 1), and every SMS template ends with the opt-out line. Transactional email carries a link to Profile, Notifications.
- **Dealer wording:** the template lint refuses publishing a dealer-facing template that contains AI wording or supplier names (the same word list as the report checks), and times render in SAST.
- **Tenancy:** the delivery log is admin-only. A dealer never sees another person's delivery rows; the in-app inbox (#449) will be recipient-scoped.

## 8. Performance and scale

| Choice | Speed | Cost |
|---|---|---|
| `notify()` only inserts rows | No network on the request path | One small insert per recipient per channel |
| Settings cached by revision | No settings read per send | One read per change, not per message |
| Address resolved at send time with a projection (`email`, `phone`, `notification_preferences` only) | One indexed read per send | Trimmed by `_read_col`, no full user row |
| SMS off by default, opt-in per event, per-recipient and global caps | n/a | SMS is the only per-message paid channel; caps stop a loop or abuse from running up a bill |
| Idempotency key on every send (Resend `Idempotency-Key`, kept 24 h) | n/a | A retry after a timeout does not pay for a second email |
| Economy mode kept | Worker sleeps when the outbox is empty | Neon can suspend, as today |
| Delivery log capped history, 180-day purge | Small rows | Bounded storage |
| Daily cost summary from `segments × cost_units` | Off the request path | Lets the admin see SMS spend per day and per dealership |

Throughput: one worker sends a batch of 20 every sweep and immediately after a commit; with a 30 s send timeout and typical provider latency under 1 s, that is hundreds of messages a minute, well above TradeAPP's event volume. If a burst ever needs more, the batch size and a per-provider concurrency of 4 are the first levers, not more workers.

## 9. Reliability and failure

```mermaid
stateDiagram-v2
  [*] --> pending: notify() in business transaction
  pending --> sending: claimed with lease
  sending --> sent: provider accepted
  sending --> pending: transient error, backoff, or failover next time
  sending --> pending: deferred by switch, quiet hours or cap, no attempt counted
  sending --> failed: permanent refusal
  sending --> dead: attempts exhausted, support told
  sent --> delivered: webhook
  sent --> bounced: webhook
  dead --> pending: admin retry
  failed --> pending: admin retry
```

- **At least once, never lost:** unchanged from today's outbox. Provider idempotency keys (where offered) make a repeat send a no-op at the provider; where not offered (BulkSMS), a duplicate SMS after a crash between "accepted" and "marked sent" is possible and accepted, and documented to the admin.
- **Circuit breaker per provider:** 5 transient failures in 2 minutes opens it for 5 minutes; while open the router uses the next enabled provider for that channel, or defers if there is none. The state is in memory (one worker) and shown in the cockpit.
- **Failover:** only on transient errors, never on a permanent refusal (a bad number is bad everywhere). The delivery row records which provider sent it.
- **Rate limits:** a token bucket per provider at its published rate, and the caps in settings; over the limit means defer, not fail.
- **Dead letters:** visible in the cockpit's delivery log with a Retry action (today they are only in the database and a support email).
- **Recovery:** if the sealed credentials can't be opened (key rotated away), the provider shows "Credentials can't be read" in the cockpit, the router falls back to the Railway variable, and support is told once.

## 10. Monitoring and operations

- Cockpit, Notifications, Overview: sent, delivered, failed and dead in the last 24 hours per channel, SMS segments and cost today, provider health and circuit state.
- `job_loop` already records each sweep; the operations health read adds pending count and oldest pending age for `notify_outbox`.
- An alert (existing ops outbox) when the oldest pending row is older than 15 minutes, or a provider's circuit stays open for 30 minutes.

## 11. Deployment and recovery

| Stage | PR scope | Switch |
|---|---|---|
| 1 | `backend/notifications/` core, catalogue, settings with sealed credentials, Resend and BulkSMS adapters, templates for today's emails and the scan-link SMS, delivery log, cockpit Channels and Delivery log screens, per-channel preferences API | `NOTIFICATIONS_ENABLED`, off by default |
| 2 | Move every existing sender onto `notify()`: billing notices, access requests, audit reports, scan link, weekly summary. Provider webhooks. SMS verification and opt-out. Template editor screen. | on in development |
| 3 | Push and WhatsApp as channels (wrapping `push_direct` and the Meta adapter); remove the old direct paths | |
| 4 | In-app inbox channel for #449; optional second email and SMS providers for failover | |

Rollback at any stage: switch `NOTIFICATIONS_ENABLED` off; the old senders stay in place until stage 3 removes them, and the outbox rows written by the new layer use channel names the old registry does not know, so they wait (defer) rather than misfire.

## 12. Testing

Planned tests under `backend/tests_docstore/`: idempotent `notify()` (same key twice, one row); preference and SMS-consent filtering, including the bare-boolean compatibility; provider transient error then failover; permanent error marks `failed` and does not fail over; circuit opens and closes; quiet-hours defer without spending an attempt; caps; webhook signature accept and refuse (Svix and the BulkSMS path secret), replay ignored; credentials never present in any admin response (a walker like the dealer privacy tests); template lint refuses AI and supplier words; delivery purge.

## 13. Known limitations and decisions

| Item | Proposal | Status |
|---|---|---|
| Where provider keys are installed | Sealed in Neon via the cockpit, Railway as fallback (section 6) | Decided by the owner, 14 Dec 2026 |
| Second providers for failover | Designed for; not chosen. Candidates are weighed when SMS volume justifies a second contract. | Deferred |
| BulkSMS send-side idempotency | Its webhook guide documents none; check the Messages API's `userSuppliedId` before relying on it | Unknown |
| SMS sender id | Needs registering with BulkSMS for South African networks | Owner action |
| Inbound `STOP` replies | Stage 2, through BulkSMS inbound webhooks | Proposed |

## Revision history

| Date | Change | Source |
|---|---|---|
| 2026-12-14 | First proposed design for #866, with mockups | This PR |
