# File and media architecture

**Living reference — v1.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Object flow

```mermaid
flowchart TD
  U[Authorized upload] --> M[Media validation and photo store]
  M --> O[Original content hash]
  M --> D[Re-encoded display variant]
  O --> B[Blob adapter]
  D --> B
  M --> P[(Submission media manifest)]
  B -->|Configured R2| E[AES-256-GCM seal]
  E --> R[(Private R2)]
  B -->|DB mode| DB[(PostgreSQL)]
  P --> A[Permission-checked read]
  A --> B
```

Submission media separates photo bytes from records. Original bytes preserve report/scan evidence; display WebP re-encoding removes image metadata. Manifest retains slots and legacy representations. R2 uses content-addressed names without personal data, SigV4 transport and object-name-bound AES-256-GCM; no public links in adapter design. Generated PDFs use a pointer or DB base64. Reads must enforce permission before media delivery and revalidation.

Migration sequence: copy using [r2_copy](../../backend/scripts/r2_copy.py), verify count/references and synthetic decrypt/read, only then consider [drop copies](../../backend/scripts/r2_drop_postgres_copies.py); [back to PostgreSQL](../../backend/scripts/r2_back_to_postgres.py) provides rollback tooling. Never remove old copies without an authorized verified recovery path. Actual migration completeness is unknown.

Sources: [photo store](../../backend/core/photo_store.py), [storage](../../backend/core/storage.py), [R2](../../backend/core/r2.py), [field crypto](../../backend/core/field_crypto.py), [stored documents](../../backend/core/stored_documents.py). Update media types, lifecycle, permissions, encryption and recovery together.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
