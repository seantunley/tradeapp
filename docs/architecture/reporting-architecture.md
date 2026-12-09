# Reports, PDF generation and document integrity

**Living reference — v1.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Document lifecycle

```mermaid
flowchart LR
  U[Authorized request] --> E[Entitlement and scope]
  E --> S[Supplier or stored data]
  S --> B[PDF builder]
  B --> V[Versioned stored document]
  V --> M[DB or R2]
  V --> D[Permission-checked delivery]
  D --> A[Audit event]
```

Report routes include CarTrust, Kredo, vehicle/VIN and submission PDFs. Stored_documents versions by submission, kind, audience and version; storage adapter supports DB or sealed R2. Original photo evidence is distinct from display copies. See [PDF sealing](../deployment/pdf-seal.md); a seal/digest is not automatically a qualified digital signature.

Record per report: origin, version inputs, entitlement/payment condition, permitted fields per audience, supplier timestamp, storage format, fingerprint/seal semantics, reissue procedure and audit event. Test repeat generation, wrong tenant, wrong audience, supplier failure, corrupted PDF and media recovery. Do not expose paid reports via public object URLs. Sources: [stored documents](../../backend/core/stored_documents.py), [PDF seal](../../backend/core/pdf_seal.py), [submission PDF routes](../../backend/routes/submission_pdfs.py), [media](media-architecture.md). Live report availability not verified.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
