# Testing and quality assurance

**Living reference — v1.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Assurance layers

```mermaid
flowchart TD
  U[Unit and compatibility tests] --> I[DB and API integration]
  I --> S[Security and tenant negative cases]
  S --> W[Web and native regression]
  W --> E[End-to-end synthetic flow]
  E --> R[Release evidence]
```

[tests_docstore](../../backend/tests_docstore/) contains database/compatibility and business regression tests. CI workflows are linked in [release architecture](deployment-and-release.md). This is a test strategy, not proof all listed tests exist or pass.

Required review matrix: database transactions and uniqueness; cross-tenant reads/writes; authentication, cookies and key rotation; duplicate submissions/cover races; report/media permissions; offline PWA, update and session switching; supplier timeout and malformed responses; responsive UI at mobile and desktop widths; restore and rollback drills. Use synthetic accounts and fixtures, not real customer records. Record command, commit, environment, expected/actual result and unresolved failures. A docs-only PR cannot certify runtime behaviour.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
