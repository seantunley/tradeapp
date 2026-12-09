# Disaster recovery and restoration runbook

**Living reference — v1.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

**Runbook draft — not a completed recovery drill.** Existing [HA plan](ha-plan.md) and [hosted record](hosted-development-2026-12-04.md) remain authoritative for known infrastructure.

```mermaid
flowchart TD
  I[Incident declared] --> C[Contain writes and preserve evidence]
  C --> P[Choose consistent recovery point]
  P --> D[Restore PostgreSQL]
  P --> R[Restore R2 objects]
  P --> K[Recover keys from protected escrow]
  D --> V[Isolated validation]
  R --> V
  K --> V
  V -->|Pass| S[Controlled cutover]
  V -->|Fail| P
  S --> M[Monitor and reconcile]
```

1. Identify affected service, timeline, owner and whether credentials are compromised. Keep production writes contained when consistency is uncertain.
2. Establish recovery point using DB history and object availability; preserve originals and restore into isolated infrastructure.
3. Recover key ring and signing credentials through authorized secret access, never from public Git. Revoke compromised keys as appropriate without losing decryption access.
4. Recreate service configuration from provider settings and [deployment foundation](../deployment/development-foundation.md); verify origins, TLS and application version.
5. Validate catalogue, record counts, constraints, manifests, sample decryption, audit integrity, tenant separation, health and synthetic end-to-end trading.
6. Approve cutover, reconcile transactions and queued notifications, monitor errors and record measured recovery times. Roll back if validation fails.

| Evidence required before claiming DR ready | Status |
| --- | --- |
| Provider backup retention, PITR and R2 recovery coverage | Unverified |
| Offline key escrow and authorized recovery access | Unverified |
| Measured RPO/RTO and restore exercise | Unverified |
| Reconciliation of database and object recovery points | Unverified |
| Written incident owner and cutover authority | To confirm |

Update after topology, storage, key, backup or restore changes. No provider settings or real recovery operation changed by this document.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
