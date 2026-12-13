# Security and data protection

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## 1. Boundaries

```mermaid
flowchart TD
  U[Untrusted client] -->|HTTPS| E[Cloudflare edge]
  E --> W[Vercel web shell]
  E --> G[Railway origin guard]
  G --> A[Authentication]
  A --> T[Tenant and record authorization]
  T --> S[Business services]
  S -->|TLS| D[(PostgreSQL)]
  S -->|TLS and sealed objects| R[(Private R2)]
  S --> V[External suppliers]
  S --> L[Audit and operations]
  K[External key store] --> S
```

Origin guard is optional and configuration-dependent; it is not a network firewall or user authentication. Exact GET/HEAD live and ready routes are exceptions in enforce mode. Hosted topology is a dated record, not current live validation.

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

## Dealer list access and response minimisation (#914)

In `backend/routes/auth.py`, the optional startup flag only removes the dealer picture lookup after authentication. The caller cannot request a different identity. In `backend/core/live_changes.py`, `list_version` uses the authenticated user ID, session generation and issue time to consult the same expiring profile as the watcher. The digest carries no row data. Every list request still resolves access independently.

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

## 4. Assurance and incident response
Authentication, tenant/field authorization, input and upload validation, login guards, audit seals, incident logs and dependency review are separate layers. Audit chaining is tamper evidence, not an independent immutable archive. If compromise suspected, contain access, preserve redacted evidence, rotate relevant credentials, revoke affected sessions, validate restores and investigate audit records. Do not destroy needed decrypt keys. See [audit](audit-and-logging.md), [operations](operations-control-centre.md) and [privacy](../privacy-policy.md).

Sources: [auth](../../backend/core/auth.py), [JWT](../../backend/core/jwt_keys.py), [cookie](../../backend/core/session_cookie.py), [origin guard](../../backend/core/origin_guard.py), [crypto](../../backend/core/field_crypto.py), [R2](../../backend/core/r2.py), [audit integrity](../../backend/core/audit_integrity.py). Update for trust boundaries, roles, secrets, crypto or data-class changes. Negative access, expired session, tampered ciphertext and recovery tests are required evidence; no penetration test or compliance certification implied.


## 5. Authentication and session engineering
| Control | Implemented parameter and location |
| --- | --- |
| Password | bcrypt cost 12; minimum 12 chars, maximum 72 UTF-8 bytes, dummy check for unknown users, opportunistic rehash; core/auth.py |
| Login guard | 5 attempts/email and 20/IP per window; 8 concurrent hashes, 5 s queue wait, 200 admissions/min/process; core/login_guard.py |
| JWT | HS256, kid, current plus previous keys, default expiry 604800 s; core/jwt_keys.py |
| Session length | The idle window, renewed while the person works: SESSION_IDLE_SECONDS 3600 s for a dealer, ADMIN_SESSION_SECONDS 1800 s for an admin, manager or group manager. Both capped by JWT_EXPIRES_IN; core/mfa.py `session_seconds` |
| Session family | One `session_families` row per sign-in, checked on every request. Sign-out or a replayed old token revokes it; a write always asks the database, a read trusts a live answer for 5 s per server; core/session_family.py |
| Recent authentication | STEP_UP_SECONDS and STRONG_AUTH_SECONDS both 600 |
| Download grant | 300 s, path-bound, current session checked |
| Password reset | 30 min; max 3 requests/hour/email |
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
 A-->>U: Session via bearer or cookie
 U->>A: Authorized API request
 A->>D: Resolve current user, session and tenancy
