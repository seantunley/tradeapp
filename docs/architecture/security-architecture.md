# Security and data protection

**Living reference — v1.0 | 2026-12-09**  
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

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
