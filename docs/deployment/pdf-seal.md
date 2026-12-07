# The seal on the TradeAPP Trust Report

Every TradeAPP Trust Report (the valuation PDF) is sealed as it is built (#489). The seal is a certified digital
signature: the PDF is signed with TradeAPP's certificate and marked "no changes allowed". Change anything in the
file afterwards, even one character, and a PDF reader that checks signatures reports that the document was altered
after it was sealed.

Code: `backend/core/pdf_seal.py` (sign, check), `backend/pdf_valuation/render.py` (the visible seal panel on the
last page, which the signature is attached to). Library: pyHanko.

## Settings

| Variable | What it is |
| --- | --- |
| `PDF_SEAL_P12_BASE64` | The signing key and certificate as one PKCS#12 file (`.p12` / `.pfx`), base64 encoded on one line. |
| `PDF_SEAL_PASSWORD` | That file's passphrase. |

Both are secrets. They are set in the host's environment (Railway variables), never committed.

- **Not set:** reports are built unsealed, as before, and carry no seal panel. Nothing fails.
- **Set, and signing fails** (wrong passphrase, damaged file): the download fails with an error. An unsealed report
  is never served in its place.
- **Changed** (switched on, or a new certificate): stored copies are rebuilt on their next download, because the
  certificate's fingerprint is part of each stored copy's fingerprint.

## Which certificate

| | Shows changes made after sealing | Reader says the seal is TradeAPP's |
| --- | --- | --- |
| Self-signed (development) | Yes | No: "signer's identity is unknown" |
| From a certificate authority on Adobe's trusted list (production) | Yes | Yes: green tick, no action by the reader |

Development: `python scripts/make_pdf_seal.py` (from `backend/`) prints a self-signed pair to set.

Production needs a document-signing certificate issued to the company by a certificate authority on the Adobe
Approved Trust List, exported as PKCS#12, then `base64 -w0 seal.p12`. Until one is installed, a reader shows the
signature and still detects every change, but warns that it cannot confirm who signed.

## Checking a report

- In Adobe Acrobat Reader: open the PDF, then the signature panel (or click the seal panel on the last page). It
  shows who certified the document, when, and whether it has been changed since.
- On the server: `await core.pdf_seal.check(pdf_bytes)` is true only when the PDF carries exactly one signature,
  made with the configured certificate, intact, and covering the whole file.

## Limits

- The signing time is the server's clock, not a time-stamp authority's.
- Only the Trust Report is sealed. The reconditioning sheet, the profit analysis and single report PDFs are not.
- Reports downloaded before the seal was switched on stay unsealed wherever they were saved.