```
### Sliding sessions

`POST /api/auth/renew` gives a new token for the same sign-in. It keeps the sign-in methods and the original step-up time, and
needs the family's current token. The one before it still works for 120 s, so a second tab can recover. Anything older is
treated as a replay and ends the family. A token with no family is refused wherever `APP_ENV` is production, so everyone signs
in once more when this is deployed. The server refuses to start with `WEB_SESSION_COOKIE` on, because cookie sessions can't be
renewed yet.

The app decides when an open screen ends ([keeperRules.ts](../../mobile/src/features/session/keeperRules.ts)): one idle window
after the person's last work, with a warning `SESSION_WARN_SECONDS` (300 s) before. A renewal that fails or arrives late does
not move that time. The screen has this deadline from its first moment. The idle window comes with the user at sign-in and at
launch (`session_window`; 30 minutes if it is missing). `GET /api/auth/session` then gives the server's own end. If that read
fails or is never answered, the screen still warns and ends on time. The server's own limit is the idle window from the last renewal. If a renewal got through late and the
device then died, the server would accept the token for up to one more window.

JWT claims are not proof of current role or membership: reload the account, home dealership and session version. Factor changes, security actions and password changes can invalidate sessions. The server uses session cutoffs and generation counters; write_guard rechecks locked rows. Cookie transport only when both flags agree, with Secure/HttpOnly/SameSite Strict and custom header for CSRF. Native/legacy bearer mode uses platform storage. Web browser token storage is an XSS risk to account for; cookie mode not established live. Passkeys are bound to RP ID and origins; changing domain affects enrolled credentials.

## 6. Cryptographic key register
| Name | Purpose | Rotation/recovery |
| --- | --- | --- |
| JWT_SECRET / JWT_PREVIOUS_SECRETS | Signing and verification | Planned overlap until valid old tokens expire; compromised key removed without overlap |
| FIELD_ENCRYPTION_KEY | AES-256-GCM field and object sealing | Current key first, older keys retained for decrypt; protect backup key versions |
| MFA_ENCRYPTION_KEY | Fernet for TOTP secrets | Separate from JWT; losing key affects enrolled factors |
| AI_TOKEN_ENCRYPTION_KEY | Provider-token encryption | Key ring, first encrypts; reconnect if credentials unrecoverable |
| AUDIT_SEAL_KEY / AUDIT_SEAL_KEY_PREVIOUS | HMAC seals | Preserve verification keys; no key may mean plain digest |
| PUBLIC_PDF_SECRET / SECRET_KEY | Signed public links | Rotate invalidates old links |
| PDF_SEAL_P12_BASE64 / PDF_SEAL_PASSWORD | PDF signing cert and key | Approved replacement certificate; preserve old verification chain |
| TRADEAPP_ORIGIN_SECRET | Worker-origin authentication | Coordinate both sides, verify direct origin negative test |
| R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY | Bucket-scoped credentials | Rotate separately from field key |
| TURNSTILE_SECRET | Anti-bot verification | Pair with allowed hostnames and frontend site key. On web sign in, request access and forgot password the check runs every time and the server refuses a form without its token; its box is drawn only when a click is needed (#929) |

AES-GCM uses random 12-byte nonce, authenticated context field/object name, version and key identifier; see core/field_crypto.py for encoding. A stolen DB/bucket credential is different from application-server compromise, which may include keys. Do not claim every DB field or historical row is encrypted; verify migrations and backup copies. Never commit a key or secret hash as a substitute for escrow.

## 7. Trust-boundary configuration and evidence
| Variable | Where | Default or dependency |
| --- | --- | --- |
| APP_ENV / APP_STAGE | Railway | production default; hosted development distinct |
| MFA_TEST_OFF / MFA_TEST_OFF_EMAILS | Railway | off default; hosted development requires explicit list; commercial hosted bypass refused |
| WEBAUTHN_RP_ID / WEBAUTHN_ORIGINS | Railway | required production; HTTPS allowed origins |
| WEB_SESSION_COOKIE / EXPO_PUBLIC_WEB_SESSION_COOKIE | Railway / Vercel | off default; enable together, same site |
| APP_BASE_URL / PUBLIC_BASE_URL | Railway | canonical public links |
| CORS_ALLOWED_ORIGINS | Railway | browser allowlist, not auth |
| TRADEAPP_ORIGIN_MODE | Railway | staged origin gate; verify value and Worker routing |
| TRUSTED_PROXY_HOPS | Railway | match actual proxy chain |
| THREAT_DETECTION_MODE | Railway | observe default; enforcement per process |
| AUDIT_GUARD_REQUIRED / AUDIT_APP_ROLE | Railway / DB | actual trigger/grant verification required |
| MAX_CONCURRENT_REQUESTS | Railway | 200, 5 s admission wait |
| MAX_REQUEST_BYTES | Railway | 48 MiB |
| TURNSTILE_HOSTNAMES / TURNSTILE_TEST_BYPASS_TOKEN | Railway | production no test bypass |

Vercel source CSP: default-src self, restricted script/connect/frame sources, object-src none, frame-ancestors none, upgrade-insecure-requests; headers deny framing and nosniff. Camera permitted for self; microphone and geolocation disallowed. Inspect actual response headers and Worker overrides. Railway names for field/JWT/MFA/R2/PDF/origin secrets were present, values unavailable; WEB_SESSION_COOKIE and AUDIT_SEAL_KEY not verified. Do not infer effective settings or key strength. See [configuration register](configuration-register.md).

## 8. Assurance matrix and incident runbook
Test sources under backend/tests_docstore: test_origin_guard, test_origin_visitor_ip, test_sec03_field_encryption, test_sec05_sessions, test_sec11_cookie_session, test_passkeys_mfa, test_mfa_races, test_session_binding, test_sensitive_reads, test_trust_report_privacy, test_api_no_store, test_audit_integrity, test_log_leaks. Presence verified, not executed.

If breach suspected: freeze affected access, record request/deployment timestamps and scope, preserve redacted logs and audit evidence, revoke sessions, rotate only affected credentials in correct dependency order, validate negative tests and recovery, notify authorized incident owner. A key compromise may require historical data re-encryption; do not discard old decrypt keys before an approved migration/restore validation. Check live WAF, direct origin refusal, TLS, audit key provisioning and role grants, MFA bypass, cookie flags and object access before claiming assurance.


## Edge verification

Deployed historically inspected edge implementation source confirms fixed HTTPS origins, destination-specific secrets, stripping spoofable headers, visitor-IP rate limits, path/method screening, fail-closed missing credentials and private cache policy. This is not zone WAF or proof that the backend origin gate is enabled. Zone read permission missing. R2 EU migration marks corroborate historical sealed copies; private access and current object state remain unverified. See detailed Cloudflare reference.

## Provider evidence boundary

Detailed provider configuration and observations belong in the private operating record; current deployment verification is outstanding. See the [public-safe hosting summary](hosting-configuration-2026-12-09.md).

## Inspection evidence access (#965)

The covering dealer projection restricts secondary conditions to known names, `body_panel` to panel IDs and `recon_zar` to the permitted range. Photo links still use the owner endpoint. Derived repair lines carry no private inspection photos. A condition revision cannot override a linked price through the manual recon editor.

The condition endpoint checks ownership before preparing images and again under the write guard. Only empty slots on marked parts accept new images. Existing photos survive cost changes or clearing a mark. Capture stamps and signed photo links remain on the owner endpoint. The deal log summarises inspection photo changes without printing IDs, images or links.

## Dealer sign-in feedback (#398)

The sign-in panel in `mobile/src/redesign/auth/SignInRedesign.tsx` shows the session notice from `useAuth` above the fields. A failed sign-in or missing credentials takes priority and replaces the notice with an alert. Neither message grants access.

On web, `securityCheck.tsx` continues to gate password submission by button and Enter when a site key is configured. The slow-check indicator changes presentation only. A token is reset after each attempt. Password and passkey requests share the in-flight guard. The existing second step handles authenticator setup, codes and recovery.

## Regional access and directory reads

[Assignment changes](../../backend/routes/regional_managers.py) require an administrator with recent strong authentication. The transaction checks the account under lock, compares scope versions and records the change with session revocation. Only a regional account or a dealer with a home in the selected group can receive access. Legacy assignments without a group grant nothing. The request records the authenticated actor before checking regional permissions. Session status, renewal and sign-out use the same family checks and idle window as other privileged sessions.

## Regional invitations and account settings

Account suspension and restoration recheck the administrator under lock, require recent strong authentication, compare assignment versions and record the event with session revocation. A confirmation retry uses the newly verified session. Regional team reads include archived names and job titles by owner decision and omit group identifiers.

The [account settings screen](../../mobile/src/features/admin-dealers/AdminDealersScreen.tsx) offers passkeys, authenticator setup, password change and revocation of all sessions. Only the recipient chooses a password. The account has zero dealership access at creation. MFA is required for normal sign-in.

## Regional analytics read boundary

The [regional allowlist](../../backend/core/tenancy.py) admits only GET on the network analytics path. The [report query](../../backend/core/regional.py) derives its live dealership set from authenticated grants or administrator authority. It returns counts, conversion and turnaround statistics and up to 20 dealership summaries. Callers cannot provide arbitrary dealership IDs or receive vehicle records. The endpoint disables caching and performs no outcome updates.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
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
| 2026-12-13 | 3.6 | Regional access and directory reads (#742). |
| 2026-12-13 | 3.7 | Regional invitations and account settings (#748). |
| 2026-12-13 | 3.8 | Regional analytics read boundary (#751). |
