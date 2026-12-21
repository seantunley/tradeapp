# API architecture and contracts

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference — v3.0 | 2026-12-09**  
**Code baseline:** [7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Source and generated endpoint reference inspected at this baseline; Cloudflare Worker v12 directly inspected on 2026-12-09. Deployed API revision may differ. No new live endpoint test or CI run in this documentation change. [Maintenance index](technical-reference.md).

## Live vehicle and outcome reads (#1431–1435)

[Cover reads](../../backend/routes/cover.py) return the owner's dealership change version captured before reading offers. The client compares it with `dealer_version` from `GET /api/changes`. The agent-only response remains limited to that caller's cover. The owner receives both `counts.open` and `counts.all` even when only 100 rows are returned. Legacy offers without a status count as active. A desktop request keeps `activity=1` on refresh.

The History vehicle page and [Deal Outcomes](../../backend/routes/stats.py) use the dealership version too. A change-driven outcomes request sets `snapshot=1` to bypass the expiry sweep. An ordinary visit retains the existing sweep. The [two-session test](../../backend/tests_docstore/test_live_cover_detail.py) checks a placement, a revision, the list sort and the read-only outcome path.

## Recon permissions (#1414, in review)

Dealers can read estimates for one active dealership. POST `/api/recon/estimate` consumes the detail budget. POST `/api/recon/status` checks pending IDs and returns one boolean. These exact reads skip write tracking and successful request audit rows. Managers use `PUT /api/recon/network` with `enabled` and `revision` to manage provincial participation, initially off. The rate book includes current participation. Only aggregate prices are returned across dealerships. Research and photo calls can incur separate fees. Only administrators review evidence. See [recon estimates](../modules/recon-estimates.md).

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
| admin/report-orders | 1 |
| admin/reports | 3 |
| admin/reward-redemptions | 3 |
| admin/rewards | 3 |
| admin/staff | 2 |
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
| suppliers | 4 |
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

[core/tenancy.py](../../backend/core/tenancy.py) resolves current group membership on ordinary authentication, filtering other dealerships by live state; group lookups capped at 500 returned rows. No longer valid group falls back to ordinary dealer reach; invalid explicit dealership ->403. The X-Dealership-Id header is a selector, not a credential. Group manager can read all eligible dealerships; acting "all" cannot write a group record. Client selects record dealership for a write from all view. owns() checks dealership_id, legacy rows without it use dealer_id ownership; in_scope() checks whole group for such rules as own-car cover exclusions. Admin's unrestricted scope in a helper does not authorize every operation; route role rules still apply. GET with side effect (vendor charge, lookup) must explicitly check write reach. Recheck relevant locked user/dealership and scope before committing; use write_guard where appropriate. Database RLS not observed; isolation relies on application correctness. See [tenancy](tenancy-architecture.md) and [Neon catalog](neon-live-catalog-2026-12-09.md).

### Authenticated work admission (14 December 2026, #361)

`current_session` and `get_user_flexible` call `_request_budget` after identity
and scope checks. A request-local flag prevents another charge during session
revalidation. A refused request stops before its handler and returns 429 with
an integer `Retry-After` from 1 to 60 seconds. The default observes activity
without refusing it. `GET /api/operations/security` adds `request_budgets` to
its admin response with aggregate peaks and limits in account, dealership order.
The existing `summary` and event pagination contracts stay unchanged.

### Deal log reads (#829, #1101)

[`GET /api/submissions/{id}/deal-log`](../../backend/routes/deal_log.py) answers only a dealer who is a manager or a group manager, and only for a car their dealership owns (`owns(..., write=False)`). Anyone else gets 403, and a missing car gets 404. The client asks once, when the log is opened. On a computer that is the Deal log row at the foot of the car page's details block ([DealLog.tsx](../../mobile/src/redesign/vehicle/DealLog.tsx)); the phone car page has no entry point (#1107). The client hides the row from everyone else with the same rule, `canSeeDealLog`. Moving the entry point in #1101 left the route, its checks and what it records unchanged. The log is never polled. Tests: redesignDealLog and redesignDealLogRow. A change to a car's days reads "Open for covers until" with the new date ([deal_log.py](../../backend/core/deal_log.py) `list_until`; owner, 18 Dec 2026, #1339, was "In the live feed until").

### Admin queue states and a car's records (#1126)

Both routes are admin only (`require_admin`) and live in [admin_submissions.py](../../backend/routes/admin_submissions.py). The queue no longer speaks of "waiting for a price" (TradeAPP stopped pricing in #331).

- `GET /api/admin/submissions` takes `state=live|no_outcome|done|nodeal|archived|attention` beside the older `bucket=`, which works as before; both given means both must match. Each row also carries `state`, `attention`, `dealership_name`, `submitter_name` and `outcome` (`done`, `buyer_kind`, `no_deal_reason`), with the cover figures and `feed_until` the list already had. `GET /api/admin/submissions/counts` and the list return `state_counts` beside `counts` (which is unchanged). Both count the newest 4,000 cars, as before; the states are worked out in the application from a small read of each car (the date fields, `deal.done`, `tu_values_trade`, and the last answer's time and prices with the valuation's time), the covers of one page in a single read. `attention` means no outcome and either declined or no current TransUnion value: no trade value, or a newer answer without a price over the older valuation (`core.value_estimate.latest_no_price`, the app's rule). The counts and every page read use the same fields. Both also return `attention_reasons` (`no_value`, `check`): of the cars that need attention, how many have no current TransUnion value and how many were declined ("Check valuation"); a car can count in both. The Overview shows one row for each, from the counts route alone, with no extra query. Each list row also carries `tu_trade_current`: the stored `tu_values_trade`, or null when a newer answer without a price superseded it (`latest_no_price`, the rule behind `no_value`), so the queue and its CSV never show a value that no longer stands (#1126 review).
- `GET /api/admin/submissions/{id}/records` answers `documents` (the latest stored Trust Report copy for each kind and audience, with its version, how many are kept and size; a covering dealer's copy is named by that dealer's dealership), `charges` (billing charges found by their keys), `shares` (shared links: made, ends, active or expired; the newest 100, chosen in the query) and `tu_lookups` (the logged and last TransUnion lookups, by VIN or M&M code, with the figures and the code TransUnion matched; a car valued before answers were kept lists its valuation's lookup from `tu_values_fetched_at`, unless its quote is already listed). A lookup's `result` is `found` (a trade or retail value), `no_match` (TransUnion confirmed no car, MSG039), `no_price` (anything else without a value, such as a recognised car with no trade or retail yet) or `error`. `who` is the person's name, or null when the log holds only a contact detail (an email or phone number). A lookup's `by` is `mm_code` or `vin` only when its record says how it asked (`mm_used`, from #1122; a failure from #1182); a lookup from before that has `by` null, never an assumed `vin` (#1182). The row added for the car's valuation, when its lookup isn't otherwise listed, takes `by` from the car's `tu_values_found_by` when that is `mm_code` or `vin`, and stays null otherwise (#1184). Each list is newest first and holds at most 100. It returns metadata only: never a PDF, a seal, a link's secret or personal details, and it calls no supplier. It gives no seal state or amounts: stored copies do not record the seal, and prices live in Lago.

### Pricing agent cover history

Scope and pagination reviewed on 14 December 2026 for #856.

The [cover history handler](../../backend/routes/cover.py) serves `GET /api/cover/mine?all=1`. It compares the signed-in agent to the exact string owner. A legacy list containing the agent grants no access. Pages retain the existing zero-based offset, maximum 200 offers, date and ID descending, insertion order for ties and one extra offer for `has_more`. The page can be empty while more follow because a removed car still consumes its offer slot.

The offer read and car lookup share a read-only repeatable-read transaction. Only one exact scalar car ID can identify a card. Ambiguous or missing cars are omitted. With `activity=1` the handler returns only the Home projection, without notes or photographs. Full cards are enriched after the transaction ends. The [synthetic regression](../../backend/tests_docstore/test_cover_history_cost.py) checks agent scope, malformed keys, deletion, ordering and transfer bounds.

## 6. Client transport and session-safe concurrency

[mobile/src/api.ts](../../mobile/src/api.ts) defines BASE_URL from EXPO_PUBLIC_BACKEND_URL; callers supply /api paths. withSession attaches either the stored bearer or a cookie reference with credentials:include. JSON Content-Type default; FormData uses browser/native-generated boundary. apiFetch captures authGeneration, snapshots acting dealership (record dealership override for writes from all), checks generation before and after asynchronous token read; throws SessionChanged (status 0, cancelled true) rather than sending under a different session. It does not globally prevent every late successful UI response: screen hooks must apply generation/scope fences. 401 only ends the current generation's signed-in session, excluding login. Successful response parsed via text then JSON, otherwise {raw}; errors carry status and data. Network failure except AbortError and HTTP >=500 reported without body/query; error-report fetch bypasses apiFetch to prevent recursion. Reports from a previous session are retried without that session and with credentials:omit. Binary PDF helper uses fetch/blob or native file cache/share sheet rather than JSON helper.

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
| Idempotency-Key | One logical mutation attempt | Only endpoints that explicitly support it |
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

POST /api/submissions: dealer only; optional Idempotency-Key max length 100; existing dealer_id/key returns {submission,id,duplicate:true}; duplicate key race handled by rereading. No request payload hash comparison shown; same key should never be reused for different intended content. Review tenant scope on duplicate-return path (lookup uses dealer_id not acting dealership). Validates condition ratings 1–10 and service history except unseen; catalogue-backed entry needs verified catalogue; computes recon totals, new reference and quote, 409 if accepted TU quote cannot be used. Prepare media outside guarded transaction, insert submission, store media, named business event, saved-search and reward outbox. Database write guard protects DB state; external object uploads are not part of a PostgreSQL atomic transaction. Orphan cleanup and reconciliation are required. Response returns id and submission without photos. POST resubmit has a distinct flow: original ownership, the deal still open (pending or priced, no outcome, not archived or retracted; #1117 replaced the 14-day window), the acting dealership is the one that loaded the car, chained version; do not infer generic idempotency support. A car with active covers returns 409 `{code: confirm_cover_cancellation, count, token}` until the request repeats with the query parameter `confirm_covers=<token>`; the token binds those exact covers and the car's revision. The confirmed covers are cancelled in the new version's transaction, and the response lists them in `cancelled_covers`.

| Route | Inputs/output and scope |
| --- | --- |
| POST /api/photo-uploads | Raw image bytes (not JSON/base64), active dealer; stream-count limit; temporary ref scoped to dealer and dealership. On a reconditioning line the ref is written `upload://<id>` |
| GET /api/drafts | Own drafts without photos, disc or recon. Continue when has_more is true by passing the final updated_at as before and its id as before_id. |
| GET /api/drafts/{draft_id} | Owner draft; rebuilt photos and full data |
| POST /api/drafts | SubmissionDraft model; create/update own draft |
| POST /api/drafts/checkpoint | Dealer-only save with create_key. A repeated create can update the same initial revision once if it remains untouched and outside trash. Other updates require the draft id and revision from the last updated_at. Reuse unchanged media by slot. Returns id and updated_at, 404 if absent or 409 for conflicting changes. |
| DELETE /api/drafts/{draft_id} | Owner check, 404 absent. Optional revision protects newer edits and returns 409 if the draft changed. |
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

### Owner PDF downloads (#925 and #439, in review)

[Submission PDF routes](../../backend/routes/submission_pdfs.py) keep private, no-store responses. They check authorization before reading report inputs and recheck the current user and media fingerprint before serving an owner copy, including fresh builds when storage is disabled. A change during preparation returns 409. A full queue or a timed-out build returns 503. A fresh build from a missing or mismatched original fails without storing a partial version. [Build queue tests](../../backend/tests_docstore/test_stored_documents_bounds.py) exercise admission and timeouts with storage off. There is no profit analysis route: `/submissions/{id}/profit-analysis.pdf` was removed with the buy-in (#833) and answers 404 ([test](../../backend/tests_docstore/test_no_profit.py)). `/stats/deal-outcomes` and the admin per-dealership roll-up return counts only, with no profit total.

## 9. External API and supplier contracts

### Partner VIN API v1

[partner_api.py](../../backend/routes/partner_api.py). Partner auth SHA256 hashes high-entropy keys, looks up active client, optional explicit IP allowlist using governance.request_ip; 401 missing/invalid/revoked key, 403 IP refusal. Admin create/rotate/revoke and usage endpoints separate from consumer interface. Partner health public, lookup and current-month usage require key.

| Method and route | Contract |
| --- | --- |
| GET /api/partner/v1/health | {ok,service,version}; no session |
| GET /api/partner/v1/vin-lookup/{vin} | Clean VIN, length 11–25, key required; {vin,data,source,cached,call_id} on success |
| GET /api/partner/v1/usage/current-month | Client-scoped UTC month summary, lookup counts and amount_zar |
| GET /api/partner-api/docs.pdf | Public guide |
| POST /api/admin/partner-clients | Admin create |
| POST /api/admin/partner-clients/{client_id}/rotate-key | Admin key rotation |
| POST /api/admin/partner-clients/{client_id}/revoke | Admin revoke |
| PATCH /api/admin/partner-clients/{client_id} | Admin update |
| GET /api/admin/partner-clients/{client_id}/usage | Admin month report |

Reserve rate slot in partner_api_rate before counting trailing 60s window; expire slots at 120s, rejected slot removed; default 30/min. IMPORTANT implementation discrepancy: runtime uses int(client.get("rate_limit_per_min") or 30), so configured zero falls back to 30 although model describes zero disables; do not document zero as working. Cache-first successful VIN data in outvin_vin_cache, upstream on miss; response whitelabel removes known vendor keys recursively in dictionaries (not blanket sanitization of arbitrary arrays/values). Successful cache hits still billed. partner_api_calls records call_id/status/cost; audit insert in finally is best-effort and can fail independently of response. No consumer idempotency guarantee; GET lookup can bill and call vendor, so do not prefetch or automatically retry. Upstream exception details can reach HTTP detail in this route; review redaction. 400 bad VIN; 404 no data; 429 rate limit; 503 supplier not configured; 502 upstream failure; 500 unexpected. Financial reconciliation should detect absent call records; not guaranteed exactly-once billing.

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

Each source still reads the permitted submission fields and checks access. Approved owner searches keep their existing bookkeeping. A disabled or link-only result skips the drive lookup. Overlapping search sources can join an active lookup for the same signed-in user, dealership, submission and catalogue identity. The result disappears when the last caller leaves.

### Vehicle dropdown lists (#1019)

`GET /api/vehicles/options` ([routes/vehicles.py](../../backend/routes/vehicles.py)) returns the choices left for each field after the filters sent. Postgres groups the rows (`distinct_rows`), so only the distinct combinations leave the database. `derivatives` and `derivative_mm_codes` are empty until a `model` or `derivative` is sent. A derivative name can have another M&M code in another year, so a code is sent only when every matching row has the same one; the name itself is always listed. `count` is the number of catalogue rows that match. Makes and models an admin has hidden are left out for everyone but an admin. Answers are kept in the process until the catalogue or the hidden list changes. Each such change, once committed, clears them and moves a counter; an answer read before the change is returned to its caller but not kept.

## 10. Change polling, health and lifecycle

### Dealer list contract (#914)

`GET /api/auth/me?startup=1` skips dealer profile and cover originals. Omit the flag for ordinary profile reads. Admin startup keeps both images. The routes in `backend/routes/submissions.py` and `backend/routes/cover.py` add a nullable `change_version` to My Valuations, History, Waiting, Given and Declined, including empty pages. Each samples the session before the first list query. A missing field from an earlier release permits display but cannot establish freshness.

`GET /api/cover/mine?all=1&activity=1` selects a compact history page for Home. It keeps the existing agent check, sort order, limit of 200, page and continuation fields. Deleted cars can leave a page empty while `has_more` remains true. Without both flags the original card contract applies. The shared My Valuations request includes `cover_activity=1` for the additional event field supplied by #902. Servers without that extension ignore the query parameter.

On `GET /api/submissions/my` and `GET /api/trading-desk/receiving`, the optional `Accept: application/json; thumbs=v1` value may end in up to 96 dot-prefixed, lowercase, 32-digit hex keys. Unknown or malformed values keep the original inline response. [Image selection](../../backend/core/list_thumbnails.py) processes up to 4 MiB of inline image text per page, at most 256 KiB each. Every eligible row carries `thumbnail_key`, the first 128 bits of SHA-256 over the user ID, vehicle ID and outgoing image separated by zero bytes. A matching request key changes only the image field to null (`front_photo` on My Valuations or `thumbnail` on Receiving). Null without a key means there is no image. All other images travel as before.

The key cannot select a vehicle, redeem a photo or establish list freshness. Session checks, private no-store responses and pagination remain in force. [Route tests](../../backend/tests_docstore/test_trading_desk.py) cover different dealerships and photo removal. [Synthetic measurements](../../backend/tests_docstore/test_list_thumbnails.py) isolate packing, JSON and gzip costs.

Give Cover also accepts this header on `GET /api/cover/submissions`, `GET /api/cover/mine` for standing covers and `GET /api/cover/declined-submissions` (#1240). [The handlers](../../backend/routes/cover.py) apply it to the final authorised rows after the image checks. A match suppresses only `thumbnail`. Visits, viewed flags, prices and list versions still come from each read. History (`all=1`) remains unchanged.

### Private vehicle search (#1385)

`POST /api/vehicle-page` is a dealer-only read. Deploy the [route](../../backend/routes/submissions.py) before the new app. Keep the existing GET contracts below for older clients. The [body](../../backend/core/vehicle_page.py) takes `history` (default false), literal `q` (up to 160 characters), inclusive `start`, exclusive `end`, `outcome`, `sort`, `direction` (1 or −1), a nonnegative `offset` and `export`. Normal pages return up to 40 submissions, `limit`, `offset`, `next_offset`, `facets`, `total` and `change_version`. History export pages return up to 500 rows with only CSV inputs and IDs. Invalid sort, outcome, length or offset returns 422. The optional thumbnail header applies only to display rows.

### Paged worklists (#586)

| Read | Worklist contract |
| --- | --- |
| `GET /api/submissions/my?worklist=1` | Up to 40 of the newest 1,000 listed cars. Existing access, archive and retraction rules apply before the cap. Home and Current covers can still request the complete window. |
| `GET /api/history?worklist=1` | Up to 40 cars from the newest 4,000 in scope. This mode covers All time. Combining it with `q` or `since` returns 422. Retracted cars remain outside the dealer facets. |
| `GET /api/admin/submissions` | Admin permission required. The cockpit uses `bucket` with `limit=40` for the queue. The Home preview adds `recent=1` with `bucket=incoming&limit=4` to rank incoming cars by submission time, falling back to creation time. Bucket counts keep their 4,000-car window. |

The [dealer page selector](../../backend/core/dealer_worklist.py) returns `facets` with all, progress, done, nodeal and check counts before the requested `outcome` filter. The filtered count is `total`. Only `next_offset` continues a page. `truncated` indicates a capped source window. The full projections repeat the dealership predicate alongside the chosen IDs. On History and the admin list, `omit_images=1` skips the thumbnail projection for exports. [Integration cases](../../backend/tests_docstore/test_my_submissions_cap.py) check isolation, counts and export behaviour.

[GET /api/changes](../../backend/routes/changes.py) defaults to a JSON snapshot. With `Accept: text/event-stream` a visible client receives the same opaque fields in single-line JSON data frames. The [revision store](../../backend/core/live_changes.py) registers interests before the first snapshot. `dealer_only=1` narrows wakeups to dealership changes, and `activity=1` adds the signed-in activity signal. Each change or 25-second heartbeat rechecks the token and current audience. An absent profile or unavailable version produces a null version. An expired token closes an existing stream. JSON reads still return 401 for invalid tokens. Streams carry no replay log, so every reconnect starts with the current snapshot.

GET /api/operations/live tests process liveness; ready checks startup completed, not draining, writable DB and required users/dealerships/submissions tables. Readiness tests permission through no-row guarded UPDATE rolled back; shared in-flight check and cached result 2s; timeout 2s subject to diagnostic budget. It does not prove every schema migration, vendor, object store or HA writer fence. Startup requires unique indexes; query indexes and performance backfills run in background. Startup migrations advisory-lock serialized; shutdown marks draining first, flushes governance, stops scan writer, cancels and awaits jobs, closes pool. [ops readiness](../../backend/core/ops_readiness.py), [server.py](../../backend/server.py).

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
| 503 busy | Distinguish edge missing limiter/secret, admission and pool/lock/statement timeout; check readiness, metrics and DB pool |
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
- Partner zero-rate setting mismatch, exception detail exposure, and best-effort usage ledger noted in code inspection; not fixed in docs-only PR.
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
Each request applies its own visibility rules after the read. See `backend/tests_docstore/test_tenancy.py` for scope and day-boundary coverage.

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

## Dealer management centre

Applications omit emails that already have accounts and page newest first. The directory orders by case-insensitive name and ID. Treat next_after as opaque. Invalid cursors and searches containing null characters return 422.

[Directory routes](../../backend/routes/regional_managers.py) separate pending applications from dealer lists. Only administrators can see applicants and filter dealerships by archived users. Group search supports paging. The brief dealership response omits billing data and totals.

### One dealership from the directory (#1049)

`GET /api/admin/dealer-directory` accepts an optional `dealership_id` (at most 100 characters). It returns that dealership in the usual shape, or an empty list when it does not exist or is outside the caller's scope. Names repeat, so a search can't be relied on to find a dealership that was just added.

## Regional invitations and account settings

GET /api/admin/access-network searches groups and independent dealerships. GET /api/admin/people accepts group_id, independent_id or unassigned, optional branch_id and view, and returns sites and a sorted page of users. Use role=network without an organisation to find all dealer and regional accounts. Destinations for that result page are loaded in one group lookup. Both are administrator-only. PUT /api/admin/users/{user_id}/regional-scope accepts an optional home object with the dealership ID and previous and desired Manager and Give Cover flags. GET /api/admin/regional-managers/{user_id} supplies assignment labels on demand. PUT /api/admin/regional-managers/{user_id}/status validates the current version and requires recent strong authentication. POST /api/admin/regional-managers/preview accepts details=true for a page of matching dealerships and reasons. PATCH /api/admin/users/{user_id}/permissions accepts is_manager and/or is_cover_agent and changes only those sent; it reads the stored flags locked (FOR UPDATE) in the same transaction as the write and its event, so two overlapping changes to one person both stick (#1085).

The [regional manager API](../../backend/routes/regional_managers.py) accepts a group_id, email and two names. The create response reports invitation delivery and never contains the setup link. The admin preview endpoint counts unique live dealerships. Regional sign-out ends all sessions for the caller.

## Regional network performance

[Network performance](../../backend/routes/regional_managers.py) accepts a 30, 60 or 90 day period for administrators and regional managers. A private, uncached response contains the current and previous submission cohorts, active user and dealership counts, and up to 20 dealership summaries. The priced count requires a trade value. Conversion counts explicit decisions only and is null when there are none. Automatic expiries count as unanswered. The report omits turnaround and sold totals.

## Opt-in recon photos (#609, in review)

`GET /api/submissions/{id}?light=1&recon_links=1` lets an authorized owner or admin receive signed display links in `photo` and `photos` on eligible recon lines. Older requests and covering dealers keep the existing inline shape. [The photo route](../../backend/routes/submissions.py) checks current scope and the recorded line binding on a recon lookup before a 200 or 304. A missing binding returns 404. An absent or revoked grant without another session returns 401.

## TransUnion values reply (#1013)

`POST /api/kredo/tu-values` returns `trade` and `retail` from one pair of figures in the reply: the normal prices, or TransUnion's own estimated
prices when both normal ones are 0. Both are null only when the reply has neither pair. The fields and their types are
unchanged. See [the lookup route](../../backend/routes/market_values.py).

The car form (`submission_id`) also returns `value_estimate`: the estimate dealers see, worked out from the car as it is
after this answer, for a fresh or a reused answer, or null when TransUnion's value stands (#1126). It is the same
`core.value_estimate.estimate` the car read gives, from one small projected read of the car, so a screen needn't read
the car again (that read can start the market guide's own supplier fetch). The direct form is unchanged.

The direct form also accepts an optional `mm_code`: the car's M&M code, used only when TransUnion finds no car for the VIN
(#1120, in review). The car form takes the car's own code. The reply's fields are unchanged. The car form replies 409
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
requires fresh consent. A stale inspection revision requires reopening the editor. Success includes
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
| `GET /api/admin/dealer-directory/car` | `id`. Returns `car` (allowlisted fields, signed photo links and the outcome) and `covers` (100 at most: dealership, amount, status, time and which one bought the car). |

Both are for regional managers only, answer 404 outside their assigned dealerships and are sent with `Cache-Control: private, no-store`. The list decides which cars are in the period with the regional report's own rules and date expression ([regional.py](../../backend/core/regional.py): not a draft, replaced or deleted; `created_at`, else `submitted_at`, read as an instant with its offset; from the start of the period up to now), so the numbers on the two screens agree for legacy, offset and future-dated records too. Only then are the fifty cars of the page read, and only the fields it shows; photos are links, and no supplier is called. Each cover's dealership is the one recorded with the offer (`agent_dealership_id`); only an older offer without one falls back to where its agent is now. The [tenancy reference](tenancy-architecture.md) has the access rules.
## Operations wall read contracts (#1050)

Both options below are opt-in on existing admin GET routes. Keep the normal session and private, no-store response policy. Other consumers retain their existing response shape.

- [`/api/operations/snapshot?wall=true`](../../backend/routes/operations.py) fixes the topology and provider window at five minutes. `topology.traffic.series.api` contains up to 15 one-minute buckets including the current minute. The request omits top-level `endpoints` and `flows`, projects shared instances to ID, observation time and staleness, and suppresses client performance rows. The normal security-operator and sampling rules still apply to Home measurements. Add `workflows=true` for completed-minute comparisons. All sections refer to the same collection and server.
- [`/api/operations/database?summary=true`](../../backend/routes/operations_insights.py) returns connections, waiting locks, cache hit ratio, deadlocks, size, completeness and cache age. It uses the same diagnostic lock, deadline and cache as the full response. Projection saves transfer and excludes the query and table inventory. A cache miss still runs the underlying diagnostics.

[Contract tests](../../backend/tests_docstore/test_operations_insights.py) cover the two windows and response projections. The wall adds no write endpoint. Acknowledgements use the existing authenticated action.

## Inbound traffic contract (#1050)

The admin snapshot exposes `topology.traffic.sources` when the topology is requested. The [flows route](../../backend/routes/operations_insights.py) exposes the same `sources` field. Each of `web`, `mobile` and `webhooks` carries requests, requests per minute, HTTP 4xx and 5xx counts, p95 in milliseconds, completeness, status and the last observed UTC time on the current process. Request counts in `history` align by index with `series.api`. A null bucket marks an unknown minute. The wall uses five minutes for totals and fifteen buckets for history. Mobile and webhook breakdowns split the same totals by platform or registered callback. Duplicates are a subset of attempts. Webhook rows also return `unverified_4xx`, a subset of `client_errors`. Subtract that count from both attempts and total HTTP errors to calculate the delivery failure rate. If no attempts remain, show a dash. The API applies the same exclusion to p95 and status.

Optional Home samples appear only on eligible security-operator snapshots while client sampling is enabled. Clients tolerate a missing source map during rollout. The API total also includes preflights, unmatched requests and unclassified clients. See [source tests](../../backend/tests_docstore/test_ops_inbound.py).

## Days in the live feed (#1063)

`POST /api/submissions` and `POST /api/submissions/{id}/resubmit` accept an optional `feed_days`, a whole JSON number from 1 to 30. Anything else, such as `true`, `"7"` or `7.0`, returns 422. When it is missing, a new car gets 14 and a re-submitted one keeps the original's. Responses keep `feed_until` as the date to show. On `GET /api/admin/dealer-rating`, cars now fall due when their own time in the feed ends, and `due_by` is the time of the read. `GET /api/app-config` reports `features.feed_days: true`. It is not a switch: it tells the app that this server keeps a car's own days.
## Security wall and frozen replay (#1053, in review)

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

## Shared valuation links (#1092)

[routes/share_links.py](../../backend/routes/share_links.py) adds four endpoints. Only the first needs a session.

| Endpoint | Who | What it does |
| --- | --- | --- |
| `POST /api/submissions/{id}/share` | The dealer whose dealership loaded the car | Makes a link while the car is in the live feed. Returns `{url, expires_at}`; the URL is `/share#<token>`. 403 for other roles, 404 for another dealership's car, 409 off the feed, 429 past about 200 live links per dealer (a soft cap). |
| `GET /api/share?token=` | Anyone holding the link | The car's rendered fields only (`core/cover_view.for_share`), the sharer's name, dealership and phone, and when the link ends. |
| `GET /api/share/status?token=` | Anyone holding the link | `{expires_at}` only: the small read the open page repeats every minute and when it comes back into view. |
| `GET /api/share/photos/{digest}?token=` | Anyone holding the link | One of the car's own photo display copies, never the licence disc or another car's photo (404). |

Every read answers 410 for no token, an unknown or expired one, or a link whose car has ended: sold, withdrawn, out of the feed, moved to another dealership, or relisted since (a new stay in the feed). The page tells 410 (ended) apart from any other failure (try again). The access log prints the token redacted, and answers are no-store.

## Dealer onboarding commands (#968, in review)

The [application contract](../modules/dealer-onboarding.md) adds POST `/api/access-requests/draft` with four commands. Start returns a new capability. Read, save and discard carry the capability in the JSON body. Save and discard compare the draft revision under the same lock used for final submission. A stale command returns 409 and requires a fresh read. Expired or discarded capabilities return 404. Final POST `/api/access-requests` accepts the extended application with its draft token and revision while keeping the original short form valid. Repeated promotion returns the original reference.

Supporting documents (#728): POST `/api/access-requests/draft/documents?kind=…` takes one file as the raw body (not base64 in JSON) with the capability in the `X-Draft-Token` header, which CORS now allows; it answers 201 with the file's listing, 413 over 10 MB, 422 for a refused file, 409 at a limit or once the application is sent, and 503 without R2. POST `/api/access-requests/draft/documents/delete` removes one. Admins read files at GET `/api/admin/onboarding/{id}/documents/{document_id}` and, after acceptance, under `/api/admin/dealerships/{id}/verification-documents`; files go out as attachments with `no-store`.

### Accepting and declining applications (#724, in review)

Two admin-only commands decide an application listed in Cockpit > Accounts > Applications. POST `/api/admin/onboarding/{application_id}/accept` takes `manager`, `cover_agent` and an optional `dealership_id`. It creates the dealership from the application (or uses the named live dealership), creates the dealer account with a generated password, and marks the application `accepted`, in one transaction. It returns the dealership, the user, `welcome_email` and `password`. When notification email is ready (#1130), the same transaction queues a welcome email whose single-use link lets the dealer choose a password, `welcome_email` is true and `password` is null. Otherwise the generated password is returned once. Decline returns `applicant_emailed`, true when a short note to the applicant was queued in the same transaction; it never includes the reason. A dealership name already in use returns 409, with `dealership_id` and `dealership_name` when that dealership can take the person. An email that already has an account returns 409. POST `/api/admin/onboarding/{application_id}/decline` takes a one-line `reason` and creates nothing. Both lock the application first, so a second decision answers 404. Responses are no-store.

### Needs information and applicant emails (#724, #727, in review)

POST `/api/admin/onboarding/{application_id}/request-info` (admin, full applications only) takes `message` (up to 1,000 characters, plain text), marks the application `needs_info` and returns `status` and `applicant_emailed`; the application stays decidable. The applicant answers through POST `/api/access-requests/reply` (`read` or `send`, with the link's secret as `token`) and adds files through `/api/access-requests/reply/documents` with the secret in `X-Reply-Token`, which CORS now allows. The draft endpoint gains `send_link`, `resume`, `send_code` and `verify_email`. The submission answers the short `AP-` reference and `receipt`. The applications list takes `status` (`new` or `needs_info`) and returns `answered`; the detail read adds `status`, `reference`, `history` and `email_confirmed`. Every response is `no-store`. Details in the [module reference](../modules/dealer-onboarding.md).

## Notification preferences per channel (#1130)

GET and PUT `/api/notifications/preferences` gain two keys, `feed_ending` ("My car is leaving the live feed", email) and `cover_outcome` (the covering dealer's accepted, declined or cancelled emails), both on unless switched off. GET also returns `email`: the separate email switch of each item sent by push and email (today `cover_offer_received`), which follows the push switch until the dealer sets it; each catalogue item names its `channels`, `always` and `linked`. PUT takes `email` beside `preferences`; the save rule is unchanged (only the keys sent, unknown keys and keys without their own email switch ignored), and an older app that sends only `preferences` still works. No cover route changes its request or response: the emails are queued beside the existing pushes.

GET and PUT also return `email_follows` (review of PR 1140): for each email switch, whether the dealer has never set it, so it still moves with the push switch. The app mirrors such a switch when push changes and stops following once the dealer sets the email switch (back to following if that first change fails). From a save's reply it reads only what that save decided, never other switches, since a reply may be older than a save that landed after it. `cover_wanted` is one linked switch for every channel a saved search alerts by (push, email or WhatsApp, as each search is set).

## Notification templates (#1130)

Admin only, under `/api/admin/notifications/templates`. GET lists every editable template with its state (revision, draft saved, live version). GET `/{event}/{channel}` returns one template: its variables, the parts an admin may edit and their limits, the fixed footer, the standard wording, the draft, the published wording and the last 10 published versions. POST `/{event}/{channel}/preview` renders the given parts (or the published wording) with sample values and returns `{problems, rendered}`; it changes nothing. The changes need step-up and the template's `revision` (409 when another admin changed it first), and are audited in the same transaction: PUT `/draft` (`{revision, parts}`), DELETE `/draft?revision=`, POST `/publish` (`{revision}`: the saved draft becomes the next version), POST `/restore` (`{revision, version}`, 0 for the standard wording, into the draft) and POST `/test` (`{request_id, parts}`: to the admin's own address, five tests an hour with the provider test, a repeated `request_id` is the same message). Wording that breaks the rules is refused with 422 `{code: "wording", detail, problems}`. An unknown event, or `admin_test`, is 404.

## Admin car page reads (#1126, in review)

The admin car page uses the existing one-car read (`/api/submissions/{id}?light=1&recon_links=1`), the covers read, and `/api/admin/audit?collection=submissions&entity_id={id}&limit=100` for History. Documents, charges, shares and TransUnion lookups come from `/api/admin/submissions/{id}/records`, read only when the Documents tab opens. The [earlier-valuations route](../../backend/routes/admin_submissions.py) (`vin-history`) now also returns overall condition, accident damage, the TransUnion trade value and price source, and each earlier valuation's highest standing cover (`highest_cover_zar`: not declined or cancelled), so the compare card needs no second read. That figure comes from one read of two cover fields trimmed in Postgres, with no agent-name lookup: for 50 matches with 20 covers each the response fell from 29.4 KB to 9.2 KB (review of PR 1136). The covers read (`/api/submissions/{id}/covers`) lists at most 100 covers: the open ones first, then the accepted one, then the rest, each group highest first, so a sold car's buyer is always listed; its `counts` (`open`, `all`) are for the whole book.

## Ownership in the covering dealer's Trust Report (#1124, in review)

`GET /api/cover/submissions/{sub_id}/trust-report.pdf` keeps its contract (PDF, `no-store`, per-agent stored series). Its content now includes the car's ownership history and ownership report pages, printed as in the loading dealer's copy; see [reporting architecture](reporting-architecture.md). `GET /api/cover/submissions/{id}` still returns only the ownership report's status.

## Secrets register (#1163, in review)

[routes/admin_secrets.py](../../backend/routes/admin_secrets.py) serves the cockpit's register of deployment secrets. Every route needs an admin. None returns or accepts a secret value: the request models have no field for one and refuse unknown fields.

| Route | Purpose |
| --- | --- |
| `GET /api/admin/secrets-register` | The catalogue from [core/secrets_register.py](../../backend/core/secrets_register.py) merged with the recorded details. For each setting it says only whether this server has a value; for a cockpit-installed key, when it was installed. `Cache-Control: private, no-store`. |
| `PUT /api/admin/secrets-register/entries/{entry_id}` | Records the owner, the day the value last changed (`YYYY-MM-DD`, not in the future), where the backup copy is kept and notes. |
| `POST`, `PUT`, `DELETE /api/admin/secrets-register/custom[/{entry_id}]` | Adds, changes or removes an outside account the code does not know about (at most 100). `POST` and `PUT` carry the account and its details (owner, last changed, where the copy is kept, notes) in one body and write both in one transaction, so a refused detail leaves no account behind and the revision unmoved. A name must differ from every catalogue name and every other added entry, ignoring case and outer spaces, on create and on rename; a rename may keep its own name. |

Each write is one request. It carries the register's `revision` as the client read it and gets 409 when another admin saved first; the client must then read the register again and start a new change from the current entry, never resend the old body with the new revision. Other answers: 404 for an unknown entry and 422 for "nothing to change". Text that looks like a key, a token, a connection string with a password or "password: ..." gets 422 with `{"code": "looks_secret", "field": ...}`. Each write and its audit event (`secrets_register.*`) commit in one transaction under the `secrets.register` lock. The writes ask for no step-up, since nothing stored is a credential. The details live in the existing `operations_settings` table. See the [configuration register](configuration-register.md#secrets-register-1163).

## Two-factor test switch: start time per account (#1129, in review)

On a testing server, MFA_TEST_OFF lets the accounts in MFA_TEST_OFF_EMAILS sign in with a password only. Those sessions carry the "tst" method and count only from the time their account was last listed with the switch on. That time is kept per account (a hash of the address, never the address) in the `mfa_test_off` record of `operations_settings` and read at start-up by `load_mfa_test_since`. Adding or removing another account no longer ends anyone else's sessions: before this, any change to the list reset one shared time and signed every tester out (the owner was signed out on development on 15 Dec 2026). Turning the switch on, or listing an account again after it was removed, still starts that account from the restart, so no old session revives; turning it off still ends them all. The single time stored before this carries over when the list is unchanged. The commercial service refuses to start with the switch. Speed and cost: one small read at start-up, as before; nothing per request.

## Restricted standby API (#1158, in review)

[ReadGate](../../backend/core/standby.py) limits the development standby to health checks and five authenticated GET paths. Home analytics, the recent submissions ticker, cover counts and both deal outcome views use the ordinary security middleware and routes. Origin authentication runs first. A new ready challenge header returns a host, revision and nonce bound HMAC only after the writer and schema checks pass. The standby rejects business writes and WebSockets before dispatch. The primary API contract is unchanged.

See [development recovery](../modules/development-recovery.md) for configuration, verification and rollback.

## Backup API boundaries · #1168

The five administrator-only routes under `/api/backups` separate the revision check from the overview and cursor-based journal. Filtered CSV export is a recorded POST. Only a freshly authenticated security operator can acknowledge, adjust thresholds or request an external action. An accepted submission returns before the provider completes the task. The existing outage route exposes an aggregate only.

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

For the dealer’s own vehicles, [My Submissions](../../backend/routes/submissions.py) accepts `GET /api/submissions/my?dashboard=1` (#1302). The normal authenticated scope and list version apply. Home receives the usual envelope and ordered rows with vehicle identity, search fields, status, dates, deal outcome and offer inputs, cover counts, highest open amount and feed eligibility. It skips images, estimates, recon detail and agent names. Requests for activity, worklist facets, a limit, a nonzero offset or a specific outcome retain the full contract. An older API safely returns full rows.

[Cover routes](../../backend/routes/cover.py) accept `dashboard=1` on the first ordinary window for `GET /api/cover/submissions` with `worklist=1` and `GET /api/cover/mine`. The client asks for 40 rows. The existing maximum is 60. The compact response has `submissions`, `change_version` and `truncated`. It omits totals, continuation offsets, filter choices, pictures and saved selections. A truncated result is a lower bound. Personalised visits, searches, explicit sorts and subsequent windows keep the full protocol. Old clients omit the flag and old servers return a compatible superset.

Both reads require cover-agent permission. Candidate selection precedes a fresh dealership, offer and deal check. The extra candidate is only a truncation signal. No rejected row is replaced or exposed. [Window tests](../../backend/tests_docstore/test_give_cover_lists.py) compare ordered rows with the ordinary responses and check that anonymous and non-agent access still fail.

#### Scoped totals and previews (#1385)

The optional `totals=1` flag on the plain owner dashboard returns `totals` and a preview of
the 40 newest open vehicles plus up to 25 each for largest gaps, longest waits and imminent
deadlines. IDs are deduplicated and checked again against the caller's scope. The counters
cover all eligible vehicles. The fields are `mine`, `calls`, `hasCover`, `needsCover`,
`mineDue`, `waiting`, `oldest` (milliseconds), `gaps` and `gapTotal` (rand). More than 20,000
candidate records or uncertain offer totals restore the ordinary bounded contract.

With `totals=1` the plain Waiting dashboard returns `available`, `viewed`, `unseen`,
`queueDue` and `today` (SAST) under `totals`. Its query uses the same eligible stock for
the counts and ordered keys. Views are limited to this user and visible dealerships.
In either response `truncated` describes the rows. Missing or null totals mean that only
the rows can be used. An unsuccessful membership recheck discards the aggregate.
Filtered and personalised requests keep the existing contract.

## Sign-in and cover list reads (#1196)

[issue_session](../../backend/routes/auth.py) calls clear_sign_in after the final account check. One deletion targets both completed failure buckets and the caller’s own reservation, leaving other pending attempts in place. No client contract changes. [Cover lists](../../backend/routes/cover.py) count offers for the visible submission IDs using the existing string index. Each card still receives open_cover_count, including zero. Missing and null status count as standing, as does active.

## Desktop finding count (#1199)

GET /api/admin/findings/summary?badge=1 uses the same administrator dependency as the full [summary handler](../../backend/routes/governance.py). PostgreSQL counts the open findings and the response contains only the integer open. Omitting badge or passing false retains the detailed breakdown, scan state and coverage. This permits either release order because the previous handler also returned open. Test anonymous, dealer and administrator access with [the badge contract](../../backend/tests_docstore/test_findings_badge.py).

## Market card response (#1203)

The authenticated [listings route](../../backend/routes/live_listings.py) accepts card=1. It applies the same name, year and submission access checks as the full read. On success the response includes comparison metadata and rows containing year, price, match, similar and unconfirmed. Omitting the flag preserves the entire popup response. Disabled, failed and link-only results retain their status.

## Staged security wall reads (#1204)

The admin-only [security wall](../../backend/routes/security_ops.py) accepts part=local for masked events, current control readings and a loading status, or part=analytics for provider aggregates only. Each response remains private and no-store. The default full read keeps the existing contract. Combining replay=true with either partial mode returns 422. The live API never accepts a caller-selected timestamp for provider queries.

## Admin database status (#1103)

The admin-only `GET /api/operations/database` details include the migration preparation timestamp, commit, last verification and any recorded refusal. The field is optional during a mixed-version rollout. Its state distinguishes a missing record, unknown reading, prepared, verified, incomplete and blocked. The summary form does not include migration metadata.

### Report PDFs carry no price (#848, in part)

`GET` of an ordered car report's PDF (`routes/vehicle_reports.py`) and of a VIN report's PDF (`routes/vin_reports.py`) return documents with no cost line. `REPORT_PDF_VERSION` is 2026-12-16, so a stored copy made before is rebuilt on its next request (one build, then reused).

## VIN match warning (#1044)

`POST /api/vehicles/vin-check` takes `vin`, `make`, `model`, `year_of_production` and `manual_entry` from a signed-in user and answers `{"problems": []}`, or one entry per difference with `field` (`make`, `year` or `model`), `vin_says`, `picked` and `text`. The VIN is in the body so that no access log keeps it. [vin_match.py](../../backend/core/vin_match.py) reads the catalogue and the caller's own TransUnion lookups; it never makes a lookup. The model is compared only with the caller's fresh lookup for the acting dealership that TransUnion answered from the VIN alone: a lookup asked by a vehicle code (`mm_used` set, #1120), one made before that was recorded, or an older one when a newer VIN lookup found no car, gives no model verdict. A lookup log or catalogue read that fails or takes over 3 seconds also gives none; the make and year answers stand and the route still answers 200.

The check is made for the dealership the car is for: the app sends `X-Dealership-Id` as the TransUnion lookup and the submit do (sign-in already refuses a dealership the caller does not act for, and the route checks it against `dealership_scope` again). A caller viewing all dealerships names none and gets no model verdict. At the last check the body also carries the accepted quote as `tu_quote_id`, which is read through the same ownership, dealership and freshness tests as at submit, so the model the dealer is warned about is the one the server records.

`POST /api/submissions` and the re-submit route accept `vin_warning_skipped`, and `vin_check_unavailable` when the app's last check couldn't answer; the mismatch record and its audit entry then say it isn't known whether a warning was shown. The server makes the comparison again itself, so a car is saved whether or not the app sent the flag, and a mismatch is recorded either way. When the request names an accepted TransUnion quote, that quote alone is read for the model.

## Automatic ownership re-order (#1114)

`routes/cartrust_reorder.py` adds no endpoint. A car's ownership report delivered with no ownership section is re-ordered once by the system, from a check job (in the operations console) that reads the open holds that are due; the CarTrust callback only wakes it. POST `/api/kredo/cartrust/order` and the callback keep their contracts. The supplier call moved into `_kredo_order` in `routes/cartrust.py`, which the dealer's order route and the re-order share. A callback is matched to either of the car's two orders (the dealer's and the re-order), each with its own signing order, and an order's late part is no longer discarded when the other order's guid replaced the active one. A standalone VIN order is not part of this: it keeps a 30-minute hold. Vehicle status, cover and PDF reads distinguish first delivery from background ownership enrichment; the latter is capped at 30 minutes from the original order.

## Reading API latency (#1255)

`GET /api/operations/snapshot?wall=true` adds `sign_in_timings` for security operators. Each phase carries only a fixed key, count and approximate p95 in milliseconds for this server over five minutes. A missing phase has no samples. For the last complete API minute `over_limit` estimates the affected count using the same histogram as p95. `isolated_slow` flags one or two over-limit samples among fewer than 20 calls. Older clients can ignore both fields. The sign-in request and response formats are unchanged.

## Operations console fixes (#96)

Five operator routes let an administrator fix problems from the console. `GET /api/operations/remediation` (admin) lists the kill switches, the operators an incident can go to and the Railway links. `POST /api/operations/switches/{name}`, `POST /api/operations/queries/{pid}/stop` and `POST /api/operations/incidents/assign` need a security operator with a passkey or authenticator-code sign-in in the last 10 minutes (`ops_operator`), re-checked on the actor's locked row, and a reason. `POST /api/operations/security/addresses/{ip}/block` follows the Security console's operator transaction. Each writes its audit record in the same transaction. Contracts: [Operations Control Centre](operations-control-centre.md#fixing-from-the-console-96).

## Sign-in response and phase timings (#1255, in review)

The direct password path in [routes/auth.py](../../backend/routes/auth.py) times the combined reservation and failure cleanup under `release_attempt`. The `audit` phase still records the sign-in before returning. The response keeps the existing field allowlist. When pictures are requested, only the two picture fields from the locked account go to the existing photo resolver. Session restore still reads pictures separately. The startup view for dealers continues to omit both.

## Give cover personalisation (#1159, in review)

The same permission protects `GET /api/cover/preferences/makes`. It returns dealer-visible names in `makes` and up to twelve of those names in `popular` from the cached daily order. No trade volumes, identities or prices are returned. The write endpoint checks canonical make keys against this same list and rejects unavailable selections with HTTP 422. An empty reset or skip bypasses the catalogue read.

[The make action](../../backend/routes/cover.py) uses `PATCH /api/cover/preferences/make` with a current catalogue make and a strict integer vote. Values −1, 1 and 2 set pass, like and favourite. Zero removes only that make. The cover-agent permission is required. Unknown keys, unavailable makes and extra fields return 422. The server locks the signed-in user, reads their current settings, changes one key and returns the complete picks and unchanged learning switch. It accepts no target user or dealership.

`PUT /api/cover/preferences` accepts only the known make, body and mileage keys with integer votes plus an optional Boolean learning setting. Its cover-agent dependency also protects `GET /api/cover/submissions?worklist=1&personal=1`. The server derives the account and dealership scope and reads preferences from a separate row for that user. The response distinguishes null picks from an empty object and marks cars that can take another price with `needs_new_cover: true`. The card's optional `preference_bonus` is a positive aggregate activity score. Home and older callers keep their current contract.

See [Give cover preferences and recommendations](../modules/cover-picks.md) for the contract, ordering, test coverage and rollback.

## Small fixes, 16 December 2026

- `PATCH /api/admin/users/{id}/permissions` accepts only JSON `true` or `false` for `is_manager` and `is_cover_agent`; a string, number or null is refused with 400 and changes nothing (#1089).
- `GET /api/app-config` `features` carries `billing` (true when the billing module is installed). Managers' apps skip `GET /api/billing/account` when it is false (#924).
- `GET /api/admin/audit/events` lists retired events (`submission.priced`, `submission.repriced`, `cover.expired`) after the live ones in their group, with `retired: true` (#638).
- `GET /api/notifications/preferences` no longer offers `vehicle_priced`, which had no sender (#1075).

## Named events commit with their change (#326)

The routes that cover, decline, record an outcome, move stock, decline or delete a submission, request a password reset and order a report now write their named audit event inside the transaction that makes the change. A failed event write rolls the change back and the route answers 500, instead of the change succeeding with the event left in memory to retry. Responses and status codes are otherwise unchanged. `tenancy.write_guard` and the stock lock open the audit table before their transaction, so a first request after start-up never waits on a second connection.

## Vercel removed (#1265)

`GET /api/operations/deployments` (the Vercel release list) is removed and answers 404. The Operations snapshot's `deployment.version` and `region` come from `APP_COMMIT_SHA`, Railway's variables or `GIT_COMMIT` only. The Cloudflare gateway source sends a web request only to the bound static web Worker (`WEB_DEV`), or answers 503 when none is bound; it no longer has a Vercel route or keeps a web copy in the shared cache. The live gateway changes at its next approved release. `mobile/vercel.json`, the ignored-build script and the uptime check's retired-address guard are gone.

## Alert centre and a switch for every push (#449, #1282)

Three signed-in routes in [account](../../backend/routes/account.py): `GET /api/alerts` (the caller's 30 newest, with `unread` and `next`, the cursor to pass as `before` for the next page, or null on the last), `GET /api/alerts/unread` (one count) and `POST /api/alerts/read` (`ids`, at most 100, or `{}` for every unread one). All three cover only the caller's own alerts about dealerships they reach now (`tenancy.dealership_scope`, one lookup per request; review of #1288). The preferences catalogue replaces `cover_outcome` with `cover_accepted` and `cover_lost` (push and email) and adds `valuation_declined` and `outside_reply` (push only); PUT ignores keys outside the catalogue, `cover_outcome` included. The decline in [admin submissions](../../backend/routes/admin_submissions.py) now uses `send_push_gated` with `valuation_declined`; the accepted ([deal](../../backend/routes/submission_edits.py)), declined ([cover](../../backend/routes/cover.py)), condition-cancelled ([condition covers](../../backend/core/condition_covers.py)) and outside-reply ([guest](../../backend/routes/outside_guest.py)) pushes carry their switch as `pref`. Details: [notifications](notifications-architecture.md#alert-centre-built-449).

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

`GET /api/cover/submissions?queue_only=1` requires the usual cover agent access. It returns only `{"ids":["example-1","example-2"]}` in the ordinary standalone Waiting order. This option takes precedence over list options, including `visit`. It does not record a visit, clear declines, fetch saved IDs or enrich cards. The existing cap of 500 candidates plus up to 500 returned for another price applies before personal exclusions. Each detail read still checks access. See the [route](../../backend/routes/cover.py) and [queue parity test](../../backend/tests_docstore/test_give_cover_lists.py).

## First picture on the Waiting page (#1312)

The indexed vehicle read selects the preview and the remaining text rows in one statement. The picture is tied to the first requested ID, even if the database returns the rows in another order. Eligibility and photo checks run before the response is built. The agent still receives a pending thumbnail if the first ID is unavailable or the image is too large.

`GET /api/cover/submissions` accepts `first_picture=1` for a first-page, personal worklist visit with a window. It is ignored on saved-only reads and continuation pages. The service reads the first candidate with the thumbnail projection, rechecks the dealer and cover state and sanitises the permitted picture. Only a checked thumbnail within 128 KiB clears `thumbnail_pending`. Matching image keys still use the existing negotiation. A missing or oversized thumbnail follows the batch path. No new grant or public cache entry is created.

## Bounded lists and status reads (#1304)

Give Cover accepts `window` from 1 through 60 and nonnegative `start`. For paged Give Cover requests, pass URL-encoded JSON `filters`, `sort_key`, `sort_dir` (1 or -1), `auto_sort`, `month` (YYYY-MM) and the original `last_visit_at` as `since` when relevant. The server selects across all eligible cars and reports `total`, `unfiltered_total`, `fresh_total`, `years`, `makes` and `provinces`. Use the returned `next_start` even if a stale candidate produced an empty page. `GET /api/cover/thumbnails` accepts up to twelve repeated `ids` and checks eligibility again. A pending live listing includes `retry_after_ms`. Repeat the same request with `poll=1` to check status without starting another search. Access to a referenced vehicle is checked on each call.

## Market result age and status (#1306)

A signed-in comparison can return `local_observation` and `older_observation` with the original `fetched_at` timestamp. A local hit still runs private matching. Missing results use shared dispatch. A failed database read can only consult existing shared status. Status polling never initiates a new request. An operator may inspect process counts and the active index state through endpoint timings.

## Read and display performance (#1444)

Admin queue counts, first-page evaluations and selected cover lists use a single ordered text query for ordinary dates and IDs. The cursor falls back to the general sorter for unusual types, offset pages or incomplete candidate checks. Existing scope filters and response shapes still apply.

Standard vehicle photo requests read access fields and the six display descriptors in one statement. Access and regional checks still precede a response, including a conditional 304.

Sign-in keeps the final dealership read and successful attempt clearance on the same database connection. They remain separate statements after token issuance. Refusal skips clearance of prior failures.

## Outcome report compatibility (#1444)

GET /api/stats/deal-outcomes/list accepts the dealer list thumbs=v1 extension on Accept. The server checks current access before matching fingerprints and returning a null front_photo with a known thumbnail_key. A legacy or malformed offer receives inline images.

## Opening vehicle images (#1444)

After checking the car, the media endpoint reads the display descriptors and submitter pictures together. It signs only the positions allowed for the viewer. The original download path stays separate. No HTTP response fields change.

## Sign-in and session restore (#1444)

`split=1` requests paired credentials. Native saves the refresh proof in secure storage and keeps access in memory. Cookie clients select the pair using `web2:`. `POST /api/auth/access?startup=1` returns access, user and `session_info` without sliding expiry. `GET /api/auth/devices` pages over the caller’s active sessions. `DELETE /api/auth/devices/{device_id}` signs out another session owned by the caller after step-up. See [device routes](../../backend/routes/devices.py).

## Give Cover pagination (#1444)

The [list endpoints](../../backend/routes/cover.py) retain the existing offsets, filters, totals and ordering. For Waiting, nearby offsets can share a range of ordered keys including enough lookahead for an unaligned window. The response still contains at most the requested number of cards. An ambiguous vehicle or one that became unavailable can shorten the returned page. Continue using next_start. Saved uses the same membership rules for both selection and card assembly.

A dealer can request gallery=1 with light=1 on [vehicle detail](../../backend/routes/submissions.py). A successful response may contain a separate media object with authorised display links. Its absence requires the existing media request. An empty media object clears earlier images. Original files and a covering agent’s restricted view still follow their dedicated access paths.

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

[Running costs](../../backend/routes/running_costs.py) adds GET and PUT at `/api/operations/running-costs`. Both require the configured administrator with the security operator grant. A change submits the last revision with the complete preferences and requires recent strong authentication. A stale revision returns 409, an invalid payload returns 422 and unauthorised operators receive 403. Responses disable caching. The general Operations poll carries a visibility flag only. See the [running costs reference](../modules/running-costs.md) for the data flow, controls and verification steps.

## External dealer confirmations (#991)

The manager directory uses GET and POST on /api/external-dealers and versioned PUT by contact ID. POST on /api/submissions/{sub_id}/outside-confirmation requires the current revision and request ID, even for withdrawal. The public /api/outside-guest/ page has its own restricted POST operations. No guest action accepts a buyer-supplied submission ID or returns a normal session.

The buyer directory and confirmation status require one dealership. A group manager viewing a vehicle under All dealerships sends its dealership in X-Dealership-Id for these two reads. The server checks current group membership. A failed SMS send returns 503 with the attempts left. A request during cooldown or after exhaustion returns 429.

The `enabled` flag in the directory list and the confirmation status is true only when confirmation is configured and the email and SMS channels in Cockpit > Notifications can both send now; the email and the SMS code go through those providers.

See the [outside sales reference](../modules/outside-sales.md) for the state transitions, controls and test evidence.

## Development inspection assistance · #1350 (PR #1349 in review)

The development inspection routes in [inspection.py](../../backend/routes/inspection.py) require an active dealer acting in their own dealership and the dedicated server credential. `POST /api/inspection/voice` accepts bounded audio-only SDP; the response contains SDP, a session duration cap and opaque readiness ticket. `POST /api/inspection/voice/ready` accepts that ticket under the same identity, and returns 409 after expiry or mismatch. `POST /api/inspection/conditions` accepts bounded reviewed text and returns validated marks without writing the submission. `POST /api/inspection/photo/{slot}` accepts a bounded JPEG and returns advisory status/issue codes. Production returns unavailable, with no supplier call. See [Inspection assistance](../modules/inspection-assistance.md).


Inspection uses separate atomic hourly counters in the existing ai_usage collection. Default fixed beta budgets for photo/condition requests are 90 per user, 360 per dealership and 1,800 overall; voice starts have 6/24/120 respectively. Existing text and disc quota keys and environment defaults are unchanged. At most two of the four shared in-flight request slots can be used by inspection startup/text/photo calls; ongoing WebRTC supervision retains its separate local two-session cap. No schema change or new variable. The counters count admitted attempts, not successful vehicles.


### Confirmed non-vehicle rejection (#1353, proposed)

On development phone web/PWA, new standard photo candidates stay in the bounded in-memory check queue after local quality validation, outside the accepted draft and upload staging. The dealer can continue condition work and capture other slots. A confirmed `not_vehicle` result rejects the candidate (no slot replacement, no original upload); a prior accepted image stays in place. A repeat of a rejected JPEG digest in the same form is rejected locally without another paid call, even for another slot. Exact duplicate candidates also reject before paid processing. Other angle/framing warnings, uncertain responses and provider outages remain advisory/manual fallback as before; the gate is not proof of vehicle identity and is not a server-side integrity guarantee. The normal validation refuses advancement/submission while a candidate is pending or a required slot remains empty. Draft saving includes accepted photos only. No automatic retries, no analysis of restored photos, and no changes to desktop/native or evidence capture. Device tests and provider accuracy remain unverified.

## Guided conversation and photo handoff (#1356)

The development test on 18 December showed successful voice and readiness calls but no condition extraction request. The server does not record audio or conversation content. The live configuration now requests low speech eagerness and brief, patient turn-taking; actual interruption behaviour still needs device testing. Timestamped speaker-labelled fragments are retained in memory within the current form (bounded 12,000 characters and 2,000 fragments), including dealer fragments received while the session is stopping. Guide questions provide context but cannot count as dealer observations unless confirmed. Explicitly ending for review makes one bounded extraction request for the transcript; camera/background pauses do not extract, and an explicit retry remains available. The response validates individual panel/condition rows, preserves detailing notes and returns unresolved observations rather than silently dropping malformed findings. The dealer reviews and explicitly applies new marks to the ordinary body/condition/Detailing form; existing manual assessments are not overwritten. No recording, raw logs, automatic submission or commercial activation.

In the photo stage the expected missing slot is authoritative. A recognized explicit guide request for that slot opens a mint camera/gallery modal; tapping the button is necessary for browser permission. The modal stays on the same slot while checking or after rejection, and shows the next required slot only when the form contains an accepted photo. A bounded application-generated context update informs the voice session about checking, rejection or the next view; the voice service never opens the camera or decides acceptance. If the camera backgrounds the app, existing privacy teardown stops audio and the dealer restarts explicitly. No extra photo analysis calls, paid retries or new dependencies. Provider low-eagerness and context events follow the documented Live API; live behaviour and exact cue recognition require phone verification.

The reviewed apply can add compatible new conditions to an existing part without overwriting manual repair costs, readings, notes or photos. A conflicting cost, measurement, description or all-clear is left unchanged and flagged for manual reconciliation. A dealer-edited transcript retains its original speaker labels across voice restarts. At the transcript bound the client ends voice for review rather than continuing to discard speech. Extraction output is capped at 4,000 tokens for the complete condition review, with the original quota and a single automatic call per transcript; photo checks retain their previous token limit. Source-level changes only, with actual phone and provider verification outstanding.

Review correction (#1356): opening the camera/gallery or hiding the phone stops voice without automatically extracting the growing transcript. Auto preparation is reserved for the dealer's explicit end-and-review action, finishing all required photographs, or the transcript safety bound. Reopening voice is optional; the captured conversation stays in memory, and manual Prepare remains available. A photo-context error identified by the nested provider error.client_event_id does not terminate voice. The browser sends at most 24 bounded photo context updates per session and supports straight and curly apostrophes in view requests. Compatible duplicate part findings are combined server-side, with conflicting costs/notes/measurements flagged rather than replaced.

## Natural guided inspection (#1360)

The development phone guide accepts complete, allowlisted conversational cues for navigation, section-reviewed or skipped progress, provisional spoken findings, corrections, withdrawal, damage-photo offers and a spoken recap. The low-eagerness conversation stays natural; exact cues synchronize UI best-effort and never open device hardware, certify condition or write a report by themselves. Unrecognized speech remains in the bounded speaker-separated transcript for the existing validated final extraction. A compact provisional recon panel counts each known part once, replaces corrected amounts instead of summing them, and separates spoken values from actual form costs. Completeness is a walkthrough checklist, not an all-clear; skipped and unreviewed sections remain visible and mandatory photo validation is unchanged.

An explicit damage-evidence action selects the actual part and condition. A new mark is recorded only after a successful picker result with a confirmed condition; repair costs and measurements still require review. Existing assessments remain, unused part slots are selected (maximum three), normal evidence staging is reused, and cancelled or stale auth/form results are dropped. Standard photo checks are unchanged. A manual break uses the same bounded muted peer as photo handoff; no new paid connection is initiated automatically. A replacement session receives up to 80 prior user/assistant messages within the existing 12,000-character conversation budget plus validated current section, five section statuses and next view. The backend constructs the trusted progress context itself; no client developer roles or arbitrary instructions are accepted in this input. No durable transcript/audio persistence. The explicit spoken-summary action asks the existing live session for a brief recap and then the dealer ends voice for review, or ends immediately. No additional paid extraction per cue or camera pause; only explicit end/review prepares the final validated findings. No new dependency, schema, quota or commercial activation. Real-phone speech-cue, resume and provider checks remain outstanding.

## Inspection assistant modes (#1362)

Both personalities use the same development-only audio session, authentication/tenant gates, five-minute duration, quota, photo validation, bounded in-memory conversation, final extraction and explicit Apply. Guided Inspection uses flexible natural transitions and confirmations, rather than repeated status announcements. The parser recognizes the prior cues and additional conversational equivalents, e.g. "We've covered bodywork", "Let's look at the interior next", and "I've got the left front door down for scratches". Cues remain best effort and do not certify condition or save findings. The dealer can always navigate the checklist manually.

Inspection Note-Taker is separately selected by a validated guided/notes enum in POST /api/inspection/voice. The passive voice prompt explicitly prohibits questions, stage directions, suggested checks, missing-section reminders and unsolicited photos or recaps. The app independently suppresses stage/coverage/photo cues, live guided recon and outstanding-item reminders in notes mode; it does not send next-photo or guided summary context to this personality. The dealer dictates in any order; both sides of the conversation stay collapsed. Ending voice prepares the same validated report, including specific body, mechanical, interior, tyre/rim, detailing and recon observations and corrections; ambiguous *stated* findings can be flagged for quiet optional review. Omissions remain the dealer's responsibility. Mandatory submission fields and standard photo checks still apply in the ordinary form, not as note-taker prompts. Photos and evidence remain available in that form.

Mode preference is local to the account on this device, stored with the existing storage wrapper as an enum only, shared by mounted phone Profile and inspection selectors. Default is guided; no cross-device preference sync or server schema changes. Switching is permitted before/after a voice session, not during capture or extraction; an active session retains its starting mode. Switching does not discard the in-form transcript, auto-start another session or alter form data. The phone profile setting is feature-gated, and no production activation or native/desktop inspection changes are included. The passive prompt is shorter and no extra per-turn supplier/extraction call is introduced. Real device/provider behavior remains to be verified; prior dev-only untrusted resume history and client context boundary limitations still apply.

## Guided photo result handoff (#1364)

After a camera or gallery capture the spoken guide used to receive an instruction to wait while a check was pending, followed by another instruction giving the next view. Instruction delivery does not guarantee speech, and the previous wait can remain apparent. The app now tracks the attempted required slot and uses its actual accepted form value (not the camera return, upload, or voice output) to select the next view. After capture has returned and voice is listening, the terminal accepted/rejected/cancelled outcome sends one bounded spoken commentary event, with the next required view or same-view retry; the last accepted slot announces completion. Checking remains a silent progress instruction. The camera sheet also shows the deterministic captured count and next view, and its next capture action does not require any voice acknowledgment. Rejected or pending candidates cannot advance; the existing advisory fallback, photo queue, session cap and manual break mute are unchanged. No additional photo analysis, paid session or extraction is initiated. Speaking the confirmation uses the existing live session. The Live provider documents session.commentary.append for information spoken aloud, not guaranteed playback (https://developers.openai.com/api/docs/guides/live-conversations). Its errors retain the local capture flow. This extends the existing dev-only client context limitation to client-supplied commentary; validate and control both kinds of update on the server before commercial rollout. The reported incident could not be matched to current Railway inspection request logs; the source-level defect is confirmed but actual device/provider reproduction and verification remain outstanding. Added mocked acceptance, rejection, cancel, final-photo and transport regressions. This applies to Guided Inspection only; the Note-Taker sends no photo updates.


## Quiet Note-Taker and general damage (#1366)

Owner feedback after live testing: short acknowledgments interrupted dictation at pauses, and an identified right rear rim described as damaged was presented as an unresolved subtype question. Recent Railway logs recorded successful voice start/ready and one condition extraction; no raw conversation is persisted, so exact utterances and the original provider response cannot be replayed. The Live session already uses the lowest documented speech_eagerness, low. Note-Taker treats breaths, hesitations and ordinary thinking pauses as part of the dealer's turn. It may give one short, varied acknowledgment after unmistakably long silence following new observations (a conversational target of at least 10 seconds), without repeating it during that silence. Explicit requests for acknowledgment or recap and explicit completion can receive a natural immediate reply. If uncertain it stays quiet; if interrupted it stops without resuming its interrupted response. Both reconnect summary and manual resume instruction preserve this quiet behavior. Guided voice prompt unchanged. The 10-second target is prompt guidance, not a measured or enforced silence timer: the Live voice service controls turn detection. This is not a guarantee against interruptions, and real-phone testing is required.

The existing single condition extraction preserves a nonspecific damage description on a precisely identified part in Other (e.g. right_rear_rim, Other, Damaged) rather than inventing a subtype or demanding more detail. The strict server result boundary normalizes the exact generic Damage/Damaged state only for known parts permitting Other, with no existing extra conditions or description, then runs the same schema validator. It never guesses location, cost, condition severity or diagnosis. Specific stated damage still maps to existing exact states; genuinely unknown parts and conflicts remain reviewable. Extraction prompt avoids redundant unresolved messages about an already mapped finding. Form application remains explicit. No new provider calls, sessions, dependencies, schema or production activation; ordinary validation unchanged. Regression tests cover prompt and resume policy, generic damage, unknown location, invalid costs and existing one-call deduplication.

### Natural spoken closing review

When the dealer explicitly finishes the whole inspection, the Note-Taker recaps only actual stated observations, costs and corrections, asks once if that is everything, and waits for the answer. Additions or corrections return the conversation to dictation; silence or completion of one part does not end it. On confirmation, she asks the dealer to tap **Finish and review notes**. The dealer retains the explicit session-end and Apply controls and can finish directly without a recap. No guided checklist, missing-item prompt, automatic session close or extra extraction request. Closing recap is part of the existing live conversation, so it consumes ordinary voice output within existing limits, without a new supplier call. Prompt-level behavior is not a verified live transcript; tests exercise the closing instructions and simulated transcript/app control boundary. Actual conversational delivery requires phone verification.


### Progressive vehicle report delivery (#1370)

For a vehicle submission, the first completed report opens immediately, even during an ownership enrichment hold. The small status read projects `hold.open` along with the existing safe fields. Its `arriving` flag controls first-delivery availability; optional `ownership_arriving: true` keeps the owner page polling while more ownership information is expected. The dealer view remains allowlisted and says ownership is pending without masking completed status. The Give Cover flag and PDF gate use first-delivery availability. The one automatic re-order and its existing quota, deadline, alert and billing protections are unchanged; standalone VIN orders retain a hold but now use the 30-minute ceiling. No new storage, provider calls or schema changes.


### Ownership verification before paid reorder (#1370)

The automatic reorder worker does not trust a cached ownership classification alone. Before each attempted paid dispatch, including recovered claims, it opens the latest encrypted PDF and callback locally and forces a bounded ownership derivation. No supplier call is used for verification. Only a fresh `not_included` result can authorise a send. The conditional dispatch binds the current claim, original order, document storage reference or inline value, callback content/version, derivation version and source fingerprint, VIN and dealership; it rechecks authorisation and reserves the existing hourly quota before calling the supplier outside the transaction. Changed, busy or unavailable evidence defers only verification, at most to the original 30-minute ceiling. Unknown/unreadable and explicit no-record evidence do not authorise purchases. No more than one automatic paid reorder is allowed; an ambiguous supplier result is reconciled, not retried. Force-checked evidence records its time and classification, and dispatch records `verified_at`, `verified_source` and `verified_status` within `auto_reorder`. These internal fields are not added to the dealer response. A callback whose initial derivation is deferred or unreadable receives a bounded verification hold; late ownership updates continue to be processed after the display deadline. Completed vehicle reports remain available throughout. The Trust Report PDF explicitly identifies missing, unreadable, or incomplete ownership evidence and does not equate no returned records with no owners. Confirmed owner summaries are retained across empty later deliveries. No new provider calls, schema objects or credentials.

## Note-Taker spoken readiness (#1368)

Owner feedback after testing #1367: the passive mode did not audibly confirm that it was listening when Start listening was pressed. After successful server readiness acknowledgement, a new Note-Taker connection requests exactly one short spoken welcome through the existing session commentary event: "Hi, I'm Ava, your automotive valuation assistant. I'm listening. Take your time." A reconnect with prior conversation uses a short welcome back. It does not send the greeting if the dealer has already provided a nonblank input transcript fragment, if paused, hidden, stopped or cancelled, or if readiness fails. Repeated session-start events cannot trigger another greeting. Both personalities identify as Ava (Automotive Valuation Assistant). Guided mode introduces Ava in its first natural reply of a new inspection rather than adding an automatic startup event; the Note-Taker introduces Ava in its existing readiness event. Reconnects do not repeat the full introduction. Phone labels display Ava; the existing guided and note-taking modes, no-valuation boundary and controls remain unchanged (#1373). The listening indicator remains the authoritative connection status; speech delivery is best-effort and existing audio playback controls remain available. No new paid session, HTTP request, extraction or dependency; the greeting uses ordinary voice output and one event within the existing 24-update budget. Retain the existing development-only security boundary, natural pauses and end-of-inspection recap and explicit Finish/Apply. Mock transport and prompt regressions cover success, duplicate events, early speech, cancellation, failed readiness and guided isolation. Actual audible delivery still requires phone testing.
