# The seal on the TradeAPP Trust Report

Every TradeAPP Trust Report (the valuation PDF) is sealed as it is built (#489). The seal is a certified digital
signature: the PDF is signed with TradeAPP's certificate and marked "no changes allowed". Change anything in the
file afterwards, even one character, and a PDF reader that checks signatures reports that the document was altered
after it was sealed.

Code: `backend/core/pdf_seal.py` (sign, check), `backend/pdf_valuation/render.py` (the visible seal panel on the
last page, which the signature is attached to). Library: pyHanko.

## What the seal proves, and what it does not

| Question | Answer | Depends on |
| --- | --- | --- |
| Has this file changed since it was signed? | Proved. Any change shows. | Nothing else: this is the signature itself. |
| Did TradeAPP sign it? | As trustworthy as the certificate. | A certificate authority the reader trusts having issued it. A self-signed certificate proves only "whoever holds this key". |
| When was it signed? | The signing server's clock. Not proved. | A trusted time-stamp authority, which is not used. |

So: integrity is technical and always holds; the issuer is trusted only with a CA-issued certificate; the time is
a claim. Nobody should describe a report sealed with the development certificate as "verified as TradeAPP's".

## Settings

| Variable | What it is |
| --- | --- |
| `PDF_SEAL_P12_BASE64` | The signing key and certificate as one PKCS#12 file (`.p12` / `.pfx`), base64 encoded on one line. |
| `PDF_SEAL_PASSWORD` | That file's passphrase. |
| `PDF_SEAL_ALLOW_UNSIGNED` | `true` lets a hosted server that is not the commercial service build unsealed reports until its certificate is installed. Ignored on the commercial service. |

The first two are secrets. They are set in the host's environment (Railway variables), never committed, and read
only by `core/pdf_seal.py`. Keep them out of logs, support bundles and any other service; limit who can read the
host's variables to the people who deploy.

## It fails closed

A report that says it is sealed is sealed, or it is not served.

| Situation | What happens |
| --- | --- |
| Certificate set and usable | Sealed. The result is verified before it is returned, served or stored. |
| Certificate set but unusable: not base64, not a PKCS#12 file, wrong passphrase, expired or not yet valid | The download fails (HTTP 500) and the error is logged. No unsealed report is served, and no stored copy is looked up. |
| Signing fails, or the result does not verify | The download fails. Nothing is stored. |
| No certificate, local development or tests | Unsealed, with no seal panel and no mention of a seal. |
| No certificate, hosted server that is not the commercial service (`APP_STAGE=development`) | The download fails, unless `PDF_SEAL_ALLOW_UNSIGNED=true`: then unsealed, as above. |
| No certificate, the commercial service | The download fails. There is no setting that allows an unsealed report there. |

**Before deploying this to a hosted server, set its certificate (or, on the development server only, the allow
flag). Otherwise Trust Report downloads fail there by design.**

Changing the certificate (or switching the seal on) rebuilds stored copies on their next download: the
certificate's fingerprint is part of each stored copy's fingerprint.

## Which certificate

| | Shows changes made after sealing | Reader confirms it is TradeAPP's |
| --- | --- | --- |
| Self-signed (development) | Yes | No: "signer's identity is unknown" |
| From a certificate authority on Adobe's trusted list (production) | Yes | Yes: no action by the reader |

Development: `python scripts/make_pdf_seal.py` (from `backend/`) prints a self-signed pair to set.

Production needs a document-signing certificate issued to the registered company by a certificate authority on the
Adobe Approved Trust List, exported as PKCS#12, then `base64 -w0 seal.p12`.

**Not yet done, and required before production:** open a report sealed with the production certificate in Adobe
Acrobat Reader on a machine that has never seen it, and confirm it shows as certified by the company with no
warning, and that an edited copy shows as altered. So far the seal has been verified only by this code's own check,
with self-signed certificates.

## Expiry and rotation

- The certificate's validity dates are checked on every use. **An expired certificate stops Trust Report downloads**
  (fail closed): put the expiry date in the operations calendar and renew at least a month ahead.
- To rotate: set the new `PDF_SEAL_P12_BASE64` and `PDF_SEAL_PASSWORD` and restart. New reports are sealed with
  the new certificate; stored copies are rebuilt as they are next downloaded.
- **Reports already downloaded keep the old seal.** In a reader they still show as unchanged; whether the reader
  still trusts the signer after the old certificate expires depends on the reader and on there being no trusted
  time-stamp (a reader cannot prove the signature was made while the certificate was valid).
- The server's own check, `core.pdf_seal.check`, answers "sealed with the certificate configured now". It does not
  recognise the previous certificate after a rotation. Keep every retired certificate (the public certificate is
  enough; never the key) so an old report can be checked against it by hand.
- If a key may have leaked: replace the certificate at once and ask the certificate authority to revoke the old
  one. Reports sealed with the leaked key can no longer be trusted as TradeAPP's.

## Checking a report

- In Adobe Acrobat Reader: open the PDF, then the signature panel (or click the seal panel on the last page). It
  shows who certified the document, when, and whether it has been changed since.
- On the server: `await core.pdf_seal.check(pdf_bytes)` is true only when the PDF carries exactly one signature,
  made with the configured certificate, certifying "no changes", intact, and covering the whole file.

## Load

Sealing adds a signature to each build. Every Trust Report build, from the dealer's download and from the public
report link alike, goes through the same admission (`core/stored_documents`): a fixed number run at once, a bounded
number wait, and the rest are answered 503.

## Limits

- No trusted time-stamp: the signing time is the server's clock.
- Only the Trust Report is sealed. The reconditioning sheet, the profit analysis and single report PDFs are not.
- Reports downloaded before the seal was switched on stay unsealed wherever they were saved.
