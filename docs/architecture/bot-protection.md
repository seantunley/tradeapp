# Bot protection: switching blocking on, Cloudflare settings and app checks

Status: **proposal for the owner's sign-off** (12 December 2026). Part of #436 (protection from copying tools); this
document is #897 (part D) and #898 (part E). Nothing here is switched on by merging it.

## Recon read limits (#1414)

[Read budgets](../../backend/core/read_budget.py) charge each successful dealer estimate request to the account's detail allowance. The status endpoint accepts up to 81 opaque identifiers and checks only active claims for the selected dealership. Like other small status polls it sits outside the hourly detail allowance. The estimate and status paths require a signed-in dealer. A research request retains separate provider admission limits. Verify the boundary with [request budget tests](../../backend/tests_docstore/test_read_budget.py).

## Where #436 stands

| Part | What it does | Where |
|---|---|---|
| A | Crawlers refused in `robots.txt`; private pages and the API marked "don't index" | #894, PR #899 |
| B | A security check (Cloudflare Turnstile) on web sign-in, request access and forgot password. It always runs, but its box shows only when a click is needed (#929) | #895, PR #903 |
| C | Hourly read limits per signed-in account: lists, cars, photos, reports | #896, PR #904 |
| D | When and how the suspicious-activity watch and the read limits start blocking | this document, section 1 |
| E | Cloudflare bot settings, and checking that requests come from the real phone app | this document, sections 2 and 3 |

## 1. Switching blocking on (#897)

### Supported modes and source ownership

The [suspicious-activity watch](../../backend/core/threat.py) has a reporting-only observe mode and blocking modes.
The setting and the live provider controls need separate inspection before claiming that blocking is active.
Each signed-in account is watched on its own. Signed-out requests are watched by address, and an IPv6 visitor by their /64 network (#1459).
A picture or PDF link carries a signed grant instead of a session. Once the route has checked the grant, the request counts for the person it was made for, so several busy dealers in one office no longer add up to one address (#1499). A forged or refused link still counts for the address.

The application contracts were checked at [`6256543a`](https://github.com/seantunley/tradeapp/commit/6256543a)
on 16 December 2026. The [auth routes](../../backend/routes/auth.py) own the sign-in and challenge hand-off.
[Read budgets](../../backend/core/read_budget.py) protect authenticated reads in the API. The
[Worker](../../infrastructure/cloudflare/worker.mjs) owns pre-origin request admission, and
[`robots.txt`](../../mobile/public/robots.txt) signals crawlers. Crawling policy does not confer access.
This is a scoped source check and does not change the proposed rollout or provider inspection dates.

| Signal | Trips at (per 5 minutes) | In enforce mode |
|---|---|---|
| Probing: requests refused (403/404) | 20 | that account (or address) is refused (429) for 5 minutes |
| Breadth: different cars or records opened | 150 | refused for 5 minutes |
| Rate: requests of any kind | 600 | refused for 5 minutes |
| Honeypot: a path no screen calls | 1 | the account is locked until an admin unlocks it; signed out, the address is blocked for an hour |
| Script or AI-agent user agent | any | recorded only; with probing or breadth, the account is held for 15 minutes on every server |

The read limits (#904) add hourly allowances per account (1 200 list reads, 1 500 car reads, 6 000 photos, 120
reports), also in observe mode by default (`READ_BUDGETS_MODE=observe`).

Admins are never restricted automatically, in either mode. The partner API has its own limits and isn't watched.

Home's dealer analytics endpoint shares the authenticated list budget with the valuation list
and activity ticker. Each selected month is a list read. Opening a local gap comparison, expanding
the analytics section or viewing another batch of already loaded rows does not issue a request.
The exact `POST /api/vehicle-page`, `/api/stats/deal-outcomes/page`, `/api/cover/deadlines` and
`/api/trading-desk/deadlines` routes share that list allowance in both local and shared modes.
This includes searches, sorts, page changes and export batches. Other POSTs stay outside this hourly list rule.
See [classification tests](../../backend/tests_docstore/test_read_budget.py).

### Evidence so far

On hosted development the watch has recorded **no findings at all** since it went in (checked 12 December: 0 rows in
`security_events`; 7 users; 3 465 audit events). That says the thresholds don't trip on how the team uses the app, but
the traffic is small: it is not yet evidence about 50 dealerships on a Monday morning.

The tests show the two sides: `test_threat.py` checks that normal use, every real app's user agent, and a manager
opening 120 cars raise nothing, and that a script opening every car in the feed is stopped
(`test_a_scripted_walk_of_the_feed_is_stopped_and_a_dealer_is_not`). `test_read_budget.py` does the same for the
hourly limits.

### Releasing someone held by mistake

- **A 5-minute refusal** ends on its own. The dealer sees "Too many requests. Try again in a few minutes."
- **A read limit** ends with the account's hour.
- **A 15-minute hold or a lock:** Operations console, Security: the finding shows the account, the signal and the
  requests behind it, with **Release**, **Unlock** and **Sign out everywhere**. Each action is recorded. A release or an
  unlock holds on every server at once (#1499). When the last passkey or code is over 10 minutes old, the screen asks for
  it in place and then carries the action out.
- **Kill switch, in two parts.**
  1. *Stop new restrictions:* the fastest way is Operations console, Controls, **Threat detection enforcement**, Pull
     (a security operator with a recent passkey or authenticator-code sign-in, and a reason). It takes effect at once
     and holds until released, whatever `THREAT_DETECTION_MODE` says (#96). It does not cover read limits: for those,
     or without operator access, set `THREAT_DETECTION_MODE=observe` and `READ_BUDGETS_MODE=observe` on Railway. The
     API restarts in about two minutes. Either way nothing new is held, locked or blocked by threat detection from
     then on, while findings are still recorded.
  2. *Release the ones already made:* observe does **not** undo them. A hold (`security_hold_until`) or lock
     (`security_locked_at`) stays on the account and sign-in checks it whatever the mode, and sessions already ended
     stay ended. In Operations console, Security, list the findings since the false positives began, and for each
     affected account press **Release** (a hold) or **Unlock** (a lock). Tell those dealers to sign in again, since
     their sessions were ended. Refusals and read limits need nothing: they end on their own within the hour.

### Proposed rollout

1. **Development, now:** watch on **enforce**; read limits stay on **observe**. Only test accounts use it. Check the
   Security findings once a day for a week.
2. **Development, after a week with no finding on normal use:** read limits on **enforce**.
3. **Production launch:** both on **observe** for the first two weeks of real dealer traffic. Every finding is checked:
   a finding on a real dealer's normal use means its threshold goes up (or its path is excluded) before anything
   blocks.
4. **Production, after two clean weeks:** both on **enforce**.

### For the owner to decide

- The thresholds above, and whether a honeypot hit should **lock** the account (today's design) or only hold it.
- The rollout above, in particular enforce on development now.

### Dealer workload budgets (14 December 2026, #361)

[RequestBudgets](../../backend/core/read_budget.py) tracks each verified dealer's
admitted work and the dealership aggregate within the current fixed minute.
Both are checked before work begins. A refusal consumes no other allowance.
A photo read through a signed grant counts once towards `all` for the
verified dealer and for the acting dealership when present. The hourly
photo counters remain separate. A PDF grant also uses the `pdf` allowance.
At 50,000 keys the process preserves existing entries and records capacity
pressure. Enforcement refuses work that needs a new key until the next minute.
The counter needs no database queries. Restarting clears it. Multiple processes
each have their own allowances and requests can straddle a minute boundary.

| Kind | Charged alongside the general allowance |
| --- | --- |
| `pdf` | Document GETs including path-bound download grants |
| `export` | CSV exports |
| `ocr` | Signed-in licence disc decode POST |
| `lookup` | Selected report orders, valuation requests, market analysis and refresh operations |

Leave `REQUEST_BUDGETS_MODE=observe` until a representative period of ordinary
dealer traffic and busy offices has been reviewed. The admin security overview
reports peaks per minute since process start, over-limit attempts and capacity
pressure without account or dealership labels. Test any proposed limits in
observe mode, then review [the configuration contract](configuration-register.md).
Returning to observe disables this layer's refusals. Admins, authentication,
operations and billing routes stay outside this dealer policy. Existing hourly
read limits, endpoint authorization and per-address edge controls remain independent.

## 2. Cloudflare bot settings (#898)

### Today

Development is served through a Cloudflare Worker on a `workers.dev` address, in front of the static web Worker (web) and Railway
(API). The Worker already limits sign-in attempts, filters vulnerability scans and gates the API origin (see
[the Cloudflare origin rollout](../cloudflare-origin-rollout.md)). Zone settings (Bot Fight Mode, WAF rules, AI bot
blocking) apply only to a site on its own domain, which is not set up yet (DNS deferred). So nothing below can be
switched on until TradeAPP has its own domain on Cloudflare.

### Recommended for the production domain

| Setting | Recommendation | Why |
|---|---|---|
| Block AI bots (AI scrapers and crawlers) | **On** | Free on every plan; enforces what `robots.txt` (#894) only asks |
| Bot Fight Mode (free plan) | **Off** | It covers the whole domain and can't be switched off for chosen paths, so it would challenge the phone app and the billing webhooks, which aren't browsers |
| Super Bot Fight Mode (paid plans) | **On for the website only**, if a paid plan is chosen | "Definitely automated" challenged on the website and web app; skipped for `/api/*` and webhook paths (confirm the skip rule on the plan chosen) |
| WAF rule: script user agents | **Managed challenge** on website pages (not `/api`) for common script clients (`curl`, `python-requests`, `Go-http-client`, `scrapy`, headless browsers) | Cheap first filter; the API keeps its own checks (sections 1 and 3) |
| Rate limiting | Keep the Worker's sign-in limit; add none at the edge for now | The read limits (#904) are per account, which the edge can't see |

Every change to the Cloudflare dashboard goes through the owner, and is recorded in
[the hosted environment record](hosted-development-2026-12-04.md) when made.

## 3. Checking requests come from the real phone app (#898)

### The gap

The phone app can't show the Turnstile check, so the server lets a request through without it when it doesn't come
from a browser (#903). A script can pretend to be the phone app. Today the read limits and the suspicious-activity
watch still apply to it (they work whatever the client), but sign-in itself has no bot check for the phone app.

### What closes it

- **Android: Play Integrity.** Google signs a token saying the request came from our app, installed from Play, on a
  genuine device.
- **iOS: App Attest.** Apple attests a key held in the device's secure hardware for our app; later requests are
  signed with it.

The server checks the token **once at sign-in** (not on every request) and marks the session as coming from the
genuine app; sign-in from a non-browser client without it is refused.

### Cost and effort

- **Running cost:** none at our volumes. Both are free; Play Integrity has a daily quota far above our sign-ins.
- **Build:** a native module in the app (the app already builds with EAS, so this is possible), and server-side
  verification (Google's API for Play Integrity; Apple's certificate chain, checked locally, for App Attest).
- **Risk:** devices that fail the check (rooted phones, some emulators, very old devices) can't sign in from the
  app; they can still use the web app with the Turnstile check.

### Recommendation

Build it as one job **before the production app store release** of `za.co.tradeapp.app`, after #903 merges. Until
then, rely on the read limits and the suspicious-activity watch, which stop copying whatever the client claims to be.

## Sign-in verification timing (#1255)

`backend/routes/auth.py` measures the existing web verification call separately from admission to the password check. The `turnstile` phase includes the local decision about whether verification applies. A near-zero duration alone cannot establish provider health or a challenge outcome. Compare it with the Turnstile provider calls over the same five minutes. Tokens and account identifiers are absent from the wall reading.

The start-up details in a sign-in answer (#1444) are read after the web check, the password, any second factor and the final account check have passed. A refused or unfinished sign-in never reads them.

## Admission through session creation (#1255)

The web check still runs before reservation and bcrypt. On a direct password login, the pending reservation counts until the final eligibility check. A successful request removes its own reservation and completed failures in one statement. If issuance fails, the handler withdraws its reservation and keeps earlier failures. MFA and hash upgrades release the reservation before their extra work. No verification token or decision is reused.

## Concurrent password attempts (#1444)

After taking the account lock and then the IP lock, admission uses a separate PostgreSQL statement so it sees the preceding holder's committed reservations. The statement counts both buckets over the existing time window and inserts one pending row only if both have capacity. A refused request returns 429 before password verification. An admitted row and its audit entry commit together. The final dealership check and successful cleanup reuse one connection after issuance. If the check fails, earlier failed attempts still count.

## Password reset request and its event (#326)

`POST /api/auth/forgot-password` writes the reset link and its `auth.password_reset_requested` event in one transaction. The rate limit, the generic answer and the email step are unchanged.

The reset email goes through the email provider chosen in the cockpit ([#1297](https://github.com/seantunley/tradeapp/issues/1297)). A send that fails, or that the cockpit's switches hold back, is logged; the answer to the caller doesn't change.

## Vercel removed (#1265)

The Cloudflare gateway source sends a web request only to the bound static web Worker (`WEB_DEV`), or answers 503 when none is bound; it no longer has a Vercel route or keeps a web copy in the shared cache. The live gateway changes at its next approved release. `mobile/vercel.json`, the ignored-build script and the uptime check's retired-address guard are gone. Screening, rate limits and decision labels are unchanged; a web request with no web origin bound records `proxy_missing`.

## Password reset requests (#1459)

`POST /api/auth/forgot-password` checks the bot token and the connection's limit (five in 15 minutes), then answers. Looking up the account, the per-account limit, the link and the email all happen after the answer, in the background, so its timing says nothing about whether the address has an account.

## Reset email presentation

After the existing reset request checks succeed, the email explains the 30-minute window, one use and what to do with an unexpected request. The inline logo needs no public image route or challenge exception. The request limits and uniform response stay in force.

## Gateway admission timing (#1302)

Only allowlisted dealer GETs returning 200 expose gateway timings. Origin timing headers are stripped. On those selected responses, ta_admit covers the limiter checks and request preparation. ta_upstream starts immediately before forwarding and ends at response headers. Both durations are in milliseconds and use fixed labels. A rejected request stops before the origin. Rate ceilings, client identity handling and denial behaviour remain unchanged.

## Distributed enforcement windows (#1304)

Shared mode applies minute counters and hourly read budgets atomically by authenticated identity. A thumbnail batch is classified as a photo request. Missing store access yields temporary unavailability on protected paths instead of allocating another allowance. The shared list alone decides who is refused, so a block, a release and an unlock hold on every server, and the console lists what that list refuses (#1499). A block the shared list didn't take is enforced on the server that made it. Once the list answers, that server hands the block over for the time it has left, and it then holds everywhere. Up to 500 go in one call, starting with the address or account of the current request, and the console hands over all of them before it lists any. If an operator released the address or account in the meantime, on any server, the list keeps the release and the server drops its block. A release is remembered for 24 hours, the longest a block can last. An address blocked by hand is also kept in one small settings row and loaded at start-up for the time it has left. Use persisted security events to correlate activity across replicas.

## Photos of a dealer's own rows (#1459)

`GET /api/submissions/photos` counts as a photo request, the same as `GET /api/cover/thumbnails`. A dealer scrolling through 40 cars makes about five of them. The rows themselves still count as one list read. See [classification tests](../../backend/tests_docstore/test_read_budget.py).

## Sign-in answer: passkey offer flag (#1308)

A successful sign-in answer now also carries `passkey_offer` (true after the account's full sign-in, false after a test account skipped its code or after a passkey sign-in). It is computed after every check on this page has passed and changes none of them: the security check, the attempt limits and the lock still run before a session is issued, and a refused or limited sign-in carries no flag. See [security](security-architecture.md#passkey-offer-after-sign-in-1308).

## Verification connections (#1444)

Each serving API loop prepares one HTTP client for Cloudflare siteverify. It allows eight idle connections for up to 30 seconds, refuses cookies and closes during shutdown. Each submitted challenge is verified separately with the same timeout, action and hostname checks. No result is cached or retried.

## Cloudflare navigation hints (#1444)

For a web release configured with a public site key, the sign-in and forgot-password shell responses advertise the same Cloudflare script that the form requests. The browser may fetch the script earlier. The form still controls execution and requests its own challenge. No token, validation response or widget state is preloaded.

## Sign-in and session restore (#1444)

A passkey preference never submits a challenge automatically. Password fallback retains bot protection. Passkey prompts consume admission budget at creation. Redis can reject a spent challenge early. PostgreSQL consumption remains mandatory for success.

## Helpdesk sign-in admission (#1472)

The signed-out [access form](../../backend/routes/helpdesk.py) uses the dedicated support_request action and rejects missing server configuration in production. The native client has no browser challenge. Rolling request limits apply to all callers. A supplied address never grants access to another conversation. Security NOC groups browser failures and server decisions under Sign-in assistance.

The helpdesk uses the existing [sign-in route](../../backend/routes/auth.py) with its browser challenge, per-address and account admission, and bounded password hashing. After the password check the server refuses a disabled, archived, held or locked helpdesk account before offering factor enrolment. [Staff creation](../../backend/routes/helpdesk_staff.py) checks operator permission and second-factor freshness before performing password checks. The hash shares the sign-in concurrency limit and runs before acquiring the security action lock. [Tests](../../backend/tests_docstore/test_helpdesk_staff.py) exercise a disabled account and an operator who signs out during validation.

## Verification recovery and monitoring (#1470)

The shared [web check](../../mobile/src/redesign/auth/securityCheck.tsx) waits for an explicit widget response. A script error removes the failed script node. The next mount starts a fresh download shared by concurrent widgets. A download has ten seconds to complete. Twenty seconds of silence without a challenge triggers recovery. Once the widget asks for human interaction the application stops its timer. Provider timeouts still count.

The application owns the retry schedule. After delays of 1.5 and 4 seconds, further attempts require the visitor to press Retry. Retrying remounts only the challenge. The visitor must still submit the form with a fresh response. [Server verification](../../backend/core/turnstile.py) continues to check the action and allowed hostname on each protected submission. A browser diagnostic has no effect on this decision.

### Refused before the limits (#1503)

A plain `http:` API call or a connection over TLS 1.0 or 1.1 is refused by the gateway before its rate limits are counted. Each refusal is logged as `edge_request_blocked` (`plain_http` or `old_tls`) and counted with the other screened requests. See the [security architecture](security-architecture.md).

## Fewer database round trips (#1444)

Sign-in still does each step in the same order: the human check, the reservation of the attempt under its two locks, the account, the password hash, then the session and its audit event in one transaction. Only the number of statements fell, because a row and its audit entry are now stored together. No limit, lock, window or hash cost changed. The human check and the password hash are still the largest part of a sign-in.

## Photos for the rows on screen (#1444)

`GET /api/cover/given/photos` counts as a photo request, the same as `GET /api/submissions/photos`. A list opened with `pictures=0` still counts as one list read, and scrolling through 40 rows makes about four photo requests. Regional managers' car photos are not budgeted, like their other reads, and are limited to 12 cars a request.

## Deleting an account closes its covers (#1499)

`DELETE /api/auth/me` ([auth](../../backend/routes/auth.py)) keeps its password check and its limit of five tries in 15 minutes, counted together with Change password. A refused try changes nothing. Only after the password is accepted does the removal transaction also close the dealer's open covers and queue the notices to the cars' owners, so a guessing attempt can't close a cover or send a message.

## After the UX check of 25 December 2026 (#1536)

Refusal messages from sign-in spell the brand "TradeApp". Limits, challenges and their order are unchanged.

## Links made by an admin (#1611)

An admin can send a regional manager's invitation again. That link counts towards the same three links an address may get in an hour as forgot password, and the admin is told when the limit is reached. The caller is signed in and has just used a passkey or code, so there is no browser challenge. The limits on `POST /api/auth/forgot-password` itself are unchanged.

## Changing an admin's own details (#1610)

`PATCH /api/auth/me` now saves an admin's own name and mobile number. It needs a signed-in admin, changes nothing used to sign in and has no limit of its own. Everyone else still gets 403.

## Revision history

| Date | Change |
| --- | --- |
| 2026-12-16 | Describe reservation lifetime after a password match. (#1255) |
| 2026-12-16 | Distinguish verification time from admission time. (#1255) |
| 2026-12-14 | Documented the general allowance and the treatment of signed photo requests (#361). Review limited to this section. |
| 2026-12-16 | The console kill switch for threat enforcement (#96). Review limited to the kill switch step. |
| 2026-12-16 | The password reset link and its named event commit together (#326). Only this section was checked. |
| 2026-12-16 | The gateway's web path without Vercel (#1265). Only this section was checked. |
| 2026-12-17 | Resend removed: emails sent at once go through the cockpit's email provider (#1297). Only this change was checked. |
