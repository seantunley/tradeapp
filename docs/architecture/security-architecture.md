# Security and data protection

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
| Privileged session | ADMIN_SESSION_SECONDS 43200 s capped by JWT_EXPIRES_IN |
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
| TURNSTILE_SECRET | Anti-bot verification | Pair with allowed hostnames and frontend site key |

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

Vercel source CSP: default-src self, restricted script/connect/frame sources, object-src none, frame-ancestors none, upgrade-insecure-requests; headers deny framing and nosniff. Camera permitted for self; microphone and geolocation disallowed. Inspect actual response headers and Worker overrides. Railway names for field/JWT/MFA/R2/PDF/origin secrets were present, values unavailable; WEB_SESSION_COOKIE and AUDIT_SEAL_KEY not returned. Do not infer effective settings or key strength. See [configuration register](configuration-register.md).

## 8. Assurance matrix and incident runbook
Test sources under backend/tests_docstore: test_origin_guard, test_origin_visitor_ip, test_sec03_field_encryption, test_sec05_sessions, test_sec11_cookie_session, test_passkeys_mfa, test_mfa_races, test_session_binding, test_sensitive_reads, test_trust_report_privacy, test_api_no_store, test_audit_integrity, test_log_leaks. Presence verified, not executed.

If breach suspected: freeze affected access, record request/deployment timestamps and scope, preserve redacted logs and audit evidence, revoke sessions, rotate only affected credentials in correct dependency order, validate negative tests and recovery, notify authorized incident owner. A key compromise may require historical data re-encryption; do not discard old decrypt keys before an approved migration/restore validation. Check live WAF, direct origin refusal, TLS, audit key provisioning and role grants, MFA bypass, cookie flags and object access before claiming assurance.


## Edge verification

Deployed Worker v12 source confirms fixed HTTPS origins, destination-specific secrets, stripping spoofable headers, visitor-IP rate limits, path/method screening, fail-closed missing credentials and private cache policy. This is not zone WAF or proof that the backend origin gate is enabled. Zone read permission missing. R2 EU migration marks corroborate historical sealed copies; private access and current object state remain unverified. See detailed Cloudflare reference.

## Live provider evidence — 2026-12-09

See [Neon catalog and recovery configuration](neon-live-catalog-2026-12-09.md) and [Cloudflare Worker and R2 verification](cloudflare-live-configuration-2026-12-09.md). These dated observations supplement the code baseline; R2 migration verification records corroborate the operator-confirmed EU-jurisdiction bucket in the connected account; direct provider bucket/lifecycle inspection remains blocked by the jurisdiction-header limitation, runtime TLS/roles and actual application variable values remain unverified. No restore test or provider configuration change was performed.

## 9. Threat response, operator authorization and security state

The security cockpit is not merely a log viewer. [Threat middleware](../../backend/core/threat.py) classifies signals and [operator routes](../../backend/routes/security_operators.py) and [security operations](../../backend/routes/security_ops.py) apply separately authorized administrative decisions. Observe is the default, enforce is explicit, and test mode disables normal threat enforcement unless a test enables it. Source defaults: 300 s observation window; 300 s throttle; 3600 s anonymous address block; 15 min corroborated account hold; 90-day event retention. Signal counters, throttles and anonymous blocks are process-local; account holds persist. Bounded tracking: 20,000 keys, 60 ordinary event writes/minute, 600 urgent writes/minute. A user-agent signature alone never restricts an account. Treat detection as an evidence signal, not proof of a malicious individual.

```mermaid
stateDiagram-v2
  [*] --> Observed
  Observed --> Recorded: observe mode
  Observed --> Restricted: enforce and qualifying evidence
  Restricted --> Expired: temporary restriction expires
  Restricted --> Reviewed: authorized operator decision
  Recorded --> Reviewed: operator investigates
  Reviewed --> [*]: disposition recorded
```

Operator privileges are not implicit in every admin session. A different administrator grants/removes the security_operator flag, with reason; self-grant is refused. Operator actions require recent strong authentication (OTP or hardware/passkey factor, within 600 s), not a password-only fallback. An action targeting another administrator requires a second distinct operator approval bound to actor, target and action; approval is single use, expires after 600 s, and the approving session must remain current. Account-changing actions take the security advisory lock and lock relevant actor/target rows; refuse self-lock or removing the last usable administrator. The transaction rechecks current actor/target state before mutation, not only JWT claims. Cockpit overview bounds history to 1–2160 hours, list cap 200; investigate via audited views rather than downloading indiscriminate personal data.

```mermaid
sequenceDiagram
  participant A as Acting operator
  participant B as Second operator
  participant S as Security API
  participant D as PostgreSQL
  A->>S: Request privileged action and reason
  S->>D: Resolve current operator and recent factor
  opt Another administrator is target
    B->>S: Authorize actor target action
    S->>D: Store short-lived approval
  end
  A->>S: Execute approved action
  S->>D: Lock and recheck actor target approval
  alt Preconditions satisfied
    S->>D: Apply action and consume approval
    S-->>A: Result and audit evidence
  else Stale or forbidden
    S-->>A: Refuse without unauthorized mutation
  end
```

