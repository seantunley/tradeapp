"""The seal on a PDF TradeAPP issues: a certified digital signature (#489).

`seal` signs the finished PDF with TradeAPP's certificate and certifies it with "no changes allowed". Any edit made
afterwards, even one byte, makes every PDF reader that checks signatures (Adobe Acrobat Reader does, in its
signature panel) report the document as changed since it was sealed. `check` is the same test on our side.

The key and certificate come from the environment as one PKCS#12 file, base64 encoded: PDF_SEAL_P12_BASE64, with
its passphrase in PDF_SEAL_PASSWORD. They are secrets: never in the repository. scripts/make_pdf_seal.py makes a
self-signed one for development. Readers trust a seal as TradeAPP's only when the certificate comes from a
certificate authority they trust; a self-signed one still shows every change, but its name is not vouched for.

Not configured: PDFs are built unsealed, exactly as before, and say nothing about a seal. Configured and the
signing fails: the error is raised and no PDF is served (never an unsealed one that says it is sealed)."""
from __future__ import annotations

import base64
import hashlib
import os
from functools import lru_cache
from io import BytesIO
from typing import Optional

SEAL_FIELD = "TradeAPPSeal"
REASON = "Issued by TradeAPP. Any change to this document breaks this seal."


@lru_cache(maxsize=2)
def _load(p12_b64: str, password: str):
    from pyhanko.sign.signers import SimpleSigner
    return SimpleSigner.load_pkcs12_data(base64.b64decode(p12_b64), other_certs=[],
                                         passphrase=password.encode("utf-8") if password else None)


def _signer():
    p12 = (os.environ.get("PDF_SEAL_P12_BASE64") or "").strip()
    return _load(p12, os.environ.get("PDF_SEAL_PASSWORD") or "") if p12 else None


def configured() -> bool:
    return bool((os.environ.get("PDF_SEAL_P12_BASE64") or "").strip())


def identity() -> str:
    """The sealing certificate's fingerprint, or '' when PDFs are not sealed. Part of a stored PDF's own
    fingerprint, so switching the seal on (or changing the certificate) rebuilds stored copies."""
    signer = _signer()
    return hashlib.sha256(signer.signing_cert.dump()).hexdigest() if signer else ""


async def seal(pdf: bytes, *, page: int = 0, box: Optional[tuple] = None) -> bytes:
    """`pdf`, certified. `box` (x1, y1, x2, y2 in points, on the zero-based `page`) is where the document drew its
    own seal panel: the signature is attached there, so clicking the panel in a reader opens the seal's details.
    Unchanged when no seal is configured."""
    signer = _signer()
    if signer is None:
        return pdf
    from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter
    from pyhanko.sign import fields, signers
    from pyhanko.stamp import TextStampStyle

    meta = signers.PdfSignatureMetadata(
        field_name=SEAL_FIELD, name="TradeAPP", reason=REASON, md_algorithm="sha256",
        certify=True, docmdp_permissions=fields.MDPPerm.NO_CHANGES,
    )
    spec = fields.SigFieldSpec(SEAL_FIELD, on_page=page, box=tuple(round(v) for v in box)) if box \
        else fields.SigFieldSpec(SEAL_FIELD)
    out = BytesIO()
    await signers.PdfSigner(
        meta, signer, new_field_spec=spec,
        # The page already shows the seal panel: the signature's own appearance over it is left empty.
        stamp_style=TextStampStyle(stamp_text=" ", border_width=0, background=None),
    ).async_sign_pdf(IncrementalPdfFileWriter(BytesIO(pdf)), output=out)
    return out.getvalue()


async def check(pdf: bytes) -> bool:
    """True when `pdf` carries our seal and has not been changed since: the signature is intact and valid, it is
    by the configured certificate, and it covers the whole file (nothing was added after it)."""
    signer = _signer()
    if signer is None:
        return False
    from pyhanko.pdf_utils.reader import PdfFileReader
    from pyhanko.sign.validation import SignatureCoverageLevel, async_validate_pdf_signature
    from pyhanko_certvalidator import ValidationContext
    try:
        sigs = PdfFileReader(BytesIO(pdf)).embedded_signatures
        if len(sigs) != 1:
            return False
        # Trust is our own certificate and nothing else: the question is "did we seal this?".
        status = await async_validate_pdf_signature(sigs[0], ValidationContext(trust_roots=[signer.signing_cert]))
        return bool(status.intact and status.valid
                    and status.coverage == SignatureCoverageLevel.ENTIRE_FILE
                    and status.signing_cert.dump() == signer.signing_cert.dump())
    except Exception:
        return False
