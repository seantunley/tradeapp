# Security and data protection

## Development hosting on 31 December 2026

The dev app uses a Cloudflare Tunnel, authenticated origin headers and same-origin browser sessions. Dealer secrets stay with the API. Only the explicit development list bypasses MFA. Production rejects that setting. Preserve network limits and audit records during troubleshooting. Separate offsite audit proof and zone analytics remain verification gaps.

[Current architecture, verification and recovery](../modules/aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Earlier reference and implementation details

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Give Cover vehicle details (#1454)

[Authentication](../../backend/core/auth.py) reads current account and session state on every selection. A card revision can only start local input. The [route](../../backend/routes/cover.py) still checks the acting dealership, role, read budget, feed status and any prior offer. Signed photos and certificate eligibility depend on those checks. A confirmed price still goes through the locked revision check. [Tests](../../backend/tests_docstore/test_cover_opening.py) cover deactivation, a different sign-in, retraction and a stale write.

## Live change authorization (#1437)

[Streaming fetch](../../mobile/src/api.ts) uses the same selected cookie reference or bearer header as ordinary reads. The URL holds only audience preferences. [The change route](../../backend/routes/changes.py) verifies expiry and session claims. Local mode checks the remembered family and profile. Shared mode checks the live session and dealership through the database. An audience change terminates the subscription. Clients receive opaque versions only, and the normal read still determines access to each record.

Simultaneous tabs using the exact same token can share an in-flight session and version read for one notification. The server keys that lookup by a token digest and notification sequence, removes it on completion and keeps no completed authorization cache here. Each stream separately verifies token expiry and scope. A new notification starts a fresh read.

## 1. Boundaries

```mermaid
flowchart TD
  U[Untrusted client] -->|HTTPS| E[Cloudflare edge]
  E --> W[Cloudflare static origin]
  E -->|API| Q[Coarse address limits except health reads]
  Q --> G[Railway origin guard]
  G --> A[Authentication]
  A --> B[Verified dealer work budgets]
  B --> T[Tenant and record authorization]
  T --> S[Business services]
  S -->|TLS| D[(PostgreSQL)]
  S -->|TLS and sealed objects| R[(Private R2)]
  S --> V[External suppliers]
  S --> L[Audit and operations]
  K[External key store] --> S
```

Origin guard is optional and configuration-dependent; it is not a network firewall or user authentication. Exact GET/HEAD live and ready routes are exceptions in enforce mode. Hosted topology is a dated record, not current live validation.

### Limiter failure boundary (14 December 2026, #361)

The [Worker](../../infrastructure/cloudflare/worker.mjs) checks the general,
authentication and sensitive limiter interfaces on every non-health API request.
The relevant checks must each return a boolean success. A denial returns 429.
Missing or malformed bindings emit `rate_limiter_misconfigured`, unexpected
results emit `rate_limiter_invalid_response` and exceptions emit
`rate_limiter_unavailable`. All three failures return a generic 503 before any
origin work. No diagnostic contains the address, path or exception text.

An office still shares its coarse address cap. [Backend limits](bot-protection.md)
use authenticated identities to bound work independently across addresses.
No read path bypasses a failed limiter. Test the separate controls before tuning
either policy.

**Public access requests (#1385).** The [request form](../../mobile/src/redesign/auth/RequestAccessRedesign.tsx) requires the applicant to choose a province and role. These values describe the request and cannot grant privileges. The client rejects incomplete requests before submission and prevents a second send while the first is pending. The [server](../../backend/routes/access_requests.py) remains responsible for accepted values, verification of the web challenge and request limits. Web route splitting does not provide an access boundary. The [root navigation decision](../../mobile/src/navigation/returnTo.ts) still restricts the destinations that may be remembered across sign-in.

## 2. Identity and sessions

```mermaid
sequenceDiagram
  participant C as Client
  participant A as Auth routes
  participant D as User store
  C->>A: Credentials or passkey challenge
  A->>D: Verify account
  opt Additional factor required
    A-->>C: Limited challenge ticket
    C->>A: MFA verification
  end
  A-->>C: Session via configured transport
  C->>A: Authenticated request
  A->>D: Resolve current account and scope
  A-->>C: Permitted result or refusal
```

| Control | Code behaviour |
| --- | --- |
| Password | bcrypt cost 12, minimum 12 characters, maximum 72 bytes; lower-cost rehash on sign-in; breach range check fails open on outage and logs |
| JWT | HS256, key id and previous verification keys; expiry defaults to 604800 seconds; signing is not encryption |
| MFA/passkeys | Dedicated enrollment and verification modules; confirm actual role policy and enrollment separately |
| Web cookie | Optional Secure, HttpOnly, SameSite=Strict host-only cookie; WEB_SESSION_COOKIE and EXPO_PUBLIC_WEB_SESSION_COOKIE must agree |
| CSRF | Cookie-authenticated writes require custom transport header and allowlisted Origin |
| Native/legacy | Bearer tokens through platform storage; browser fallback needs XSS assessment |
| Access | Current role, active account, acting dealership and object checks; see [tenancy](tenancy-architecture.md) |

Planned JWT rotation: overlap old verification key for valid token lifetime, then remove. Compromise: remove compromised key without overlap. Field-key rotation must preserve old decrypt keys until data and restore points are verified.

## Account data returned to the client (#962)

The locked account used to mint a session can contain credentials. The response builder selects public account fields, calculates role flags and includes a restricted dealership view. Password hashes, session internals, arbitrary account fields and dealership bank details stay out of both sign-in and restore. The startup parameter changes picture loading only. Factor requirements and server-side authorization apply to both views.

## Dealer list access and response minimisation (#914)

In `backend/routes/auth.py`, the optional startup flag removes the dealer picture lookup after authentication and adds `start`, the caller's own features, desk access and unread count (#1444). It is read for the account that was just checked, never from a value the caller sends, and it grants nothing: every route still checks access. The caller cannot request a different identity. In `backend/core/live_changes.py`, `list_version` uses the authenticated user ID, session generation and issue time to consult the same expiring profile as the watcher. The digest carries no row data. Every list request still resolves access independently.

Reset, sign-in lock and regional invitation emails go through `notifications.dispatch.send_email_now` ([#1297](https://github.com/seantunley/tradeapp/issues/1297)). A provider's refusal is logged by its fixed code or the error type only, never with the recipient or the provider's text; a test checks this.

In `backend/routes/cover.py`, monthly activity selects the caller's offer ID, submission ID, amount and creation time. The car passes through the cover-agent allowlist. Only the checked plate leaves the plate extractor. Raw disc data, thumbnails, notes and report content stay out of this response. A missing session copy prevents reuse. Versioned watchers request recovery once on an initial null so an invalidated profile cannot silently disable updates for the visit.

## 3. Encryption

```mermaid
flowchart LR
  P[Plaintext] --> A[AES-256-GCM]
  K[External field key ring] --> A
  N[Random 12-byte nonce] --> A
  F[Field or object name as associated data] --> A
  A --> C[Version and key ID plus ciphertext and tag]
  C --> D[(DB or R2)]
  D --> V[Authorized authenticated decryption]
  K --> V
```

SA ID and dealership bank numbers use field encryption; masked bank last four can be stored. Every R2 object is sealed with object-name binding; the bucket key alone cannot decrypt it. Supplier CarTrust PDF/certificate fields support sealed values and legacy plaintext reads. Do not infer all database fields or historical records are encrypted. FIELD_ENCRYPTION_KEY contains a key ring: first seals, listed older keys open; local fallback derives from JWT secret, production requires external key. Wrong-context or tampered ciphertext fails authentication. Verify provider TLS, disk encryption and migration completeness separately.

Dealer application documents (#728) are sealed per object in the R2 `applications` namespace before upload. The applicant's capability travels in `X-Draft-Token`, never in a URL, and can add or remove files only while the draft is open; it can't read one back. Files are recognised by their bytes: images are decoded and saved again, PDFs that are encrypted or carry scripts, launch, submit, embedded files, media, XFA or automatic actions are refused. No virus scanner runs. Admin downloads are attachments with `nosniff`, `no-store` and a sandbox policy. On the web the cockpit saves them through a download link ([authedDownload](../../mobile/src/utils/authedDownload.ts)) and never opens one in a tab, where a blob URL would drop those headers. Each read is recorded in its own transaction before any byte is sent.

### Offline file verification (#277, 14 December 2026)

`core/field_crypto.open_bytes` and the isolated verifier share `core/media_refs.open_file`. The reader authenticates the complete object name and rejects unknown keys, malformed envelopes and altered tags. The verifier takes its keyring from the process environment and has no application fallback key. It emits aggregate counts and fixed failure categories. Keep the input export and its decryption keys under separate approved access controls. A clean result applies only to the inspected files.

### Report and media integrity (#923 and #925)

The owner report path takes media keys from server-side manifests after the ownership check. [Photo storage](../../backend/core/photo_store.py) binds recon photos to matching lines and verifies captured original keys on a fresh build. A matching stored copy still requires a valid PDF hash, the same audience, a fresh session check and recomputed inputs. This holds for an older kept version as for the latest (#1649). Agent reports stay on the separate display-only path. [Report tests](../../backend/tests_docstore/test_stored_documents.py) cover cross-dealer refusal, changed images during a download and corrupt original bytes. The profit analysis PDF route no longer exists (#833), so a dealer cannot reach a profit figure or a stored profit PDF; any older stored copy stays in `stored_documents` and no route serves it.

Concurrent [object writes](../../backend/core/r2.py) retain object-name-bound sealing and the sweep lock. A staged reference remains single-use and scoped to both the uploader and dealership. Timing records contain sizes, counts, flags and durations only.

## 4. Assurance and incident response

### Backup console classification (#1185)

[Threat detection](../../backend/core/threat.py) compares the request method and decoded path against the
[registered console routes](../../backend/routes/backup_noc.py). Only exact pairs skip the backup decoy match.
Query strings do not change the route. The normal block check, read budget, request accounting, admin checks
and operator requirements still apply. Unknown paths and unexpected methods retain the decoy response.
[Enforcement tests](../../backend/tests_docstore/test_threat.py) cover both outcomes.

### Mobile dependencies under review

The 14 December 2026 [lockfile](../../mobile/yarn.lock) resolves `react-native-svg` 15.15.4 through `css-select` 5.2.2
to `css-what` 6.2.2. This version falls in the published ranges for
[selector parsing](https://github.com/advisories/GHSA-2xp8-p559-r942),
[selector serialization](https://github.com/advisories/GHSA-9j36-46c5-8qff) and
[stylesheet construction](https://github.com/advisories/GHSA-4x64-245j-54h4). The three fixes start at 8.1.0.
The app has no direct selector parsing or stylesheet serialization path. The two dynamic SVG consumers handled
authenticator codes generated by [the API](../../backend/core/mfa.py). Both now pass only bounded square dimensions and
horizontal runs to a fixed drawing primitive. A changed input falls back to manual setup. The
[lint rules](../../mobile/eslint.config.js) reject selector imports and dynamic SVG loaders in TypeScript.

The [absolute ignore advisory](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) covers the copy of `glob` 7.2.3
under the test runner and coverage tooling. The build tools select 14.0.7, above the fixed 14.0.6.
The [test configuration](../../mobile/jest.config.cjs) checks for braces in both project and working directory names
before discovery. These controls reduce exposure while both parent upgrades remain open. No advisory was dismissed.

Review the dependency graph again by 11 January 2027 or at the next SDK update, whichever comes first. Follow
[the compatibility checks](deployment-and-release.md) before removing either guard.
Authentication, tenant/field authorization, input and upload validation, login guards, audit seals, incident logs and dependency review are separate layers. Audit chaining is tamper evidence, not an independent immutable archive. If compromise suspected, contain access, preserve redacted evidence, rotate relevant credentials, revoke affected sessions, validate restores and investigate audit records. Do not destroy needed decrypt keys. See [audit](audit-and-logging.md), [operations](operations-control-centre.md) and [privacy](../privacy-policy.md).

Sources: [auth](../../backend/core/auth.py), [JWT](../../backend/core/jwt_keys.py), [cookie](../../backend/core/session_cookie.py), [origin guard](../../backend/core/origin_guard.py), [crypto](../../backend/core/field_crypto.py), [R2](../../backend/core/r2.py), [audit integrity](../../backend/core/audit_integrity.py). Update for trust boundaries, roles, secrets, crypto or data-class changes. Negative access, expired session, tampered ciphertext and recovery tests are required evidence; no penetration test or compliance certification implied.


## 5. Authentication and session engineering
| Control | Implemented parameter and location |
| --- | --- |
| Password | bcrypt cost 12; minimum 12 chars, maximum 72 UTF-8 bytes, dummy check for unknown users, opportunistic rehash; core/auth.py |
| Login guard | 5 attempts/email and 20/IP per window; 8 concurrent hashes, 5 s queue wait, 200 admissions/min/process; core/login_guard.py. An attempt the server was too busy to check is withdrawn at sign-in, Change password and, since #1499, the password step-up: no password was looked at. The admissions a minute still count it |
| JWT | HS256, kid, current plus previous keys, default expiry 604800 s; core/jwt_keys.py |
| Session length | The idle window, renewed while the person works: SESSION_IDLE_SECONDS 3600 s for a dealer, ADMIN_SESSION_SECONDS 1800 s for an admin, manager or group manager. On a phone, PHONE_SESSION_SECONDS 43200 s for a dealer and their managers (#1553). All capped by JWT_EXPIRES_IN; core/mfa.py `session_seconds` |
| Session family | One `session_families` row per sign-in, checked on every request. Sign-out or a replayed old token revokes it; a write always asks the database, a read trusts a live answer for 5 s per server; core/session_family.py |
| Recent authentication | STEP_UP_SECONDS and STRONG_AUTH_SECONDS both 600 |
| Download grant | 300 s, path-bound, current session checked |
| Password as typed | Change and reset store exactly what was typed, spaces at the ends included, because sign-in compares exactly that (#1499). Those spaces don't count towards the 12 characters, the breached-password check looks at the password without them, and a new password that differs from the old one only by them is refused; core/auth.py `validate_new_password` |
| Password reset | 30 min; max 3 requests/hour/email. The link is used up in the same transaction that saves the password (#1499), so a failed save leaves it working and two clicks at once set one password. A new dealer's welcome email (#1130) carries a separate set-up grant (token type `pwsetup`, purpose `dealer_setup`) of 3 days, made by the notification sender when it sends and never stored in the queue. It is issued and used under the account's row lock, only while the account is live, has the same email and still has the unknown password it was accepted with (`password_setup.credential_fp`); issuing revokes older set-up grants, use revokes all of them, and any reset or admin reset ends it. Reset and set-up grants are never interchangeable. Use records `auth.password_setup` in the same transaction (fail closed). Links are made only from a plain https `APP_BASE_URL` origin (no user info, query or fragment) |
| MFA | TOTP step 30 s; 10 recovery codes; sign-in challenge 300 s, forced enrollment 900 s, setup 600 s |
| Passkey | 180 s challenge, 120000 ms prompt, max 20 credentials/user |

```mermaid
sequenceDiagram
 participant U as Client
 participant A as Auth route
 participant G as Login guard
 participant D as Database
 U->>A: Login
 A->>G: Reserve attempt and hash slot
 A->>D: Resolve normalized account and factors
 A->>A: Verify bcrypt or dummy hash
 alt MFA required
 A-->>U: Limited challenge ticket
 U->>A: Verify factor or enroll
 A->>D: Consume challenge and validate epoch
 end
 A-->>U: Bearer or selected HttpOnly cookies
 U->>A: Authorized API request
 A->>D: Resolve current user, session and tenancy
```
### Sliding sessions

`POST /api/auth/renew` gives a new token for the same sign-in. It keeps the sign-in methods and the original step-up time, and
needs the family's current token. The one before it still works for 120 s, so a second tab can recover. Anything older is
treated as a replay and ends the family. A token with no family is refused wherever `APP_ENV` is production, so everyone signs
in once more when this is deployed. In cookie mode [the middleware](../../backend/core/session_cookie.py) issues a separate
Secure, HttpOnly, host-only cookie per family and rotation. A response includes a non-authorizing selector. The browser
app commits it only when the generation and prior credential still match. A late response therefore cannot overwrite
a newer selection. The server requires the matching cookie and both custom headers before granting access. All unsafe
cookie-mode requests including initial sign-in require an exact allowed Origin. Mixed bearer and cookie mode is refused.
An unrelated malformed cookie cannot hide a selected credential. The server rejects duplicate selected names, including
duplicates across Cookie fields, and withholds malformed JSON from a successful authentication response.
After a successful revocation the API expires the selected cookie and its predecessor. Failed revocations leave proof
available for retry until cookie expiry. This limits token theft through browser storage. A compromised active page can
still issue requests, so the script policy and origin allowlist remain important.

The app decides when an open screen ends ([keeperRules.ts](../../mobile/src/features/session/keeperRules.ts)): one idle window
after the person's last work, with a warning `SESSION_WARN_SECONDS` (300 s) before. A renewal that fails or arrives late does
not move that time. The screen has this deadline from its first moment. The idle window comes with the user at sign-in and at
launch (`session_window`; 30 minutes if it is missing). `GET /api/auth/session` then gives the server's own end. If that read
fails or is never answered, the screen still warns and ends on time. The server's own limit is the idle window from the last renewal. If a renewal got through late and the
device then died, the server would accept the token for up to one more window.

**On a phone (#1553; owner, 25 December 2026).** Dealers, dealership managers and dealer group managers have 12 hours.
TradeAPP admins, helpdesk staff and regional managers keep 30 minutes, because they can reach many dealerships. Every
sign-in and renewal reads the device from its own request (`on_phone` in
[session_family.py](../../backend/core/session_family.py)), so a sign-in renewed on a computer goes back to the computer's
limit. Tablets, and a phone set to show the desktop site, count as computers. The iOS and Android apps name only their
network library, which is the same on a phone and a tablet, so [the app](../../mobile/src/api.ts) sends
`X-TradeApp-Device` (`phone` or `tablet`) with every request. An app that doesn't send it counts as a computer. The
browser or app can claim to be a phone. That only lengthens how long the sign-in may sit unused, which its holder could already do by renewing it. It never adds
access. The accepted risk is a lost phone without a screen lock: it stays signed in for up to 12 hours after its last
use. Signing the device out, changing the password or suspending the account ends it at once.

JWT claims are not proof of current role or membership: reload the account, home dealership and session version. Factor changes, security actions and password changes can invalidate sessions. The server uses session cutoffs and generation counters; write_guard rechecks locked rows. Cookie transport only when both flags agree, with Secure/HttpOnly/SameSite Strict and custom header for CSRF. Native/legacy bearer mode uses platform storage. Web browser token storage is an XSS risk to account for; cookie mode not established live. Passkeys are bound to RP ID and origins; changing domain affects enrolled credentials.

## 6. Cryptographic key register
| Name | Purpose | Rotation/recovery |
| --- | --- | --- |
| JWT_SECRET / JWT_PREVIOUS_SECRETS | Signing and verification | Planned overlap until valid old tokens expire; compromised key removed without overlap |
| FIELD_ENCRYPTION_KEY | AES-256-GCM field and object sealing; the fingerprint that ties a queued notification to its address | Current key first, older keys retained for decrypt and for notifications queued before the change (#1499); protect backup key versions |
| MFA_ENCRYPTION_KEY | Fernet for TOTP secrets | First key writes, all read. Include pending enrolments when verifying a rotation. |
| AI_TOKEN_ENCRYPTION_KEY | Provider-token encryption | Key ring, first encrypts; reconnect if credentials unrecoverable |
| AUDIT_SEAL_KEY / AUDIT_SEAL_KEY_PREVIOUS | HMAC seals | Seals are never signed again, so AUDIT_SEAL_KEY_PREVIOUS is a comma-separated list of every earlier key; add to it, never remove from it (#1499). No key may mean plain digest |
| PUBLIC_PDF_SECRET / SECRET_KEY | Signed public links | Rotate invalidates old links |
| PDF_SEAL_P12_BASE64 / PDF_SEAL_PASSWORD | PDF signing cert and key | Approved replacement certificate; preserve old verification chain |
| TRADEAPP_ORIGIN_SECRET | Worker-origin authentication | Coordinate both sides, verify direct origin negative test |
| R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY | Bucket-scoped credentials | Rotate separately from field key |
| TURNSTILE_SECRET | Anti-bot verification | Pair with allowed hostnames and frontend site key. On web sign in, request access and forgot password the check runs every time and the server refuses a form without its token; its box is drawn only when a click is needed (#929) |

AES-GCM uses random 12-byte nonce, authenticated context field/object name, version and key identifier; see core/field_crypto.py for encoding. A stolen DB/bucket credential is different from application-server compromise, which may include keys. Do not claim every DB field or historical row is encrypted; verify migrations and backup copies. Never commit a key or secret hash as a substitute for escrow.

### Database key rotation (14 December 2026, #362 and #363)

New records use the legacy encrypted format until an operator opts in. Existing version two values remain version two on edits, enrolment replacement and recovery. Bank replacements compare against the previously read ciphertext when compatibility mode is in effect. Authenticator setup serialises competing starts and checks the active and pending formats. The startup check still protects imported plaintext in either mode.

`core/field_crypto.py` authenticates a canonical JSON sequence of format, collection, record id, dealership id and field using AES-GCM for identity and bank values. A dealership is its own tenant. Older values authenticate only the field. The version selects the reader before authentication. A failed check cannot switch readers. An authenticator secret has a version and key identifier. A legacy secret is tried against the configured keys in order. Neither mechanism logs stored values on failure.

A legitimate move re-seals rather than relaxes the binding (`field_crypto.rebind`, 16 December 2026, #363). Today the only one is a legacy dealer getting their first dealership: the linking write authenticates each version two identity number under its old context and seals it under the new dealership, matched on the exact old ciphertext. The write also matches each identity field it did not re-seal, absent included, so a value written meanwhile is never left under the old context. If any value fails verification, nothing is re-sealed, created or linked (#363 review): moving the user would strand the values that still open. Version one values are left as they are.

`core/key_rotation.py` scans bounded pages up to each table's initial sequence limit. It selects only relevant subtrees and processes a large report or trash bundle individually. A replacement must authenticate, parse and produce no further changes on a second pass. The writer locks the original row and compares its projected fields, including ownership, before changing any values. It commits a maintenance event with each changed row. If another edit wins, the operator reruns verification. Since #1499 it covers every table that holds a value sealed with the record key, copies in the trash included, and counts files in private storage by the key named in their first bytes. An apply pass also seals those files again with the first key ([R2Blobs.reseal](../../backend/core/r2.py)). The write names the exact copy that was read, and private storage refuses it when the file has changed or gone. An ownership report file holds a second seal and is named by its sealed bytes, so [cartrust_files.reseal](../../backend/services/cartrust_files.py) stores a new file, reads it back and changes every record naming it in the same transaction. A file that won't open is left as it is and passed by, so it never keeps the others waiting. Every later pass of that round exits with 2 because of it, and the next round tries it again. A test fails when code seals somewhere the check does not look. It cannot certify exports, archives, backups or restored copies, and each run says so.

The tests in `tests_docstore/test_key_rotation.py` exercise substitution, key overlap, rollback and redacted failures. `test_sec03_field_encryption.py` covers a concurrent edit, bounded replay, pending factors, the credential queue and transactional restore. See [release and rollback](deployment-and-release.md) for the operator sequence.

## 7. Trust-boundary configuration and evidence
| Variable | Where | Default or dependency |
| --- | --- | --- |
| APP_ENV / APP_STAGE | Railway | production default; hosted development distinct |
| MFA_TEST_OFF / MFA_TEST_OFF_EMAILS | Railway | off default; hosted development requires explicit list; commercial hosted bypass refused; each listed account keeps its own start time, so adding or removing another account ends no one else's test sessions, while turning the switch on or listing an account again starts from that restart (#1129) |
| WEBAUTHN_RP_ID / WEBAUTHN_ORIGINS | Railway | required production; HTTPS allowed origins |
| WEB_SESSION_COOKIE / EXPO_PUBLIC_WEB_SESSION_COOKIE | Railway / GitHub web build | off default; enable together, same site |
| APP_BASE_URL / PUBLIC_BASE_URL | Railway | canonical public links |
| CORS_ALLOWED_ORIGINS | Railway | browser allowlist, not auth |
| TRADEAPP_ORIGIN_MODE | Railway | staged origin gate; verify value and Worker routing |
| TRUSTED_PROXY_HOPS | Railway | match actual proxy chain |
| THREAT_DETECTION_MODE | Railway | observe default; enforcement per process |
| AUDIT_GUARD_REQUIRED / AUDIT_APP_ROLE | Railway / DB | actual trigger/grant verification required |
| MAX_CONCURRENT_REQUESTS | Railway | 200, 5 s admission wait |
| MAX_REQUEST_BYTES | Railway | 48 MiB, for photo and file endpoints with a session; otherwise 1 MB, or 64 KB without a session, checked before the body is read (#1508) |
| TURNSTILE_HOSTNAMES / TURNSTILE_TEST_BYPASS_TOKEN | Railway | production no test bypass |

The [web policy](../../infrastructure/cloudflare/web/policy.json) restricts script, frame and connection sources, uses frame-ancestors 'self' and object-src 'none', upgrades insecure requests and sets X-Frame-Options DENY and nosniff. Camera, microphone and geolocation permitted for self only. Inspect actual response headers and Worker overrides. Railway names for field/JWT/MFA/R2/PDF/origin secrets were present, values unavailable; WEB_SESSION_COOKIE and AUDIT_SEAL_KEY not verified. Do not infer effective settings or key strength. See [configuration register](configuration-register.md).

## 8. Assurance matrix and incident runbook
Test sources under backend/tests_docstore: test_origin_guard, test_origin_visitor_ip, test_sec03_field_encryption, test_sec05_sessions, test_sec11_cookie_session, test_passkeys_mfa, test_mfa_races, test_session_binding, test_sensitive_reads, test_trust_report_privacy, test_api_no_store, test_audit_integrity, test_log_leaks. Presence verified, not executed.

If breach suspected: freeze affected access, record request/deployment timestamps and scope, preserve redacted logs and audit evidence, revoke sessions, rotate only affected credentials in correct dependency order, validate negative tests and recovery, notify authorized incident owner. A key compromise may require historical data re-encryption; do not discard old decrypt keys before an approved migration/restore validation. Check live WAF, direct origin refusal, TLS, audit key provisioning and role grants, MFA bypass, cookie flags and object access before claiming assurance.


## Edge verification

Deployed historically inspected edge implementation source confirms fixed HTTPS origins, destination-specific secrets, stripping spoofable headers, visitor-IP rate limits, path/method screening, fail-closed missing credentials and private cache policy. This is not zone WAF or proof that the backend origin gate is enabled. Zone read permission missing. R2 EU migration marks corroborate historical sealed copies; private access and current object state remain unverified. See detailed Cloudflare reference.

## Provider evidence boundary

Detailed provider configuration and observations belong in the private operating record; current deployment verification is outstanding. See the [public-safe hosting summary](hosting-configuration-2026-12-09.md).

## Inspection conversation access (#1450)

Recordings can contain identifiable voices. Require an active dealer in the selected dealership, excluding view-all contexts. Before submission only the uploader can retrieve a staged clip or play it through their draft ID. On the vehicle, check the owning dealership and manifest membership on every playback. Cover access and public report links convey no audio access. Missing or inaccessible clips return 404. Playback uses `private, no-store` and `nosniff`, with no signed public URL. Treat captured audio as sensitive through backup and deletion.

## Inspection evidence access (#965, #1012, #1033)

Detailing uses the existing condition write permission and revision check. The cover projection allows service names, costs and sanitised Other text. It excludes free-form detailer instructions. The owner can add evidence through the existing restricted photo slots.

Treat Other as report-visible vehicle information. The server limits each description to 120 printable characters and replaces angle brackets. The covering dealer projection applies `_label` with contact redaction and bounds tread depth to 0–50 mm. The Trust Report uses the same `redact_contacts` function before drawing plain text. This masks email addresses and runs of at least nine digits. It cannot detect every form of personal information. Only the authorised evidence endpoint exposes private images.

The covering dealer projection restricts secondary conditions to known names, `body_panel` to panel IDs and `recon_zar` to the permitted range. Photo links still use the owner endpoint. Derived repair lines carry no private inspection photos. A condition revision cannot override a linked price through the manual recon editor.

The condition endpoint checks ownership before preparing images and again under the write guard. Only empty slots on marked parts accept new images. Existing photos survive cost changes or clearing a mark. Capture stamps and signed photo links remain on the owner endpoint. The deal log summarises inspection photo changes without printing IDs, images or links.

## Home views in the address (#978)

For a signed-in visitor at `/`, [rootRedirect](../../mobile/src/navigation/returnTo.ts) keeps only two views of Home from the address, by exact match: `worklist`, and `covers` for an account that gives covers. For an administrator it also keeps the section's name, when it is only lower-case letters and hyphens, up to 24 characters (#1505); the admin area shows the Overview for a name it doesn't know. Every other value is dropped. Through a sign-in itself only a texted scan link is remembered (#337). Keeping a view grants nothing: the server checks the cover permission, and the administrator role, on every read.

## Dealer sign-in feedback (#398)

The sign-in panel in `mobile/src/redesign/auth/SignInRedesign.tsx` shows the session notice from `useAuth` above the fields. A failed sign-in or missing credentials takes priority and replaces the notice with an alert. Neither message grants access. The links under the form (Forgot password, Request dealer access, Need help, Why TradeApp) only navigate; the keyboard focus ring round them (#1003) is styling and changes no sign-in step.

On web, `securityCheck.tsx` continues to gate password submission by button and Enter when a site key is configured. The slow-check indicator changes presentation only. A token is reset after each attempt. Password and passkey requests share the in-flight guard. The existing second step handles authenticator setup, codes and recovery.

## Passkey offer after sign-in (#1308)

The server decides who may be offered one: every sign-in answer carries `passkey_offer` (`routes/auth.py issue_session`). It is true after the account's full sign-in: an ordinary dealer's password (their sign-in has no second step), or an admin's or manager's password and code. It is false after a listed test account skipped its code (`password_test`) and after a passkey sign-in (owner, 17 December 2026: offered to everyone, each after their own full sign-in). `AuthContext.finishSignIn` raises a one-time `passkeyOffer` flag only when the answer says so. [PasskeyOffer](../../mobile/src/redesign/auth/PasskeyOffer.tsx), mounted in the root layout, shows "Sign in faster next time?" only on the web with a user-verifying platform authenticator (`platformPasskeys()`), and only if this account has not answered on this device ([passkeyOffer.ts](../../mobile/src/features/auth/passkeyOffer.ts), a local `passkey.offer.<user id>` value of `added` or `declined`). Set up now calls the same `/api/auth/passkeys/register/options` and `/verify` endpoints as Profile, named for the device (`deviceName()`); the session is minutes old, so the server's recent-sign-in rule is met without a second password prompt. A password alone never adds a passkey: the full sign-in, including the code, comes first. The offer is fenced to one account and session (user id plus authentication generation). A sign-out, another account's sign-in or a new session resets it, and nothing still running for the old one (the capability check, the device prompt, the server's answer) may open the dialog, register, show a message or record an answer. Adding a passkey after an ordinary dealer's password is the same rule Profile already follows; the registration routes still need a sign-in in the last 10 minutes. A device that already holds one of the account's passkeys (the server lists them in `excludeCredentials`, the browser answers `InvalidStateError`) counts as set up. A sign-in with a passkey records `added`. Sign-out, expiry and a rejected session clear the flag.

Browsers answer "no passkey on this device" and "cancelled" the same way on purpose, so the sign-in screen cannot tell them apart. After either it shows a hint, not an error: sign in with the password and the app offers to set one up. Profile, Sign-in security still adds, names and removes passkeys.

## Regional access and directory reads

[Assignment changes](../../backend/routes/regional_managers.py) require an administrator with recent strong authentication. The transaction checks the account under lock, compares scope versions and records the change with session revocation. Only a regional account or a dealer with a home in the selected group can receive access. Legacy assignments without a group grant nothing. The request records the authenticated actor before checking regional permissions. Session status, renewal and sign-out use the same family checks and idle window as other privileged sessions.

## Regional invitations and account settings

Account suspension and restoration recheck the administrator under lock, require recent strong authentication, compare assignment versions and record the event with session revocation. A confirmation retry uses the newly verified session. Regional team reads include archived names and job titles by owner decision and omit group identifiers.

The [account settings screen](../../mobile/src/features/admin-users/YourSignIn.tsx) offers passkeys, authenticator setup, password change and revocation of all sessions. Only the recipient chooses a password. The account has zero dealership access at creation. MFA is required for normal sign-in.

## Regional analytics read boundary

The [regional allowlist](../../backend/core/tenancy.py) admits only GET on the network analytics path. The [report query](../../backend/core/regional.py) derives its live dealership set from authenticated grants or administrator authority. It returns counts, conversion and turnaround statistics and up to 20 dealership summaries. Callers cannot provide arbitrary dealership IDs or receive vehicle records. The endpoint disables caching and performs no outcome updates.

## Private Cover Certificate boundary (#1379)

The certificate route requires a bearer session and current cover-agent permission. The active offer must match the caller, acting dealership and submission. The full input fingerprint and then current cover identity are rechecked before the PDF attachment is released; a changed or revoked cover is refused. Download authorisation is audited and no personalised certificate is persisted or served from a shared cache. Owner-report access and the existing signing policy remain unchanged.

## Signed media revalidation (#609)

[The vehicle route](../../backend/routes/submissions.py) verifies current ownership and recon line binding before conditional delivery. A covering dealer still sees filtered inline displays. [Ad images](../../backend/routes/ads.py) require a valid sign-in or scoped grant and a permitted slot. The [Worker](../../infrastructure/cloudflare/worker.mjs) forwards requests for authorization on every view. A matching hash identifies bytes only. It grants no access by itself.

## Recon photo references (#1029)

The [submission route](../../backend/routes/submissions.py) accepts an upload reference on a reconditioning line under the same checks as a car photo. It must belong to the signed-in user and the same dealership, be unused and be within its time limit. Any other reference refuses the whole submission with a 400, and the answer does not say why. Only `upload://` and a 32-character ID is read as a reference there; any other address is still refused as a link. The claim runs again inside the write. A reference is never stored on a record or returned to a client. [Tests](../../backend/tests_docstore/test_photo_uploads.py) cover another dealer's reference, an unknown one, a used one and one that expires before the write.

## Development Worker privacy and access (#1155)

The [development Worker](../../infrastructure/cloudflare/worker.mjs) source sends a constant index and one of eight fixed decision labels to the optional test counter. This channel carries no URL, address, identifier, header, body or credential. A failed write cannot change the limiter decision. Restrict the API’s credential to account analytics reads. Its presence does not authorise any write to a Worker or a DNS record. The [administrator reader](../../backend/core/security_worker.py) accepts only expected categories, counts and timestamps from the two fixed aggregate queries. It never requests raw Worker logs. An incomplete zone setup remains visible. Production excludes this fallback even if the test variables are present.

## Operations controls and external reads (#1043)

The aggregate Worker read is admin-only. The backend chooses the account, script, query and HTTPS address. It disallows redirects and environment proxies, imposes a deadline, returns only validated numeric aggregates and suppresses upstream error text. Missing credentials disable that read. The client never handles credentials. The account-wide view is independent of dealer permissions and cannot be filtered by dealer, VIN or IP.

Only a security operator receives readiness settings and optional client measurements. The acknowledgement flag controls presentation. The handler still checks the actor and session under lock. Acknowledgement records a note without closing or muting the incident. Existing strong-authentication checks remain in force for retirement and threshold changes. Leaving the page or changing users discards the screen and draft state. Local diagnostics retain only totals per view. No configuration, MFA policy or token is changed by opening Operations.

## Regional managers open cars, view only (#1054)

A regional manager gained two reads and one kind of photo link. The boundary stays an allowlist: [`check_regional_request`](../../backend/core/tenancy.py) refuses any method and address that is not listed, before the route runs.

| Risk | Control | Test |
| --- | --- | --- |
| A car of another dealership | The car's dealership must be in the live assignment. Otherwise the answer is the same 404 as for a car that does not exist. | `test_regional_cars.py` |
| Personal or supplier data | The covering agent's allowlist, then a second allowlist in [the route](../../backend/routes/regional_cars.py). The test looks for an ID number, phone, email, plate, note, offer, supplier name and the covering agent's name. | `test_regional_cars.py` |
| A leaked photo link | It opens one address for a limited time, ends with the session, and the assignment is checked again on every view. | `test_regional_cars.py` |
| Another document through a photo link | [`_user_for_claims`](../../backend/core/auth.py) accepts a regional manager's link for a car photo address only. The photo route never returns the licence disc or an inspection photo to them. | `test_regional_cars.py` |
| A change to a car | Every car, cover, report and outcome address is called as a regional manager and must be refused; the car is compared before and after. | `test_regional_cars.py` |
| Nobody knows who looked | Each opened car is written to the audit trail with the person, the car and the dealership. | `test_regional_cars.py` |
## Source hints and callback counters (#1050)

[Source attribution](../../backend/core/ops_inbound.py) groups API timings for administrators. Browser metadata, the optional native platform header and legacy network-stack hints can be spoofed. They grant no access and never participate in billing or rate-limit decisions. Registered POST routes take precedence, including rejected callbacks. Each handler signals acknowledged duplicates through request state. Only fixed counters, latency buckets and last-seen times enter the meter. It retains no token, address, user agent, event body or delivery ID. The [API middleware](../../backend/server.py) continues to exclude operations requests.

## Security wall trust boundary (#1053)

The administrator-only wall returns short process-keyed aliases, limited event kinds, coarsened actions and time-bounded counts. Raw credentials, IP addresses, notes, account IDs and request paths stay out of the display. The authenticated host retains the finding ID for an eligible live security operator and hands the renderer a capability flag. A fresh, complete finding read and a note are required before calling the existing administrator acknowledgement route. No replay action can trigger the write. Original step-up and approval checks for account interventions remain in the Security console. Crawler hints cannot authenticate a client.

See the [Security NOC implementation and activation guide](../modules/security-noc.md). Hosted verification remains open under #1057.

## Billing wall access boundary (#1066)

Both aggregate and register requests require an administrator and return private no-store responses. Periodic reads omit names, invoice numbers and individual receipts. Closing the detail view drops the register. CSV export on the web quotes cells and guards formula prefixes. The display cannot change billing, inspect credentials or read payment references. See the [Billing NOC reference](../modules/billing-noc.md) for the detailed contract.

## Shared link boundary (#1092)

A shared link is a deliberate bearer capability: 24 random bytes, URL-safe, that open one car's valuation details and photos to whoever holds them, with no session. Only its SHA-256 is stored. The page's address carries it after `#` (`/share#<token>`), which a browser never sends to a server, CDN or analytics, nor in a Referer. The API takes it as `token=`, which the access log redacts, and API answers are no-store.

Only the dealership that loaded a car can share it, and only while the car is open for covers. Each dealer may hold about 200 live links; the count is a soft cap, not serialised.

A link belongs to one period of the car being open for covers and to the sharing dealership. It ends 24 hours after sharing or when that stay ends, whichever comes first. Every read checks: a car sold, withdrawn, moved to another dealership or out of the feed stops showing at once, and a car relisted later never reopens an older link. The open page checks again every minute while visible and before showing the car again when it comes back into view. It fails closed: it clears what it shows once the link has ended, and also when a check can't be answered, until a full read succeeds. An unknown, expired and ended link all answer the same 410.

What a link shows is an allowlist of the fields the page renders, [`cover_view.for_share`](../../backend/core/cover_view.py), built from the covering dealer's cleaned view. It drops all ownership detail (owner and title-holder names, dates, count, last change, even that an ownership report exists), covers, offers, the plate, the licence disc, the submitter, market data and its source, the estimate's model, and every supplier result. Reports show as a public label and delivered or pending. Photos are the car's own display copies only; older image-host links are left out. `test_share_links.py` plants supplier names, identifiers and model names in those places and walks the whole answer, keys included. The tenancy sweep probes the routes with a made-up token.

The page's screenshot guards are deterrents, not a lock: a camera, or a copy made before the link ended, cannot be revoked.

## Dealer application boundary (#968)

Both public draft start and final submission use the existing web access-request check with fresh single-use tokens when configured. Browser classification is a client signal. Independent quotas remain necessary for clients without a widget. Verify site and server keys before release. The [onboarding module](../modules/dealer-onboarding.md) stores a digest of the random resume capability and encrypts draft data with record-specific associated data. A submitted capability can recover the reference only. Keep request bodies, tokens and verification material out of telemetry. Admin reads require the admin role and disable caching.

## Notification email links (#1130)

Every button in a notification email is built by the sender at send time from a plain https `APP_BASE_URL` origin (the same check as the welcome link) and a path queued with the message. The path must match a fixed pattern (a leading slash, then letters, digits and `/_?=&.-`, at most 200 characters). A path that does not match skips the message; no usable origin leaves it waiting as `no_app_url`. Neither sends a link elsewhere. Cover and feed emails carry no token: the app asks the dealer to sign in as usual. The dealer's own switches stop an email both when it is queued and when it is sent.

**Dealer binding (review of PR 1138).** A cover or feed email names the dealership whose trading it is about: the car's dealership for its owner, the cover's `agent_dealership_id` for the covering dealer. `notifications.email()` requires it, and it is kept with the recipient in the queued row. `recipients.reaches()` checks it when the email is queued and again just before it is sent, with the same checks as a request and a saved-search alert: a dealer account that is live (not switched off, archived or deleted), not locked or on a security hold, with a live home dealership and no dealership made on the fly; then the request's own reach (`tenancy.attach_group`, `tenancy.dealership_scope`: home plus the group's live dealerships) must include it. Otherwise nothing is queued, or the queued email is skipped as `recipient_moved`. Every trading event (`catalogue.TRADING`: the cover emails and the feed email) must carry the binding: `notify()` refuses one without it, and dispatch skips a queued one without it as `no_scope`. A dealer who moved keeps their address, so an address check alone would not catch it, and a sign-in can't protect what is in the body. A missing dealership sends nothing.

## Notification template editing (#1130)

An admin may change only the wording of a dealer email (subject, heading, message, button label); the layout, footer, recipients, links and values stay in code. The server checks every save, test and publish (and rendering refuses a stored variable that fails the first two rules): only the event's own variables, with no format spec, conversion, index or attribute access (so wording can't reach object internals or build a huge string), paired braces, one-line subject, heading and button, length limits, and the dealer wording rules. All text is escaped into the layout, so wording can't add markup or links. The preview is shown in a frame with every sandbox restriction. Changes need step-up, compare the template's revision and are audited with the change; a test goes only to the admin who asked.

**Set-up link and tests (review of PR 1139).** The welcome email's button label is not editable, and a fixed notice is added after any message: how long the link really lasts (from `WELCOME_LINK_S`), that it works once, Forgot password when it has run out, and to ignore the email when you did not apply. An admin can't remove it. A button label takes no values; it is shown as written. Template tests and provider tests share one budget of five an hour per admin, counted under the same lock (`_test_slot`), whichever screen they come from.

## Dealer notification choices (#1130)

A dealer's choices only stop messages to themselves: the preferences route writes the caller's own `notification_preferences` and `notification_email`, only keys in the catalogue, only booleans. No choice can add a recipient, change an address or switch on a channel an item doesn't use. Security notices and other required messages have no switch.

## Session changes and open forms (#1499)

A renewed sign-in moves the session generation, and every request and confirmation already under way is refused, as before. An unfinished vehicle belongs to the person and the dealership instead. It carries on after the person confirms a security check or changes their own sign-in methods, and after their own new sign-in in another window when the server's answer names the same user id. Signing out, any other sign-in and a switch of dealership end it, so one person's vehicle is never saved among another's drafts. Each save goes out under the session at the moment of sending.

Sign out ends the session on screen before the network answers. The release of the device's notifications uses the device secret, not the session, and is tried again at the next launch when it fails. The server gives a new secret at each registration, so a late release never removes the person who signed in after.

A server that can't be reached at start is not a refused session. The app keeps the credential, shows no account data and asks again. Only a 401 removes it.

A submission key belongs to one dealer. The same key with other details, or from another dealership, is refused, and the answer names only that dealer's own earlier car.

## Focus ring on framed fields (#1132)

The keyboard focus ring (a white ring with a black edge) is set once for every screen in `mobile/public/index.html`. A text input that draws its own border carries the ring itself. Many fields are a bordered frame with a bare input inside, plus an icon, an eye button or an "R". For those, a focus listener installed once from the root layout (`src/utils/focusFrame.ts`) tags the frame `data-input-frame`: the input's direct parent, when the input has no border, the parent has one, and the parent is about the input's height. The same module adds a small style tag (`FRAME_CSS`, as `redesign/fonts.ts` adds its page styles; the policy allows inline styles) that rings the frame and not the input, so no second box shows inside it. The rule is not in index.html, whose loading page is kept under 10 KB (`pwa.test.tsx`), and no field can take focus before the app has loaded. This replaces the price-field-only rule from #940 (`data-money-field`). The page's security policy allows no inline script, so the listener lives in the app bundle. Speed and cost: one listener and a style read on each focus; no network.

## Two-factor test switch: start time per account (#1129)

On a testing server, MFA_TEST_OFF lets the accounts in MFA_TEST_OFF_EMAILS sign in with a password only. Those sessions carry the "tst" method and count only from the time their account was last listed with the switch on. That time is kept per account (a hash of the address, never the address) in the `mfa_test_off` record of `operations_settings` and read at start-up by `load_mfa_test_since`. Adding or removing another account no longer ends anyone else's sessions: before this, any change to the list reset one shared time and signed every tester out (the owner was signed out on development on 15 Dec 2026). Turning the switch on, or listing an account again after it was removed, still starts that account from the restart, so no old session revives; turning it off still ends them all. The single time stored before this carries over when the list is unchanged. The commercial service refuses to start with the switch. Speed and cost: one small read at start-up, as before; nothing per request.

## Development frontend boundary (#1174)

The [development gateway](../../infrastructure/cloudflare/worker.mjs) keeps request inspection and the existing API route ahead of static routing. The WEB_DEV service binding was enabled on development gateway v14 on 16 December 2026. A passed screening decision counts once even if the web service subsequently fails. The asset Worker records no second screening decision. It receives a fresh request without query parameters, credentials or client identity. A service failure returns 502. Keep the binding in place to avoid the legacy external route. Do not broaden passkey, Turnstile or CORS origins to make an asset smoke test look like an authenticated test.

Only the main deployment job may receive the scoped publishing token. Use the main-only GitHub environment and the [configuration register](configuration-register.md#development-web-deployment-1174). The web origin receives only the ASSETS binding and public build output. Never upload source maps, server configuration, credentials or customer media.

## Separate recovery authorities (#1158)

The archive writer can request a data key and create an archive without decrypting prior backups. Only the isolated verifier receives historical field keys and a KMS decrypt grant. The API receives read-only access to state and mirror objects. Its normal access checks still govern file delivery. The standby proves control of an independently keyed secret bound to its hostname, release and a one-time challenge before the Worker sends user credentials. No owner credentials belong in any service.

See [development recovery](../modules/development-recovery.md) for configuration, verification and rollback.

## Recovery permissions and audit · #1168

Admin reads use the ordinary server session. State-changing commands require the security operator grant and a recent strong sign-in, with a locked account recheck. Only validated point IDs or configured volume labels reach a fixed command. The journal records attempts, reasons and results. Its restricted role and recent hash-link checks help expose changes. They cannot protect against a privileged owner rewriting history without an independent anchor.

[Backup NOC implementation and activation](../modules/backup-noc.md) covers this change against the #1164 base. This is source evidence for the development PR only.

## Session and cache boundaries (#1196)

The [login guard](../../backend/core/login_guard.py) removes completed password and MFA failures for the verified user together. Other users and concurrent pending attempts retain their counters. Token issuance, account state checks and the signed audit event remain on the sign-in path. The public web service forwards only cache validators into its asset binding. Neither the PWA cache nor the display byte cache grants access to an API resource. Validate the private photo policy separately on the public gateway, including revocation and licence disc refusal to cache.

## Private image variance (#1201, #1202)

[Gateway policy](../../infrastructure/cloudflare/worker.mjs) permits Origin and Accept-Encoding in Vary on the narrowly matched private image path. It preserves the header, requires the exact content hash validator, blocks shared storage and sends the conditional request through access checks. Responses varying by cookie, wildcard or any other header stay no-store. A denied request cannot become a cached success. The [API test](../../backend/tests_docstore/test_recon_photos.py) checks the same contract and revocation.

## Security wall timing and permissions (#1204)

Both phases of [the wall](../../backend/core/security_wall.py) require the administrator dependency. Only the local read can carry internal finding handles, and the display projection still masks them. The second result supplies only edge and Worker readings. It cannot update a finding, replace a record, extend the acknowledgement window or affect frozen replay. The client remounts the reader on session generation changes. The tests exercise unauthorised, dealer and administrator requests for each phase.

### No public route list (#415)

expo-router's `/_sitemap` page, which listed every route of the app including the admin pages, is switched off (`mobile/app.json`, expo-router `sitemap: false`). Unknown addresses render `mobile/app/+not-found.tsx`, which is public in `mobile/app/_layout.tsx` (`PUBLIC_ROUTES`); it shows no data and offers only Home and Help & support. Access to every real page is unchanged: the server still checks each request.

## Isolated development recovery access (#1176)

The [development recovery route](../modules/web-recovery.md#independent-development-api-for-the-drill) uses a separate server-to-server origin credential. CloudFront admits approved tester addresses for API application traffic, replaces caller-provided origin proof and forwards the trusted viewer address. User authentication and scope remain in the API. The origin guard requires the validated `APP_STAGE=development`, an enforced primary gate and a distinct strong recovery credential. Hosted development keeps `APP_ENV=production` so production-mode safety checks still apply.

## Sign-in admission and session checks (#1255)

`backend/core/login_guard.py` acquires the key and address transaction locks in order, then checks both limits in a new PostgreSQL statement so it sees prior committed attempts. Pending and failed rows both count. A direct password sign-in releases its own reservation with the completed email and MFA failures after successful issuance. Other pending attempts remain in place. `backend/routes/auth.py` retains eligibility checks before an MFA ticket or session, locked credential checks and the final account check. `test_login_guard.py` exercises cross-process admission and the address limit across accounts.

## Operator containment controls (#96)

The Operations console adds four audited controls, all for a security operator with a passkey or authenticator-code sign-in in the last 10 minutes and a reason. Threat enforcement kill switch: `core/threat.mode()` answers observe while it is pulled, overriding `THREAT_DETECTION_MODE`; holds, locks and blocks already made stay. Address block: 1 to 24 hours for signed-out requests from one public address; private, loopback, reserved and the operator's own address are refused, so a proxy misconfiguration can't shut everyone out. It holds on every server and through a restart: with shared limits on, the shared list alone decides who is refused (a block it missed during an outage is handed over by the server that made it, unless it was released since), and the block is also one small settings row, written with its audit record and loaded at start-up for the time it has left (#1499). Stopping a database statement checks the exact run the operator saw (connection start, statement start and statement id), again inside the signalling statement, so a reused pid or a later run of the same statement is refused, and the database itself refuses to signal another login's sessions. Assigning an incident records who it went to. Putting back a dismissed ownership report has the same guard as dismissing it (security operator, recent strong sign-in, reason, audit) and lists the same metadata, never a report's content. Withdrawing a recon decision needs an administrator, as deciding does, and is refused when the revision or the decision has changed (#1614).

Acting on another admin's account also needs a second security operator's approval. Both do their part in the same dialog, opened from Operations > Security or from the admin's row in Accounts > Admins and platform users (#1611): one approves the action for the operator who will do it, and that operator then names who approved it. The dialog says so when there is no second operator to ask. The approval keeps the sign-in it was given in and is refused once that sign-in has ended, gone idle or been revoked (#1499). It still lapses after ten minutes. An approval stored before this has no sign-in on it and keeps to the account checks for the minutes it has left.

A picture or PDF link carries a signed grant instead of a session. Once the route has checked the grant, threat detection counts the request for the person it was made for. A forged or refused link counts for the address, and a blocked address still refuses a forged link (#1499).

## Checks repeated under the lock, 16 December 2026

- Stock transfer, untransfer, mark-sold and edit check the user's manager right again under the dealership write lock (the user row is locked there), so a right removed while the request waited is seen. Transfer also checks again that the car is valued and that the stock number is free; an edit checks the new stock number again (#1137).
- Admin permission flags accept only booleans: `"false"` no longer grants (#1089).

## Password sign-in under concurrent account changes (#1255)

The initial password read supplies the sign-out clock and a hint for which dealership to lock. [MFA issuance](../../backend/core/mfa.py) locks the dealership and then the account, checks that the role and home dealership still match, and checks the current password version, session generation, account restrictions and required factors. A changed role or home returns 409. MFA and renewals keep their independent reads. [PostgreSQL tests](../../backend/tests_docstore/test_login_round_trips.py) cover sign-out, password change, suspension and reassignment during issuance.

## Audit trail guarantees (#324, #326)

Two gaps in the audit evidence are closed. A process with no audit hook can't change data (#324): the data layer refuses the write unless the caller names an opt-out, and a test lists the only users (the owner job and the local benchmark). Every named event for a change commits with that change (#326), so a crash can't leave a cover, sale, stock move or report order without its named line.

## Vercel removed (#1265)

The secrets register drops the Vercel bypass secret, billing reader, read-only token and account. The Cloudflare gateway source sends a web request only to the bound static web Worker (`WEB_DEV`), or answers 503 when none is bound; it no longer has a Vercel route or keeps a web copy in the shared cache. The live gateway changes at its next approved release. `mobile/vercel.json`, the ignored-build script and the uptime check's retired-address guard are gone.

## List photo and sign-in tab order (#1275, #1276)

Sign-in (#1276): the password field now comes before "Forgot password?" in the page, so Tab goes Email, Password, then the link. The screen looks the same; no sign-in check changed. The list photo change (#1275) changes no access rule: the cover card still checks the photo with the allowed-image rules.

Desktop photo rotation (#1480). The [sign-in image](../../mobile/src/redesign/auth/SignInImage.web.tsx) selects only bundled public photos by local device time converted to the South African date. No user identifier, dealer image, session state or external image host participates. An image error switches to a bundled fallback. The image has no authority over authentication, form submission, verification challenges, session expiry or audit recording.

Desktop sign-in motion (#1482) is presentation only. The primary button receives its motion attribute only when enabled. No animation event initiates or gates submission, token handling or authentication. The existing verification, in-flight lock and audit paths remain unchanged.

## Alert centre and a switch for every push (#449, #1282)

The alert routes in [account](../../backend/routes/account.py) read and change only the caller's rows about dealerships they reach now: the session's user id and their current dealership scope (`tenancy.dealership_scope`, as `notifications.recipients.reaches`) are part of every filter, so another dealer's alert id changes nothing, and a dealer who loses a branch no longer sees the prices and cars in its alerts (review of #1288). The phone path matches: trading news is pushed only to a dealer who reaches its dealership when it is sent, `GET /api/push/events/{id}` returns 404 once they no longer do, and trading news with no known dealership is neither kept nor pushed (fails closed, as the trading email). Only a message its sender marks `personal: true` skips the dealership check (rewards, a dealer's own weekly summary), so a missing field never grants access: payloads queued and events stored before the field existed are withheld. A manager's weekly totals name their `audience` (dealership or group, with its dealership ids) and open only while the reader's summary scope is still exactly that; demotion or a lost branch ends access. In the app, an answer that arrives after the session or dealership changed is dropped. `POST /api/alerts/read` accepts at most 100 ids. An alert's link is followed only when it is an app path (one leading `/`), and the screen it opens checks access again. Alert text is the push's own, already sent to that dealer. The [service worker](../../mobile/public/sw.js) message to open windows carries no data. Switches: a dealer's choices still only stop messages to themselves. Details: [notifications](notifications-architecture.md#alert-centre-built-449).

## Password reset email

The reset email uses the shared TradeApp layout. The escaped reset URL remains available to text readers, with the same single-use and 30-minute limits. The image is a bundled PNG sent inline, so displaying the logo discloses no token or recipient to an image host. Delivery failures still leave the public response unchanged.

## Reuse boundaries for concurrent reads (#1302)

A shared credential lookup expires at the next microtask and is fenced by session generation and credential queue. Read groups close on writes and never cache completed responses. Separate readers can cancel independently. Header-bearing reads and writes retain their own transport. Cached display bytes are selected only through the authorised record's manifest and verified before rendering. The gateway emits two fixed elapsed values and keeps all private cache restrictions. Report timing never grants access or replaces the final session check.

## Session checks during a burst (#1302)

Concurrent identical reads may join an in-flight check. Completed checks are discarded. Writes and transactional checks read fresh state.

## Cross-process request limits (#1304)

In shared mode the database confirms the session family on each protected read. An atomic admission script counts opaque identities across replicas. Store failure prevents new shared admissions. Sign-out can still reach database revocation. Verify revocation on a second process with the first token and verify a failover cannot create a fresh bucket. Administrative security events remain the source for investigating more than one node.

## Request size before sign-in (#1508)

[SessionBodyLimit](../../backend/core/body_limit.py) decides from the headers how much of a request may be read, before anything parses it. Without a session token the limit is 64 KB. With one it is 1 MB, and `MAX_REQUEST_BYTES` on the photo and file endpoints listed in `UPLOADS`. Only the token's signature, expiry and purpose are checked here, so the check never reads the database. A download link, a renewal credential or a password link counts as no session, by the same rule `core/auth.py` admits one with (`is_session`). It grants nothing: every endpoint still validates the session family, the role and the dealership.

A large upload without a session is answered 401, so an app whose session has ended asks the person to sign in. Everything else over the limit is answered 413. The endpoints in `OPEN` take a secret in the request instead of a session and stop at their own limits. A new endpoint that takes photos or files must be added to `UPLOADS`, or it refuses them over 1 MB. `test_request_size.py` fails when a listed endpoint no longer exists.

## Private vehicle filters (#1385)

The [client](../../mobile/src/api.ts) and [session middleware](../../backend/core/auth.py) recognise the exact POST paths `/api/vehicle-page`, `/api/stats/deal-outcomes/page`, `/api/cover/deadlines`, `/api/trading-desk/deadlines`, `/api/recon/estimate` and `/api/recon/status` as reads for write tracking and acting scope. A manager browsing all dealerships keeps that scope when a specific record was open. In that view the client adds a dealership only to a change to one of the manager's own cars, and it is that car's (#1499). A cover on another dealer's car or an order on the VIN reports page is sent as all and the server refuses it, so neither is placed for a dealership the manager didn't choose. Screens that name a dealership themselves, such as Submit and External dealers, still do. The server's own reach checks are unchanged. The [handler](../../backend/routes/submissions.py) requires a dealer session, resolves visible dealerships on the server and reuses the personal fallback for legacy records. Neither scope nor IDs come from the request body. Search terms remain in the body, outside URL and query logs. The read uses bound parameters, an allowlisted sort and the regular generation checks. Both local and shared limits charge each page against the account’s list budget. The older GET routes retain their previous contracts. The three list pages of #1444 take their scope the same way: the report's from the signed-in dealer, the deadlines' from the caller's own covers, and on the trading desk from the dealership in view, whose access is checked for every page.

## Read and display performance (#1444)

Restricted users are read in ID order through a bounded text cursor. The restricted and locked totals are still counted separately over their full predicates. Display caps do not affect enforcement.

Each request reads fresh user and home dealership status through one connection. Account refusal, password checks and session family validation remain in force. A photo cache validator grants no access by itself.

Login reserves capacity with a conditional insert after both advisory locks. The limits use a fresh snapshot and count pending attempts. A refused attempt writes nothing. Successful reservations still participate in audit rollback. The initial account snapshot can refuse a suspended dealership. Issuance still locks and verifies the account and dealership, then the route checks again before returning a session.

## Replay time boundaries (#1444)

The Security NOC builds temporary indexes over the events already visible to the operator. Every seek truncates each lookup at the selected time, including related cases and account activity. No additional events are requested or persisted.

## Shared session checks (#1444)

In shared mode the account, home dealership and session family are read together. The family must still belong to the user, remain unrevoked and meet its idle deadline on every request. Ambiguous legacy identifiers fall back to ordinary reads. No shared-mode live answer is cached. Local revocation and transaction checks continue to apply.

## Sign-in and session restore (#1444)

[Session access](../../backend/core/session_access.py) limits the access proof to five minutes for password-only dealers and two minutes otherwise, capped by the original idle deadline. Refresh proofs work only for access exchange, rotation and logout. Exchange preserves authentication age. Each protected request still checks account, generation and family. The locked sign-in transaction must persist `auth.login` before issuing credentials. Removing another device requires recent authentication and a second factor for privileged accounts. A failed `auth.device_signed_out` write rolls back revocation.

## Loading and response times (#1444)

For a signed or bearer vehicle photo, [the account read](../../backend/core/auth.py) can include one matching public WebP descriptor and the vehicle access fields. Neither grants permission. The request still checks a live family, account, tenancy and vehicle access before delivery or revalidation. The fast path excludes private positions, raw-only rows and mismatched keys. No cross-request grant or decision is retained.

## Rechecking page and media access (#1444)

[Live page reuse](../../backend/core/cover_pages.py) stores a limited set of candidate IDs, totals and public facets. The key includes the full query and bound arguments, including the agent and scope. All card requests recheck current rows. A [gallery projection](../../backend/core/photo_store.py) can return display descriptors within a dealer’s account read. The route verifies the acting dealership and vehicle access before signing. Session revocation, visit recording, audit sealing and private photo restrictions remain in force.

A repeat request hint is bound to the database handle and a digest of the path, query string, bearer credential and acting dealership. It retains a bounded SELECT, its parameters and display facts limited to province labels, standing counts and report presence IDs. These facts require a matching database snapshot at both capture and reuse. The server reads vehicles, offers, declines and applicable view markers again on each hit. Each use still verifies the token, account, family when present, current scope, request budget, poll version and full statement with arguments. A changed snapshot or expired visibility window forces fresh selection. The response still passes the live membership and field checks. No credential, rendered card, permission or signed link is retained in the hint.

## Fresh sign-in for powerful admin changes (#1459)

An admin session can stay open for hours. A stolen or forgotten one could make itself a lasting way in. These changes therefore need a passkey or authenticator code used in the last 10 minutes, the same check staff and security changes already have ([step_up](../../backend/routes/security_operators.py)):

| Change | Route |
| --- | --- |
| Reset a dealer's password | `POST /api/admin/dealers/{id}/password` |
| Change the email a dealer signs in with (its other details save without the check) | `PATCH /api/admin/dealers/{id}` |
| Add a person, or accept an application | `POST /api/admin/dealerships/{id}/users`, `POST /api/admin/onboarding/{id}/accept` |
| Move a person to another dealership (#1612) | `POST /api/admin/dealers/{id}/move` |
| Manager, Give Cover and group manager rights | `PATCH /api/admin/users/{id}/permissions`, `PATCH .../pricing-agent`, `PUT .../dealer-group` |
| Create or replace a partner key, or switch a revoked partner on again (#1499) | `POST /api/admin/partner-clients`, `POST .../{id}/rotate-key`, with `restore: true` for a revoked one |
| Delete a record for good | `POST /api/admin/trash/{id}/purge` |

The backup console and [Running costs](../modules/running-costs.md) have the same requirement for their own changes, and since #1499 the app asks for the check there too, without a new sign-in.

Without it the answer is 403 `{"step_up": "mfa"}`, and nothing is changed. The role check comes first, so a dealer is refused as a dealer. The sign-in email is on the list because whoever holds that mailbox can reset the password. Suspending or archiving a person and revoking a partner key are not on it: they only take access away. A revoked partner is switched on again and given its new key in one write, so the old key stays off throughout; its other settings save without the check. Test: [test_fresh_sign_in.py](../../backend/tests_docstore/test_fresh_sign_in.py).

## Limits that count networks on IPv6 (#1459)

A home, phone or server on IPv6 holds a whole /64 network, so a limit on the full address could be walked around by changing the last half. [governance.limit_ip](../../backend/governance.py) turns an IPv6 address into its /64 network. Sign-in, passkeys, password resets, access requests, applications, app error reports, guest codes, the signed-out activity watch and operator address blocks use it. IPv4 is unchanged. The audit trail, the partner allowlist and supplier callbacks still use the full address. The two Cloudflare Workers count the same way once each is next released by hand. Test: [test_ipv6_limits.py](../../backend/tests_docstore/test_ipv6_limits.py).

## Guessing through account routes (#1459)

- Deleting your own account asks for the password. It now shares the five tries in 15 minutes that Change password has, and each wrong try is recorded as `account.delete_refused`. A wrong password answers 400, not 401, so the app no longer signs the person out.
- Forgot password does all its account work after the answer has gone, so a known and an unknown address take the same time. One connection may ask five times in 15 minutes.
- `GET /api/referral/lookup` is gone. It told anyone the name behind a referral code, and no screen used it.

Test: [test_account_guesses.py](../../backend/tests_docstore/test_account_guesses.py).

## Ownership service hours (#1449)

Reading aggregate queue data requires an administrator. Calendar writes require a recently authenticated security operator whose permissions are confirmed again inside the transaction. The audit records both schedules, revision and reason. The dealer preference permits push alerts only. An alert route grants no additional report access. See the [service calendar and checks](../modules/ownership-hours.md).

## Pooled connections and queue photos (#1459)

A pooled connection carries no session state from one request to the next. Request code uses only transaction-scoped settings and locks, so skipping the clean-up query on release leaves nothing behind. An abandoned transaction is rolled back before the connection is reused, a statement that was cut off is followed by the clean-up query, so it leaves no table locked (#1499), and any checkout that can change the session still runs the full clean-up. Tests cover an abandoned transaction and a cancelled query, and search the source for new session-level SQL.

`GET /api/admin/submissions/photos` needs an administrator, takes at most 12 ids and returns only the id and small photo. An imported car's photo link passes [listed_photo](../../backend/core/media_safety.py), the same host list the upload check and the PDFs use, in the queue as well. Give Cover still passes on no link, on the server or in the app. The app clears its photo memory when the sign-in changes.

## List photos and the light copy (#1459)

`GET /api/submissions/photos` needs a dealer account and returns only the ID and small photo of cars in the dealership in view. It counts against the hourly photo budget, takes at most 12 IDs and answers `private, no-store` like the lists. Photos kept in the app's memory go when the sign-in changes.

The light copy adds no new place for personal data outside the car's own row. Sealed fields stay sealed in it, and deleting the car deletes it. It leaves out the supplier reports and the licence disc photo, so a list query no longer touches them.

## Work in progress (#1444)

New requests and new live streams need an unexpired access credential. For an already admitted report or stream, only a split access credential with a family may continue up to its original signed idle deadline. Grants and older tokens retain their own expiry. Report delivery rechecks the user, permissions and family. Stream heartbeats recheck the original signature, family and audience. A withdrawn key ends the stream.

## Granting helpdesk access (#1472)

[Provisioning](../../backend/routes/helpdesk_staff.py) uses the existing password policy and a dedicated account. An operator supplies an initial password privately. The staff member enrols an authenticator on first sign-in and can change the password through their sign-in settings. Helpdesk users must supply a real second factor even in a development environment with a password-only test switch. They use the shorter privileged session window. Session checks reject a mismatched role, a password-only proof or a document grant.

```mermaid
sequenceDiagram
    participant Operator
    participant API as Staff routes
    participant Auth as Operator and MFA checks
    participant DB as PostgreSQL
    Operator->>API: Submit access change, version and reason
    API->>Auth: Check recent second factor
    API->>DB: Begin transaction and lock security actions
    Auth->>DB: Lock and recheck operator, target and session family
    alt Current operator and matching version
        API->>DB: Change access and increment session generation
        API->>DB: Append access event in the same transaction
        DB-->>API: Commit together or roll back both
    else Stale session or edit
        API->>DB: Roll back
    end
```

The audit events `security.helpdesk_created` and `security.helpdesk_changed` identify the target by user ID and record the reason and role. A change includes the previous role and active state. The audit call requires a writable trail within the transaction. [Staff integration tests](../../backend/tests_docstore/test_helpdesk_staff.py) exercise rollback on audit failure and sign-out during password validation. To remove access, disable the account from staff management. A role or status change invalidates all older sessions, including pending factor challenges bound to the prior generation.

## Verification recovery and monitoring (#1470)

Browser reports are optional and unauthenticated. The receiver validates an allowlisted form and event under the client error rate limits. These counters never feed a block, threat score, authentication decision or automated response. Server outcomes originate only inside the existing verification path. The wall shows counts without addresses, identifiers, provider payloads, tokens or entered values.

The diagnostic store uses a fixed ring of 900 one-second slots per process. Each slot contains counts keyed by a closed set of form names and outcomes. The wall filters expired slots at read time. Restarting the process clears this information. Existing audit and form submission paths remain unchanged.

## NOC status and alerts (#1468)

- Both routes require an administrator on the server. Running costs is read, shown and alerted for its owner alone.
- Titles come from a fixed list. Problem titles carry counts, never names, addresses or amounts. The figures on the signed-in page do include amounts.
- Alert emails go to active administrators who are not locked or on a security hold. The recipients are read again for every message.
- The API process holds the administrators' push tokens in memory, to ring them about Operations or Backups when the business database is down. Other panels are never rung this way, so a Running costs alert can't reach an administrator who may not see it. Those rings carry a fixed label and no event id. The tokens are never logged or returned.
- A failed panel read logs the class of the error only.
- The test alert reaches the caller only, at most once a minute. Like every write it leaves an audit row.

### Nothing over plain http or old TLS (#1503)

The [gateway](../../infrastructure/cloudflare/worker.mjs) and the [buyer-confirmation worker](../../infrastructure/cloudflare/outside-guest/worker.mjs) check the connection before anything else. A page asked for over `http:` gets a 308 to the same address over https. On the buyer worker the only such page is the confirmation page with its two fonts. Any other `http:` request, including every other `/api` call, gets a 403 and never reaches the API, so a client that sends its session in the clear is noticed. A connection over TLS 1.0 or 1.1 (`request.cf.tlsVersion`) gets a 403. The workers do this themselves because a `workers.dev` address has no such settings. On the production domain, also set the zone's minimum TLS version to 1.2 and turn on Always Use HTTPS, which refuse earlier.

Checked on development on 23 December 2026, before this change: `http:` answered 200 for the page and 401 for `/api/auth/me`, and TLS 1.0 and 1.1 connected. Both workers were released on development on 24 December 2026. The same requests now give 308, 403 and 403. Tests: `worker.test.mjs` for each.

## Small gaps closed by the endpoint sweep (#1510)

The sweep (#1502) called every endpoint as each kind of person and found no way to reach another dealership's records. It did find smaller gaps, now closed:

- **Invoice details.** The dealership's address, email and invoice notes are printed on its invoice details. Only a manager can change them now, as with the bank details (#159). Managers sign in with a second factor and other dealers don't, so a borrowed session can't alter what a customer is told to pay or where to write.
- **Fields for the form only.** The dealership record also holds TradeAPP's own notes, documents and contacts. [account.py](../../backend/routes/account.py) now answers from a fixed list of fields, so a field added to the record later stays private until someone lists it.
- **Less to attack.** Six endpoints nothing used are gone. Five of them reached a supplier for any signed-in person. The vehicle catalogue needs a sign-in.
- **Signatures compared as bytes.** `hmac.compare_digest` raises on text outside ASCII, so a crafted signature got a 500 instead of a refusal. Nothing was let in.
- **Text in PDFs.** Markup that ReportLab's parser can't read is printed as plain characters, including the kind that raised `IndexError`.

[test_endpoint_small_gaps.py](../../backend/tests_docstore/test_endpoint_small_gaps.py) holds each of these.

## Fewer database round trips (#1444)

Checks were combined, not removed or remembered. Each request still reads the session, its revocation, the account, the role, the dealership and the billing hold from the database. A [group manager's](../../backend/core/tenancy.py) group and live dealerships are read in one statement, on every request. Where a screen reads a car together with what belongs to it, the car's access check still runs before any of the rest is used, and a refusal returns nothing of it. No session, role or permission is cached. The write guards, rate limits, audit entries and no-store headers are as they were.

An update is written only while the record is still the version that was read. If it changed, the record is locked and matched against the filter again.

The [security overview](../../backend/routes/security_ops.py) counts and lists its findings in one statement and the locked or held accounts in another. Both are administrator only, as before. The accounts come back with the six fields the console shows, chosen in PostgreSQL. E-mail addresses are still looked up for the page and never stored on a finding. The [outcome counts](../../backend/routes/stats.py) apply the caller's dealerships in the statement itself. If that scope can't be expressed exactly in SQL the request fails, so it can never count another dealership's cars.

## Photos for the rows on screen (#1444)

Each photo read checks access itself and never relies on the list that named the car.

- `GET /api/cover/given/photos` answers only for cars the signed-in agent gave a cover on. The cover and the car are matched in one statement, by the cover history's own rule: one agent ID, equal to the caller's in the stored text, one car ID and one car with that ID. A legacy record that keeps an ID in a list, or an ID two cars share, gives access to nothing. The regional read applies the same rule to its cars and their dealership.
- `GET /api/admin/dealer-directory/car-photos` is for regional managers and answers only for dealerships assigned to them, leaving out drafts and deleted cars. It is on the fixed list of requests a regional manager may make.
- Both take 12 IDs at most and answer with the ID and the small photo only. An ID out of reach is left out, so the answer does not say whether such a car exists.
- A covering dealer or regional manager gets a keyed code in place of the time a car last changed. The key is derived from the server's signing secret under its own label, so every server process gives the same code.

## Switched-off dealerships and removed accounts (#1499)

[Tenancy](../../backend/core/tenancy.py) `off_dealerships` answers which dealerships are switched off, archived or deleted. The cover lists, the car's cover page, the photo read, the shared link and the saved-search alerts ask it. Placing a cover asks it again inside the write, under the car's lock. A dealership without a record counts as open, as it did before, so old cars aren't lost; that grants no access, because reach is decided elsewhere.

Admin removal and a dealer's own deletion close the dealer's covers in the removal transaction. The user row is changed first, so a cover being placed at that moment is either seen and closed or refused.

The dealer's [invoice details PDF](../../backend/routes/account.py) treats every typed value as text, never as layout markup, and its file name holds only letters and digits.

## Who may complete a car loaded unseen, and what is accepted (#1533)

The [condition route](../../backend/routes/submission_condition.py) takes the save only from the dealership that loaded the car, or an admin, by the same check as every condition edit; it is checked before any photo is processed and again under the car's lock. The body refuses unknown fields, so a price, quote, owner or vehicle field can't be set through it. Photos must be the caller's own uploads or valid images, go through the same checks as on Submit, and are stored or claimed in the save's transaction. The route is in the [access matrix](../../backend/tests_docstore/test_endpoint_access_matrix.py) and on the signed-in list of [larger requests](../../backend/core/body_limit.py).

## After the UX check of 25 December 2026 (#1536)

Passkeys and authenticator apps show "TradeApp" for new enrolments. The passkey domain and the secrets are unchanged, so existing ones keep working. After sign-in the [root layout](../../mobile/src/navigation/returnTo.ts) keeps an admin's open car or person from the address only as a plain id of up to 100 letters, digits, dashes and underscores. The server still checks access to it.

## Where a car was loaded (#1563)

The [web policy](../../infrastructure/cloudflare/web/policy.json) now allows `geolocation=(self)`; frames and other origins stay refused, and the browser still asks the dealer. The separate recovery site keeps `geolocation=()`, so cars loaded there have the reason "denied".

A car's position is shown to TradeAPP admins only. [test_loaded_location](../../backend/tests_docstore/test_loaded_location.py) reads the dealer answers of the loading and a covering dealership, the draft answers included, and fails if one holds it. The server takes a draft's position only from a draft that this dealer could open at the selected dealership (`draft_scope`), and only for the car it was read for. The position is what the device reports: it can be wrong or faked, and is no proof of where a car stood.

## Help desk sign-in at its own address (#1554)

The help desk's page draws the normal sign-in form, so passwords, passkeys, the sign-in check, the second step and its limits are the same server calls as before. The page decides only what is drawn. The [ticket API](../../backend/core/helpdesk_access.py) still checks the role on every request, and a dealer or admin account at `/helpdesk` reads no ticket. Its notice shows that person only their own email address. Both apps share one address, and therefore one session on a device.

## Help desk notifications (#1562)

[The access list](../../backend/core/helpdesk_access.py) lets help desk accounts reach five more routes: registering and removing their own device, reading and changing their own notification switches, and opening one notification. Each works on the caller's own record, and a notification opens only for the people it was sent to. It holds a ticket number and an address, no ticket text; the ticket itself is still read through the ticket API with its role check and audit entry. Suspended or removed staff are left out when a notice is sent. Signing out, or being signed out remotely, removes the device as it does for dealers.

## Who changes what, said on screen (#1613)

No permission changed. The screens and refusals now name who can help: a manager at the dealership for what a manager may do, TradeApp support for manager access and for a dealer's own name, mobile number, email and VAT number. [Account routes](../../backend/routes/account.py) still refuse a manager-only change from other staff with 403. The app no longer offers it.

## An admin's own details (#1610)

`PATCH /api/auth/me` lets an admin change their own first name, last name and mobile number, on their own account only. The email address, role, password and permissions can't be changed there. It asks for no fresh passkey or code, because the mobile number is never used to sign in or reset a password: it only receives the cockpit's test messages, which do ask for one. The change is recorded with the names of the fields, never the number. `PATCH /api/admin/staff/{user_id}` changes the same three fields on another admin's, a help desk user's or a regional manager's account, and needs a passkey or code used in the last 10 minutes.

## The sign-in email of help desk users and regional managers (#1611)

Whoever holds the sign-in address can reset the password, so both changes need a passkey or code used in the last 10 minutes, checked again under the row locks. A help desk user's email is changed with their access (`PUT /api/helpdesk/staff/{user_id}`), by a security operator with a reason. A regional manager's has its own route (`PUT /api/admin/regional-managers/{user_id}/email`), for any admin. The address is stored in lower case. One that another account has, an archived one included, gets 409, and the unique index decides between two changes at the same moment. In the same transaction every session ends, unused password and invitation links are cancelled, and the named audit event says that the email changed, without the address. An admin's own email can't be changed.

A password link works only while the account still has the address it was sent to. `POST /api/auth/reset-password` checks that under the account's lock, for every kind of account, so a link made while the address was being changed fails too. Sending a regional manager's invitation again needs the same recent passkey or code, cancels the earlier link in the same transaction and counts towards the three links an address may get in an hour. [Tests](../../backend/tests_docstore/test_staff_corrections.py) cover both roles.

Reset two-factor is offered for a dealer, a help desk user, a regional manager and another admin. One admin does it alone, after a passkey or authenticator code used in the last 10 minutes, and never for themselves (`DELETE /api/admin/users/{user_id}/mfa`, recorded as `auth.mfa_reset`). Locking, unlocking, signing out or releasing another admin still takes two security operators. The owner chose one admin for the reset on 30 December 2026: with two admins, a two-person reset could never help either of them after a lost phone.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-16 | #1255 | Explain lock selection and the checks on the new account read. |
| 2026-12-16 | #1255 | Record admission ordering and the scope of reservation cleanup. |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Expanded implementation contracts, configuration and verification |
| 2026-12-09 | 2.1 | Added dated Neon/Cloudflare verification and remaining gaps |
| 2026-12-09 | 2.2 | Rechecked Cloudflare source and corroborated EU R2 destination; documented remaining permission and runtime gaps |
| 2026-12-09 | 3.0 | Added source-grounded implementation, operational verification and recovery contracts |
| 2026-12-12 | 3.1 | How the web sign-in check shows itself (#929); only that row was re-verified |
| 2026-12-12 | 3.2 | Added “Inspection field boundaries” (#948). Only this section was checked. |
| 2026-12-13 | 3.3 | Described sliding sessions, session families and the idle limit (#714). Only section 5 was checked. |
| 2026-12-13 | 3.4 | Updated inspection evidence access for #965. Review limited to this section. |
| 2026-12-13 | 3.5 | Added dealer sign-in feedback (#398). Only this section was checked. |
| 2026-12-14 | 3.5.1 | Updated rotation, origin checks and revocation boundaries (#71, #320). Source review limited to session handling. |
| 2026-12-14 | 3.5.2 | Clarified exact cookie matching and failure behaviour for incomplete responses in #983. |
| 2026-12-14 | 3.5.2 | Recorded the affected selector and test-tooling paths (#911, #578). Review limited to mobile dependency controls. |
| 2026-12-14 | 3.6 | Added “Home views in the address” (#978). Only this section was checked. |
| 2026-12-14 | 3.7 | Added report and media integrity checks in review for #923 and #925. |
| 2026-12-14 | 3.8 | Account data returned to the client (#962). Reviewed the changed contract only. |
| 2026-12-14 | 3.9 | Noted that the sign-in links only gained room for the keyboard focus ring (#1003). Only that sentence was checked. |
| 2026-12-14 | 3.10 | Documented offline authentication and key access limits (#277). Only this section was checked. |
| 2026-12-14 | 3.11 | Signed media revalidation in review for #609. Scope limited to this change. |
| 2026-12-14 | 3.12 | Documented failure handling for missing or invalid limit decisions (#361). Review limited to this section. |
| 2026-12-14 | 3.13 | Updated inspection evidence access for wheel and mechanical findings (#1012). Only this section was checked. |
| 2026-12-14 | 3.14 | Added “Recon photo references” (#1029). Only this section was checked. |
| 2026-12-14 | 3.15 | Documented Detailing in the vehicle condition section (#1033). Reviewed this section only. |
| 2026-12-13 | 3.16 | Regional access and directory reads (#742). |
| 2026-12-13 | 3.17 | Regional invitations and account settings (#748). |
| 2026-12-13 | 3.18 | Regional analytics read boundary (#751). |
| 2026-12-14 | 3.19 | Operations analytics and authority boundaries (#1043). Only this change was reviewed. |
| 2026-12-14 | 3.20 | Source hints and callback counters (#1050). Review limited to this change. |
| 2026-12-14 | 3.21 | Security wall trust boundary (#1053). Review limited to this change. |
| 2026-12-14 | 3.22 | Billing wall access boundary (#1066). Review limited to this change. |
| 2026-12-15 | 3.23 | Shared link boundary (#1092). Only this change was reviewed. |
| 2026-12-15 | 3.24 | Shared link: bearer capability, address fragment, stay and dealership binding, rendered-field allowlist (#1092 review). Only this change was reviewed. |
| 2026-12-15 | 3.25 | Shared page fails closed on an unanswered check (#1092 review 2). Only this change was reviewed. |
| 2026-12-15 | 3.26 | Welcome email set-password grant (#1130). Only this row was reviewed. |
| 2026-12-15 | 3.27 | Email buttons into the app: configured https origin plus a checked path (#1130). Only this row was reviewed. |
| 2026-12-15 | 3.28 | Cover and feed emails bound to the dealership they are about, checked at queueing and sending (review of PR 1138). Only this row was reviewed. |
| 2026-12-15 | 3.29 | Trading emails: the request's own reach check and a required binding (re-review of PR 1138). Only this paragraph was reviewed. |
| 2026-12-15 | 3.30 | Notification template editing (#1130). Only this section was reviewed. |
| 2026-12-15 | 3.31 | Welcome link notice fixed and its button locked; button labels take no values; one shared test budget (review of PR 1139). Only this row was reviewed. |
| 2026-12-15 | 3.32 | Dealer notification choices (#1130). Only this section was reviewed. |
| 2026-12-15 | 3.34 | Focus ring on framed fields (#1132). Only this section was reviewed. |
| 2026-12-15 | 3.35 | Framed-field focus rule added by the app, not the loading page (review of PR 1134). Only this section was reviewed. |
| 2026-12-15 | 3.36 | Test switch start time per account (#1129). Only that row was reviewed. |
| 2026-12-16 | 3.37 | Recorded development gateway and publish trust boundaries (#1174). Review limited to this section. |
| 2026-12-16 | 3.38 | Documented the boundary between gateway decision counts and the static origin (#1155, #1174). |
| 2026-12-15 | 3.39 | Separate recovery authorities for development (#1158). |
| 2026-12-15 | 3.40 | Recovery permissions and audit (#1168, scoped review). |
| 2026-12-16 | 3.41 | Distinguish registered Backup NOC requests from decoy traffic and record the enforcement tests (#1185). |
| 2026-12-16 | 3.42 | Session and cache boundaries (#1196, scoped review). |
| 2026-12-16 | 3.43 | Private image variance (#1201, #1202, scoped review). |
| 2026-12-16 | 3.44 | Security wall timing and permissions (#1204, scoped review). |
| 2026-12-16 | 3.45 | Recorded development origin and web policy source (#1174). |
| 2026-12-16 | 3.46 | No public route list; the not-found page is public and shows no data (#415). Only this paragraph was checked. |
| 2026-12-14 | 3.47 | Added “Regional managers open cars, view only (#1054)”. Only this section was checked. |
| 2026-12-16 | 3.48 | No route serves a profit figure or a stored profit PDF (#833). Only this paragraph was checked. |
| 2026-12-16 | 3.49 | Record-bound ID numbers are re-sealed when a legacy dealer gets a dealership (#363). Only that paragraph was checked. |
| 2026-12-16 | 3.50 | Operator containment controls (#96). Only this section was checked. |
| 2026-12-16 | 3.51 | Re-seal on a first dealership: abort on any unreadable value, match every identity field (#363 review). Only that paragraph was checked. |
| 2026-12-16 | 3.52 | Stopping a statement checks the exact run, not only its statement id (#96 review). Only that sentence was checked. |
| 2026-12-16 | 3.53 | Stock checks under the lock and boolean permission flags (#1137, #1089). Only that section was checked. |
| 2026-12-16 | 3.54 | No unaudited writes; every change event commits with its change (#324, #326). Only this section was checked. |
| 2026-12-16 | 3.55 | Vercel secrets and gateway route removed (#1265). Only this section was checked. |
| 2026-12-17 | 3.56 | Sign-in tab order; list photo order (#1276, #1275). Only this section was checked. |
| 2026-12-17 | 3.57 | Alert centre and a switch for every push (#449, #1282). Only this section was checked. |
| 2026-12-17 | 3.58 | A push's details and delivery follow the alert centre's dealership rule; unknown dealership fails closed; only an explicit `personal` marker skips the check (review of #1288). Only this section was checked. |
| 2026-12-17 | 3.59 | Resend removed: emails sent at once go through the cockpit's email provider (#1297). Only this change was checked. |

## External dealer confirmations (#991)

Outside purchase access uses a signed fragment link, a separate SMS challenge and a ten-minute host-only cookie scoped by a server-side request and browser flow. The verified guest sees a limited vehicle description. Access is single-response and does not inherit dealership privileges. Control of seller-provided contact channels is insufficient to establish the legal identity of a dealership.

See the [outside sales reference](../modules/outside-sales.md) for the state transitions, controls and test evidence.

## Push turned on per device by the dealer (#1386)

A browser is registered for push only from a tap (**Turn on** in Profile, Notifications, or the push banner), never by a prompt on page load; at sign-in an already-allowed browser moves to the account now signed in, as before, unless push was turned off on it (**Turn off** in Profile, #1613). Turn off releases the device with its own token and secret, exactly as sign-out does. The Profile line shows only this device's own state, read locally (permission, the stored device token, the browser's own subscription); it sends nothing and shows no other device or account. Registration still goes through `/api/register-push` for the signed-in user only.
