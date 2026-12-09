# Data governance and privacy engineering

**Living reference — v2.0 | 2026-12-09**  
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


## 2. Data inventory and retention control
| Data class | Stores/examples | Control |
| --- | --- | --- |
| Public | Brand assets, public policy | Cacheable only if no private records |
| Internal | Operations snapshots, deployment metadata | Operator authorization; redact secrets |
| Confidential | Submissions, drafts, dealership contacts, stock, reports, photos | Tenant and object authorization; private API/cache rules |
| Restricted | SA ID, bank account, authentication factors, keys, personal supplier documents | Field/object encryption as supported, redaction, restricted access and escrow |
| Security evidence | audit_events, security_events, audit seals, system_logs, trash | Separate retention, integrity checks, role protection |
Code governance sanitize/redact_text removes secrets and sensitive values; MAX_VALUE_CHARS 2000, bulk threshold 50, summary IDs cap 20000, bulk value detail cap 20000. Pending named event buffer 2000 and retry 30 s; log backlog 2000 and retry 10 s; not substitute for durable transactional change audit. Never export raw request bodies/headers or customer values. Audit change summaries cannot reconstruct all deleted content.

| Setting / policy | Code/record |
| --- | --- |
| SYSTEM_LOG_RETENTION_DAYS | 90 recorded default; verify deployed value |
| TRASH_RETENTION_DAYS | 0 default; explicit purge semantics in trash.py |
| Access request | 180 days, routes/access_requests.py |
| PHOTO_UPLOAD_HOURS | 24 h unclaimed |
| Stored PDFs | 5 versions/kind/audience default, other caps; tied to submission and trash |
| Audit key/guard | AUDIT_SEAL_KEY, AUDIT_SEAL_KEY_PREVIOUS, AUDIT_GUARD_REQUIRED, AUDIT_APP_ROLE |
| Audit notifications | AUDIT_WORK_HOURS, AUDIT_TIMEZONE, AUDIT_ALERT_EMAILS |
| Market listing retention | Verify code and supplier terms, separate MARKET_LISTINGS_STORE permission |

## 3. Rights request and cross-border register
```mermaid
flowchart TD
 R[Verified data subject request] --> S[Identify scope and authority]
 S --> I[Inventory DB, R2, logs, backups and suppliers]
 I --> D{Retention or legal restriction}
 D -->|yes| H[Record decision and restrict]
 D -->|no| A[Authorized correction, export or deletion]
 H --> E[Audit response]
 A --> E
```
Proposed operating procedure, not an implemented DSAR automation. Record requester verification, purpose, source systems, owner, lawful basis reviewed by authorized privacy lead, deletion/retention exception, supplier notification and response evidence. Backups may retain deleted data until approved expiry; document restore reapplication. Verify cross-border locations in Neon, R2, Vercel/Railway and supplier processing; assess POPIA section 72 with legal counsel, contracts and safeguards rather than assume encryption equals compliance. No legal certification or live retention verification. Tests test_governance, test_log_leaks, test_audit_every_write, test_sensitive_reads, test_sec03_field_encryption, test_trust_report_privacy. Update inventory on new field, integration, region, retention and data subject workflow.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |

| 2026-12-09 | 2.0 | Engineering configuration, implementation and operational verification expanded |
