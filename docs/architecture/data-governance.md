# Data governance and privacy engineering

**Living reference — v1.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Data lifecycle

```mermaid
flowchart LR
  A[Collect for defined purpose] --> B[Classify and minimize]
  B --> C[Store with access controls]
  C --> D[Authorized processing]
  D --> E[Retention review]
  E --> F[Delete or restricted archive]
  F --> G[Audit evidence]
```

[Privacy policy](../privacy-policy.md) is the public policy baseline; actual compliance needs legal and operational validation. Candidate classifications: public brand assets, internal operations, confidential dealership/vehicle/report data, restricted identities/bank details/credentials. Do not put private values in this public repo. Data inventory should record field, purpose, lawful basis to verify, controller/operator, location, supplier, access, retention, deletion and backup behavior.

The [audit reference](audit-and-logging.md) records system logs retained 90 days, audit events/seals indefinitely, and configurable trash retention; confirm actual settings and necessity. Encryption and pseudonymization are not anonymization. Cross-border hosting and supplier transfers require documented assessment, contractual safeguards and appropriate legal basis; no compliance conclusion is made. Proposed process for access/correction/deletion: verify requester, scope all stores and suppliers, handle lawful retention and backups, record decision and completion. Update when data or processing purpose changes.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