Login admission ([login guard](../../backend/core/login_guard.py)) uses database-backed reservation before password hashing: key/address locks prevent parallel requests from bypassing account limits. Pending as well as failed attempts count within the 15-minute window; successful/failed attempts finalize the reservation. Per-process hashing concurrency and admission limits additionally bound CPU work. Do not treat process-local caps as a global rate limit. [MFA](../../backend/core/mfa.py) stores factor records separately from login challenges; recovery codes are hashed, not stored in recoverable plaintext. [Passkeys](../../backend/core/passkeys.py) bind ceremonies to configured RP/origin, require user verification, and check signature counters when provided by the authenticator. Factor enrollment, removal and recovery paths recheck the session generation under lock. Lost key or unavailable factor requires a deliberate recovery path, not disabling authentication for everyone.

## 10. Encryption envelope and rotation protocol

| Asset | Representation / boundary |
| --- | --- |
| JWT | HS256; kid = first 8 hexadecimal chars of SHA-256 of signing secret; current and previous keys selected by kid; legacy no-kid tokens use current key only |
| Sensitive DB field | fe1:<8-hex-key-id>:base64(12-byte nonce plus ciphertext/tag); field name is authenticated associated data |
| Private R2 object | Binary envelope, same field key ring, authenticated object name; moving ciphertext to another name is not transparent |
| MFA secret | Versioned Fernet envelope; separate key and factor recovery boundary |
| Audit integrity | Separate HMAC key and key ID; independently verify seal chain/checkpoint and anchor |
| PDF | Signing certificate/private key separate from field encryption and public-link signing |

Field-key values must decode to 32 bytes; comma-separated ring first key encrypts, other keys remain eligible for decrypt. Production requires explicit key; development HKDF fallback is not a production escrow design. Source migration protects users.sa_id_number, users.dealer_info.id_number and dealerships.bank_account_no (last four may remain masked metadata). Verify migration coverage and old backup generations separately. Rotating a field key without retaining previous keys makes old data and objects unreadable. Procedure: inventory protected generations, escrow old/new keys privately, stage overlap, validate synthetic old/new reads, re-encrypt only through approved migration, prove recovery against retained snapshots, retire only when no retained data depends on key. For compromised JWT keys do not overlap trust unnecessarily; revoke sessions and assess impact. Never log plaintext credentials, recovery codes, ciphertext or secrets.

## 11. Origin trust and security measurement

[OriginGuardMiddleware](../../backend/core/origin_guard.py) validates the single server credential with constant-time comparison, removes both private headers before downstream handling, and only accepts visitor IP metadata when that credential verifies (including off mode during migration). Enforce mode fails startup on invalid configuration; secret must be 32–512 printable ASCII chars without spaces. Invalid visitor metadata falls back to proxy-based identity, and is counted separately from origin denial. The only unauthenticated origin exceptions are exact GET/HEAD live and ready health paths; WebSockets reject unauthorized origin with 1008. Server-to-server gate does not authorize users. Diagnostic health uses a 300 s freshness window for authenticated metadata; lifetime refusal counts include untrusted claims and cannot by themselves prove a Worker failure. Unknown or stale samples are not OK measurements. Review worker and backend changes together.

Operational acceptance: verify negative origin test, signed-in allowed route, cross-tenant denial, MFA recovery and invalidation, challenge expiry/replay, two-operator action/approval race, audit integrity under attempted mutation, field and R2 decryption with previous key, no credential leakage in logs. Evidence must include exact deployed revision and sanitized output; tests on isolated database only. See [audit implementation](audit-and-logging.md), [governance](data-governance.md) and [operations controls](operations-control-centre.md). No runtime tests executed by this review.

## Key-ring and object binding failure semantics

Source-verified at `8d65a2cb55aa2265a755c1530d5de4ee97139d50`:
[`field_crypto`](../../backend/core/field_crypto.py) decodes 32-byte keys and uses the
first key for new encryption, while retained keys can open historical ciphertext.
`seal` uses a fresh 12-byte nonce and binds a field name as associated data; the `fe1`
envelope carries a short key identifier. `seal_bytes` binds the full object name for R2.
Moving ciphertext to another field/object is therefore not a valid restore operation.

Text `reveal` returns null and logs a field-specific failure for an unknown key or bad
authentication tag. Binary `open_bytes` raises rather than returning partially trusted
data. Callers must handle these different failure contracts without converting unreadable
data into an empty business value. `open_text` retains compatibility with legacy plain
values; the existence of crypto helpers does not certify every historical row migrated.

Rotation acceptance requires synthetic old/new key reads, wrong-field/name rejection,
corruption rejection and preservation of decrypt capability for approved retention.
Key custody and recovery are private operational evidence. This source review neither
retrieved key values nor verified live escrow, provider access control or rotation history.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Expanded implementation contracts, configuration and verification |
| 2026-12-09 | 2.1 | Added dated Neon/Cloudflare verification and remaining gaps |
| 2026-12-09 | 2.2 | Rechecked Cloudflare source and corroborated EU R2 destination; documented remaining permission and runtime gaps |
| 2026-12-09 | 3.0 | Added source-grounded implementation, operational verification and recovery contracts |
| 2026-12-09 | Governance review | Added source-specific execution/failure evidence; independent depth acceptance remains pending (#790) |
