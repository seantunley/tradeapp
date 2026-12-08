"""The seal on a PDF TradeAPP issues: a certified digital signature (#489).

`seal` signs the finished PDF with TradeAPP's certificate and certifies it with "no changes allowed". Any edit made
afterwards, even one byte, makes every PDF reader that checks signatures (Adobe Acrobat Reader does, in its
signature panel) report the document as changed since it was sealed. `check` is the same test on our side.

The key and certificate come from the environment as one PKCS#12 file, base64 encoded: PDF_SEAL_P12_BASE64, with
its passphrase in PDF_SEAL_PASSWORD. They are secrets: never in the repository, read by this module only.
scripts/make_pdf_seal.py makes a self-signed one for development.

It fails closed (#492 review). A report that says it is sealed is sealed, or it is not served:

- a certificate that is configured but cannot be used (not base64, not a PKCS#12 file, wrong passphrase, outside
  its validity dates) raises SealError from `signer`, `identity`, `seal` and `check` alike: never "no seal";
- `seal` verifies its own result before returning it, so nothing unverified is served or stored;
- no certificate at all is allowed only where `unsigned_allowed` says so: local development and tests, or a hosted
  server that is not the commercial service and sets PDF_SEAL_ALLOW_UNSIGNED. Anywhere else `required` is true and
  the report's build fails.

What the seal proves: the bytes are unchanged since signing (integrity). Who signed is as trustworthy as the
certificate: a reader vouches for TradeAPP only when a certificate authority it trusts issued it. When it was signed
is this server's clock: there is no trusted time-stamp. See docs/deployment/pdf-seal.md."""
from __future__ import annotations

import logging
import base64
import binascii
import hashlib
import os
from datetime import datetime, timezone
from functools import lru_cache
from io import BytesIO
from typing import Optional

from core.config import APP_ENV, APP_STAGE

SEAL_FIELD = "TradeAPPSeal"
REASON = "Issued by TradeAPP. Any change to this document breaks this seal."


class SealError(RuntimeError):
    """The report cannot be sealed, or its seal did not verify. Nothing is served."""


def _config() -> str:
    return (os.environ.get("PDF_SEAL_P12_BASE64") or "").strip()


def configured() -> bool:
    return bool(_config())


def unsigned_allowed() -> bool:
    """May a report be built with no seal at all? Locally and under test, yes. On a hosted server only when it is
    not the commercial service and PDF_SEAL_ALLOW_UNSIGNED is set: an explicit choice, never a forgotten setting."""
    if APP_ENV in ("development", "test"):
        return True
    explicit = (os.environ.get("PDF_SEAL_ALLOW_UNSIGNED") or "").strip().lower() in ("1", "true", "yes")
    return explicit and APP_STAGE != "production"


def required() -> bool:
    """True when a report must not be built without a seal."""
    return not configured() and not unsigned_allowed()


@lru_cache(maxsize=2)
def _load(p12_b64: str, password: str):
    from pyhanko.sign.signers import SimpleSigner
    try:
        p12 = base64.b64decode(p12_b64, validate=True)
    except (binascii.Error, ValueError):
        raise SealError("PDF_SEAL_P12_BASE64 is not valid base64.") from None
    try:
        loaded = SimpleSigner.load_pkcs12_data(p12, other_certs=[],
                                               passphrase=password.encode("utf-8") if password else None)
    except Exception:  # silent-ok: a file that can't be opened raises SealError just below, with what to check
        loaded = None
    # pyHanko logs and returns None for a file it cannot open (wrong passphrase, not PKCS#12): that is a failure.
    if loaded is None or loaded.signing_cert is None or loaded.signing_key is None:
        raise SealError("The sealing certificate could not be opened: check PDF_SEAL_P12_BASE64 and PDF_SEAL_PASSWORD.")
    return loaded


def signer():
    """The configured signer, or None when no certificate is configured. Raises SealError when one is configured
    and cannot be used, including outside its validity dates (an expired certificate signs nothing)."""
    config = _config()
    if not config:
        return None
    loaded = _load(config, os.environ.get("PDF_SEAL_PASSWORD") or "")
    now = datetime.now(timezone.utc)
    cert = loaded.signing_cert
    if not (cert.not_valid_before <= now <= cert.not_valid_after):
        raise SealError(f"The sealing certificate is not valid now (valid {cert.not_valid_before:%Y-%m-%d} to "
                        f"{cert.not_valid_after:%Y-%m-%d}). Install a current one.")
    return loaded


def identity() -> str:
    """The sealing certificate's fingerprint, or '' when none is configured. Part of a stored PDF's own
    fingerprint, so switching the seal on (or changing the certificate) rebuilds stored copies. Raises SealError
    for a certificate that is configured and unusable: a stored unsealed copy is never served in its place."""
    s = signer()
    return hashlib.sha256(s.signing_cert.dump()).hexdigest() if s else ""


async def seal(pdf: bytes, *, page: int = 0, box: Optional[tuple] = None) -> bytes:
    """`pdf`, certified, and verified before it is returned. `box` (x1, y1, x2, y2 in points, on the zero-based
    `page`) is where the document drew its own seal panel: the signature is attached there, so clicking the panel in
    a reader opens the seal's details. Raises SealError when there is no usable certificate or the result does not
    verify; the caller decides beforehand (`configured`, `required`) whether an unsealed report may exist."""
    s = signer()
    if s is None:
        raise SealError("No sealing certificate is configured.")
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
    try:
        await signers.PdfSigner(
            meta, s, new_field_spec=spec,
            # The page already shows the seal panel: the signature's own appearance over it is left empty.
            stamp_style=TextStampStyle(stamp_text=" ", border_width=0, background=None),
        ).async_sign_pdf(IncrementalPdfFileWriter(BytesIO(pdf)), output=out)
    except Exception as e:
        raise SealError(f"Signing failed: {type(e).__name__}.") from e
    sealed = out.getvalue()
    if not await check(sealed):
        raise SealError("The seal did not verify after signing.")
    return sealed


async def check(pdf: bytes) -> bool:
    """True when `pdf` carries our seal and has not been changed since: exactly one signature, intact and valid,
    by the configured certificate, certifying "no changes", and covering the whole file (nothing added after it).
    "Our seal" means the certificate configured now: after a rotation, reports sealed with the previous one still
    show as intact in a reader, and are checked here only by configuring that certificate. Raises SealError when
    the configured certificate is unusable."""
    s = signer()
    if s is None:
        return False
    from pyhanko.pdf_utils.reader import PdfFileReader
    from pyhanko.sign.fields import MDPPerm
    from pyhanko.sign.validation import SignatureCoverageLevel, async_validate_pdf_signature
    from pyhanko_certvalidator import ValidationContext
    try:
        sigs = PdfFileReader(BytesIO(pdf)).embedded_signatures
        if len(sigs) != 1:
            return False
        # Trust is our own certificate and nothing else: the question is "did we seal this?".
        status = await async_validate_pdf_signature(sigs[0], ValidationContext(trust_roots=[s.signing_cert]))
        return bool(status.intact and status.valid
                    and status.coverage == SignatureCoverageLevel.ENTIRE_FILE
                    and sigs[0].docmdp_level == MDPPerm.NO_CHANGES
                    and status.signing_cert.dump() == s.signing_cert.dump())
    except Exception:  # a seal that can't be validated is not valid; the caller refuses the PDF
        logging.getLogger(__name__).warning("pdf_seal: a seal could not be validated; treated as not ours", exc_info=True)
        return False
