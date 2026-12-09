# Reports, PDF generation and document integrity

**Living reference — v2.0 | 2026-12-09**  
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


## 2. Generation and authorization contracts
| Report family | Implementation |
| --- | --- |
| Valuation | routes/submission_pdfs.py and pdf_valuation; owner snapshot can include pending watermark; original photos |
| Profit | /submissions/{id}/profit-analysis.pdf; owner/admin only; missing purchase/recon/sale figures -> 400 |
| Reconditioning | pdf_documents/reconditioning; route in submission_pdfs |
| Supplier reports | routes/vehicle_reports.py, cartrust_reports.py, vin_reports.py, services/cartrust_store.py; provider order and disclosure scope |
| Trust seal | core/pdf_seal.py; certifies no changes allowed, self-checks before return |
Versioned document audience owner or agent:<id> is part of storage identity. Never serve owner's document to agent. Fingerprint includes inputs, builder version and builder code/assets hash. The stored copy is reused only if matching; reload current account, scope and all inputs just before serving. Changed car or lost access rejects, not stale PDF. PDF responses private,no-store,max-age=0. Source core/stored_documents.py and routes/submission_pdfs.py.

```mermaid
sequenceDiagram
 participant U as Requester
 participant R as Report route
 participant S as Stored documents
 participant D as DB or R2
 U->>R: Authorized report request
 R->>S: Kind, audience, fingerprint, builder
 S->>D: Find matching version
 alt Not reusable
 S->>S: Bounded build and sign where required
 S->>D: Persist version within caps
 end
 S->>R: Recheck current user and inputs
 R-->>U: Private PDF or refusal
```

## 3. Exact configuration and capacity
| Variable | Default / purpose |
| --- | --- |
| STORED_DOCUMENTS_ENABLED | Off; build fresh unless on |
| STORED_DOCUMENTS_MAX_BYTES | 10 MiB; larger served unstored |
| STORED_DOCUMENTS_MAX_VERSIONS | 5 per car/kind/audience |
| STORED_DOCUMENTS_MAX_PER_CAR | default versions ×8×2 = 80 |
| STORED_DOCUMENTS_MAX_CAR_BYTES | 50 MiB, at least single max |
| STORED_DOCUMENTS_MAX_TOTAL_BYTES | 2 GiB DB, 20 GiB configured R2 |
| STORED_DOCUMENTS_MAX_BUILDS | 4 per process |
| STORED_DOCUMENTS_MAX_WAITING | 4 × max builds = 16 |
| MEDIA_STORE / R2 variables | Private storage, sealed object |
| PDF_SEAL_P12_BASE64 / PDF_SEAL_PASSWORD | PKCS#12 signing key and cert / passphrase |
| PDF_SEAL_ALLOW_UNSIGNED | Local/test or explicit hosted noncommercial exception; not commercial |
Admission wait 30 s, caller build timeout 120 s; build keeps slot until actually ends. Unique submission/kind/audience/version index, per-key in-process lock, commit row lock and total-cap lock; oldest pruning. Stored PDF records move with submission to trash and return within bounds. No unlimited archive. If signing configured but malformed, expired or unverifiable, fail closed. Certificate trust depends on issuing CA; signing time is server clock, no trusted timestamp. Do not claim qualified electronic signature.

Test test_stored_documents, test_stored_documents_bounds, test_pdf_etag, test_trust_report_seal, test_trust_report_privacy, test_valuation_pdf_golden, test_report_transunion_values, mobile authedPdf/vinReportPdfGuard. Verify deployed cert validity/trust, R2 coverage, audience isolation and version invalidation after brand change. No real customer PDF downloaded.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |

| 2026-12-09 | 2.0 | Added technical implementation, settings, test and maintenance details |
