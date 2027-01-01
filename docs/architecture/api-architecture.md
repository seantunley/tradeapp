# API architecture and contracts

## Development hosting on 31 December 2026

The development API is same-origin under `https://dev.tradeapp.co.za/api`. The private gateway supplies the trusted client address. The original Worker redirects safe navigation and returns 409 for writes. Reauthenticate on the new origin. Never replay queued submissions or send old cookies to the new host. Use `GET /api/operations/ready` to test database, schema and shared coordination. The Cape Town `GET /api/operations/live` still returns `{"status":"alive"}` and HTTP 200 when the API is alive. Its uncached `X-TradeApp-Dev-Check` header reports `ok`, `renew` or `attention` from bounded local evidence. `renew` is reserved for a certificate warning when every service, backup and recovery check passes. Any other failure takes precedence and changes the signal to `attention`, which triggers a new notification even during a renewal window. It reads no database and discloses no service names. Other environments omit the header.

[Current architecture, verification and recovery](../modules/aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Earlier reference and implementation details

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference — v3.0 | 2026-12-09**  
**Code baseline:** [7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Source and generated endpoint reference inspected at this baseline; Cloudflare Worker v12 directly inspected on 2026-12-09. Deployed API revision may differ. No new live endpoint test or CI run in this documentation change. [Maintenance index](technical-reference.md).

## Give Cover vehicle details (#1454)

The bounded Give Cover list adds `opening_revision` and a boolean `unseen` for a new offer with a valid revision. The recon total is optional. Older cards continue to work. `GET /api/cover/submissions/{sub_id}` remains authoritative for the caller's offer, revision and certificate. `meta=1` returns only the four control fields. See the [route and projections](../../backend/routes/cover.py) and [contract tests](../../backend/tests_docstore/test_cover_opening.py).

## Live vehicle and outcome reads (#1431–1435)

[Cover reads](../../backend/routes/cover.py) return the owner's dealership change version captured before reading offers. The client compares it with `dealer_version` from `GET /api/changes`. The agent-only response remains limited to that caller's cover. The owner receives both `counts.open` and `counts.all` even when only 100 rows are returned. Legacy offers without a status count as active. A desktop request keeps `activity=1` on refresh.

The History vehicle page and [Deal Outcomes](../../backend/routes/stats.py) use the dealership version too. A change-driven outcomes request sets `snapshot=1` to bypass the expiry sweep. An ordinary visit retains the existing sweep. The [two-session test](../../backend/tests_docstore/test_live_cover_detail.py) checks a placement, a revision, the list sort and the read-only outcome path.

## Dashboard aggregate visibility (#1671)

For `GET /stats/covers-30d`, only valid in-window pricing timestamps contribute to the disclosure threshold. The [stats query](../../backend/routes/stats.py) requires a JSON string with a date and time prefix that PostgreSQL accepts as a timestamp. A compact number such as `20261222`, its compact text form and an invalid hour cannot turn nine eligible records into ten. At nine eligible records the response includes `count: 9` and `total_zar: null`. Clients must keep the amount hidden while the value is null. The existing response fields and date range are unchanged.

## Recon permissions (#1414)

Dealers can read estimates for one active dealership. POST `/api/recon/estimate` consumes the detail budget. POST `/api/recon/status` checks pending IDs and returns one boolean. These exact reads skip write tracking and successful request audit rows. Managers use `PUT /api/recon/network` with `enabled` and `revision` to manage provincial participation, initially off. The rate book includes current participation. Only aggregate prices are returned across dealerships. Since #1568 an estimate queues a market search for every marked repair, whatever the dealership has saved for it, and a market price leads the answer. The dealership's own rates and invoices answer when none is found. Only a repair with no priced operation, or a tyre with no size, is never searched. Research and photo calls can incur separate fees. Only administrators review evidence. See [recon estimates](../modules/recon-estimates.md).

## 1. System boundaries and execution model

### Desktop Operations settings contract (#1166)

`GET /api/operations/thresholds?workflows=true` adds ten optional workflow pairs to the admin settings response. Omitting the flag keeps the existing measure list. The desktop also requests `GET /api/operations/snapshot?workflows=true` to display measured p95 and error rates. Each server workflow carries the limits used for that snapshot. A wall request retains its original rules and payload.

`PATCH /api/operations/thresholds` accepts named pairs or null to remove an override, plus a reason and the revision the operator edited. The transaction rechecks the operator and rejects an intervening edit with HTTP 409. Changing a workflow limit affects display grading only. The separate `GET /api/operations/thresholds/history` endpoint requires the security operator grant in addition to admin access. It returns at most ten records in descending time order with actor email, timestamp, reason, revision and changed pairs. The response is private and must not be cached. A history read never grants write permission. See the [Operations contract](operations-control-centre.md) for sample windows, fallback rules and rollback.

TradeAPP is a FastAPI modular monolith: route modules own transport contracts, core modules enforce domain and cross-cutting rules, services encapsulate suppliers, and the Motor-compatible docstore persists to PostgreSQL via asyncpg. Routers are not independently deployable microservices. Railway hosts the API and Vercel the Expo frontend; Cloudflare Worker routes exact /api and /api/ prefixes to Railway, remaining requests to Vercel. One API replica was observed. Optional backend SPA fallback is registered last only if WEB_DIST_DIR/index.html exists; unknown API paths are not served HTML. See [hosting snapshot](hosting-configuration-2026-12-09.md) and [edge source verification](cloudflare-live-configuration-2026-12-09.md).

```mermaid
flowchart LR
  C[PWA and native Expo] --> E[Cloudflare Worker]
  B[External partner] --> E
  W[Supplier callback] --> E
  E -->|Web| V[Static web Worker]
  E -->|API| A[Railway FastAPI]
  A --> M[ASGI middleware]
  M --> R[Routes and dependencies]
  R --> S[Domain services]
  S --> D[(Neon PostgreSQL)]
  S --> O[(R2 encrypted objects)]
  S --> P[Supplier clients]
  S --> Q[Durable outbox and jobs]
```

| Interface | Authentication and transport | Trust boundary |
| --- | --- | --- |
| PWA / native | HTTPS, bearer JWT or optional web session cookie; JSON, multipart or binary | User, session and tenant scope checked server-side |
| Partner | Separate bearer API key, optional client IP allowlist | Contracted partner permissions, per-client accounting and rate limits |
| Supplier webhook | HMAC and timestamp, no user session | Callback authentication, freshness, replay protection |
| Edge to API | Shared origin credential and Cloudflare-derived visitor IP | Backend gate off/enforce; app authentication still required |
| API to DB | Asyncpg pool; docstore transactions and conditional writes | Application tenant isolation; no RLS observed |
| API to media | S3 SigV4, server-side AES-GCM sealing | Private object access through permission-checked API |
| API to suppliers | Service-specific credential, timeout, response handling | Untrusted external data; do not reuse vendor credentials in clients |

Sources: [server.py](../../backend/server.py), [routes](../../backend/routes/), [core](../../backend/core/), [services](../../backend/services/), [mobile api.ts](../../mobile/src/api.ts).

### Admin submission count responses (#1385)

Both `GET /api/admin/submissions` and `GET /api/admin/submissions/counts` send `counts_truncated` alongside `counts`. The phone reads both fields together, marking counts as lower bounds if older records were excluded. Home uses the counts-only endpoint. The inbox derives outcome filters from the returned set, with the same scope warning. The wire format and server cap remain unchanged.

## 2. Complete API inventory and versioning

The vehicle report route still rejects an accident and claim history request with HTTP 400. Its message directs the user to Reports. Existing clients continue to use the standalone /api/vin-reports endpoints. The menu rename does not change the payload, authorisation or order type.

[API_REFERENCE.md](../../API_REFERENCE.md) is the canonical generated route list. It contains **260 operations in 59 families** at this baseline (HEAD and OPTIONS deliberately omitted). The access label represents minimum dependency access plus reviewed overrides; a no-session label does not establish unrestricted access. For example /api/changes manually validates JWT claims; registration always refuses 403. Actual handler ownership, scope, feature flags and side effects remain authoritative. Most internal paths have /api without a version segment; partner endpoints use /api/partner/v1. No global deprecation policy verified. Counts reflect repository inventory, not live route discovery.

| Method | Operations |
| --- | ---: |
| POST | 99 |
| GET | 124 |
| DELETE | 14 |
| PUT | 8 |
| PATCH | 15 |

| Minimum access label | Operations |
| --- | ---: |
| admin | 100 |
| signed in | 80 |
| no session | 24 |
| cover agent | 13 |
| security operator, recent step-up | 11 |
| signed in, or a download grant for this path | 10 |
| admin (Rewards switched on) | 6 |
| signed in, recent step-up | 5 |
| sign-in ticket | 3 |
| partner key | 2 |
| signed in (Rewards switched on) | 2 |
| security operator | 1 |
| admin (checked in the handler) | 1 |
| signed webhook (HMAC, checked in the handler) | 1 |
| session optional | 1 |

| Route family | Operations |
| --- | ---: |
| access-requests | 1 |
| admin/ads | 4 |
| admin/ai | 10 |
| admin/audit | 6 |
| admin/covers | 1 |
| admin/dealer-groups | 4 |
| admin/dealer-rating | 1 |
| admin/dealers | 9 |
| admin/dealerships | 5 |
| admin/findings | 4 |
| admin/governance | 1 |
| admin/makes-catalogue | 2 |
| admin/partner-clients | 6 |
| admin/public-submissions | 7 |
| admin/reports | 3 |
| admin/reward-redemptions | 3 |
| admin/rewards | 3 |
| admin/staff | 3 |
| admin/stats | 2 |
| admin/submissions | 7 |
| admin/system-logs | 2 |
| admin/trash | 4 |
| admin/users | 5 |
| admin/vehicle-specs | 4 |
| ads | 2 |
| app-config | 1 |
| auth | 24 |
| changes | 1 |
| client-errors | 1 |
| cover | 12 |
| dealer | 1 |
| drafts | 4 |
| history | 1 |
| kredo | 11 |
| live-listings | 1 |
| my-dealership | 3 |
| notifications | 2 |
| operations | 26 |
| partner | 3 |
| partner-api | 1 |
| photo-uploads | 1 |
| public | 3 |
| push | 3 |
| referral | 1 |
| register-push | 1 |
| reports | 1 |
| rewards | 2 |
| root | 2 |
| scan-events | 1 |
| scan-links | 4 |
| stats | 3 |
| stock | 4 |
| submissions | 28 |
| suppliers | 5 |
| support | 1 |
| unregister-push | 1 |
| vehicles | 2 |
| vin-reports | 7 |

### OpenAPI, generation and contract ownership

Non-production FastAPI exposes /api/openapi.json, /api/docs and /api/redoc. All disabled under IS_PRODUCTION. The generated inventory heading currently says /docs; that is stale compared with server.py. Correct location here, not a reason to enable public production introspection. [Generator](../../backend/scripts/gen_api_reference.py) imports registered routes in a separate allowlisted child environment, with placeholder credentials, dotenv disabled and network/DNS refused; checks duplicate routes, unexpected settings and stale overrides. It inspects effective router contexts and route dependencies, not live behaviour or all handler checks. CI's --check compares the generated Markdown with the repository. Route signatures, Pydantic types and handler behaviour determine request/response contracts. The generated endpoint inventory is not a full OpenAPI schema or guaranteed client SDK contract.

```sh
cd backend
python scripts/gen_api_reference.py
python scripts/gen_api_reference.py --check
```

## 3. ASGI middleware, admission and exceptions

Starlette's last-added middleware is outermost. Effective application middleware order below excludes framework-managed ServerErrorMiddleware and ExceptionMiddleware. Responses unwind in reverse. Earlier rejections do not necessarily acquire the inner CORS, audit or response-security headers.

```mermaid
flowchart TD
  E[Cloudflare] --> O[OriginGuardMiddleware]
  O --> B[_BodyLimit]
  B --> M[_operations_metrics]
  M --> A[_admission]
  A --> N[_no_cache_for_authed_api]
  N --> G[GZipMiddleware]
  G --> C[CORSMiddleware]
  C --> S[SessionCookieMiddleware]
  S --> U[GovernanceMiddleware]
  U --> T[ThreatMiddleware]
  T -->|Registered console request or other normal traffic| R[FastAPI routing and dependency validation]
  T -->|Decoy request| D[Record finding and return 404]
  R --> H[Handler and domain services]
```

| Layer | Behaviour and failure |
| --- | --- |
| Cloudflare | Fixed origins; blocked method/path checks; per-IP rate bindings; strips caller private and proxy headers; 400/403/429/503 or 502 on fetch exception; no shared API caching |
| OriginGuardMiddleware | Validates configuration at import; off/enforce, single secret, authenticated visitor identity; strips private headers; 403 no-store in enforce mode or WS close 1008; exact GET/HEAD health exceptions |
| _BodyLimit | MAX_REQUEST_BYTES default 48 MiB; rejects oversized declared length 413; chunked without valid length 411; counts refusal; does not itself stream-count every body |
| SessionBodyLimit | [By endpoint and session](../../backend/core/body_limit.py) (#1508), from the headers, before any of the body is read or parsed. Without a valid session signature: 64 KB. With one: 1 MB, or MAX_REQUEST_BYTES on the endpoints in `UPLOADS`, which take photos and files. Endpoints in `OPEN` are opened by a secret in the request and stop at their own limit. Over the limit is 413; a large upload without a session is 401, as the endpoint would answer. A new endpoint that takes photos or files must be added to `UPLOADS`. |
| _operations_metrics | Monotonic elapsed/status, registered route templates only; excludes /api/operations/ from endpoint/module metrics; default failure status 500 |
| _admission | MAX_CONCURRENT_REQUESTS=200 default, per-event-loop semaphore, wait 5s; busy 503 Retry-After:5. Exact live/ready paths excluded. Permit released when call_next returns, not necessarily at end of streaming body |
| _no_cache_for_authed_api | /api/* private,no-store,max-age=0 except reviewed 200/304 photo/ad responses. nosniff, DENY, no-referrer, JSON CSP; HSTS in production |
| GZipMiddleware | threshold 1024 bytes, level 5, excludes PDF and default excluded types; not blanket compression of media |
| CORSMiddleware | exact origins, allow credentials, GET/POST/PUT/PATCH/DELETE, explicitly allowed Authorization, Content-Type, Idempotency-Key, X-Dealership-Id, X-Session-Transport |
| SessionCookieMiddleware | Optional host-only cookie to Authorization conversion; cookie-authenticated writes require trusted Origin and transport header |
| GovernanceMiddleware | Request correlation, actor attribution, audit, logged failures |
| ThreatMiddleware | Detection inside the governance context. [Server setup](../../backend/server.py) passes the exact Backup NOC methods and paths to [the detector](../../backend/core/threat.py) at startup. These requests still pass through the normal identity and access checks (#1185). |
| FastAPI routes | Path, query, typed body/dependency validation then business logic; explicit error mapping |

Source: [server.py](../../backend/server.py), [origin guard](../../backend/core/origin_guard.py), [threat](../../backend/core/threat.py). Do not assume every response gets every header. X-Request-Id is a correlation identifier, not auth; not in explicit CORS request allowlist. Cross-origin exposure of response ID must be tested.

### Database waits on a request (14 December 2026, #112 and #129)

`server._operations_metrics` sets a task-local workload before admission. Requests to
`/api/operations/ready` use `readiness`, other operations requests use `operations`, and
ordinary HTTP requests use `api`. The middleware restores the previous value on exit,
including failures. These three labels carry no path segments or account identifiers.

`GET /api/operations/snapshot?database_timings=true` includes the optional
[`database_timings` object](operations-control-centre.md) for a security operator who
passes `require_admin`. Ordinary admins still get their existing snapshot. Responses
remain private and uncached. A first table checkout outside a transaction can now
reach the same retryable 503 as a regular checkout at the pool deadline.

## 4. Identity and authentication

[core/auth.py](../../backend/core/auth.py), [routes/auth.py](../../backend/routes/auth.py), [MFA routes](../../backend/routes/mfa.py), [passkey routes](../../backend/routes/passkeys.py).

```mermaid
sequenceDiagram
 participant C as Client
 participant A as Authentication routes
 participant D as PostgreSQL
 C->>A: Login
 A->>D: Current account and password checks
 alt Factor required
   A-->>C: Sign-in ticket
   C->>A: MFA verification or enrolment
   A->>D: Check ticket and factor
 end
 A-->>C: Bearer or HttpOnly cookie with selector
 C->>A: Protected API request
 A->>D: Reload account and session epoch
 A-->>C: Authorized response or refusal
```

JWT signature and expiry validated in core.jwt_keys. _session_from_token resolves the current account, not the role claim alone. _user_for_claims rejects missing/deleted/archived/suspended/security-locked accounts, suspended home dealership and active security hold (429); checks sessions_valid_from, integer session version sv, password version pwv when present, role-required MFA methods, restricted test session. Removes password_hash from handler's user object. Excludes profile and cover photos from standard auth query. Attaches internal _session for later rechecks. Non-session typed tokens cannot be used as normal bearer sessions. Admin/manager MFA requirement is checked against current account. Recent step-up uses 600 seconds for applicable routes. Passwords bcrypt cost 12, min 12 characters, max 72 UTF-8 bytes.

### Cookie transport (optional, not verified active)

[SessionCookieMiddleware](../../backend/core/session_cookie.py) handles requests marked `X-Session-Transport: cookie` when
`WEB_SESSION_COOKIE` is enabled. Both a disabled server and a mixed bearer/cookie request return 409. The client build uses
`EXPO_PUBLIC_WEB_SESSION_COOKIE=true`. Initial sign-in and all other cookie-mode writes require an allowed Origin (403 on refusal).
The host-only `__Host-tradeapp_session_*` cookies use Secure, HttpOnly, SameSite=Strict, Path=/ and a lifetime derived from JWT expiry.
Successful session responses carry `token: null`, `session: cookie` and a non-authorizing `session_ref`. A download grant remains a link token.
The API authenticates a selected cookie only with its matching request headers. Renewal issues a new name, allowing late
responses to arrive without displacing the selected session. A successful logout clears just that cookie and its predecessor.
See the [release and rollback checks](../deployment/web-session-cookie.md).

### Download and photo grants

GET binary resources often cannot attach bearer headers (browser image/open-tab). POST /api/auth/download-grant yields a 300-second token bound to exact path. Client appends access_token; general sign-in tokens are refused in URL. Photo grant lifetime PHOTO_GRANT_HOURS default 12, with path and acting scope preserved. get_user_flexible accepts session or appropriate path grant and reloads account/session. Authorization of the object is still necessary on every media request. Access-log grant redaction is implemented in auth.py. Treat all grant-bearing URLs as sensitive; never expose to third-party referrers. Public share link schemes are separate contracts, not ordinary user grants.

## Dealer sign-in response (#962)

The optional `startup=1` query applies to POST /api/auth/login, /api/auth/mfa/verify, /api/auth/mfa/enrol/confirm and /api/auth/passkey/verify. An unfinished challenge still returns only its next step. On success the user matches GET /api/auth/me?startup=1, with province and available dealerships. The final account check supplies the home dealership without another lookup. Omitting the flag keeps the original pictures and legacy null fields.

With the flag, sign-in, `GET /api/auth/me` and `POST /api/auth/access` also return `start` (#1444): `features` as `GET /api/app-config` gives them and, for a dealer, `desk` as `GET /api/trading-desk/access` gives it and `unread`, the number of unread alerts. The answers come from the same functions as those routes, for the account just checked. If one can't be read, `start` is `{}`, a warning is logged and the sign-in still succeeds. The app then asks each route as before.

POST /api/auth/forgot-password, the sign-in lock notice and POST /api/admin/regional-managers send their emails through the notification layer's email provider (`notifications.dispatch.send_email_now`, [#1297](https://github.com/seantunley/tradeapp/issues/1297)). The regional invitation answers 503 while email is switched off, paused or not set up. The forgot-password answer is the same whether or not the email went.

## 5. Authorization and tenant scoping

```mermaid
flowchart TD
  A[Verified session] --> B[Current user and home dealership]
  B --> C[Resolve group membership and acting scope]
  C --> D[Route role and feature checks]
  D --> E[Object authorization owns or in_scope]
  E --> F{Side effect}
  F -->|Read only| G[Projected authorized result]
  F -->|Write| H[write_guard and locked recheck]
  H --> I[Commit domain state and audit/outbox]
```

[core/tenancy.py](../../backend/core/tenancy.py) resolves current group membership on ordinary authentication, filtering other dealerships by live state; group lookups capped at 500 returned rows. No longer valid group falls back to ordinary dealer reach; invalid explicit dealership ->403. The X-Dealership-Id header is a selector, not a credential. Group manager can read all eligible dealerships; acting "all" cannot write a group record. From all view the client names a car's own dealership only on a change to that car (its id in the path, or as the body's `submission_id`); a cover on another dealer's car or an order on the VIN reports page goes out as "all" and is refused until the manager chooses a dealership (#1499). Screens that name a dealership themselves, such as Submit, still do. owns() checks dealership_id, legacy rows without it use dealer_id ownership; in_scope() checks whole group for such rules as own-car cover exclusions. Admin's unrestricted scope in a helper does not authorize every operation; route role rules still apply. GET with side effect (vendor charge, lookup) must explicitly check write reach. Recheck relevant locked user/dealership and scope before committing; use write_guard where appropriate. Database RLS not observed; isolation relies on application correctness. See [tenancy](tenancy-architecture.md) and [Neon catalog](neon-live-catalog-2026-12-09.md).

### Authenticated work admission (14 December 2026, #361)

`current_session` and `get_user_flexible` call `_request_budget` after identity
and scope checks. A request-local flag prevents another charge during session
revalidation. A refused request stops before its handler and returns 429 with
an integer `Retry-After` from 1 to 60 seconds. The default observes activity
without refusing it. `GET /api/operations/security` adds `request_budgets` to
its admin response with aggregate peaks and limits in account, dealership order.
The existing `summary` and event pagination contracts stay unchanged.

### Deal log reads (#829, #1101)

[`GET /api/submissions/{id}/deal-log`](../../backend/routes/deal_log.py) answers only a dealer who is a manager or a group manager, and only for a car their dealership owns (`owns(..., write=False)`). Anyone else gets 403, and a missing car gets 404. The client asks once, when the log is opened. On a computer that is the Deal log row at the foot of the car page's Valuation timeline card, which is always in view ([DealLog.tsx](../../mobile/src/redesign/vehicle/DealLog.tsx)); the phone car page has no entry point (#1107). The client hides the row from everyone else with the same rule, `canSeeDealLog`. Moving the entry point in #1101, and the new page in #1530, left the route, its checks and what it records unchanged. The log is never polled. Tests: redesignDealLog and redesignDealLogRow. A change to a car's days reads "Open for covers until" with the new date ([deal_log.py](../../backend/core/deal_log.py) `list_until`; owner, 18 Dec 2026, #1339, was "In the live feed until").

### Admin queue states and a car's records (#1126)

Both routes are admin only (`require_admin`) and live in [admin_submissions.py](../../backend/routes/admin_submissions.py). The queue no longer speaks of "waiting for a price" (TradeAPP stopped pricing in #331).

- `GET /api/admin/submissions` takes `state=live|no_outcome|done|nodeal|archived|attention` beside the older `bucket=`, which works as before; both given means both must match. Each row also carries `state`, `attention`, `dealership_name`, `submitter_name` and `outcome` (`done`, `buyer_kind`, `no_deal_reason`), with the cover figures and `feed_until` the list already had. `GET /api/admin/submissions/counts` and the list return `state_counts` beside `counts` (which is unchanged). Both count every car (#1444). PostgreSQL works out the states from the light copy of each car (the date fields, `deal.done`, `tu_values_trade`, and the last answer's time and prices with the valuation's time), in the statement that picks the IDs of the page. The application then judges each row of the page again, and [a test](../../backend/tests_docstore/test_admin_submission_queue.py) holds the two versions of the rule together. The covers of one page are a single read. `attention` means no outcome and either declined or no current TransUnion value: no trade value, or a newer answer without a price over the older valuation (`core.value_estimate.latest_no_price`, the app's rule). The counts and every page read use the same fields. Both also return `attention_reasons` (`no_value`, `check`): of the cars that need attention, how many have no current TransUnion value and how many were declined ("Check valuation"); a car can count in both. The Overview shows one row for each, from the counts route alone, with no extra query. Each list row also carries `tu_trade_current`: the stored `tu_values_trade`, or null when a newer answer without a price superseded it (`latest_no_price`, the rule behind `no_value`), so the queue and its CSV never show a value that no longer stands (#1126 review).
- Photos come with a page only (#1459). A read without `limit` returns the whole queue, up to 4,000 cars, with every row marked `thumbnail_pending` and `front_photo` null. `GET /api/admin/submissions/photos?ids=...` takes 1 to 12 repeated `ids` and answers `submissions`, each with `id` and `thumbnail`. It is admin only, leaves out ids it does not find and accepts the same `thumbs=v1` image keys as the dealer lists. With a page or on its own, a photo is image data or, for an imported car, an https link to a host in `IMAGE_URL_HOSTS`. Any other link is answered as null.
- `GET /api/admin/submissions/{id}/records` answers `documents` (the latest stored Trust Report copy for each kind and audience, with its version, how many are kept and size; a covering dealer's copy is named by that dealer's dealership), `charges` (billing charges found by their keys), `shares` (shared links: made, ends, active or expired; the newest 100, chosen in the query) and `tu_lookups` (the logged and last TransUnion lookups, by VIN or M&M code, with the figures and the code TransUnion matched; a car valued before answers were kept lists its valuation's lookup from `tu_values_fetched_at`, unless its quote is already listed). A lookup's `result` is `found` (a trade or retail value), `no_match` (TransUnion confirmed no car, MSG039), `no_price` (anything else without a value, such as a recognised car with no trade or retail yet) or `error`. `who` is the person's name, or null when the log holds only a contact detail (an email or phone number). A lookup's `by` is `mm_code` or `vin` only when its record says how it asked (`mm_used`, from #1122; a failure from #1182); a lookup from before that has `by` null, never an assumed `vin` (#1182). The row added for the car's valuation, when its lookup isn't otherwise listed, takes `by` from the car's `tu_values_found_by` when that is `mm_code` or `vin`, and stays null otherwise (#1184). Each list is newest first and holds at most 100. It returns metadata only: never a PDF, a seal, a link's secret or personal details, and it calls no supplier. It gives no seal state or amounts: stored copies do not record the seal, and prices live in Lago.

### Pricing agent cover history

Scope and pagination reviewed on 14 December 2026 for #856.

The [cover history handler](../../backend/routes/cover.py) serves `GET /api/cover/mine?all=1`. It compares the signed-in agent to the exact string owner. A legacy list containing the agent grants no access. Pages retain the existing zero-based offset, maximum 200 offers, date and ID descending, insertion order for ties and one extra offer for `has_more`. The page can be empty while more follow because a removed car still consumes its offer slot.

The offer read and car lookup share a read-only repeatable-read transaction. Only one exact scalar car ID can identify a card. Ambiguous or missing cars are omitted. With `activity=1` the handler returns only the Home projection, without notes or photographs. Full cards are enriched after the transaction ends. The [synthetic regression](../../backend/tests_docstore/test_cover_history_cost.py) checks agent scope, malformed keys, deletion, ordering and transfer bounds.

## 6. Client transport and session-safe concurrency

[mobile/src/api.ts](../../mobile/src/api.ts) defines BASE_URL from EXPO_PUBLIC_BACKEND_URL; callers supply /api paths. withSession attaches either the stored bearer or a cookie reference with credentials:include. JSON Content-Type default; FormData uses browser/native-generated boundary. apiFetch captures authGeneration, snapshots acting dealership (from all, a change to one of the manager's own cars names that car's dealership), checks generation before and after asynchronous token read; throws SessionChanged (status 0, cancelled true) rather than sending under a different session. It does not globally prevent every late successful UI response: screen hooks must apply generation/scope fences. 401 only ends the current generation's signed-in session, excluding login. Successful response parsed via text then JSON, otherwise {raw}; errors carry status and data. Network failure except AbortError and HTTP >=500 reported without body/query; error-report fetch bypasses apiFetch to prevent recursion. Reports from a previous session are retried without that session and with credentials:omit. Binary PDF helper uses fetch/blob or native file cache/share sheet rather than JSON helper.

A session is renewed while the person works (#714). [SessionKeeper.tsx](../../mobile/src/features/session/SessionKeeper.tsx)
has the idle limit from the user object (`session_window`, sent by sign-in and `GET /api/auth/me`), uses the startup clock or falls back to
`GET /api/auth/session` for the server's end time and calls `POST /api/auth/renew` at most about once a minute. Requests carry
`X-Session-Family`, the sign-in their screen belongs to. The server answers 409 when the stored token now belongs to another
sign-in, and the page reloads. Sign-in changes go one at a time and stop after 20 s. A token is stored only if the one it
replaces is still there. A sign-out the server has not confirmed is kept and sent again at the next successful request.

| Header | Meaning | Boundary |
| --- | --- | --- |
| Authorization | Bearer user JWT or distinct partner key | Never send to arbitrary destination |
| X-Session-Transport | cookie | Only optional web session flow |
| X-Session-Reference | Session and rotation selector | Requires the matching HttpOnly cookie and transport header |
| X-Dealership-Id | Acting dealer scope | Validated by server |
| Idempotency-Key | One logical mutation attempt: the vehicle's own key on a submission or a re-submission, `<run>.<number>` on a draft save or discard | Only endpoints that explicitly support it |
| Content-Type | JSON or multipart/binary as contract | Validate payload size and schema |
| X-Request-Id | Correlation where returned | No authorization or deduplication effect |
| If-None-Match / ETag | Private media validation | Access rechecked before 304 |

## 7. Request validation and response/error contract

FastAPI/Pydantic validation before business handler; custom RequestValidationError maps 422 to detail array containing only type, loc, msg (not submitted input or context). Typed models in [models](../../backend/models/) and route-local classes. Business rules can reject otherwise valid schemas. Global docstore PoolTimeout, asyncpg QueryCanceledError and LockNotAvailableError map to 503 and Retry-After:5. Default exceptions and specific endpoint errors differ; no universal envelope exists. Client Error.data retains body for route-specific handling; detail may be array, string or object. Avoid showing raw internal/vendor details as a generic UX.

| Status | Meaning / recovery |
| --- | --- |
| 200/2xx | Endpoint-specific success; may contain duplicate marker, async accepted state or no binary body |
| 304 | Conditional private-media response; use only after reauthorization |
| 400 | Business/format invalid; correct input |
| 401 | Invalid/expired/revoked session, grant or partner key; appropriate re-auth |
| 403 | Role, tenant, CSRF, origin or partner IP refusal; do not retry blindly |
| 404 | Missing/inaccessible resource or disabled route; preserve privacy semantics |
| 409 | State conflict, stale quote, already retracted; reload/reconcile |
| 411 | Chunked body refused by body limit |
| 413 | Body/media too large; resize/reduce |
| 422 | Schema validation; map loc/type/msg |
| 403 with `step_up: "mfa"` | An admin change that needs a passkey or authenticator code used in the last 10 minutes. Confirm it is them, then send the change once more under the new session. The list is in [security](security-architecture.md) (#1459) |
| 428 | Recent step-up required for applicable auth/security routes |
| 429 | Security hold or rate limiter; respect provided wait; no aggressive retries |
| 500 | Unknown server error; mutation outcome may be unknown |
| 502 | Upstream failure/edge origin exception |
| 503 | Busy/admission/DB/temporary dependency; Retry-After where emitted |

Do not assume 2xx means every downstream notification or vendor job completed; inspect response fields and persisted state. Do not blindly retry POST after timeout. Preserve idempotency key where supported and reconcile by domain ID. The client helper has no universal automatic retry contract.

### Verification failures (14 December 2026, #362 and #363)

While compatibility mode is active, a manager changing a bank number reads the current encrypted field to preserve its format. A masked submission needs no extra read. If a concurrent edit or key upgrade changes the stored value before the replacement lands, both manager and administrator updates return HTTP 409. Reload before attempting another change.

The invoice details PDF endpoint authenticates the bank number under the requested dealership. An unreadable stored number yields HTTP 503 before the server returns any PDF bytes. A genuinely unconfigured bank field remains optional. Administrator dealer responses omit both legacy and sealed identity fields, and dealership details expose a masked bank number.

A dealer request that has to create a legacy dealer's first dealership re-seals their bound identity numbers in the same write (#363). The linking write matches every sealed identity field as it was read, absent included. If a concurrent edit changes or adds one first, the link is not made and the request reads the dealership the user has by then. If any stored value fails verification, no dealership is created or linked and the request gets a 409 asking the dealer to contact support (#363 review). No response carries the values.

`routes/mfa.py` withdraws a reserved attempt when server-side authenticator verification fails. The challenge remains available until its original expiry. An incorrect user code still counts. `tests_docstore/test_mfa_review.py` checks a retry with the same ticket after restoring the reader.

## 8. Submission and media request flows

Source [routes/submissions.py](../../backend/routes/submissions.py), [submission model](../../backend/models/submission.py), [core/photo_store.py](../../backend/core/photo_store.py), [drafts](../../backend/routes/drafts.py).

```mermaid
sequenceDiagram
 participant C as Dealer client
 participant A as Submission route
 participant V as Quote service
 participant M as Media adapter
 participant D as Docstore
 participant Q as Outbox
 C->>A: POST /api/submissions with idempotency key
 A->>D: Look up prior dealer/key
 alt Existing attempt
   A-->>C: Existing submission and duplicate true
 else New attempt
   A->>V: Validate accepted quote or determine value
   A->>M: Prepare media and verify upload refs
   A->>D: write_guard and insert
   A->>M: Claim staged uploads and finish bounded blob writes
   A->>Q: Enqueue saved-search and reward work
   A->>D: Commit database changes
   A-->>C: id and submission without photos
 end
```

POST /api/submissions: dealer only; optional Idempotency-Key max length 100; existing dealer_id/key returns {submission,id,duplicate:true}; duplicate key race handled by rereading. The car keeps a fingerprint of the details it was sent with (`idempotency_details`, #1499), without photos, recordings and the lookup the value came from. An edited car sent without its number of listing days is compared with the original's own days, which it keeps, and a new car with the usual 14. The same key with other details, from another dealership or for another edited car is never answered with the first car: it returns 409 `{code: already_submitted, id, reference, other_vehicle, detail}`. `other_vehicle` true means another car, which the app sends again under a new key. A car saved before the fingerprint existed is answered as before. Validates condition ratings 1–10 and service history except unseen; catalogue-backed entry needs verified catalogue; computes recon totals, new reference and quote, 409 if accepted TU quote cannot be used. Prepare media outside guarded transaction, insert submission, store media, named business event, saved-search and reward outbox. Database write guard protects DB state; external object uploads are not part of a PostgreSQL atomic transaction. Orphan cleanup and reconciliation are required. Response returns id and submission without photos. POST resubmit has a distinct flow: original ownership, the deal still open (pending or priced, no outcome, not archived or retracted; #1117 replaced the 14-day window), the acting dealership is the one that loaded the car, chained version. It takes the optional Idempotency-Key in the same way (#1499): a repeat of the same edit gets the version it already made, instead of a refusal that the car was replaced. A car with active covers returns 409 `{code: confirm_cover_cancellation, count, token}` until the request repeats with the query parameter `confirm_covers=<token>`; the token binds those exact covers and the car's revision. The confirmed covers are cancelled in the new version's transaction, and the response lists them in `cancelled_covers`.

| Route | Inputs/output and scope |
| --- | --- |
| POST /api/photo-uploads | Raw image bytes (not JSON/base64), active dealer; stream-count limit; temporary ref scoped to dealer and dealership. On a reconditioning line the ref is written `upload://<id>` |
| GET /api/drafts | Own drafts without photos, disc or recon. Continue when has_more is true by passing the final updated_at as before and its id as before_id. |
| GET /api/drafts/{draft_id} | Owner draft; rebuilt photos and full data |
| POST /api/drafts | SubmissionDraft model; create/update own draft |
| POST /api/drafts/checkpoint | Dealer-only save with create_key. A repeated create can update the same initial revision once if it remains untouched and outside trash. Other updates require the draft id and revision from the last updated_at. Reuse unchanged media by slot. The optional Idempotency-Key `<run>.<number>` numbers the saves of one form since the last answer it received (#1499). A save on an older revision goes on when the draft's last save is an earlier one of the same run, so a lost answer doesn't block the next save. A save that arrives after a newer one, or after another device's, still returns 409. Returns id and updated_at, 404 if absent or 409 for conflicting changes. |
| DELETE /api/drafts/{draft_id} | Owner check, 404 absent. Optional revision protects newer edits and returns 409 if the draft changed. It takes the same save number, so a form can discard its draft after a lost answer (#1499). `created=true` means that draft_id is the create key of a draft whose first answer never arrived. |
| POST /api/submissions, POST /api/submissions/{id}/resubmit: `Idempotency-Key` | `draft-<draft id>` for a car sent from a saved draft, or the draft's create key when nothing was saved yet. The server keeps the car under `draft-<draft id>` in both cases ([save_runs.submit_key](../../backend/core/save_runs.py)), because it makes the draft's id from the create key (#1499). So a car whose answer was lost is known again when it comes back from its draft, also after the app was closed. `<key>.2` and up mark further cars sent from the same form. A car that an older server kept under the key as it was sent is still found by it, and is kept under its draft's key once the server has started. Until that is done it is found from its draft as well, and for the first 90 seconds after such an update a new car is answered with 503 and `Retry-After` ([the change at start-up](background-processing.md#cars-kept-under-their-drafts-key-1499)). |
| GET /api/submissions/my | Scoped list, cap MY_CAP=1000. Optional `cover_activity=1` (default off) adds `last_cover_activity` to each car: `first`, `new`, `raised`, `lowered`, `declined`, `updated`, or null with no cover. It also picks the latest cover by instant rather than by timestamp text, and counts a decline at the time of the decline, in `last_cover_at` too. Other callers get the same response as before |
| GET /api/trading-desk/receiving | Dealer and rollout checks apply to each page. Receiving keeps the existing cursor and uses the same optional image negotiation as My Valuations (#586). |
| GET /api/cover/submissions | Cars taking cover. Optional `worklist=1` (default off) adds `viewed_before` for this account: for one dealership by stored id, for a group viewed together in one read of this account's own views, filtered by its permitted dealerships and the listed cars. `visit=1` records a visit |
| GET /api/submissions/{sub_id} | Ownership/cover-agent rules; light parameter compatibility depends on off-record media phase |
| GET /api/submissions/{sub_id}/media | Authorized display media; original flag; cross-dealership cover-agent allowlist excludes disc |
| GET /api/submissions/{sub_id}/photos/{digest} | Session or scoped grant; content-hash path; private,no-cache, conditional ETag |
| GET /api/submissions/{sub_id}/people/{user_id}/photos/{digest} | Same record access plus permitted person relationship |
| GET /api/submissions/{sub_id}/market-values | Narrow projection for 3s polling; never invokes supplier |

At origin the reviewed photo/ad exceptions allow private revalidation; Cloudflare v12 currently replaces all API Cache-Control with no-store, so do not promise identical browser caching through the edge. ETag can still be transmitted; test effective 304 behaviour on public route. Media encryption and recovery: [media architecture](media-architecture.md), [Cloudflare reference](cloudflare-live-configuration-2026-12-09.md).

### File recovery boundary (#277, 14 December 2026)

The application and the isolated recovery command share the authenticated file reader. Existing download handlers retain their access checks and storage selection. The recovery command exposes no HTTP route and cannot issue a download token. The operator still needs to verify authorised access, refusal across dealerships and the response content type in the isolated application. See [disaster recovery](disaster-recovery.md).

### Private Cover Certificate downloads (#1379)

Both `GET /api/cover/submissions/{sub_id}/cover-certificate.pdf` and its legacy `trust-report.pdf` alias require an authenticated cover agent and that caller's current active cover. A missing cover returns 403; changed inputs during generation return 409. The response is a private, no-store PDF attachment, generated under the existing build queue without a persisted version. Both the complete report fingerprint and live cover eligibility are checked before delivery. The owner PDF routes retain their existing access and storage rules.

### Owner PDF downloads (#925 and #439)

[Submission PDF routes](../../backend/routes/submission_pdfs.py) keep private, no-store responses. They check authorization before reading report inputs and recheck the current user and media fingerprint before serving an owner copy, including fresh builds when storage is disabled. A change during preparation returns 409. A full queue or a timed-out build returns 503. A fresh build from a missing or mismatched original fails without storing a partial version. [Build queue tests](../../backend/tests_docstore/test_stored_documents_bounds.py) exercise admission and timeouts with storage off. There is no profit analysis route: `/submissions/{id}/profit-analysis.pdf` was removed with the buy-in (#833) and answers 404 ([test](../../backend/tests_docstore/test_no_profit.py)). `/stats/deal-outcomes` and the admin per-dealership roll-up return counts only, with no profit total.

## 9. External API and supplier contracts

### Partner VIN API v1

[partner_api.py](../../backend/routes/partner_api.py). Partner auth SHA256 hashes high-entropy keys, looks up active client, optional explicit IP allowlist using governance.request_ip; 401 missing/invalid/revoked key, 403 IP refusal. Admin create/rotate/revoke and usage endpoints separate from consumer interface. Partner health public, lookup and current-month usage require key.

| Method and route | Contract |
| --- | --- |
| GET /api/partner/v1/health | {ok,service,version}; no session |
| GET /api/partner/v1/vin-lookup/{vin} | Clean VIN, length 11–25, key required; {vin,data,source,cached,call_id} on success. `data` never holds the supplier's untouched answer or our remaining credits (#1459) |
| GET /api/partner/v1/usage/current-month | Client-scoped summary of the calendar month in South African time (#1499), the month TradeAPP invoices: lookup counts and amount_zar |
| GET /api/partner-api/docs.pdf | Public guide |
| POST /api/admin/partner-clients | Admin create |
| POST /api/admin/partner-clients/{client_id}/rotate-key | Admin key rotation; 409 for a revoked client. With `restore: true` a revoked client is switched on again by the same write that replaces its key, and 409 for one that is on (#1499) |
| POST /api/admin/partner-clients/{client_id}/revoke | Admin revoke |
| PATCH /api/admin/partner-clients/{client_id} | Admin update, the name included (#1610); a blank name gets 422. The Partner API screen's Edit uses it and sends only what changed. `active: true` is refused (409): the revoked key would work again (#1499) |
| GET /api/admin/partner-clients/{client_id}/usage | Admin month report |

Reserve rate slot in partner_api_rate before counting trailing 60s window; expire slots at 120s, rejected slot removed; default 30/min. `rate_limit_per_min` 0 is no limit; a client without the field has 30. Before #1499 a stored 0 fell back to 30. Cache-first successful VIN data in outvin_vin_cache, upstream on miss; response whitelabel removes known vendor keys recursively, in lists too. Successful cache hits still billed. partner_api_calls records call_id/status/cost; audit insert in finally is best-effort and can fail independently of response. No consumer idempotency guarantee; GET lookup can bill and call vendor, so do not prefetch or automatically retry. Errors carry fixed wording only: the supplier's name and text stay in our log (#1459). Requests for one VIN at the same moment share one paid call; the others wait up to 60 s, then get 503. A lookup is charged only once its answer is ready to send. A request dropped before that, while it waits for another one's answer or for the supplier, is recorded as 499 at no cost and releases only its own claim; both writes run in a task of their own, because a dropped request is cancelled again at every await. A definite "no data" is remembered for 7 days. An outage is 502 and is never remembered. 400 bad VIN; 404 no data; 429 rate limit; 503 supplier not configured; 502 upstream failure; 500 unexpected. Financial reconciliation should detect absent call records; not guaranteed exactly-once billing.

### CarTrust callback

[cartrust.py](../../backend/routes/cartrust.py). POST /api/kredo/cartrust/callback must reach edge then satisfy callback's own HMAC and timestamp verification; default signature header x-wz-signature, timestamp x-wz-timestamp, max age 900s, max body 1 MiB, max JSON depth 32. Claim delivery identity in durable ledger, lease 120s, keep 2 × max age + 300s, fence application by signed timestamp and lease ownership; duplicate/in-flight handling and retry status determined by route. Download certificate with host/URL validation and 30s timeout; lease margin 20s; certificate retries capped 8. Quarantine/unmatched handling and audit separate. Never relax HMAC verification merely to make origin rollout succeed.

```mermaid
sequenceDiagram
 participant K as Supplier
 participant A as Callback route
 participant D as Delivery ledger
 participant P as Certificate fetch
 K->>A: Signed timestamp and body
 A->>A: Bounds and signature checks
 A->>D: Claim delivery lease
 alt New valid delivery
   A->>P: Validated PDF URL
   A->>D: Fenced application and mark
   A-->>K: Handler response
 else Duplicate or in-flight
   A-->>K: Deduplication or retry response
 end
```

Other integration routes (Kredo, TU, live listings, report suppliers, AI) are listed in canonical API reference; service-specific settings and fallback described in [integration architecture](integrations-architecture.md). Do not equate every external request with a read-only operation.

### Market request processing (#982)

Each source still reads the permitted submission fields and checks access. Approved owner searches keep their existing bookkeeping. A disabled result skips the drive lookup. Overlapping search sources can join an active lookup for the same signed-in user, dealership, submission and catalogue identity. The result disappears when the last caller leaves.

### Vehicle dropdown lists (#1019)

`GET /api/vehicles/options` ([routes/vehicles.py](../../backend/routes/vehicles.py)) needs a sign-in (#1510) and returns the choices left for each field after the filters sent. Postgres groups the rows (`distinct_rows`), so only the distinct combinations leave the database. `derivatives` and `derivative_mm_codes` are empty until a `model` or `derivative` is sent. A derivative name can have another M&M code in another year, so a code is sent only when every matching row has the same one; the name itself is always listed. `count` is the number of catalogue rows that match. Makes and models an admin has hidden are left out for everyone but an admin. Answers are kept in the process until the catalogue or the hidden list changes. Each such change, once committed, clears them and moves a counter; an answer read before the change is returned to its caller but not kept.

## 10. Change polling, health and lifecycle

### Dealer list contract (#914)

`GET /api/auth/me?startup=1` skips dealer profile and cover originals. Omit the flag for ordinary profile reads. Admin startup keeps both images. The routes in `backend/routes/submissions.py` and `backend/routes/cover.py` add a nullable `change_version` to My Valuations, History, Waiting, Given and Declined, including empty pages. Each samples the session before the first list query. A missing field from an earlier release permits display but cannot establish freshness.

`GET /api/cover/mine?all=1&activity=1` selects a compact history page for Home. It keeps the existing agent check, sort order, limit of 200, page and continuation fields. Deleted cars can leave a page empty while `has_more` remains true. Without both flags the original card contract applies. `cover_activity=1` on the dealership's own list adds the event field supplied by #902. The app no longer asks for it (#1444); installed older versions do.

On `GET /api/submissions/my` and `GET /api/trading-desk/receiving`, the optional `Accept: application/json; thumbs=v1` value may end in up to 96 dot-prefixed, lowercase, 32-digit hex keys. Unknown or malformed values keep the original inline response. [Image selection](../../backend/core/list_thumbnails.py) processes up to 4 MiB of inline image text per page, at most 256 KiB each. Every eligible row carries `thumbnail_key`, the first 128 bits of SHA-256 over the user ID, vehicle ID and outgoing image separated by zero bytes. A matching request key changes only the image field to null (`front_photo` on My Valuations or `thumbnail` on Receiving). Null without a key means there is no image. All other images travel as before.

The key cannot select a vehicle, redeem a photo or establish list freshness. Session checks, private no-store responses and pagination remain in force. [Route tests](../../backend/tests_docstore/test_trading_desk.py) cover different dealerships and photo removal. [Synthetic measurements](../../backend/tests_docstore/test_list_thumbnails.py) isolate packing, JSON and gzip costs.

Give Cover also accepts this header on `GET /api/cover/submissions`, `GET /api/cover/mine` for standing covers and `GET /api/cover/declined-submissions` (#1240). [The handlers](../../backend/routes/cover.py) apply it to the final authorised rows after the image checks. A match suppresses only `thumbnail`. Visits, viewed flags, prices and list versions still come from each read. History (`all=1`) remains unchanged.

### Saving a Give Cover search (#1499)

`POST /api/cover/saved-searches` keeps one row per search. When the agent already has a search with the same filters, [the route](../../backend/routes/saved_searches.py) returns that row with its own id, gives it the name and channels just sent and turns its alerts on. The order the makes were picked in doesn't make a different search. The read, the comparison and the write share one lock per person, so a double tap or a second try after a lost answer can't store the search twice. Saving the same search again never meets the limit on saved searches; a new one still does. The request and response shapes are unchanged. `GET` also answers `whatsapp_off`: null when a WhatsApp alert can reach this person, otherwise one sentence for them to read (#1613). It names no setting. `PATCH` changes the name and the channels; a blank name is refused.

### Private vehicle search (#1385)

`POST /api/vehicle-page` is a dealer-only read. Deploy the [route](../../backend/routes/submissions.py) before the new app. Keep the existing GET contracts below for older clients. The [body](../../backend/core/vehicle_page.py) takes `history` (default false), literal `q` (up to 160 characters), inclusive `start`, exclusive `end`, `outcome`, `sort`, `direction` (1 or −1), a nonnegative `offset` and `export`. Normal pages return up to 40 submissions, `limit`, `offset`, `next_offset`, `facets`, `total` and `change_version`. History export pages return up to 500 rows with only CSV inputs and IDs. Invalid sort, outcome, length or offset returns 422. The optional thumbnail header applies only to display rows.

`pictures: false` normally omits each photo (#1459). For the first unsearched In Progress page, `inline_small_page: true` allows up to two rows to include their small `front_photo` values (#1474). History, exports, later pages and lists with more than two results keep their existing behaviour. The API checks dealer membership again and filters links with `listed_photo`. Individual photos above 65,536 characters stay deferred. A deferred row says `thumbnail_pending: true` with `front_photo` null. `GET /api/submissions/photos?ids=...` takes 1 to 12 repeated `ids` and answers `submissions`, each with `id` and `thumbnail`. It is for dealer accounts and uses the same dealership scope as the lists. A photo is image data or an https link to a host in `IMAGE_URL_HOSTS`, else null. A row's `thumbnail_rev`, when it has one, changes when its photo was made again. An ID outside that scope is left out of the answer, the same as one that does not exist. It accepts the `thumbs=v1` image keys. `pictures` defaults to true, so an installed app from before this change still receives photos in the rows. A new app that reaches an older server draws the photos that server sends.

### Dealer lists a page at a time (#1444)

Three more dealer lists use the body and paging of `POST /api/vehicle-page`. Each takes a literal `q`, `offset` and `limit` (1 to 200, 40 when left out) and answers one page with `limit`, `offset`, `next_offset`, `total` and `change_version`. PostgreSQL filters, counts and sorts every row in scope, so a page's counts cover the whole list. Rows come without photos.

| Read | Contract |
| --- | --- |
| `POST /api/vehicle-page` with `current: true` | Get cover's Current valuations: open cars still in the live feed. `sort: "activity"` puts the latest cover activity first. |
| `POST /api/vehicle-page` with `history: true, finished: true` | Valuation History (#1536): the cars that left My Valuations, dated and sorted (`sort: "closed"`) by when their outcome was recorded. Without `finished` the answer is every car, as before, for older apps. `sort: "val"` sorts by My Offer, and the export carries it (#1609, in review). |
| `POST /api/stats/deal-outcomes/page` | One `bucket` of the Deal outcomes report with the report's figures and counts. `sort: "fig"` sorts by My Offer (`dealer_offer_zar`; #1609, in review). `snapshot: true` skips closing long-expired open cars, which a visit does first, as the GET does. The access rules and the 90 days are those of the GET. A car whose no-deal reason is Loaded by mistake is in neither the rows nor the counts of both (#1616). |
| `POST /api/cover/deadlines` | Give cover's Cover deadlines, for cover agents: every cover the caller gave, those closing first at the top. `filter` is `all`, `standing` or `history`. The answer has each filter's count, the figures, the size of each group and `changes_at`, the next moment a car changes group. A cover counts only when its agent and car IDs are plain text and exactly one car has that ID, as in Cover History; the cards apply the same rule again. |
| `POST /api/trading-desk/deadlines` | The same for covers given at the dealership in view, with the trading desk's access checks. |

The session middleware, the read budget and the request trail treat all of them as reads, and search terms stay out of the address. The earlier GETs (`/api/submissions/my`, `/api/stats/deal-outcomes/list`, `/api/trading-desk/deadlines` and `/api/cover/mine?all=1`) answer as before for installed older versions. [Tests](../../backend/tests_docstore/test_list_windows.py) compare every page with the whole list the GET gives, in each order and filter, and add and change cars between two pages.

`GET /api/trading-desk/receiving` keeps its contract. PostgreSQL now finds the order by latest activity, and only the page's cars and covers are read in full.

Since #1544 each Receiving row also carries `open_amounts` (each different price of its open covers with how many covers stand at it, lowest first: `[[400000, 2], [410000, 1]]`), `tu_values_trade`, `tu_values_retail`, `value_estimate` and `open_until`. They belong to the caller's own cars. The trade and retail values are empty when TransUnion's latest answer had no price, and the guide behind an estimate is read on the server and never sent. The Giving list is unchanged and has no `open_amounts`. They come from the reads the route already made: twelve cars went from 11.0 KB to 12.9 KB (1.4 KB to 1.7 KB compressed), and the number of covers at each price adds about 140 bytes to that (10 compressed), with the median answer at about 31 ms before and after on a local database.

### Paged worklists (#586)

| Read | Worklist contract |
| --- | --- |
| `GET /api/submissions/my?worklist=1` | Up to 40 of the newest 1,000 listed cars. Existing access, archive and retraction rules apply before the cap. Home's worklist reads the complete window in small rows (`dashboard=1&pictures=0`). |
| `GET /api/history?worklist=1` | Up to 40 cars from the newest 4,000 in scope. This mode covers All time. Combining it with `q` or `since` returns 422. Retracted cars remain outside the dealer facets. |
| `GET /api/admin/submissions` | Admin permission required. The cockpit uses `bucket` with `limit=40` for the queue. The Home preview adds `recent=1` with `bucket=incoming&limit=4` to rank incoming cars by submission time, falling back to creation time. Counts cover every car and `counts_truncated` is always false (#1444). A read without `limit` still stops at 4,000 cars. |

The [dealer page selector](../../backend/core/dealer_worklist.py) returns `facets` with all, progress, done, nodeal and check counts before the requested `outcome` filter. The filtered count is `total`. Only `next_offset` continues a page. `truncated` indicates a capped source window. The full projections repeat the dealership predicate alongside the chosen IDs. On History and the admin list, `omit_images=1` skips the thumbnail projection for exports. [Integration cases](../../backend/tests_docstore/test_my_submissions_cap.py) check isolation, counts and export behaviour.

[GET /api/changes](../../backend/routes/changes.py) defaults to a JSON snapshot. With `Accept: text/event-stream` a visible client receives the same opaque fields in single-line JSON data frames. The [revision store](../../backend/core/live_changes.py) registers interests before the first snapshot. `dealer_only=1` narrows wakeups to dealership changes, and `activity=1` adds the signed-in activity signal. Each change or 25-second heartbeat rechecks the token and current audience. An absent profile or unavailable version produces a null version. An expired token closes an existing stream. JSON reads still return 401 for invalid tokens. Streams carry no replay log, so every reconnect starts with the current snapshot.

A change to a car tells covering dealers only when a field they can see changed (#1444). My Offer, private notes and bookkeeping tell the car's own dealership and nobody else. News about the caller's own dealership or covers goes out at once. News that concerns everyone online waits a random time, up to 0.1 seconds for each open stream and 20 seconds at most, so hundreds of screens don't reload in the same second. Changes that follow meanwhile are told once. A stream is never silent for more than 30 seconds, and the app gives up on one after 35.

GET /api/operations/live tests process liveness; ready checks startup completed, not draining, writable DB and required users/dealerships/submissions tables. Readiness tests permission through no-row guarded UPDATE rolled back; shared in-flight check and cached result 2s (on the development stage in economy mode a good result is reused for six hours, #1577; never when `APP_STAGE` is production); timeout 2s subject to diagnostic budget. It does not prove every schema migration, vendor, object store or HA writer fence. Startup requires unique indexes; query indexes and performance backfills run in background. Startup migrations advisory-lock serialized; shutdown marks draining first, flushes governance, stops scan writer, cancels and awaits jobs (asking again any still running after 5 s, #1539), closes pool. [ops readiness](../../backend/core/ops_readiness.py), [server.py](../../backend/server.py).

### Dealer request measurements (#990)

The existing opt-in client measurement endpoint accepts four additional fixed targets for Desk access, receiving, giving and Market. The client maps only exact paths after removing any query string. The original body limit, samples, session guard, rate limits and expiry still apply. Unknown routes and arbitrary fields remain excluded.

## 11. Settings and deployment dependencies

Values below are source defaults unless explicitly provider-observed. Railway names-only inventory does not confirm actual values; read [configuration register](configuration-register.md) for complete variable list.

| Setting | Default or observed | Contract |
| --- | --- | --- |
| EXPO_PUBLIC_BACKEND_URL | Vercel name present; actual withheld | Base origin, callers append /api; never secret |
| APP_ENV / APP_STAGE | Names present | Production docs/security behaviour and deployment context |
| TRADEAPP_ORIGIN_MODE | off default; actual withheld | off or enforce; invalid value stops import |
| TRADEAPP_ORIGIN_SECRET | Railway + Worker names observed | Same secret in Railway and Worker; never log or embed client |
| CORS_ALLOWED_ORIGINS | https://www.tradeapp.co.za,https://tradeapp.co.za default | Exact origin list, CSRF check |
| WEB_SESSION_COOKIE | off default | Server cookie toggle |
| EXPO_PUBLIC_WEB_SESSION_COOKIE | false unless literal true | Web transport pair |
| MAX_REQUEST_BYTES | 50,331,648 bytes | Declared request limit |
| MAX_CONCURRENT_REQUESTS | 200 | Per loop admission |
| DB_ACQUIRE_TIMEOUT_S | 10s code default | DB connection acquisition |
| DATABASE_URL / DB_NAME / DB_POOL_SIZE | names present | actual connection and schema settings withheld |
| PHOTO_GRANT_HOURS | 12 | Photo grant lifetime |
| APP_BASE_URL / PUBLIC_BASE_URL / APP_PUBLIC_URL | names present | Generated public URLs; verify effective host separately |
| TRUSTED_PROXY_HOPS | name present | Fallback proxy identity; authenticated edge IP preferred |
| API_RATE_LIMITER | 300/60s v12 observed | Worker IP general |
| AUTH_RATE_LIMITER | 10/60s v12 observed | Classified auth POST |
| SENSITIVE_RATE_LIMITER | 5/60s v12 observed | Classified sensitive POST |
| MEDIA_STORE / R2_* / FIELD_ENCRYPTION_KEY | names present | Storage mode, destination, credentials and file encryption |
| KREDO_CARTRUST_MAX_AGE_SECONDS | 900 | Callback freshness |
| KREDO_CARTRUST_HMAC_HEADER / TIMESTAMP_HEADER | x-wz-signature / x-wz-timestamp | callback header names (full second variable KREDO_CARTRUST_TIMESTAMP_HEADER) |

Railway service one replica, configured readiness path /api/operations/ready, timeout 300s; application readiness diagnostic timeout 2s is different. Cloudflare v12 source inspected; application origin mode, deployed frontend backend URL, cookie mode and exact API deployment revision not freshly checked. No guarantee that direct origin protection follows from binding presence.

## 12. Operational troubleshooting and contract acceptance

| Symptom | Triage and next action |
| --- | --- |
| API HTML instead of JSON | Inspect exact path/base URL, Worker route branch, static web Worker response and content type; wrong frontend route is not API success |
| 403 before route | Check Worker screening, Railway origin gate, CSRF/CORS, account and tenant; edge response versus app request ID |
| 401 after switch | Check captured generation, current session epoch, factor requirement; stale request must not sign out new session |
| 429 | Identify Worker category or app security/partner limit, respect Retry-After; NAT can share visitor IP budget |
| 503 busy | Distinguish edge missing limiter/secret, admission and pool/lock/statement timeout; check readiness, metrics and DB pool. A failed readiness check logs which part failed, under `readiness` (#1576) |
| Slow home/list | Check endpoint template timing, payload size, media projections, DB warm state, client reload behaviour; do not cache private API globally |
| Duplicate submission after network loss | Reconcile prior dealer/key before retry; confirm unique index; preserve original key |
| Missing callback | Check signed timestamp, origin delivery route, ledger lease, vendor retry and certificate fetch; do not disable authentication |
| Media unavailable | Check authorization, grant expiration, object references and encryption key, R2 endpoint/jurisdiction; do not make bucket public |
| Partner usage mismatch | Reconcile call_id and partner_api_calls; inspect best-effort log failures; don't replay billable GET blindly |

### Acceptance checklist for future route changes (required review proposal)

1. State exact method/path, version, caller, dependency and object-level permission, including acting scope and side effects.
2. Specify request/response model and examples with synthetic data, validation limits and every documented error; test response privacy for every caller type.
3. State transaction boundaries, deduplication key scope, race handling, supplier retry semantics, cancellation and outcome reconciliation.
4. Document pagination/limits, projection, query indexes, media/binary streaming and cache policy. Test first/last/empty pages and scope changes.
5. Cover invalid token, revoked account, cross-tenant ID, group-all write, step-up, feature off, bad schema and dependency unavailable; test concurrency and retry for mutation.
6. Regenerate API_REFERENCE.md, inspect schema diff, maintain compatibility with old native and PWA builds, update frontend callers and integration guidance.
7. Verify CI, deployment revision, edge route, positive and negative public probes and direct-origin policy. Record evidence date and rollback conditions.
8. Update this architecture and the affected domain references; no secret values or live user records.

Proposed: version explicit public breaking changes, retain compatibility window and consumer inventory; contract tests for response field removal/types, limit change and idempotency; generated OpenAPI snapshot reviewed in CI. Existing reference-generation check does not prove these protections. See [testing](testing-and-quality.md), [workflow](workflow-architecture.md), [performance](performance-architecture.md), [DR](disaster-recovery.md).

## 13. Known gaps requiring engineering review

- Generated reference header points to /docs rather than /api/docs.
- Minimum access labels are not complete endpoint authorization evidence; manually checked /changes may be labeled no session.
- Best-effort partner usage ledger noted in code inspection; not fixed in docs-only PR. The unlimited rate setting works since #1499.
- Submission duplicate return scope and different-content key reuse require focused tests.
- API response cache policy differs between origin's reviewed private exceptions and edge's blanket no-store.
- No live contract probe, CI execution, OpenAPI schema extraction, complete per-endpoint payload review or load test in this pass. Future change must test against actual deployed revision.

## Dedicated module contracts

[Public valuation](public-valuation-architecture.md); [Scan routes](licence-disc-scanning-architecture.md); [Rewards](rewards-architecture.md); [Advertising](advertising-architecture.md); [AI](ai-processing-architecture.md). See these source-depth references for module-specific configuration, state, APIs, concurrency and acceptance conditions.

## Dealer Home activity (#811)

The signed-in `GET /api/dealer/recent-submissions-ticker` in `backend/routes/submissions.py` accepts
`today=true`. It returns the SAST date in `day`, up to 50 `entries` and the platform-wide count of covers
created since local midnight in `covers_today`. Each source is filtered through the request time before
limiting. Legacy submissions without a creation timestamp use `submitted_at`. Drafts, retractions and
deleted public enquiries are excluded. Callers omitting the flag still receive the entries-only envelope.

Only in-scope dealer submissions or those viewed by an admin can include a `submission_id` in today's feed.
Other dealers' entries use synthetic identifiers, anonymous labels and hourly timestamps. Public enquiries
have no lead link and also use hourly timestamps. Sorting precedes rounding. The response includes
`server_time` and a `change_version` matching the signed-in `/api/changes` field `activity_version`.
The process shares one projected read per SAST day and signal for up to a minute on demand.
Each request applies its own visibility rules after the read. Every entry has a `derivative`, empty when the car has
none, for other dealers' cars and public enquiries too (owner, 25 December 2026, #1552). It was withheld before,
because it makes a car easier to recognise. See `backend/tests_docstore/test_tenancy.py` for scope and day-boundary coverage.

### Dealer Home analytics (#941)

`GET /api/dealer/home-analytics?months_back=0` requires an authenticated dealer. The server
derives [My Valuations scope](../../backend/routes/submissions.py) from the session. Offsets
0 through 5 select a SAST calendar month. The [summary](../../backend/services/home_analytics.py)
returns the SAST day, month, current and previous periods, today's revisions and this month's
five most requested makes. The selected period includes scoped vehicle headings, references
and outcome dates and kinds for completed deals. No buyer identities or contact data are required.
For offset zero, a complete response also includes `current.earlier_deals`. These rows have the
same fields as `current.deals` and cover the interval from midnight SAST 29 days ago up to
the start of this month, excluding that boundary. The list is empty on the 30th and 31st.
Both lists use the same scoped query. Only calendar-month deals contribute to the monthly metrics.
Revision rows contain the owned vehicle, time and amounts. Only aggregate make names and counts
cross dealerships. A missing session returns 401, a non-dealer 403 and an invalid offset 422.

The response includes the pre-read `change_version`. Compare it with `dealer_version` from
`/api/changes` for the same session. It excludes queue and vehicle-view changes while retaining
writes that affect the dealer's own submissions and covers.

Both direct reads and shared rollups accept 20,000 scoped vehicle candidates. The direct
placement budget is 25,000 and the rollup budget is 50,000. Both check at most 25,000
revision candidates. The [metric reader](../../backend/services/home_analytics.py)
projects fixed fields in PostgreSQL and rechecks visibility in the API. Unusual records
fall back to the ordinary document reader. When dealer limits are exceeded, `partial`
replaces the period and revision results.
`revisions_partial` indicates a lower bound on confirmed changes. A null make list means the
ranking cannot be established. See [route tests](../../backend/tests_docstore/test_home_analytics.py).

## Vehicle condition inputs (#965, #1012, #1033)

[The submission model](../../backend/models/submission.py) validates eight Detailing keys on submission and condition updates. `detail_other` requires state `Other` and a nonblank `other` value at final save. The other seven services use `Required`. Optional `note` takes one line up to 120 characters. A private note edit alone updates the audit trail and `condition_revision` without rebuilding recon, changing `cover_revision`, notifying covering dealers or relisting the vehicle. A material change in the same PATCH still follows the cover confirmation rules. The model rejects an extra `detail_valet` alongside a manual Valet line. The [condition route](../../backend/routes/submission_condition.py) checks the same constraint against retained lines under the existing revision lock.

Each of the 52 part IDs accepts `Other` alone or alongside its presets. Send the `other` description on the same item, one printable line up to 120 characters. Drafts may omit unfinished text. Final submissions and condition edits reject blank descriptions, mismatched fields and invalid measurements with 422. Only tyre IDs accept `tread_mm` from 0 to 50 in tenths. Mechanical `No issues found` is exclusive and cannot have a cost.

Submission, draft and condition writes accept one row per panel. Optional `recon_zar` holds whole rand from 0 to 10,000,000. Zero or omission removes the charge. Historical `microns` remain a separate measurement. The API normalises known `state` and `additional_states` choices into the fixed display order, promoting an extra if an older client clears the primary and removing duplicates. Unknown values and invalid types return 422. Panel costs generate linked recon rows. A condition PATCH that omits `marked_panels` preserves the stored panel prices even if an older editor changes or drops linked rows. Other valid changes still save. A request that sends both `marked_panels` and edits to linked rows returns 422.

On submission, draft save and PATCH to `/api/submissions/{id}/condition`, each `marked_panels` ID accepts the conditions listed in `PART_STATES`. The API retains the old glass choices for existing records. A photo-only edit sends the revision, current marks and only the new `panel_photos` slots. A slot is the part ID, the ID with `__2`, or the ID with `__3`. Unknown slots and unmarked parts return 422. A stale revision or occupied slot returns 409. The owner snapshot returns `panel_photo_ids`. GET `/api/submissions/{id}/panel-photos` returns private signed links with optional `panel_captures` metadata.

### The four area ratings (#1037)

`PATCH /api/submissions/{sub_id}/condition` also accepts `mechanical_condition`, `cosmetic_condition`, `interior_condition` and `history_condition`, each a whole number from 1 to 10. A null, a string or a boolean gets 422. A vehicle submitted unseen holds placeholder ratings, so a rating edit on it gets 422. The same revision, cover confirmation and ownership checks apply as for `overall_condition`. GET returns the four ratings and `unseen`. An older app that sends only the overall word leaves the ratings as they are.

## Regional access and directory reads

[Regional routes](../../backend/routes/regional_managers.py) return private pages of live dealerships and group membership. Only admins may replace assignments. The request carries the current scope_version. A stale edit returns 409 and the client must reload. Session restoration includes a count for regional users.

GET /api/admin/dealer-groups/{group_id}/reporting-impact previews membership removal using repeated removed parameters. Omit them for group deletion. The response contains an affected count and a fingerprint for the confirmation query parameter on PATCH or DELETE. A stale fingerprint or missing confirmation when reporting is affected returns 409.

Creating, changing or deleting a group, and restoring one from the trash, also answer `billing`: plain sentences on what changed for billing, empty (left out on a restore) when nothing did or billing is off. A change that would put a payer on higher prices is refused with 409. Only a dealership being added has to be active. See [billing](billing.md#when-a-dealer-group-changes-1499) (#1499).

## Dealer management centre

Applications page newest first. One whose email already has an account carries `has_account: true` and can only be declined; `status=declined` lists the declined ones with `decided_at` and `decline_reason` until their purge date (#1612). The directory orders by case-insensitive name and ID. Treat next_after as opaque. Invalid cursors and searches containing null characters return 422.

[Directory routes](../../backend/routes/regional_managers.py) separate pending applications from dealer lists. Only administrators can see applicants and filter dealerships by archived users. Group search supports paging. The brief dealership response omits billing data and totals.

### One dealership from the directory (#1049)

`GET /api/admin/dealer-directory` accepts an optional `dealership_id` (at most 100 characters). It returns that dealership in the usual shape, or an empty list when it does not exist or is outside the caller's scope. Names repeat, so a search can't be relied on to find a dealership that was just added.

## Regional invitations and account settings

GET /api/admin/access-network searches groups and independent dealerships. GET /api/admin/people accepts group_id, independent_id or unassigned, optional branch_id and view, and returns sites and a sorted page of users. Use role=network without an organisation to find all dealer and regional accounts. Destinations for that result page are loaded in one group lookup. Both are administrator-only. PUT /api/admin/users/{user_id}/regional-scope accepts an optional home object with the dealership ID and previous and desired Manager and Give Cover flags. GET /api/admin/regional-managers/{user_id} supplies assignment labels on demand. PUT /api/admin/regional-managers/{user_id}/status validates the current version and requires recent strong authentication. So does PUT /api/admin/regional-managers/{user_id}/email, which takes email and scope_version, ends the manager's sessions, cancels their unused password links and returns the new address and version (#1611). POST /api/admin/regional-managers/{user_id}/invitation sends the invitation again and returns `invitation_sent` (#1611). It answers 409 once a password is set or while the account is suspended, 429 after three links to the address in an hour, and 503 while email can't be sent. POST /api/admin/regional-managers/preview accepts details=true for a page of matching dealerships and reasons. PATCH /api/admin/users/{user_id}/permissions accepts is_manager and/or is_cover_agent and changes only those sent; it reads the stored flags locked (FOR UPDATE) in the same transaction as the write and its event, so two overlapping changes to one person both stick (#1085). `person_id` returns one person, for a page opened from its own address (#1536).

The [regional manager API](../../backend/routes/regional_managers.py) accepts a group_id, email and two names. The create response reports invitation delivery and never contains the setup link. The admin preview endpoint counts unique live dealerships. Regional sign-out ends all sessions for the caller.

## Regional network performance

[Network performance](../../backend/routes/regional_managers.py) accepts a 30, 60 or 90 day period for administrators and regional managers. A private, uncached response contains the current and previous submission cohorts, active user and dealership counts, and up to 20 dealership summaries. The priced count requires a trade value. Conversion counts explicit decisions only and is null when there are none. Automatic expiries count as unanswered. The report omits turnaround and sold totals. The report stops when the caller disconnects, and one that is ready as the request body arrives is still sent (#1459).

## Opt-in recon photos (#609)

`GET /api/submissions/{id}?light=1&recon_links=1` lets an authorized owner or admin receive signed display links in `photo` and `photos` on eligible recon lines. Older requests and covering dealers keep the existing inline shape. [The photo route](../../backend/routes/submissions.py) checks current scope and the recorded line binding on a recon lookup before a 200 or 304. A missing binding returns 404. An absent or revoked grant without another session returns 401.

## TransUnion guide month (#1593)

`POST /api/kredo/tu-values` returns `guide`, the month of the TransUnion guide the figures are from, as `"2027-01"`. It is
null on a reused answer from before the month was kept. A request that names `guide_year` and `guide_month` is asked for
that guide as it is. A car carries `tu_values_guide`; covering dealers don't receive it. Only admin screens show either.

For an admin the lookup's reply also has `adjusted` (`trade` and `retail` adjusted for mileage and condition, or null) and `raw`, TransUnion's whole answer; for anyone else `raw` is null (#1595). `GET /api/submissions/{id}` gives an admin `tu_values_adjusted`, `tu_values_raw` and `tu_values_vin_match` (why the M&M code was used, #1596); a dealer receives none of them, there, in a list, on submitting (or a repeated Submit) or after scanning a licence disc.
`GET /api/admin/submissions/counts` returns `tu_guide`: `month`, `found_at` (null when it is simply the calendar month's)
and `checked_at`. Submitting with a quote from an older guide than the one in use answers 409, like any other stale quote.

## TransUnion values reply (#1013)

`POST /api/kredo/tu-values` returns `trade` and `retail` from one pair of figures in the reply: the normal prices, or TransUnion's own estimated
prices when both normal ones are 0. Both are null only when the reply has neither pair. The fields and their types are
unchanged. See [the lookup route](../../backend/routes/market_values.py).

The car form (`submission_id`) also returns `value_estimate`: the estimate dealers see, worked out from the car as it is
after this answer, for a fresh or a reused answer, or null when TransUnion's value stands (#1126). It is the same
`core.value_estimate.estimate` the car read gives, from one small projected read of the car, so a screen needn't read
the car again (that read can start the market guide's own supplier fetch). The direct form is unchanged.

The direct form also accepts an optional `mm_code`: the car's M&M code, used only when TransUnion finds no car for the VIN
(#1120) or matches it to another variant (#1591). The car form takes the car's own code. In the second case the prices
are those of the car's own code, or null, never the other variant's, and `vin_vehicle` says what the VIN was matched to:
`{mm_code, name}`, `name` null when the catalogue doesn't hold it. `vin_vehicle` is null otherwise. A quote from the VIN's
own answer is refused on submission for a car with another code. The car form replies 409
("details changed") when the car's code changes while its lookup waits or runs. A reply asked by the code whose
returned `mm_code` is another code, or none, comes back with no prices, no `mm_code` and `raw` null; a quote from
it is refused on submission ("TransUnion valued a different vehicle"). Every reply, fresh or reused, carries
`mm_used`: the code the answer was asked by, or null for the VIN. A reused answer or quote stored before that was
recorded leaves `mm_used` out, so it reads as unknown (#1182). A car's record keeps `tu_values_found_by`
(`mm_code` or `vin`) with its last good valuation, set on submission from the accepted quote and on each priced
lookup; a car valued earlier has no such field. Submission also sets `price_found_by`, how the quote behind the
car's set valuation (`price`) was found; a later lookup never changes it (#1182).

## Notification cockpit routes (#866, stage 1)

`backend/notifications/admin.py` adds `/api/admin/notifications/*`, mounted on the app beside the staff routes. Every route needs an admin. A route that changes something also needs a passkey or authenticator sign-in within 10 minutes. Without it, the route answers 403 `{"step_up": "mfa"}`.

| Route | Contract |
|---|---|
| `GET /settings` | Revision, pause, channel switches, and each provider's source, state, health and public fields. Never a secret, its length or its sealed form. |
| `PATCH /settings` | `revision` plus any of `dispatch_paused`, `channels` and `sources` (`cockpit` or `environment`). A stale revision is 409. A channel can't be switched on until its provider is usable and not suspended (422). Switching to the Railway variables needs a complete set. |
| `PUT /providers/smtp/credentials`, `PUT /providers/bulksms/credentials` | The provider checks the values by signing in without sending; a failure is 422 with a fixed `code` and nothing is saved. A blank password or secret keeps the installed cockpit value. Unknown fields are 422. |
| `DELETE /providers/{provider}/credentials?revision=N` | Removes the values and switches the channel off. |
| `POST /providers/{provider}/check` | Signs in without sending, and records health. A passing check releases messages that were waiting on a suspension. |
| `POST /providers/{provider}/test` | `{"request_id": uuid}`. Sends one fixed message to the admin's own address or number. Repeating a request id returns the same delivery. The limit is five an hour per admin (429). |
| `GET /deliveries`, `GET /deliveries/{id}` | The log, newest first, 50 rows. It uses an opaque keyset cursor tied to its filters (`channel`, `status`, `event`). The list omits each row's history; the detail view includes it. |

Every change is written in the same transaction as its audit event (`notifications.*`). Error text is fixed per code, so no server reply reaches a response.

## Confirming cover expiry on an inspection edit (#873)

A material `PATCH /api/submissions/{sub_id}/condition` with active covers returns HTTP 409 with
`detail.code = confirm_cover_cancellation`, a count and an opaque token before saving. On approval
send the same patch and revision with `confirm_covers` set to that token. A new or repriced cover
requires fresh consent. A stale inspection revision requires reading the condition again. The app itself no longer calls
this route: its last screen for it left with #1499, and a dealer edits a vehicle by sending it again. Success includes
the cancelled cover IDs and new feed deadline. When placing a cover, echo `cover_revision` from
`GET /api/cover/submissions/{sub_id}` on the cover POST. A stale page receives HTTP 409.
[API tests](../../backend/tests_docstore/test_submission_condition.py) cover changed prices, audit rollback and renewal.

## First offer from a Trust Report (#1024)

The builder sends `offer_if_absent: true` with a positive `dealer_offer_zar` to the existing
[deal PATCH](../../backend/routes/submission_edits.py). Under the deal lock, the server checks the
saved offer, including R0 and a legacy top-level price when the nested offer is null. Only positive amounts can appear in the report. An explicit price change or clear retires the legacy field in the same write. HTTP 409 means another
offer already exists. That request leaves the price and offer history intact. The vehicle page
uses the existing manager edit path. The [concurrency test](../../backend/tests_docstore/test_buy_in_lock.py)
checks two simultaneous first offers and a later negotiated change.

## Operations reads (#1043)

All routes below require an administrator and responses use private, no-store caching. No dealership identifier or arbitrary provider address is accepted. The generated [API inventory](../../API_REFERENCE.md) includes the new edge read.

| GET under `/api/operations` | Contract |
|---|---|
| `snapshot` | Optional `workflows=true` adds completed 15-minute comparisons. Optional `topology_minutes` from 1 to 15 adds catalogue, measured edges, instance and matching traffic series to the existing collection. Unless requested, these sections are absent. Operator-only fields include configuration checks and enabled Home samples. |
| `edge` | Server-scoped Worker totals and p99 CPU, or a bounded status. A disconnected integration is a successful status response with no figures. |
| `endpoints` | `series_only=true` with `key` omits repeated route rows. Existing requests retain the route inventory. Instance identifies the server for each response. |
| `flows` and `topology` | Existing callers retain the standalone reads. Flow series distinguish 5xx from refused and throttled calls. Storage SDK is a separate destination. |
| `incidents` | Open or resolved keyset pages retain acknowledgement and delivery evidence. Use both fields in `next` for the next page. |

The server remains authoritative for `POST /api/operations/incidents/acknowledge`. The client now sends the required `note` alongside `incident_id`. The existing retirement endpoints keep the separate `reason` contract.

## Regional managers' car reads (#1054)

| Read | Answer |
| --- | --- |
| `GET /api/admin/dealer-directory/cars` | `dealership_id`, `days` (30, 60 or 90), `outcome` (`all`, `deal`, `none`, `open`) and `offset`. Returns `cars` (50 at most, newest first) and `next_offset`, which is null on the last page. |
| `GET /api/admin/dealer-directory/car-photos` | 1 to 12 repeated `ids`. Returns `submissions`, each with `id` and `thumbnail` (#1444). |
| `GET /api/admin/dealer-directory/car` | `id`. Returns `car` (allowlisted fields, signed photo links and the outcome) and `covers` (100 at most: dealership, amount, status, time and which one bought the car). |

All are for regional managers only. The list and the car answer 404 outside their assigned dealerships, and the photo read leaves such a car out. All are sent with `Cache-Control: private, no-store`. The list decides which cars are in the period with the regional report's own rules and date expression ([regional.py](../../backend/core/regional.py): not a draft, replaced, deleted or loaded by mistake (#1616); `created_at`, else `submitted_at`, read as an instant with its offset; from the start of the period up to now), so the numbers on the two screens agree for legacy, offset and future-dated records too. Only then are the fifty cars of the page read, and only the fields it shows; photos are links, and no supplier is called. Each cover's dealership is the one recorded with the offer (`agent_dealership_id`); only an older offer without one falls back to where its agent is now. The [tenancy reference](tenancy-architecture.md) has the access rules.
## Operations wall read contracts (#1050)

Both options below are opt-in on existing admin GET routes. Keep the normal session and private, no-store response policy. Other consumers retain their existing response shape.

- [`/api/operations/snapshot?wall=true`](../../backend/routes/operations.py) fixes the topology and provider window at five minutes. `topology.traffic.series.api` contains up to 15 one-minute buckets including the current minute. The request omits top-level `endpoints` and `flows`, projects shared instances to ID, observation time and staleness, and suppresses client performance rows. The normal security-operator and sampling rules still apply to Home measurements. Add `workflows=true` for completed-minute comparisons. All sections refer to the same collection and server.
- [`/api/operations/database?summary=true`](../../backend/routes/operations_insights.py) returns connections, waiting locks, cache hit ratio, deadlocks, size, completeness and cache age. It uses the same diagnostic lock, deadline and cache as the full response. Projection saves transfer and excludes the query and table inventory. A cache miss still runs the underlying diagnostics.

[Contract tests](../../backend/tests_docstore/test_operations_insights.py) cover the two windows and response projections. The wall adds no write endpoint. Acknowledgements use the existing authenticated action.

## Inbound traffic contract (#1050)

The admin snapshot exposes `topology.traffic.sources` when the topology is requested. The [flows route](../../backend/routes/operations_insights.py) exposes the same `sources` field. Each of `web`, `mobile` and `webhooks` carries requests, requests per minute, HTTP 4xx and 5xx counts, p95 in milliseconds, completeness, status and the last observed UTC time on the current process. Request counts in `history` align by index with `series.api`. A null bucket marks an unknown minute. The wall uses five minutes for totals and fifteen buckets for history. Mobile and webhook breakdowns split the same totals by platform or registered callback. Duplicates are a subset of attempts. Webhook rows also return `unverified_4xx`, a subset of `client_errors`. Subtract that count from both attempts and total HTTP errors to calculate the delivery failure rate. If no attempts remain, show a dash. The API applies the same exclusion to p95 and status.

Optional Home samples appear only on eligible security-operator snapshots while client sampling is enabled. Clients tolerate a missing source map during rollout. The API total also includes preflights, unmatched requests and unclassified clients. See [source tests](../../backend/tests_docstore/test_ops_inbound.py).

## The car's own province (#1558)

`POST /api/submissions` and `POST /api/submissions/{id}/resubmit` accept an optional `province`, one of the nine South African provinces spelled as in [models/registration.py](../../backend/models/registration.py). Anything else returns 422. A new car sent without it, or with `null`, has its dealership's province. An edited car sent without it keeps the one it had, because an app from before this change doesn't know the field; `null` sets it back to the dealership's. With an `Idempotency-Key`, leaving it out and sending `null` are different edits: the same key with the other one returns 409.

Answers keep the name older apps know, `dealership_province`: the province picked for the car, or its dealership's. That holds for `GET /api/submissions/{id}`, `GET /api/cover/submissions/{id}`, the Give cover lists, their `prov` filter and list of provinces, and the search in cover deadlines. The dealership's own record never changes.

## Days in the live feed (#1063)

`POST /api/submissions` and `POST /api/submissions/{id}/resubmit` accept an optional `feed_days`, a whole JSON number from 1 to 30. Anything else, such as `true`, `"7"` or `7.0`, returns 422. When it is missing, a new car gets 14 and a re-submitted one keeps the original's. Responses keep `feed_until` as the date to show. On `GET /api/admin/dealer-rating`, cars now fall due when their own time in the feed ends, and `due_by` is the time of the read. `GET /api/app-config` reports `features.feed_days: true`. It is not a switch: it tells the app that this server keeps a car's own days.
## Security wall and frozen replay (#1053)

An administrator reads `GET /api/operations/security/wall` for the most recent 900 seconds. The optional `replay=true` query returns a fixed 24-hour history without current configuration or actionable finding IDs. Both are private, non-cacheable reads. Per-source status accompanies time-bounded masked records, even if the optional edge connection is missing. The route accepts no caller-supplied zone, hostname, time range or SQL filters. The existing finding acknowledgement remains the only write exposed through the wall.

See the [Security NOC implementation and activation guide](../modules/security-noc.md). Hosted verification remains open under #1057.

## Operations traffic details (#1060)

### Postmark readings (#1141)

Scoped revision 2, 15 December 2026, based on `4490e8f` plus the changes for #1141. The existing admin flows and topology responses use two additional fixed keys, `Postmark` for submission attempts and `Postmark check` for server access checks. Only the send row includes `message_refusals`, a count of HTTP 422 responses with message error codes 300, 402, 403 or 406. These contribute to `requests` and `client_errors` and are excluded from `failures`. Accepted submissions equal `requests - failures - message_refusals`. Account errors and unrecognised replies remain failures. A malformed success reply adds a failure without adding an HTTP server error. Only validated acknowledgements advance `provider_last_success.Postmark`. A successful connection check alone leaves the Email node unknown in the absence of other evidence. The five-minute wall uses the same rows and series. No new endpoint, access scope or recipient fields.

### Route and gateway measurements

Unmatched API requests remain in the overall endpoint meter under `(unmatched)` and are excluded from classified web traffic. The flows response groups outbound requests by product for display. The background collector groups them by host provider for alert evaluation. HTTP 401 responses from Kredo count against Kredo even on product paths.

In the admin snapshot and flows response, `traffic.sources.web.slowest_routes` lists up to five distinct routes ordered by their maximum duration in the requested window. Each entry carries `route` (method and registered template), `peak_ms`, HTTP `status` and UTC `at` for that same request. The [inbound meter](../../backend/core/ops_inbound.py) excludes raw paths, IDs, query strings, headers and bodies. A route peak can be available before there are enough samples for p95.

The [topology builder](../../backend/routes/operations_insights.py) can mark an inbound node and its reading with `latency_only`. The existing `status` value and severity colours stay intact. A grouped reading can include `worst_peer_p95_ms` when the slowest platform or webhook exceeds the combined p95. The separate `traffic.provider_last_success` object maps known provider names to UTC strings on this instance. Clients can omit all these details when the server lacks the fields.

## Billing wall API (#1066)

The admin-only `GET /api/operations/billing/wall` accepts `months_ago` from 0 to 11 and optional `details`. The default returns aggregates including a distinct count of conflicted payers. An explicit detail read adds the register, where affected payers have conflict reasons. Disabled billing returns only the off state and SAST date. The endpoint uses private no-store responses and returns 503 on an incomplete required reading. See the [Billing NOC reference](../modules/billing-noc.md) for the detailed contract.

## One dealer for the Accounts person page (#1086)

The admin-only `GET /api/admin/dealers/{dealer_id}/summary` in [admin_dealers.py](../../backend/routes/admin_dealers.py) returns one dealer in the shape of a `GET /api/admin/dealers` row: name, email, phone, job title, company details, dealership, created, active, archived, Manager and Give Cover flags, `has_photos` and the lifetime submission count across every dealership. It reads one user row with a projection trimmed in Postgres, one submission count, one dealership row and one photo-manifest row. It carries no photo payload, ID numbers, referrer or reward balance. A missing account or a non-dealer returns 404. Opening it records a `viewed.user_details` entry, at most one per admin and person per repeat window. The [person page](../../mobile/src/features/admin-users/PersonPage.tsx) uses it instead of reading the person's whole dealership roster, which was capped at 2,000 newest accounts. The page offers its actions only while a current read shows the person at the dealership the admin opened; a moved or removed person, or a failed read, disables them. Rollout: only the route's own 404 (`"Dealer not found"`) is shown as a removed person. A server without the route answers the framework's `"Not Found"`, which the page shows as a failed read, so a web build that reaches an older API never claims the person left. Deploy the API first; rolling back, roll back the web build first.

## Title holders in ownership callbacks (#1087)

The ownership report callback (`POST /api/kredo/cartrust/callback`) is unchanged in shape. A later delivery to an already completed report that carries title holders but lists no owner no longer writes ownership itself: its ownership fields are left out, the report is unstamped, and the background worker derives it with the stored summary in hand, keeping the owners on record and adding the title holders. Ownership responses for dealers carry each timeline row's `role` (`owner` or `title_holder`).

## The Trust Report's picked reports (#1479)

Both routes are for the car's own dealership and are checked with `owns`.

- **`GET /api/submissions/{id}/trust-report/sections`** is a status read. It returns `{"sections": [{"code", "label", "detail", "state", "reason"?}], "arriving": bool}`.
  - `code` is one of `accident`, `tyres`, `ownership`, `spec`, `finance` or `service`.
  - `state` is `included`, `arriving`, `available` or `unavailable`. The tyres and recall analysis goes back to `available` when the car's details change after it was made, because the PDF no longer prints it. Picking it again has it remade, without a second charge.
  - `arriving` says whether the PDF is waiting, by the same rule as the PDF route. An ownership order that is never answered stops holding it when its wait ends. Its row reads `arriving` until the server takes a new order for it, 24 hours after the first one, and then `available` (#1499).
  - It never orders, charges or shows a price.
- **`POST`** on the same path takes `{"sections": [codes]}`. An unknown code returns 422. It returns the same view with `"errors": {code: message}`.
  - It refuses admins with 403 and is blocked while the dealership is on hold.
  - Each code goes through its report's existing order route and claim on the server, or reuses what the car has. One request per car runs at a time; a second gets 409.
  - The messages are the dealer's words, never a supplier's text: "No records were found for this car. Nothing was charged.", "This report isn't available right now. Nothing was charged.", or the reason the report is unavailable.
- **`POST /api/kredo/cartrust/order`** is unchanged. Its record now carries `sections` (`["ownership"]` from the car's page). For a car that holds the report as finance history alone, it opens the held report and charges it, with no supplier call. While such an order is still being placed, it returns 409.
- **`POST /api/kredo/vin-history`** holds a claim per car while it pays, so the car's page and the pick list never pay twice. A second request meanwhile gets 409, and an answer stored a moment ago is returned without paying. `submission_id` is required for everyone, an admin too. Without it the answer is 400 and no supplier is called (#1512). The VIN looked up is always the car's own, because every report on the car prints the stored history. A request may leave `vin` out; one that names another VIN gets 400 and no supplier is called (#1509). `refresh: true` pays again only when `seen` holds the `cached_at` of the answer it replaces and that answer is a day old or more (`REFRESH_AFTER`). Otherwise the stored answer is returned. An admin, and a request with `cache_only`, gets the stored answer or `result: null`, and never causes a call.
- **`GET /api/kredo/cartrust/status/{id}`** answers a dealer `not_ordered`, and the ownership PDF returns 404, while the report is bought as finance history alone. Bought as the ownership report alone, this answer, the car's own detail and the ownership PDF leave out the title holders and financial interest. In the PDF, owner rows are read before headings, so a bold cell in the middle of a row never starts a section of its own. A section of the supplier's report then prints only the lines recognised as something other than finance when it mentions finance, when it lists owners in a report that mentions finance anywhere, when a title holder's row may have been cut by a bold cell read as the next heading, or when it has an owner row that doesn't add up. Those lines are complete owner rows (one broken over several lines is put back together first), labelled fields, vehicle fields and column headers. Any other line there is left out, because it may be part of the finance house's name. Under a heading that is itself about finance, which may be only a bold cell of the title holder's row, complete owner rows and the vehicle's own fields stay and nothing else does. The pick list offers Finance history separately.
- **`POST /api/submissions/{id}/tyre-estimate`** and **`/vehicle-insights`** answer a dealer 403 while billing is on. They charge nothing, and the app calls them from the admin page only.
- **The Trust Report PDF routes** also return 409 while a picked tyres and recall analysis is still being made. See [the reporting reference](reporting-architecture.md#the-trust-reports-picked-reports-1479).

## Shared valuation links (#1092)

[routes/share_links.py](../../backend/routes/share_links.py) adds four endpoints. Only the first needs a session.

| Endpoint | Who | What it does |
| --- | --- | --- |
| `POST /api/submissions/{id}/share` | The dealer whose dealership loaded the car | Makes a link while the car is in the live feed. Returns `{url, expires_at}`; the URL is `/share#<token>`. 403 for other roles, 404 for another dealership's car, 409 off the feed, 429 past about 200 live links per dealer (a soft cap). |
| `GET /api/share?token=` | Anyone holding the link | The car's rendered fields only (`core/cover_view.for_share`), the sharer's name, dealership and phone, and when the link ends. |
| `GET /api/share/status?token=` | Anyone holding the link | `{expires_at}` only: the small read the open page repeats every minute and when it comes back into view. |
| `GET /api/share/photos/{digest}?token=` | Anyone holding the link | One of the car's own photo display copies, never the licence disc or another car's photo (404). |

Every read answers 410 for no token, an unknown or expired one, or a link whose car has ended: sold, withdrawn, out of the feed, moved to another dealership, or relisted since (a new stay in the feed). The page tells 410 (ended) apart from any other failure (try again). The access log prints the token redacted, and answers are no-store.

## Dealer onboarding commands (#968)

The [application contract](../modules/dealer-onboarding.md) adds POST `/api/access-requests/draft` with four commands. Start returns a new capability. Read, save and discard carry the capability in the JSON body. Save and discard compare the draft revision under the same lock used for final submission. An optional Idempotency-Key `<run>.<number>` lets a save or discard follow the same window's own save whose answer was lost (#1499). A stale command returns 409 and requires a fresh read. Expired or discarded capabilities return 404. Final POST `/api/access-requests` accepts the extended application with its draft token and revision while keeping the original short form valid. Repeated promotion returns the original reference.

Supporting documents (#728): POST `/api/access-requests/draft/documents?kind=…` takes one file as the raw body (not base64 in JSON) with the capability in the `X-Draft-Token` header, which CORS now allows; it answers 201 with the file's listing, 413 over 10 MB, 422 for a refused file, 409 at a limit or once the application is sent, and 503 without R2. POST `/api/access-requests/draft/documents/delete` removes one. Admins read files at GET `/api/admin/onboarding/{id}/documents/{document_id}` and, after acceptance, under `/api/admin/dealerships/{id}/verification-documents`; files go out as attachments with `no-store`.

### Accepting and declining applications (#724)

Two admin-only commands decide an application listed in Cockpit > Accounts > Applications. POST `/api/admin/onboarding/{application_id}/accept` takes `manager`, `cover_agent`, an optional `dealership_id`, and an optional `email` and `dealership` that correct the application's (#1612). It creates the dealership from the application (or uses the named live dealership), creates the dealer account with a generated password, and marks the application `accepted`, in one transaction. It returns the dealership, the user, `welcome_email` and `password`. When notification email is ready (#1130), the same transaction queues a welcome email whose single-use link lets the dealer choose a password, `welcome_email` is true and `password` is null. Otherwise the generated password is returned once. Decline returns `applicant_emailed`, true when a short note to the applicant was queued in the same transaction; it never includes the reason. A dealership name already in use returns 409, with `dealership_id` and `dealership_name` when that dealership can take the person. An email that already has an account returns 409. POST `/api/admin/onboarding/{application_id}/decline` takes a one-line `reason` and creates nothing. Both lock the application first, so a second decision answers 404. POST `/api/admin/onboarding/{application_id}/reopen` puts a declined application back to `new` before its purge date and answers 404 otherwise (#1612). Responses are no-store.

### Needs information and applicant emails (#724, #727)

POST `/api/admin/onboarding/{application_id}/request-info` (admin, full applications only) takes `message` (up to 1,000 characters, plain text), marks the application `needs_info` and returns `status` and `applicant_emailed`; the application stays decidable. The applicant answers through POST `/api/access-requests/reply` (`read` or `send`, with the link's secret as `token`) and adds files through `/api/access-requests/reply/documents` with the secret in `X-Reply-Token`, which CORS now allows. The draft endpoint gains `send_link`, `resume`, `send_code` and `verify_email`. The submission answers the short `AP-` reference and `receipt`. The applications list takes `status` (`new` or `needs_info`) and returns `answered`; the detail read adds `status`, `reference`, `history` and `email_confirmed`. Every response is `no-store`. Details in the [module reference](../modules/dealer-onboarding.md).

## Notification preferences per channel (#1130)

GET and PUT `/api/notifications/preferences` gain two keys, `feed_ending` ("My car is leaving the live feed", email) and `cover_outcome` (the covering dealer's accepted, declined or cancelled emails), both on unless switched off. GET also returns `email`: the separate email switch of each item sent by push and email (today `cover_offer_received`), which follows the push switch until the dealer sets it; each catalogue item names its `channels`, `always` and `linked`. PUT takes `email` beside `preferences`; the save rule is unchanged (only the keys sent, unknown keys and keys without their own email switch ignored), and an older app that sends only `preferences` still works. No cover route changes its request or response: the emails are queued beside the existing pushes.

GET and PUT also return `email_follows` (review of PR 1140): for each email switch, whether the dealer has never set it, so it still moves with the push switch. The app mirrors such a switch when push changes and stops following once the dealer sets the email switch (back to following if that first change fails). From a save's reply it reads only what that save decided, never other switches, since a reply may be older than a save that landed after it. `cover_wanted` is one linked switch for every channel a saved search alerts by (push, email or WhatsApp, as each search is set).

## Notification templates (#1130)

Admin only, under `/api/admin/notifications/templates`. GET lists every editable template with its state (revision, draft saved, live version). GET `/{event}/{channel}` returns one template: its variables, the parts an admin may edit and their limits, the fixed footer, the standard wording, the draft, the published wording and the last 10 published versions. POST `/{event}/{channel}/preview` renders the given parts (or the published wording) with sample values and returns `{problems, rendered}`; it changes nothing. The changes need step-up and the template's `revision` (409 when another admin changed it first), and are audited in the same transaction: PUT `/draft` (`{revision, parts}`), DELETE `/draft?revision=`, POST `/publish` (`{revision}`: the saved draft becomes the next version), POST `/restore` (`{revision, version}`, 0 for the standard wording, into the draft) and POST `/test` (`{request_id, parts}`: to the admin's own address, five tests an hour with the provider test, a repeated `request_id` is the same message). Wording that breaks the rules is refused with 422 `{code: "wording", detail, problems}`. An unknown event, or `admin_test`, is 404.

## Admin car page reads (#1126)

The admin car page uses the existing one-car read (`/api/submissions/{id}?light=1&recon_links=1`), the covers read, and `/api/admin/audit?collection=submissions&entity_id={id}&limit=100` for History. Documents, charges, shares and TransUnion lookups come from `/api/admin/submissions/{id}/records`, read only when the Documents tab opens. The [earlier-valuations route](../../backend/routes/admin_submissions.py) (`vin-history`) now also returns overall condition, accident damage, the TransUnion trade value and price source, and each earlier valuation's highest standing cover (`highest_cover_zar`: not declined or cancelled), so the compare card needs no second read. That figure comes from one read of two cover fields trimmed in Postgres, with no agent-name lookup: for 50 matches with 20 covers each the response fell from 29.4 KB to 9.2 KB (review of PR 1136). The covers read (`/api/submissions/{id}/covers`) lists at most 100 covers: the open ones first, then the accepted one, then the rest, each group highest first, so a sold car's buyer is always listed; its `counts` (`open`, `all`) are for the whole book.

## Ownership in the covering dealer's Trust Report (#1124)

`GET /api/cover/submissions/{sub_id}/trust-report.pdf` keeps its contract (PDF, `no-store`, per-agent stored series). Its content now includes the car's ownership history and ownership report pages, printed as in the loading dealer's copy; see [reporting architecture](reporting-architecture.md). `GET /api/cover/submissions/{id}` still returns only the ownership report's status.

## Secrets register (#1163)

[routes/admin_secrets.py](../../backend/routes/admin_secrets.py) serves the cockpit's register of deployment secrets. Every route needs an admin. None returns or accepts a secret value: the request models have no field for one and refuse unknown fields.

| Route | Purpose |
| --- | --- |
| `GET /api/admin/secrets-register` | The catalogue from [core/secrets_register.py](../../backend/core/secrets_register.py) merged with the recorded details. For each setting it says only whether this server has a value; for a cockpit-installed key, when it was installed. `Cache-Control: private, no-store`. |
| `PUT /api/admin/secrets-register/entries/{entry_id}` | Records the owner, the day the value last changed (`YYYY-MM-DD`, not in the future), where the backup copy is kept and notes. |
| `POST`, `PUT`, `DELETE /api/admin/secrets-register/custom[/{entry_id}]` | Adds, changes or removes an outside account the code does not know about (at most 100). `POST` and `PUT` carry the account and its details (owner, last changed, where the copy is kept, notes) in one body and write both in one transaction, so a refused detail leaves no account behind and the revision unmoved. A name must differ from every catalogue name and every other added entry, ignoring case and outer spaces, on create and on rename; a rename may keep its own name. |

Each write is one request. It carries the register's `revision` as the client read it and gets 409 when another admin saved first; the client must then read the register again and start a new change from the current entry, never resend the old body with the new revision. Other answers: 404 for an unknown entry and 422 for "nothing to change". Text that looks like a key, a token, a connection string with a password or "password: ..." gets 422 with `{"code": "looks_secret", "field": ...}`. Each write and its audit event (`secrets_register.*`) commit in one transaction under the `secrets.register` lock. The writes ask for no step-up, since nothing stored is a credential. The details live in the existing `operations_settings` table. See the [configuration register](configuration-register.md#secrets-register-1163).

## Two-factor test switch: start time per account (#1129)

On a testing server, MFA_TEST_OFF lets the accounts in MFA_TEST_OFF_EMAILS sign in with a password only. Those sessions carry the "tst" method and count only from the time their account was last listed with the switch on. That time is kept per account (a hash of the address, never the address) in the `mfa_test_off` record of `operations_settings` and read at start-up by `load_mfa_test_since`. Adding or removing another account no longer ends anyone else's sessions: before this, any change to the list reset one shared time and signed every tester out (the owner was signed out on development on 15 Dec 2026). Turning the switch on, or listing an account again after it was removed, still starts that account from the restart, so no old session revives; turning it off still ends them all. The single time stored before this carries over when the list is unchanged. The commercial service refuses to start with the switch. Speed and cost: one small read at start-up, as before; nothing per request.

## Restricted standby API (#1158)

[ReadGate](../../backend/core/standby.py) limits the development standby to health checks and five authenticated GET paths. Home analytics, the recent submissions ticker, cover counts and both deal outcome views use the ordinary security middleware and routes. Origin authentication runs first. A new ready challenge header returns a host, revision and nonce bound HMAC only after the writer and schema checks pass. The standby rejects business writes and WebSockets before dispatch. The primary API contract is unchanged.

See [development recovery](../modules/development-recovery.md) for configuration, verification and rollback.

## Backup API boundaries · #1168

The five administrator-only routes under `/api/backups` separate the revision check from the overview and cursor-based journal. The revision check (`GET /api/backups/pulse`) also carries `checks`, each source's last check and last success (#1499). Filtered CSV export is a recorded POST. Only a freshly authenticated security operator can acknowledge, adjust thresholds or request an external action. An accepted submission returns before the provider completes the task. The existing outage route exposes an aggregate only.

[Backup NOC implementation and activation](../modules/backup-noc.md) covers this change against the #1164 base. This is source evidence for the development PR only.

### Independent billing recovery evidence (#1227)

With `APP_STAGE=development` and `BACKUP_BILLING_OFFSITE=enabled`, the [collector](../../backend/core/backup_monitor.py) checks the PostgreSQL and Redis [receipts](../../backend/core/backup_billing.py) separately every 15 minutes. The administrator's [GET /api/backups/overview](../../backend/routes/backup_noc.py) reads the stored result. Opening the map makes no calls to Railway or AWS.

For `sources.billing` and `sources.redis`, `data.offsite` identifies the archive path. A captured archive has a source time (`point`), a completed upload time (`latest`) and a run identifier. A successful isolated restore adds `restored` and aggregate table and row counts or loaded and expired key counts. The original point determines age even after a retest. Optional `native_count` and `native_schedules` describe separate Railway inventory. They cannot establish that an archive restored successfully.

A failed inventory check records a failed copy. A verifier image pull failure reports `stage=prepare` and `status=unavailable`. The journal preserves the capture and records the unavailable test without a restore timestamp. The warning leaves the Operations incident state unchanged. The point's age can still trigger an overdue incident. A decryption or restore failure leaves the captured copy visible alongside a failed restore in the journal. Stable event keys prevent repeat reads from duplicating these events. Missing or invalid receipts cannot establish health. The dashboard reader has no access to billing archive contents.

In this mode the overview returns `actions.retry=false`. A native retry submitted to `POST /api/backups/controls` with fresh evidence fails the integration check with HTTP 403. If the flag has been turned off while the stored reading still identifies an independent archive, the retry guard returns HTTP 409. Wait for fresh native inventory before retrying. See the [recovery runbook](../modules/backup-noc.md) for the isolated restore procedure.

## Scheduler incident identifiers (#1192)

In the Operations snapshot, `services` continues to report overall `background_jobs` coverage. A scheduler failure in `incidents` now uses `job:<id>`. Match it to `jobs[].id` on the reporting instance. Use the incident ID for acknowledgement and history. The previous grouped service can still appear in stored records. Per-job confirmation counters stay in the collector. The response includes job health, previous success and next run without another request.

## Dashboard windows (#1312)

[Cover totals](../../backend/core/deals.py) group only the owner’s already scoped vehicle IDs. The result includes the total number of covers, number open and highest open amount. An unusual ID, status, price or document representation sends the entire calculation through the existing projected document reader. Full activity and sale selection still read individual covers.

For the dealer’s own vehicles, [My Submissions](../../backend/routes/submissions.py) accepts `GET /api/submissions/my?dashboard=1` (#1302). The normal authenticated scope and list version apply. Home receives the usual envelope and ordered rows with vehicle identity, search fields, status, dates, deal outcome and offer inputs, cover counts, highest open amount and feed eligibility. It skips images, estimates, recon detail and agent names. Requests for activity, worklist facets, a limit, a nonzero offset or a specific outcome retain the full contract. An older API safely returns full rows. With `pictures=0` the same small rows also carry a recorded sale's price, `year_of_production` and what a photo needs (`updated_at`, `thumbnail_rev`, `thumbnail_pending`), for Home's worklist (#1444).

[Cover routes](../../backend/routes/cover.py) accept `dashboard=1` on the first ordinary window for `GET /api/cover/submissions` with `worklist=1` and `GET /api/cover/mine`. The client asks for 40 rows. The existing maximum is 60. The compact response has `submissions`, `change_version` and `truncated`. It omits totals, continuation offsets, filter choices, pictures and saved selections. A truncated result is a lower bound. Personalised visits, searches, explicit sorts and subsequent windows keep the full protocol. Old clients omit the flag and old servers return a compatible superset.

Both reads require cover-agent permission. Candidate selection precedes a fresh dealership, offer and deal check. The extra candidate is only a truncation signal. No rejected row is replaced or exposed. [Window tests](../../backend/tests_docstore/test_give_cover_lists.py) compare ordered rows with the ordinary responses and check that anonymous and non-agent access still fail.

#### Scoped totals and previews (#1385)

The optional `totals=1` flag on the plain owner dashboard returns `totals` and a preview of
the 40 newest open vehicles plus up to 25 each for largest gaps, longest waits and imminent
deadlines. IDs are deduplicated and checked again against the caller's scope. The counters
cover all eligible vehicles. The fields are `mine`, `calls`, `hasCover`, `needsCover`,
`mineDue`, `waiting`, `oldest` (milliseconds), `gaps`, `gapTotal` (rand), `open` (still open for
covers) and `listed` (in progress plus cars with an outcome that are not archived yet). More than 20,000
candidate records or uncertain offer totals restore the ordinary bounded contract.

With `totals=1` the plain Waiting dashboard returns `available`, `viewed`, `unseen`,
`queueDue` and `today` (SAST) under `totals`. `available` equals the Waiting tab's
`unfiltered_total` and is the Give Cover tile's figure (#1493). The query uses the same eligible stock for
the counts and ordered keys. Views are limited to this user and visible dealerships.
In either response `truncated` describes the rows. Missing or null totals mean that only
the rows can be used. An unsuccessful membership recheck discards the aggregate.
Filtered and personalised requests keep the existing contract.

## Sign-in and cover list reads (#1196)

[issue_session](../../backend/routes/auth.py) calls clear_sign_in after the final account check. One deletion targets both completed failure buckets and the caller’s own reservation, leaving other pending attempts in place. No client contract changes. [Cover lists](../../backend/routes/cover.py) count offers for the visible submission IDs using the existing string index. Each card still receives open_cover_count, including zero. Missing and null status count as standing, as does active.

## Desktop finding count (#1199)

GET /api/admin/findings/summary?badge=1 uses the same administrator dependency as the full [summary handler](../../backend/routes/governance.py). PostgreSQL counts the open findings and the response contains only the integer open. Omitting badge or passing false retains the detailed breakdown, scan state and coverage. This permits either release order because the previous handler also returned open. Test anonymous, dealer and administrator access with [the badge contract](../../backend/tests_docstore/test_findings_badge.py).

## Market card response (#1203)

The authenticated [listings route](../../backend/routes/live_listings.py) accepts card=1. It applies the same name, year and submission access checks as the full read. On success the response includes comparison metadata and rows containing year, price, match, similar and unconfirmed. Omitting the flag preserves the entire popup response. Disabled and failed results retain their status.

## Staged security wall reads (#1204)

The admin-only [security wall](../../backend/routes/security_ops.py) accepts part=local for masked events, current control readings and a loading status, or part=analytics for provider aggregates only. Each response remains private and no-store. The default full read keeps the existing contract. Combining replay=true with either partial mode returns 422. The live API never accepts a caller-selected timestamp for provider queries.

## Admin database status (#1103)

The admin-only `GET /api/operations/database` details include the migration preparation timestamp, commit, last verification and any recorded refusal. The field is optional during a mixed-version rollout. Its state distinguishes a missing record, unknown reading, prepared, verified, incomplete and blocked. The summary form does not include migration metadata.

### Report PDFs carry no price (#848, in part)

`GET` of an ordered car report's PDF (`routes/vehicle_reports.py`) and of a VIN report's PDF (`routes/vin_reports.py`) return documents with no cost line. `REPORT_PDF_VERSION` is 2026-12-16, so a stored copy made before is rebuilt on its next request (one build, then reused).

### Report answers carry no supplier cost (#1500)

`GET /api/submissions/{id}`, `GET /api/submissions/{id}/reports` and the answer to ordering a car report no longer hold `cost_zar`, what TradeAPP paid the supplier. Orders placed before 23 December 2026 may still store it; the reads leave it out in the database. The app never showed the field.

## VIN match warning (#1044)

`POST /api/vehicles/vin-check` takes `vin`, `make`, `model`, `year_of_production` and `manual_entry` from a signed-in user and answers `{"problems": []}`, or one entry per difference with `field` (`make`, `year` or `model`), `vin_says`, `picked` and `text`. The VIN is in the body so that no access log keeps it. [vin_match.py](../../backend/core/vin_match.py) reads the catalogue and the caller's own TransUnion lookups; it never makes a lookup. The model is compared only with the caller's fresh lookup for the acting dealership that TransUnion answered from the VIN alone: a lookup asked by a vehicle code (`mm_used` set, #1120), one made before that was recorded, or an older one when a newer VIN lookup found no car, gives no model verdict. A lookup log or catalogue read that fails or takes over 3 seconds also gives none; the make and year answers stand and the route still answers 200.

The check is made for the dealership the car is for: the app sends `X-Dealership-Id` as the TransUnion lookup and the submit do (sign-in already refuses a dealership the caller does not act for, and the route checks it against `dealership_scope` again). A caller viewing all dealerships names none and gets no model verdict. At the last check the body also carries the accepted quote as `tu_quote_id`, which is read through the same ownership, dealership and freshness tests as at submit, so the model the dealer is warned about is the one the server records.

`POST /api/submissions` and the re-submit route accept `vin_warning_skipped`, and `vin_check_unavailable` when the app's last check couldn't answer; the mismatch record and its audit entry then say it isn't known whether a warning was shown. The server makes the comparison again itself, so a car is saved whether or not the app sent the flag, and a mismatch is recorded either way. When the request names an accepted TransUnion quote, that quote alone is read for the model.

## Automatic ownership re-order (#1114)

`routes/cartrust_reorder.py` adds no endpoint. A car's ownership report delivered with no ownership section is re-ordered once by the system, from a check job (in the operations console) that reads the open holds that are due; the CarTrust callback only wakes it. POST `/api/kredo/cartrust/order` and the callback keep their contracts. The supplier call moved into `_kredo_order` in `routes/cartrust.py`, which the dealer's order route and the re-order share. A callback is matched to either of the car's two orders (the dealer's and the re-order), each with its own signing order, and an order's late part is no longer discarded when the other order's guid replaced the active one. Standalone VIN orders keep their 30-minute duplicate guard and open on delivery. Vehicle status, cover and PDF reads distinguish first delivery from background ownership enrichment; checks for the latter can resume in a later service window.

## An ownership order without a plate (#1459)

`POST /api/kredo/cartrust/order` keeps its request, response and errors. When the car has no plate and no readable barcode text, the order reads its stored licence disc photo after claiming the order, so two requests cannot both read it. A plate found is saved on the car and sent, unless the disc carries another whole VIN than the car's. Then the answer is 400 asking for the car's own disc, the saved plate stays as it was and the supplier is not called. The automatic re-order takes the same path and ends as failed, for staff. A disc whose VIN could not be read in full gives no verdict, so its plate is used. Without a plate the answer is still 400, asking for a new scan, and the supplier is not called. The log names the car and never the plate. This photo read keeps its time limit even when the limit ends while the read is waiting for its turn (#1456); before, it could wait for the whole provider call.

The same 400 now answers an order whose saved barcode text holds another whole VIN than the car's (#1493). It comes before the photo is read. The car's Registration is then sent only when it isn't in that text, because the app copies it from the scan.

## Reading API latency (#1255)

`GET /api/operations/snapshot?wall=true` adds `sign_in_timings` for security operators. Each phase carries only a fixed key, count and approximate p95 in milliseconds for this server over five minutes. A missing phase has no samples. For the last complete API minute `over_limit` estimates the affected count using the same histogram as p95. `isolated_slow` flags one or two over-limit samples among fewer than 20 calls. Older clients can ignore both fields. The sign-in request and response formats are unchanged.

## Operations console fixes (#96)

Five operator routes let an administrator fix problems from the console. `GET /api/operations/remediation` (admin) lists the kill switches, the operators an incident can go to and the Railway links. `POST /api/operations/switches/{name}`, `POST /api/operations/queries/{pid}/stop` and `POST /api/operations/incidents/assign` need a security operator with a passkey or authenticator-code sign-in in the last 10 minutes (`ops_operator`), re-checked on the actor's locked row, and a reason. `POST /api/operations/security/addresses/{ip}/block` follows the Security console's operator transaction. The block, and the release of an address or an account, reach every server through the shared list when shared limits are on, and a block by hand is kept for a restart (#1499). Each writes its audit record in the same transaction. Contracts: [Operations Control Centre](operations-control-centre.md#fixing-from-the-console-96).

## Sign-in response and phase timings (#1255)

The direct password path in [routes/auth.py](../../backend/routes/auth.py) times the combined reservation and failure cleanup under `release_attempt`. The `audit` phase still records the sign-in before returning. The response keeps the existing field allowlist. When pictures are requested, only the two picture fields from the locked account go to the existing photo resolver. Session restore still reads pictures separately. The startup view for dealers continues to omit both.

## Give cover personalisation (#1159)

The same permission protects `GET /api/cover/preferences/makes`. It returns dealer-visible names in `makes` and up to twelve of those names in `popular` from the cached daily order. No trade volumes, identities or prices are returned. The write endpoint checks canonical make keys against this same list and rejects unavailable selections with HTTP 422. An empty reset or skip bypasses the catalogue read.

[The make action](../../backend/routes/cover.py) uses `PATCH /api/cover/preferences/make` with a current catalogue make and a strict integer vote. Values −1, 1 and 2 set pass, like and favourite. Zero removes only that make. The cover-agent permission is required. Unknown keys, unavailable makes and extra fields return 422. The server locks the signed-in user, reads their current settings, changes one key and returns the complete picks and unchanged learning switch. It accepts no target user or dealership.

`PUT /api/cover/preferences` accepts only the known make, body and mileage keys with integer votes plus an optional Boolean learning setting. Its cover-agent dependency also protects `GET /api/cover/submissions?worklist=1&personal=1`. The server derives the account and dealership scope and reads preferences from a separate row for that user. The response distinguishes null picks from an empty object and marks cars that can take another price with `needs_new_cover: true`. The card's optional `preference_bonus` is a positive aggregate activity score. Home and older callers keep their current contract.

See [Give cover preferences and recommendations](../modules/cover-picks.md) for the contract, ordering, test coverage and rollback.

## Small fixes, 16 December 2026

- `PATCH /api/admin/users/{id}/permissions` accepts only JSON `true` or `false` for `is_manager` and `is_cover_agent`; a string, number or null is refused with 400 and changes nothing (#1089).
- `GET /api/app-config` `features` carries `billing` (true when the billing module is installed). Managers' apps skip `GET /api/billing/account` when it is false (#924).
- `GET /api/admin/audit/events` lists retired events (`submission.priced`, `submission.repriced`, `cover.expired`) after the live ones in their group, with `retired: true` (#638).
- `GET /api/notifications/preferences` no longer offers `vehicle_priced`, which had no sender (#1075).

## Cockpit writes and month labels (#1499)

- [`PATCH /api/admin/dealerships/{id}`](../../backend/routes/admin_dealers.py): an empty string clears `province` (#1612), `company_reg_no`, `vat_no` and the accounts contact's name, phone and email. `null`, or leaving a field out, still means "not changed", so an older form can't wipe a dealership's details. The cockpit sends only the boxes that changed. `POST /api/admin/dealerships` takes an empty `province` as none.
- [`PATCH /api/my-dealership`](../../backend/routes/account.py) with a different `address` removes the stored `address_lines`, as the cockpit's one-line change does, so the admin form never shows the old address (#1612).
- `POST /api/admin/dealers/{id}/move` takes `dealership_id` and `from_dealership_id` (where the admin's page showed the person; left out for someone without one). It answers the new `dealership`, `links_removed` and `drafts_trashed`; 400 for the same dealership, 404 for anyone but a dealer, and 409 with the reason when the move is refused. See [tenancy](tenancy-architecture.md#moving-a-person-to-another-dealership-1612) (#1612).
- [`PATCH /api/admin/makes-catalogue`](../../backend/routes/vehicles.py) takes `changes`, a list of `{make, model?, enabled}`; without `model` it is the whole make. The server applies them to the stored settings under one lock, so two admins or two quick ticks never undo each other. The answer holds everything hidden now. Without `changes` the complete `disabled_makes` and `disabled_models` still replace the stored ones, for an older cockpit.
- `GET /api/admin/partner-clients/{id}/usage` and [`GET /api/admin/stats/home-mtd`](../../backend/routes/stats.py) name the South African month in `month`. The counted period always started at midnight SAST; the label was a month behind because that instant is still the month before in UTC.
- `POST /api/admin/trash/{id}/restore` answers 409 for an advert whose slot has been booked again.

## Named events commit with their change (#326)

The routes that cover, decline, record an outcome, move stock, decline or delete a submission, request a password reset and order a report now write their named audit event inside the transaction that makes the change. A failed event write rolls the change back and the route answers 500, instead of the change succeeding with the event left in memory to retry. Responses and status codes are otherwise unchanged. `tenancy.write_guard` and the stock lock open the audit table before their transaction, so a first request after start-up never waits on a second connection.

## Vercel removed (#1265)

`GET /api/operations/deployments` (the Vercel release list) is removed and answers 404. The Operations snapshot's `deployment.version` and `region` come from `APP_COMMIT_SHA`, Railway's variables or `GIT_COMMIT` only. The Cloudflare gateway source sends a web request only to the bound static web Worker (`WEB_DEV`), or answers 503 when none is bound; it no longer has a Vercel route or keeps a web copy in the shared cache. The live gateway changes at its next approved release. `mobile/vercel.json`, the ignored-build script and the uptime check's retired-address guard are gone.

## Alert centre and a switch for every push (#449, #1282)

Three signed-in routes in [account](../../backend/routes/account.py): `GET /api/alerts` (the caller's 30 newest, with `unread` and `next`, the cursor to pass as `before` for the next page, or null on the last), `GET /api/alerts/unread` (one count) and `POST /api/alerts/read` (`ids`, at most 100, or `{}` for every unread one). All three cover only the caller's own alerts about dealerships they reach now (`tenancy.dealership_scope`, one lookup per request; review of #1288). The preferences catalogue replaces `cover_outcome` with `cover_accepted` and `cover_lost` (push and email) and adds `outside_reply` (push only); PUT ignores keys outside the catalogue, `cover_outcome` included. `valuation_declined` went with `POST /admin/submissions/{sub_id}/decline` (#1614). The accepted ([deal](../../backend/routes/submission_edits.py)), declined ([cover](../../backend/routes/cover.py)), condition-cancelled ([condition covers](../../backend/core/condition_covers.py)) and outside-reply ([guest](../../backend/routes/outside_guest.py)) pushes carry their switch as `pref`. Details: [notifications](notifications-architecture.md#alert-centre-built-449).

`GET /api/push/events/{id}` (the details behind a phone notification) applies the same rule. Only an event its sender marked `personal` opens without a dealership check. Any other event returns 404 unless the recipient still reaches the dealership it names. It also returns 404 when that dealership is missing, as in events stored before the field existed (review of #1288).

## Desktop diagnostic endpoints (#1286)

All routes require an administrator and return private, non-cacheable responses. POST /api/operations/diagnostics/{area} accepts only operations, security or billing. The response carries a Unix timestamp and a list of label, value, state and advice fields. Each state is ok, bad or unknown. The server shares concurrent checks per area and reuses the result for ten seconds. Provider messages never enter the response.

POST /api/backups/check runs the development reader check and refreshes offsite evidence. A second request within 15 seconds returns 429. GET /api/backups/overview includes the latest diagnostic and available actions. POST /api/backups/controls accepts repair with the reviewed plan digest or copy with the passing check timestamp as target. Both require incident reason, explicit confirmation, fresh operator authentication and server-side revalidation. Requested, submitted, blocked and unconfirmed are control outcomes. Only worker receipts establish recovery. See the [backup route](../../backend/routes/backup_noc.py).

### Backup source checks (#1289)

The existing admin-only POST /api/backups/check accepts an optional source query. Omit it or use vault for the reader and offsite receipts. Only web, storage, requests, db, ops, billing, redis and kit can be read individually. Each uses a separate shared one-minute claim before provider I/O. A busy claim returns 429. Invalid source names return 422. This uses the [collector](../../backend/core/backup_monitor.py) without changing its heartbeat or schedule. A source response identifies the completed poll. Fetch the overview for its outcome, including denied or unavailable. No provider response body, URL, query text or recovery command is accepted from the caller.

The [reader report](../../backend/core/backup_preflight.py) projects counts into fixed checks. Its POST result omits the repair plan. Only an overview requested by a security operator with recent strong authentication can include registered object labels and the plan revision. The control endpoint checks authority again. Test both the allowlist and the denied cases in [diagnostic tests](../../backend/tests_docstore/test_noc_diagnostics.py).

## Email previews

The admin notification preview returns HTML with the TradeApp logo embedded as PNG data. The sandbox can display it without calling a public endpoint. Test sends use the same renderer with an inline image attachment. No recipient data is included in the image.

## Passkey offer after sign-in (#1308)

No new route. Every sign-in answer (`/api/auth/login`, the code and set-up steps, `/api/auth/passkey/verify`) carries `passkey_offer`: true after the account's full sign-in, false after a test account skipped its code or after a passkey sign-in. The offer after a full sign-in uses the existing `POST /api/auth/passkeys/register/options` and `/register/verify`, which still need a sign-in in the last 10 minutes (428 otherwise) and still list the account's passkeys in `excludeCredentials`. The passkey is named for the device (for example "iPhone"), within the 60-character limit. See [security](security-architecture.md#passkey-offer-after-sign-in-1308).

## Smaller responses for repeat reads (#1302)

GET /api/vin-reports/mine and POST /api/vin-reports/order accept `Accept: application/json; view=summary`. The report type, order identity, make, VIN, status, date and available failure message suffice for the order form and lists. The server reads the ownership state for pending checks. Report payloads stay on the detail path. Other clients retain the original response.

GET /api/live-listings with card=1 and card_year returns figures for the requested comparison year. Omitting card_year retains the compact advert rows. GET /api/operations/snapshot accepts client_timings=false to omit histogram work. Its default is true and the wall always omits the rows. Cover list enrichment and PDF preparation use the same access decisions as the full views.

## Smaller responses on existing endpoints (#1302)

The cover detail endpoint accepts `meta=1` for the dealer’s own cover, its revision and the current permission to place a cover. The full detail remains the default. The administrator’s dealer list accepts `group_choices=1` for non-archived IDs and emails. VIN recovery by request ID accepts the `application/json; view=summary` Accept header within the requesting user’s scope. Full replies remain available to older clients.

## Standalone Give cover navigation (#1385)

`GET /api/cover/submissions?queue_only=1` requires the usual cover agent access. It returns only `{"ids":["example-1","example-2"]}` in the ordinary standalone Waiting order. This option takes precedence over list options, including `visit`. It does not record a visit, clear declines, fetch saved IDs or enrich cards. The existing cap of 500 candidates plus up to 500 returned for another price applies before personal exclusions. Each detail read still checks access. See the [route](../../backend/routes/cover.py) and [queue parity test](../../backend/tests_docstore/test_give_cover_lists.py). Since #1536 it also returns `saved_ids`, the cars this agent saved for later, at the cost of one more read.

## First picture on the Waiting page (#1312)

The indexed vehicle read selects the preview and the remaining text rows in one statement. The picture is tied to the first requested ID, even if the database returns the rows in another order. Eligibility and photo checks run before the response is built. The agent still receives a pending thumbnail if the first ID is unavailable or the image is too large.

`GET /api/cover/submissions` accepts `first_picture=1` for a first-page, personal worklist visit with a window. It is ignored on saved-only reads and continuation pages. The service reads the first candidate with the thumbnail projection, rechecks the dealer and cover state and sanitises the permitted picture. Only a checked thumbnail within 128 KiB clears `thumbnail_pending`. Matching image keys still use the existing negotiation. A missing or oversized thumbnail follows the batch path. No new grant or public cache entry is created.

Without `window` or `worklist`, `GET /api/cover/submissions` still answers up to 500 cars. Only the first 40 carry a photo (#1459). The others say `thumbnail_pending`, and `GET /api/cover/thumbnails` supplies them as in the paged list. Older app builds show those rows without a photo.

## Bounded lists and status reads (#1304)

Give Cover accepts `window` from 1 through 60 and nonnegative `start`. For paged Give Cover requests, pass URL-encoded JSON `filters`, `sort_key`, `sort_dir` (1 or -1), `auto_sort`, `month` (YYYY-MM) and the original `last_visit_at` as `since` when relevant. The server selects across all eligible cars and reports `total`, `unfiltered_total`, `fresh_total`, `years`, `makes` and `provinces`. Use the returned `next_start` even if a stale candidate produced an empty page. `car` (one vehicle id) returns that vehicle alone when the same tab, filters and access still list it, and an empty page with `total` 0 when they don't (#1499). `GET /api/cover/thumbnails` accepts up to twelve repeated `ids` and checks eligibility again. A pending live listing includes `retry_after_ms`. Repeat the same request with `poll=1` to check status without starting another search. Access to a referenced vehicle is checked on each call.

## Market result age and status (#1306)

A signed-in comparison can return `local_observation` and `older_observation` with the original `fetched_at` timestamp. A local hit still runs private matching. Missing results use shared dispatch. A failed database read can only consult existing shared status. Status polling never initiates a new request. An operator may inspect process counts and the active index state through endpoint timings.

## Read and display performance (#1444)

Admin queue counts, first-page evaluations and selected cover lists use a single ordered text query for ordinary dates and IDs. The cursor falls back to the general sorter for unusual types, offset pages or incomplete candidate checks. Existing scope filters and response shapes still apply.

Standard vehicle photo requests read access fields and the six display descriptors in one statement. Access and regional checks still precede a response, including a conditional 304.

Sign-in keeps the final dealership read and successful attempt clearance on the same database connection. They remain separate statements after token issuance. Refusal skips clearance of prior failures.

## Outcome report compatibility (#1444)

GET /api/stats/deal-outcomes/list accepts the dealer list thumbs=v1 extension on Accept. The server checks current access before matching fingerprints and returning a null front_photo with a known thumbnail_key. A legacy or malformed offer receives inline images.

With `pictures=0` the rows carry `thumbnail_pending`, `updated_at` and `thumbnail_rev` instead of a photo, and `GET /api/submissions/photos` supplies them (#1459). The list also holds cars a person loaded at an earlier dealership. The photo read covers only the dealership in view, so those rows keep the empty photo frame, as the car itself cannot be opened from there either.

## Opening vehicle images (#1444)

After checking the car, the media endpoint reads the display descriptors and submitter pictures together. It signs only the positions allowed for the viewer. The original download path stays separate. No HTTP response fields change.

## Sign-in and session restore (#1444)

`split=1` requests paired credentials. Native saves the refresh proof in secure storage and keeps access in memory. Cookie clients select the pair using `web2:`. `POST /api/auth/access?startup=1` returns access, user and `session_info` without sliding expiry. `GET /api/auth/devices` pages over the caller’s active sessions. `DELETE /api/auth/devices/{device_id}` signs out another session owned by the caller after step-up. See [device routes](../../backend/routes/devices.py).

## Give Cover pagination (#1444)

The [list endpoints](../../backend/routes/cover.py) retain the existing offsets, filters, totals and ordering. For Waiting, nearby offsets can share a range of ordered keys including enough lookahead for an unaligned window. The response still contains at most the requested number of cards. An ambiguous vehicle or one that became unavailable can shorten the returned page. Continue using next_start. Saved uses the same membership rules for both selection and card assembly.

A dealer can request gallery=1 with light=1 on [vehicle detail](../../backend/routes/submissions.py). A successful response may contain a separate media object with authorised display links. Its absence requires the existing media request. An empty media object clears earlier images. Original files and a covering agent’s restricted view still follow their dedicated access paths.

When the gallery manifest contains inspection audio, the owner still receives only the existing recording summaries. Only a checked manifest with no recording field can skip the separate lookup. The [bounded cover pages](../../backend/routes/cover.py) use direct JSON encoding after the card allowlist. Legacy types and specially excluded keys keep the framework encoder.

## Account and referral routes (#1459)

- `GET /api/auth/mfa` also returns `recent`: whether this session used a passkey or authenticator code in the last 10 minutes. The cockpit reads it before it opens a form that a new session would close.
- `PATCH /api/auth/me` changes an admin's own first name, last name and mobile number (#1610). A dealer gets 403, an empty name or a number that can't be dialled 422. `PATCH /api/admin/staff/{user_id}` takes the same three fields for another admin, a help desk user or a regional manager, and needs a fresh passkey or code; any other account gets 404. `GET /api/admin/staff`, `GET /api/helpdesk/staff` and `GET /api/admin/regional-managers/{user_id}` return them.
- `DELETE /api/auth/me` answers 400 for a wrong password (it was 401) and 429 after five tries in 15 minutes, counted together with Change password. The last active person of a dealership gets 409, and the others are counted under a lock (#1499).
- `POST /api/auth/change-password` and `POST /api/auth/reset-password` store the password exactly as sent (#1499). They answer 400 when it is too short without the spaces at its ends. A reset link also answers 400 once the account has another email address (#1611).
- The password step-up in `routes/mfa.py` answers 429 when the server is too busy to check. Such an attempt no longer counts towards the limit (#1499).
- The operations routes send `step_up` inside `detail` in their 403; the other routes send it beside `detail`. The app reads both (#1499), so either one opens the passkey or code check.
- `POST /api/client-errors` keeps a report whose text was cut through an emoji: the half character becomes the replacement character (#1499). It answered 422 and the report was lost.
- `POST /api/auth/forgot-password` answers 429 after five requests in 15 minutes from one connection. The other answers are unchanged.
- `GET /api/referral/lookup` is removed. A referral code is still checked when an account is made.
- Every public valuation route answers 404 unless [the module is on](public-valuation-architecture.md).

## Ownership service hours (#1449)

GET /api/operations/ownership returns the current calendar, revision and queue metrics to admins. PATCH requires a security operator, recent authentication and an edit reason. A stale revision returns 409. Dealer status responses may include `ownership_stage`, `ownership_resumes_at` and `ownership_next_check_at`. Consumers should tolerate absent fields on older reports. See the [service calendar and checks](../modules/ownership-hours.md).

## Change subscriptions (#1444)

A new GET /api/changes always validates token expiry. On a single instance only the opaque version poll can use a remembered family deadline with the standard change hook. Without a matching profile the response has a null version. Streams check the family from the database and shared mode rechecks the account as well. Heartbeats never extend idle time.

## Helpdesk staff accounts (#1472)

[Staff routes](../../backend/routes/helpdesk_staff.py) require an administrator with security operator permission. The helpdesk manager role alone cannot provision users. Every write requires an authenticator or passkey confirmation within ten minutes.

| Request | Input and result |
| --- | --- |
| `GET /api/helpdesk/staff` | Returns `staff` ordered by email, up to 500 accounts including disabled users. Rows contain id, email, name, first_name, last_name, phone, role, active, created_at and version. |
| `POST /api/helpdesk/staff` | Requires first_name, last_name, email, password, role and reason. Creates one active support identity with version zero. An existing email yields 409. |
| `PUT /api/helpdesk/staff/{user_id}` | Requires role, active, version and reason. Replaces access and ends existing sessions. An optional `email` changes the sign-in address and cancels unused password links (#1611); one that another account has yields 409. A stale version yields 409. An unknown or non-support target yields 404. |

Writes return `ok` and `id`. Only `helpdesk_agent` and `helpdesk_manager` are valid roles. Unrecognised fields and blank reasons fail validation. Reload the list before resubmitting after a conflict. [API tests](../../backend/tests_docstore/test_helpdesk_staff.py) use synthetic identities and disposable database schemas.

Help desk accounts may also call `POST /api/register-push`, `POST /api/unregister-push`, `GET` and `PUT /api/notifications/preferences` and `GET /api/push/events/{id}` (#1562), for their own devices, switch and notifications. The preferences answer has one entry for them, `helpdesk_tickets`, which no other role receives. No route or field was added.

## Verification recovery and monitoring (#1470)

The existing `POST /api/client-errors` endpoint accepts a strict second payload. It requires exactly `kind` set to `verification`, a `surface` of `login`, `forgot_password`, `access_request` or `onboarding`, and an `event` of `load`, `widget`, `timeout`, `retry`, `manual`, `exhausted` or `recovered`. Unknown fields or values return 422. Admission limits return 429. A 202 response acknowledges a diagnostic counter only. A report cannot authorise a form, create a session or increment a server verification outcome.

The administrator's `GET /api/operations/security/wall` includes `current.verification` on live local and full snapshots. It carries a start time and per-form counts. Replay and analytics-only responses omit this live reading.

## NOC status and test alert (#1468)

`GET /api/operations/panels` returns one entry for each NOC panel the caller may open: a tone (red, amber, green, unknown or off), a headline, the problems behind it and a few display figures. It requires an administrator, answers with `Cache-Control: private, no-store` and leaves Running costs out for anyone but its owner. A panel that can't be read is an `unknown` entry in a 200 response, so one failure never hides the others. The first read took about 110 ms on a local copy. Answers are shared for 15 seconds, and 591 bytes are sent.

`POST /api/operations/panels/test-alert` sends one push and queues one email to the caller only. A second call within a minute returns 429. The limit is held per API process. The existing `GET /api/operations/status`, for on-call use during an outage, is unchanged. See [the module](../modules/noc-status.md).

## Report orders that were interrupted, and edited cars (#1499)

- **`GET /api/operations/ownership/unresolved`** (admin) lists ownership orders the supplier never confirmed and reports that matched no order. It returns metadata only, at most 50 of each, and `dismissed`, the 20 newest dismissed reports (#1614). `POST …/ownership/orders/release`, `…/ownership/reports/{id}/attach`, `…/ownership/reports/{id}/dismiss` and `…/ownership/reports/{id}/put-back` need a security operator with recent authentication and a reason. Something settled meanwhile answers 409. See [settling an unconfirmed order](../modules/ownership-hours.md#settling-an-unconfirmed-order-1499).
- **`GET /api/kredo/cartrust/status/{id}`** may carry `ownership_unconfirmed` or `can_reorder`, true or absent.
- **`POST /api/vin-reports/order`** for an ownership report whose answer was lost returns the order as `pending` with `ownership_unconfirmed`. It used to answer 502 and mark the order failed. The same VIN answers 409 to that dealer until the report arrives or staff release the order. The list and the look-up by `request_id` carry the same field.
- **`POST /api/submissions/{id}/reports`** answers 503 when the supplier's answer couldn't be stored. The answer is kept on the order, and the next order delivers it without a second supplier call. An order cut off more than 10 minutes ago is taken over by the next request.
- **`POST /api/vin-reports/order`** for any other report than ownership works the same way. It answers 503 when the supplier's answer couldn't be stored. The next order by the same person, for the same dealership, VIN and report, delivers that answer under the same order ID, without a second supplier call. So does the same `request_id` sent again. An order still pending after 10 minutes is taken over with a new call. The list, the order and the look-up by `request_id` return an order in either state as `failed`, with the reason in `error`. The kept answer is never returned, not even to an admin.
- **`POST /api/vin-reports/order`** for any other report than ownership returns the stored order, with `replayed: true`, when the same person asks for the same report on the same VIN and for the same dealership within a day, whatever `request_id` is sent. An order that is still on its way counts too, so two requests that arrive together get one order. A stored "no records" answers 404 again. An order the supplier couldn't answer is tried again. The repeat's `request_id` is kept on the order (`repeat_request_ids`), so `GET /api/vin-reports/request/{request_id}` and a retry with that key return the same order after the day is over too. A new `request_id` then places a new order. An order that another request finished keeps the `request_id` of both.
- **`POST /api/kredo/vin-history`** answers 503 when the answer couldn't be stored. The next request for the same car and VIN delivers it without a second supplier call. `cached_at` is the time the supplier answered.
- **`POST /api/submissions/{id}/resubmit`** answers 423 while a report for the car is being fetched. It isn't a 409, because on a 409 the app gives up its TransUnion quote and would pay for another. Its reply has `reports_left`, the names of the paid reports that stayed with the old version. That list is empty unless the VIN changed. An order for a replaced version answers 409.
- **`POST /api/kredo/tu-values`** takes `manufacture_year`. Without it, the server uses a year only when the VIN can mean just one. Otherwise it answers 400 and asks for the year, before anything is paid.
- **`GET /api/live-listings`** no longer refuses a range of more than 15 years. It searches the 15 years around `car_year` or `card_year`, or the latest 15 when neither is sent.
- **`POST /api/submissions/{id}/market-analysis`** and **`/ad-blurb`** answer 409 while the same result is being made for the car, before any paid call.
- **`GET /api/admin/report-orders`** is removed. No screen called it.

## Limited Cars.co.za results (#1677)

An accepted paid refresh stays pending until the current price is available. If the refresh cannot complete, an eligible saved observation may still answer with its original timestamp. A daily cap returns `reason=daily_limit` and a message pointing to the public site and the next SAST midnight. This can accompany an unavailable response or a usable result when only a wider read was refused. The existing links stay available.

The authenticated [Market endpoint](../../backend/routes/live_listings.py) accepts `dealer_search=1` from the opened Cars.co.za results sheet. In paid mode a card or a request without this flag can only read an existing answer or join work. A poll cannot start its initial range. An explicit sheet may continue to the next range after results arrive. This flag signals intent and grants no access rights. The route recognises Range Rover Sport and Discovery Sport when Sport starts the derivative. Paid searches are excluded from the scheduled refresh list. Access to any supplied submission is still checked on each request. The third-party credential and spending controls belong to the worker. Clients cannot choose a provider or pass a dataset or callback address.

For a successful [capped search](../../backend/services/cars_apify.py), `total_on_site` is null on both the tile and the full answer. The total available on the site is unknown. A full answer uses the length of `listings` for the number shown. The field `read` describes the individual read before the common vehicle filters and may differ from the merged length after widening. The site total remains unknown when the answer combines more than one range. A compact tile uses its existing `figures` projection and never prices a different year as the subject vehicle.

A successful sample may include a validated thumbnail, the original advert link and known specifications. A missing image leaves the photo empty. Dealer contact details, provider requests and raw responses stay out of the API. Only a confirmed empty read can represent an empty supplier dataset. Expired budgets, malformed responses, failed jobs and unconfirmed empty responses follow the existing unavailable flow, with the prefilled public search link. Polling and partial delivery use the existing pending response. See [contract tests](../../backend/tests_docstore/test_cars_apify.py).

## Own year first in live listings (#1483)

GET /api/live-listings accepts `car_year`, the car's own year. With `card=1`, the tile's `card_year` serves the same purpose. When the car's year lies inside a range of production years, [search_own_year_first](../../backend/services/live_listings.py) searches that year first. It searches the whole range only when neither that year nor the years beside it (below) have an exact advert, so "exact in other years" still works. A poll repeats the first read and starts or joins the next. A request without a car year, a one-year range or a year outside the range searches as before. The search saved for the daily recheck is the one read first (`own_year`).

When a site has fewer than 25 adverts for the car's own year (`NEARBY_BELOW`), the search also takes in 2 years before to 1 year after it (#1603, owner, 29 December 2026). The answer keeps every own-year advert, lists them first and is marked `nearby`. `criteria` gives the years that were read. With no exact advert in any of those years, the production years are read too, and what was read before them is kept. While more years are on their way, the adverts already read are answered as `pending` with their `listings`, so the app can show them at once. If the other years can't be read, those adverts are the answer. A repeat request (`poll=1`) never starts a read of its own year: when the shared result has expired, it is given the saved one the first answer came from. A tile reads no further once its own year has an exact advert.

`GET` and `PUT /api/live-listings/preferences` hold the signed-in person's own choice, `autotrader_rating` (#1604): 3 or 4 for that many stars or more, or 0 for every seller. Any other value is refused with 422. It is kept on the user record, starts at 3, and is applied by the server to that person's AutoTrader searches only.

**The names it takes (#1582).** `make` and `model` are the site's own names, picked by the app; "!" is now allowed ("Up!"). For WeBuyCars the server adds the site's other names for the same car and sends them in the one search. The answer's shape is unchanged. See [each site's own names](integrations-architecture.md#each-sites-own-names-and-wording-1582).

## Advert details (#1529, #1540)

`GET /api/live-listings/details?advert=<link>` takes 1 to 10 AutoTrader advert links from a signed-in user. It answers `{status, adverts}` with, for each link, `owners`, `service`, `updated`, `note` and `warnings`, or null when the link isn't an AutoTrader advert, the advert is gone or it couldn't be read. The request waits up to 2 seconds for the first of its adverts and answers as soon as one is in. A `pending` answer has the adverts read so far and `retry_after_ms`, which is 0 once there are any. The app then asks for the others only, with `poll=1`, which never starts a read. The route is behind the same admission gate as `GET /api/live-listings`. WeBuyCars rows in `GET /api/live-listings` have a `condition` object.

## Tighter endpoints after the sweep (#1510)

- **Removed**, because nothing called them: `GET /api/reports/catalog`, `GET /api/kredo/makes`, `/models`, `/years` and `/derivatives`, and `POST /api/kredo/value`. Any signed-in person could make each of the last five call a supplier.
- `GET /api/vehicles/options` answers 401 without a sign-in. The app always sent one.
- `GET` and `PATCH /api/my-dealership` return only the fields the company details form shows. The dealership's internal notes, documents and contacts are no longer in the answer. A change to the address, email or invoice notes by someone who isn't a manager is refused with 403, as a change to the bank details already was. Sending those fields unchanged is fine, because the form sends every field.
- `POST /api/vin-reports/order` returns the stored order when the same person asks for the same report on the same VIN again within a day, whatever `request_id` is sent. A stored "no records" answers 404 again. An order the supplier couldn't answer is tried again. The repeat's `request_id` is kept on the order (`repeat_request_ids`), so `GET /api/vin-reports/request/{request_id}` and a retry with that key return the same order after the day is over too. A new `request_id` then places a new order.
- `GET /api/vin-reports/mine` accepts a `limit` of 1 to 200 and answers 422 to any other.
- `GET /api/history` accepts a `since` as early as year 1. A date before 1970 counts as 1970.
- A repeated `POST /api/submissions` or re-submission with the same key returns the stored car without the reports it carries, like the first answer. For an edit it also names again the paid reports that stayed with the old VIN (`reports_left`).
- A webhook signature or a PDF link's token holding characters outside ASCII is refused instead of answering 500.

## Fewer database round trips (#1444)

Routes answer the same fields, order, limits and status codes. What changed is how many statements an answer needs. `POST /api/submissions/{id}/covers` answers with the cover as it was committed, without reading it again. [bench_routes](../../backend/scripts/bench_routes.py) calls every screen's routes through the real app and reports, per route, the round trips, the longest chain of them, the bytes read and sent, and the time at 9 ms per trip. It creates and drops its own local database and refuses any other. The figures are in [performance](performance-architecture.md#database-round-trips-per-screen-1444).

The admin's Home figures, the security overview, the ownership panel, the billing wall and the rewards list are worked out in PostgreSQL. Only the answer's rows and totals leave the database, not the records behind them. On `GET /api/operations/security` a `cursor` that can't name a finding (a null character, or a time out of range) answers 422, like any other bad cursor.

## Photos for the rows on screen (#1444)

Every list of cars can now send its rows first. With `pictures=0` a row has no photo. It says `thumbnail_pending` and carries `thumbnail_rev`, and the app asks for the photos of the rows on screen, 1 to 12 repeated `ids` to a request. Without `pictures=0` the answers are as before, so older app builds are unaffected.

| List | Photos come from |
| --- | --- |
| `GET /api/submissions/my` | `GET /api/submissions/photos` |
| `GET /api/cover/mine?all=1` | `GET /api/cover/given/photos` (new) |
| `GET /api/trading-desk/receiving` | `GET /api/submissions/photos` |
| `GET /api/trading-desk/giving` | `GET /api/cover/thumbnails` |
| `GET /api/trading-desk/deadlines` | `GET /api/cover/given/photos` |
| `GET /api/admin/dealer-directory/cars` | `GET /api/admin/dealer-directory/car-photos` (new, regional managers only) |
| `GET /api/admin/submissions?limit=...&omit_images=1` | `GET /api/admin/submissions/photos` (as before; the queue now asks for it) |

Both new reads answer `submissions`, each with `id` and `thumbnail`. A car outside the caller's reach is left out of the answer, with no error. So is an ID that legacy records leave unclear: one kept in a list, or shared by two cars. `GET /api/cover/submissions?window=...` and `GET /api/cover/mine?window=...`, which Home's worklist reads, send `thumbnail_rev` too for a row whose photo is still to come. For another dealership's car `thumbnail_rev` is a keyed code, not the time the record changed.

## Cover, sharing and stock answers (#1499)

No route or field was added. These answers changed:

- `GET /api/cover/submissions` and `GET /api/cover/declined-submissions` leave out the cars of a dealership that is switched off. `GET /api/cover/submissions/{id}` answers such a car only to a dealer with a cover on it, with `can_place_cover` false. `POST /api/submissions/{id}/covers` answers 409, as for a car that has left the feed. `GET /api/share/status` and the shared page answer 410.
- `company_name` on a car is the present name of the car's dealership ([dealerships](../../backend/core/dealerships.py) `name_cars`). The stored copy is used only when the dealership has no row or no name. The cover lists for the owner name the dealership each cover was given for.
- `PATCH /api/submissions/{id}/deal` gives a new `sold_at` and `purchased_at` to a sale recorded after the deal was opened again. An unset or a no deal returns them as null.
- `POST /api/stock/{id}/mark-sold` answers 400 when `sold_at` isn't a date, and stores the time in UTC. `GET /api/admin/covers` answers 400 when `from` or `to` isn't a full date; it used to fail with 500, or list nothing.
- `GET /api/my-dealership/invoice-details.pdf` gives a file name of plain letters and digits, so a dealership name with a curly apostrophe or a long dash downloads.
- `POST /api/admin/dealers/{id}/active` sets the user's own switch. Switching the dealership on later doesn't undo it.

## The route that completes a car loaded unseen (#1533)

`POST /api/submissions/{sub_id}/condition` ([condition route](../../backend/routes/submission_condition.py)) takes the recon, service history and condition of a car loaded "Vehicle unseen", once its deal is done. The body is Submit's own [inspection fields](../../backend/models/submission.py) plus `revision`; the four ratings, the overall word and the service history are required, and any other field is refused (422), so no price, quote or vehicle detail can come with it.

| Answer | When |
| --- | --- |
| 200 | Saved. The condition snapshot, plus `told`: how many covering dealers are being told. |
| 400 | A photo was refused, or its upload was used or expired. Nothing is saved. |
| 403, 404 | Another dealership's car, or no such car. |
| 409 | The car was not loaded unseen or is already completed, its deal is not done, it was withdrawn, or `revision` is old. |

`GET` on the same path now also returns `id`, `reference`, `name`, `dealership_id` and `can_complete`, which is all the page needs: about 0.5 KB for a car with nothing recorded yet. `PATCH` is unchanged.

Recon, marks and inspection photos can be saved by `PATCH` while a car is still unseen. While `can_complete` is true, `GET` therefore also returns the saved service and damage fields, each recon line's photos and `panel_photos`, as signed links. In the `POST`, `marked_panels` and `reconditioning_items` are each the whole list when sent and stay as saved when left out. A saved recon line is named by its `index` with only what changed, and keeps its photos; `photos` belong to new lines only (422 otherwise). An inspection photo is only ever added: a slot already taken is refused (409).

Photos are sent as upload references; when an upload is refused they come in the body, so the route is on the list of [larger request sizes](../../backend/core/body_limit.py).

## The services in the service book (#1569)

`POST /api/submissions`, a re-submission and `POST /api/submissions/{sub_id}/condition` take an optional `service_record`: `{interval_km, first_km, done}`. `interval_km` is 5 000 to 50 000. `first_km`, in the same range, is where the services start when that isn't the interval itself: 10 000, then 25 000 and 40 000 km. `done` lists the services that are in the service book: up to 200, each on that schedule and none beyond 1 000 000 km. Anything else is refused (422). It is saved as null when it is left out, when the car is unseen and when the service history is "No Service History". Changing a submitted car to "No Service History" with `PATCH /api/submissions/{sub_id}/condition` clears it in the same save, with the old value in the audit entry. The answer never says how many services are due: each screen works that out from the car's mileage, so an edited mileage can't leave an old count behind.

Everyone who sees a car's service history gets `service_record` with it: the owning dealership, dealers pricing the car, a shared link, regional managers and admins. While `can_complete` is true, `GET /api/submissions/{sub_id}/condition` also returns the car's make, model, version, year of production, fuel and mileage, which the page needs to find the interval.

## Where a car was loaded (#1563)

`POST /api/submissions` accepts an optional [`loaded_location`](../../backend/models/submission.py): `status` (`ok`, `denied`, `unavailable` or `timeout`) and, for `ok`, `lat`, `lng`, `accuracy_m` and `read_at` (by the device's clock). A value that can't be read is dropped and the car is still saved, so it never causes a 422. It takes no part in the Idempotency-Key comparison: a retry that reads another position is the same car.

`POST /api/drafts/checkpoint` and `POST /api/drafts` accept the same field beside `data`. The first position stays (owner, 28 December 2026): a later one is ignored, null (or a value that can't be read) takes it off, and a missing field or a reason leaves it as it is. No draft answer returns it. A draft keeps with its position which car it was read for (VIN, registration, make and model); a position saved with what is clearly another car replaces the one held. `POST /api/submissions` uses the draft's position before the one sent. It knows the draft from the Idempotency-Key and reads that one field by id, only from a draft the caller could open for the selected dealership, and only when the car sent isn't clearly another one ([other_vehicle](../../backend/services/submission_builder.py), the same rule as for a repeated key). `another_car: true` in the value says that the form went on with another car: a draft save then replaces the position, and a submit doesn't look at the draft. It is never stored.

`POST /api/submissions/{id}/resubmit` ignores the field and carries over the one of the version it replaces.

`GET /api/submissions/{id}` returns it to admins only. No answer to a dealer holds it, not even to the one who loaded the car: [`ADMIN_ONLY`](../../backend/core/cover_view.py) is removed from the owner's view, and the covering dealer's view is an allowlist without it.

## Correcting what was entered (#1613)

- **`POST /api/suppliers/{sid}/restore`** brings a deleted recon supplier back, for the managers who may delete it. `GET /api/suppliers?deleted=true` lists the deleted ones, for managers only. The plain list is unchanged.
- **`PUT /api/recon/actuals/{submission_id}/{index}`** accepts a deleted workshop only when that invoice already names it. The answer's saved lines carry `supplier_name`.
- **`POST /api/submissions/{id}/outside-confirmation`** takes the action `remove`. It answers 409, with what to do, while a request waits or after the buyer replied.
- **`POST /api/helpdesk/tickets/{id}`** takes `category` from staff.
- **A refusal for a missing manager right** says "Ask a manager at your dealership, or contact TradeApp support if you need manager access." (`ASK_MANAGER` in [auth.py](../../backend/core/auth.py)). Only TradeApp switches that access on.

## Advertising delivery stays off (#216)

The [ads router](../../backend/routes/ads.py) has nine operations in the [endpoint inventory](../../API_REFERENCE.md). A signed-in request to `GET /api/ads/active` returns an empty list before reading inventory, including when light is omitted. Only an admin session or its valid image-specific grant can read the display image. Dealer requests receive 404 before conditional cache handling.

Under `/api/admin/ads`, the list separates ten original bookings from at most 50 plans. Numbers 11–60 accept a campaign with a null revision on creation and the previous updated_at on update. Deletion of a plan takes that revision as a query parameter. Conflicting revisions return 409. Unknown campaign fields, publishing states and arbitrary destinations are rejected. See [the advertising contract](advertising-architecture.md) for image limits and dates. Legacy slots 1–10 accept a zero-month image correction only for the same dealership's running booking. Replacing a running booking with another dealership saves the previous one in Trash and returns replaced true.

Numbers 61–160 hold advertiser profiles and 161–168 hold placement rates. The admin-only POST review action binds a campaign to the quoted price and a second reviewer. POST tools/preview simulates eligibility and records test events. GET tools/reports returns test aggregates. [Campaign rules](../../backend/core/ad_campaigns.py) never deliver to dealer clients.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-16 | #1255 | Document the sign-in timing boundary and picture lookup. |
| 2026-12-16 | #1255 | Describe aggregate sign-in phases and quiet-minute samples. |
| 2026-12-16 | #1159 | Documented make discovery and dynamic validation. |
| 2026-12-15 | #1159 | Documented the caller’s cover preferences and the scoped submission read. |
| 2026-12-14 | 3.6.1 | Documented optional image reuse on two dealer reads (#586). |
| 2026-12-14 | 3.6.2 | Added worklist outcome, continuation, preview and export parameters (#586). |
| 2026-12-14 | 3.12 | Opt-in recon photos in review for #609. Scope limited to this change. |
| 2026-12-09 | 1.0 | Initial reference |
| 2026-12-09 | 2.0 | Basic execution and transport contracts |
| 2026-12-09 | 3.0 | Source-verified middleware, generated inventory, auth, tenant, client, mutation, partner, callback, operational contracts and gaps |
| 2026-12-09 | 3.1 | Cross-referenced dedicated module contracts |
| 2026-12-12 | 3.2 | Added the optional `cover_activity` parameter of GET /api/submissions/my, with declines, and how GET /api/cover/submissions finds viewed cars (#891); only those rows were re-verified |
| 2026-12-12 | 3.3 | Documented the optional daily ticker response and visibility rules (#811) |
| 2026-12-12 | 3.4 | Added Body panel inputs and the panel pricing rules (#948). Only this section was checked. |
| 2026-12-13 | 3.5 | Added session renewal, the session family header and pending sign-outs (#714). Only that paragraph was checked. |
| 2026-12-13 | 3.6 | Updated vehicle condition inputs for #965. Review limited to this section. |
| 2026-12-14 | 3.7 | Updated the submission write sequence and owner PDF response contract in review for #923, #925 and #439. |
| 2026-12-14 | #982 | Market request processing. Reviewed the changed contract only. |
| 2026-12-14 | 3.8 | Dealer sign-in response (#962). Reviewed the changed contract only. |
| 2026-12-14 | 3.9 | Where `trade` and `retail` in the TransUnion values reply come from (#1013). Only that section was checked. |
| 2026-12-14 | 3.6.1 | Documented the cookie selector, guarded issuance and logout (#71, #320). Source review limited to session handling. |
| 2026-12-14 | 3.10 | Dealer request measurements (#990). Reviewed the changed contract only. |
| 2026-12-14 | 3.11 | Explained the offline recovery boundary and remaining API access checks (#277). Only this section was checked. |
| 2026-12-14 | 3.13 | Documented how authenticated work is counted and when the API returns a retry time (#361). Review limited to this section. |
| 2026-12-14 | 3.14 | Updated vehicle condition inputs for wheel and mechanical findings (#1012). Only this section was checked. |
| 2026-12-14 | 3.15 | Added how the vehicle dropdown lists are answered (#1019). Only that section was checked. |
| 2026-12-14 | 3.16 | Photo upload references on reconditioning lines (#1029). Only that row was checked. |
| 2026-12-14 | 3.17 | Documented the extra Home deal rows for the rolling period (#1017). Reviewed this section only. |
| 2026-12-14 | 3.18 | Confirming cover expiry on an inspection edit (#873). Checked this change only. |
| 2026-12-14 | 3.19 | Checked the conditional first-offer write (#1024). |
| 2026-12-14 | 3.20 | Checked legacy offer fallback and explicit clearing (#1024). |
| 2026-12-14 | 3.21 | Clarified R0 in the add-only offer check (#1024). Reviewed first offers only. |
| 2026-12-14 | 3.22 | Documented Detailing in the vehicle condition section (#1033). Reviewed this section only. |
| 2026-12-14 | 3.23 | Documented note-only PATCH behaviour (#1033). Reviewed vehicle condition inputs only. |
| 2026-12-14 | 3.24 | Added the notification cockpit routes (#866, stage 1). Only this section was checked. |
| 2026-12-13 | 3.25 | Regional access and directory reads (#742). |
| 2026-12-13 | 3.26 | Dealer management centre (#745). |
| 2026-12-13 | 3.27 | Regional invitations and account settings (#748). |
| 2026-12-13 | 3.28 | Regional network performance (#751). |
| 2026-12-14 | 3.29 | Admin telemetry and incident contracts (#1043). Only this change was reviewed. |
| 2026-12-14 | 3.30 | Compact wall snapshot, time windows and database projection (#1050). Only this change was reviewed. |
| 2026-12-14 | 3.31 | Inbound traffic contract (#1050). Review limited to this change. |
| 2026-12-14 | 3.32 | Webhook health denominator and diagnostic rejection count (#1050). |
| 2026-12-14 | 3.33 | Security wall and frozen replay (#1053). Review limited to this change. |
| 2026-12-14 | 3.34 | Optional route peaks, latency flags and last provider successes (#1060). Review limited to this change. |
| 2026-12-14 | 3.35 | Area ratings on the condition edit (#1037). Only this section was checked. |
| 2026-12-14 | 3.36 | Optional feed_days on submit and re-submit, and features.feed_days in app-config (#1063). Only this change was reviewed. |
| 2026-12-14 | 3.37 | Billing wall API (#1066). Review limited to this change. |
| 2026-12-15 | 3.38 | Admin permission changes for one person merge under a row lock (#1085). Only this sentence was checked. |
| 2026-12-15 | 3.39 | One-dealer read for the Accounts person page (#1086). Only this section was checked. |
| 2026-12-15 | 3.40 | Title holders in ownership callbacks and responses (#1087). Only this change was reviewed. |
| 2026-12-15 | 3.41 | Shared valuation links (#1092). Only this change was reviewed. |
| 2026-12-15 | 3.42 | Shared link status read, 410 rules and the rendered-field allowlist (#1092 review). Only this change was reviewed. |
| 2026-12-15 | 3.43 | Deal log entry point: computer only (#1107). Only this sentence was checked. |
| 2026-12-15 | 3.44 | Re-submit edits any open car and confirms its covers first (`confirm_covers`, #1117). Only this change was reviewed. |
| 2026-12-15 | 3.45 | Accept and decline: welcome_email, nullable password, applicant_emailed (#1130). Only that paragraph was checked. |
| 2026-12-15 | 3.46 | Notification preferences gain feed_ending; cover emails beside the push (#1130). Only this section was checked. |
| 2026-12-15 | 3.47 | Notification template routes (#1130). Only this section was checked. |
| 2026-12-15 | 3.48 | Notification preferences per channel (#1130). Only this section was checked. |
| 2026-12-15 | 3.49 | `email_follows` and the linked saved-search switch (review of PR 1140). Only this paragraph was checked. |
| 2026-12-15 | 3.50 | How the app reads preference replies (re-review of PR 1140). Only this paragraph was checked. |
| 2026-12-15 | 3.51 | Defined the Postmark message refusal count in the existing admin readings (#1141). |
| 2026-12-15 | 3.52 | Admin queue states and a car's records (#1126, in review). Only this section was checked. |
| 2026-12-15 | 3.53 | Admin car page reads and the fuller earlier-valuations response (#1126). Only this change was reviewed. |
| 2026-12-15 | 3.54 | Earlier valuations' highest cover from a two-field read; the covers read lists the accepted cover (review of PR 1136). Only the car page reads section was reviewed. |
| 2026-12-15 | 3.55 | Records: a car valued before answers were kept lists its valuation's lookup (#1126). Only the records paragraph was checked. |
| 2026-12-15 | 3.56 | Queue attention on no current value; records: shares order, quote once, `who` without contacts, `no_price` (review of PR 1135). Only these two paragraphs were checked. |
| 2026-12-15 | 3.57 | The TransUnion lookup's car form returns `value_estimate` (review of PR 1136). Only this paragraph was checked. |
| 2026-12-15 | 3.58 | Ownership in the covering dealer's Trust Report (#1124, in review). Only this section was checked. |
| 2026-12-15 | 3.59 | Secrets register routes (#1163). Only this section was checked. |
| 2026-12-15 | 3.60 | Secrets register: an added account and its details save in one request; names unique on rename; what a client does after 409 (review of PR 1165). Only this section was checked. |
| 2026-12-15 | 3.61 | Two-factor test switch: start time per account (#1129). Only this section was reviewed. |
| 2026-12-15 | 3.62 | Restricted standby API for development (#1158). |
| 2026-12-15 | 3.63 | Backup API boundaries (#1168, scoped review). |
| 2026-12-15 | 3.64 | Optional `mm_code` on the TransUnion lookup (#1120). Only this paragraph was checked. |
| 2026-12-15 | 3.65 | The car form's 409 when the code changes during a lookup (review of PR 1122). Only this paragraph was checked. |
| 2026-12-16 | 3.66 | A reply by code that names another code carries no prices (second review of PR 1122). Only this paragraph was checked. |
| 2026-12-16 | 3.67 | The lookup's replies carry `mm_used`; the car keeps `tu_values_found_by` (third review of PR 1122). Only this paragraph was checked. |
| 2026-12-16 | 3.68 | Lookup records' `by` null when unknown; reused older answers leave `mm_used` out; `price_found_by` (#1182). Only these two paragraphs were checked. |
| 2026-12-16 | 3.69 | Document how the five registered Backup NOC requests reach normal API access checks (#1185). |
| 2026-12-16 | 3.70 | The valuation's own lookup row takes the car's recorded way (#1184). Only this paragraph was checked. |
| 2026-12-16 | 3.71 | Documented per-job keys and incident responses (#1192). |
| 2026-12-16 | 3.72 | Sign-in and cover list reads (#1196, scoped review). |
| 2026-12-16 | 3.73 | Administrator count-only query and compatibility (#1199). |
| 2026-12-16 | 3.74 | Market card response (#1203, scoped review). |
| 2026-12-16 | 3.75 | Staged security wall reads (#1204, scoped review). |
| 2026-12-16 | 3.76 | Give Cover thumbnail reuse on three dealer lists (#1240). |
| 2026-12-16 | 3.77 | Report PDFs carry no price; stored car reports rebuilt once (#848, in part). Only this paragraph was checked. |
| 2026-12-14 | 3.78 | One dealership from the directory (#1049). Only this section was checked. |
| 2026-12-16 | 3.79 | Added “VIN match warning (#1044)”. Only this section was checked. |
| 2026-12-16 | 3.80 | VIN check made for the selected dealership and the accepted quote (#1044 review). Only this section was checked. |
| 2026-12-16 | 3.81 | `vin_check_unavailable` on submit and re-submit (#1044 review). Only this section was checked. |
| 2026-12-16 | 3.82 | Automatic ownership re-order: no new endpoint; the callback matches both orders of a car, each with its own signing order (#1114, review). Only this change was reviewed. |
| 2026-12-14 | 3.83 | Added “Regional managers' car reads (#1054)”. Only this section was checked. |
| 2026-12-16 | 3.84 | Regional car list uses the report's cohort rules; covers keep their recorded dealership (#1054 review). Only this section was checked. |
| 2026-12-16 | 3.85 | The profit analysis route removed; deal outcome stats carry no profit total (#833). Only this paragraph was checked. |
| 2026-12-16 | 3.86 | Admin queue: `attention_reasons` beside the state counts, for the Overview (#1126). Only that paragraph was checked. |
| 2026-12-16 | 3.87 | Admin queue review: the trade value that stands now, and partial counts said to be partial (#1126). Only that paragraph was checked. |
| 2026-12-16 | 3.88 | First dealership for a legacy dealer re-seals bound ID numbers (#363). Only that paragraph was checked. |
| 2026-12-16 | 3.89 | Operations console fix routes (#96). Only this section was checked. |
| 2026-12-16 | 3.90 | A legacy dealer whose stored ID number fails verification is not linked; every identity field is matched as read (#363 review). Only that paragraph was checked. |
| 2026-12-16 | 3.91 | Small fixes: permission flags, the billing feature flag, retired audit events, the unused alert (#1089, #924, #638, #1075). |
| 2026-12-16 | 3.92 | Named events commit inside the change's transaction on the changed routes (#326). Only this section was checked. |
| 2026-12-16 | 3.93 | Vercel removed: the deployments route and the gateway's Vercel route (#1265). Only this section was checked. |
| 2026-12-17 | 3.94 | Documented per-source recheck limits and restricted repair-plan responses (#1289, [PR #1291](https://github.com/seantunley/tradeapp/pull/1291)). |
| 2026-12-17 | 3.95 | External dealer confirmations: `enabled` in the directory and status replies means both Notifications channels can send now (#991). Only that section was checked. |
| 2026-12-17 | 3.96 | Alert centre and a switch for every push (#449, #1282); a push's details follow the dealership rule (review of #1288). Only this section was checked. |
| 2026-12-17 | 3.97 | Resend removed: emails sent at once go through the cockpit's email provider (#1297). Only this change was checked. |

## Private cost dashboard · #1169

[Running costs](../../backend/routes/running_costs.py) adds GET and PUT at `/api/operations/running-costs`. Both require the configured administrator with the security operator grant. A change submits the last revision with the complete preferences and requires recent strong authentication. A stale revision returns 409, an invalid payload returns 422 and unauthorised operators receive 403. Responses disable caching. The general Operations poll carries a visibility flag only. Since #1465 the answer adds `suppliers`: for each paid service the answered and unanswered calls this month, the owner's price and the amounts. `preferences.supplier_prices` holds rand per answered call for a fixed list of services; an unknown service returns 422. A save that leaves the field out keeps the stored prices, so a page opened before the release can't clear them. See the [running costs reference](../modules/running-costs.md) for the data flow, controls and verification steps.

## External dealer confirmations (#991)

The manager directory uses GET and POST on /api/external-dealers and versioned PUT by contact ID. POST on /api/submissions/{sub_id}/outside-confirmation requires the current revision and request ID, even for withdrawal and for `remove`, which unlinks the buyer (#1613). The public /api/outside-guest/ page has its own restricted POST operations. No guest action accepts a buyer-supplied submission ID or returns a normal session.

The buyer directory and confirmation status require one dealership. A group manager viewing a vehicle under All dealerships sends its dealership in X-Dealership-Id for these two reads. The server checks current group membership. A failed SMS send returns 503 with the attempts left. A request during cooldown or after exhaustion returns 429.

The `enabled` flag in the directory list and the confirmation status is true only when confirmation is configured and the email and SMS channels in Cockpit > Notifications can both send now; the email and the SMS code go through those providers.

GET and POST on /api/submissions/{sub_id}/external-covers list and add the outside dealers' covers on a car whose deal is open (#1478). POST on /api/submissions/{sub_id}/external-covers/{cover_id} changes the amount, sends the request or removes the cover, and requires the current revision; a new amount or request also requires the dealer's current contact_version. Only managers of the car's dealership reach them; other callers never learn that a cover exists. The guest page's verify step adds the amount and who recorded it for a cover, and its answer step accepts the reason `price`. `GET /api/submissions/{sub_id}/valuation-dealer-file.pdf` can list them too (#1635): `include_external=true` adds them, for those managers only, and `include_covers=false` leaves the TradeApp covers out. It answers 403 to anyone else who asks for external covers, 409 when the car has none and 400 when neither kind is asked for.

See the [outside sales reference](../modules/outside-sales.md) for the state transitions, controls and test evidence.

## Dealer inspection API (#1450)

In a conditions response, numbered English reminders can replace individual descriptions without losing valid measurements or prices (#1556). The server counts distinct unresolved items before replacing uncertain text. If more than 24 need attention, `unresolved_count` carries the total and `unresolved` holds the first 24 labels. Clients otherwise use the array length.

With `local_cues: true`, the voice response also carries a server-defined `cues` map (#1556). Each language row starts with its closing phrase. Guided rows add the next, reviewed and skip prefixes followed by five local section names in form order. English keeps its original parser. Clients that omit the flag retain the original response and English closing cue. Client-supplied phrases never become instructions. The [language rules](../../backend/services/inspection_languages.py) keep the conditions response in English and route unrecognised descriptions to manual review.

The development [voice, photo and extraction endpoints](../../backend/routes/inspection.py) require an active dealer in a specific dealership and the server’s inspection credential. `POST /api/inspection/voice` accepts a guided or notes mode, audio SDP with at most one authorised send-only camera section and optional bounded history. It returns a connection answer, duration cap and opaque ticket. `POST /api/inspection/voice/ready` confirms startup for the same identity. A bad, expired or repeated ticket returns 409. `POST /api/inspection/voice/video` updates sharing with that ticket and an `active` boolean. Excess starts return 429 before a provider call. With `personalise: true` a fresh voice start may include `vehicle` with year, make and model. The readiness reply adds a server-chosen `salutation` on fresh starts only (#1634). The assistant no longer sequences photos. The ordinary camera still uses `POST /api/inspection/photo/{slot}` with a small JPEG.

`GET` and `PATCH /api/inspection/preferences` retain the development, credential and active dealer checks (#1634). They use the signed-in account only, so group managers can also read and change their own preferences in All dealerships. Responses are private and uncached. GET returns mode (null before a choice), address, nickname, language, pace and detail. PATCH accepts only a nonempty subset of [validated options](../../backend/services/inspection_preferences.py) within 1,024 bytes, bound to the current user. Choosing nickname requires the name in the same request. Other name choices clear it. Invalid input returns 400, oversized input 413 and an unavailable account 409.

On finish, `POST /api/inspection/conditions` accepts a transcript of up to 12,000 characters and returns validated marks and any unresolved fields. It cannot write the submission. Accessory descriptions use the named panel or a section-specific Other slot. The server preserves supported observations if one item fails validation. See the [mapping examples](../modules/inspection-assistance.md#mapping-observations).

[Recording routes](../../backend/routes/inspection_recordings.py) accept encoded audio separately from the live session. The draft and submission contracts pass opaque references instead of audio bytes. See [private recordings](../modules/inspection-recordings.md) for validation, access and retrieval. The public and cover-facing vehicle contracts do not include playback rights.


Hourly limits count admitted attempts in `ai_usage`. Photo and condition work allows 90 starts per user, 360 per dealership and 1,800 overall. Voice allows 6, 24 and 120 respectively. Photo and condition requests can use two of the four short-request slots. [Live admission](../../backend/services/ava_sessions.py) uses separate shared reservations across workers.

[AVA administration](../../backend/routes/ava.py) separates dealer flags at `GET /api/inspection/features` from the administrator dashboard at `GET /api/admin/ava`. `PATCH /api/admin/ava` requires fresh security-operator authentication, a reason and the current revision. A stale revision returns 409. [Suggestion lookup and approval](../modules/ava.md) require an active dealership. Private recording playback accepts `indexed=true` for an optional versioned binary bookmark header. Plain playback remains available.


### Confirmed non-vehicle rejection (#1353, proposed)

On development phone web/PWA, new standard photo candidates stay in the bounded in-memory check queue after local quality validation, outside the accepted draft and upload staging. The dealer can continue condition work and capture other slots. A confirmed `not_vehicle` result rejects the candidate (no slot replacement, no original upload); a prior accepted image stays in place. A repeat of a rejected JPEG digest in the same form is rejected locally without another paid call, even for another slot. Exact duplicate candidates also reject before paid processing. Other angle/framing warnings, uncertain responses and provider outages remain advisory/manual fallback as before; the gate is not proof of vehicle identity and is not a server-side integrity guarantee. The normal validation refuses advancement/submission while a candidate is pending or a required slot remains empty. Draft saving includes accepted photos only. No automatic retries, no analysis of restored photos, and no changes to desktop/native or evidence capture. Device tests and provider accuracy remain unverified.



### Progressive vehicle report delivery (#1370)

For a vehicle submission, the first completed report opens immediately, even during an ownership enrichment hold. The small status read projects `hold.open` along with the existing safe fields. Its `arriving` flag controls first-delivery availability; optional `ownership_arriving: true` keeps the owner page polling while more ownership information is expected. The dealer view remains allowlisted and says ownership is pending without masking completed status. The Give Cover flag and PDF gate use first-delivery availability. A full hourly quota defers an unsent claim until its next eligible service hour. Staff are alerted. Standalone VIN reports and their PDFs open on delivery, even while the separate ownership update is scheduled. The 30-minute duplicate guard remains. No new storage, provider calls or schema changes.


### Ownership verification before paid reorder (#1370)

The automatic reorder worker does not trust a cached ownership classification alone. Before each attempted paid dispatch, including recovered claims, it opens the latest encrypted PDF and callback locally and forces a bounded ownership derivation. No supplier call is used for verification. Only a fresh `not_included` result can authorise a send. The conditional dispatch binds the current claim, original order, document storage reference or inline value, callback content/version, derivation version and source fingerprint, VIN and dealership; it rechecks authorisation and reserves the existing hourly quota before calling the supplier outside the transaction. Changed, busy or unavailable evidence defers only verification, at most to the original 30-minute ceiling. Unknown/unreadable and explicit no-record evidence do not authorise purchases. No more than one automatic paid reorder is allowed; an ambiguous supplier result is reconciled, not retried. Force-checked evidence records its time and classification, and dispatch records `verified_at`, `verified_source` and `verified_status` within `auto_reorder`. These internal fields are not added to the dealer response. A callback whose initial derivation is deferred or unreadable receives a bounded verification hold; late ownership updates continue to be processed after the display deadline. Completed vehicle reports remain available throughout. The Trust Report PDF explicitly identifies missing, unreadable, or incomplete ownership evidence and does not equate no returned records with no owners. Confirmed owner summaries are retained across empty later deliveries. No new provider calls, schema objects or credentials.
