"""Make a self-signed sealing certificate for development (#489): the two lines to set for core/pdf_seal.py.

    python scripts/make_pdf_seal.py            prints PDF_SEAL_P12_BASE64=... and PDF_SEAL_PASSWORD=...

A self-signed seal shows every change made to a PDF after it was issued, but a reader cannot vouch that it is
TradeAPP's. Production uses a document-signing certificate from a certificate authority, exported as PKCS#12 and
base64 encoded the same way. Never commit the output."""
import base64
import secrets
from datetime import datetime, timedelta, timezone

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID


def make(common_name: str = "TradeAPP Document Seal (development)", years: int = 5,
         starts: datetime | None = None) -> tuple[str, str]:
    """(PKCS#12 as base64, passphrase). `starts` back-dates the certificate (tests: an expired one)."""
    key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    name = x509.Name([x509.NameAttribute(NameOID.ORGANIZATION_NAME, "TradeAPP"),
                      x509.NameAttribute(NameOID.COMMON_NAME, common_name)])
    now = starts or datetime.now(timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(minutes=5)).not_valid_after(now + timedelta(days=365 * years))
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(x509.KeyUsage(digital_signature=True, content_commitment=True, key_encipherment=False,
                                         data_encipherment=False, key_agreement=False, key_cert_sign=False,
                                         crl_sign=False, encipher_only=False, decipher_only=False), critical=True)
            .sign(key, hashes.SHA256()))
    password = secrets.token_urlsafe(24)
    p12 = pkcs12.serialize_key_and_certificates(b"tradeapp-seal", key, cert, None,
                                                serialization.BestAvailableEncryption(password.encode()))
    return base64.b64encode(p12).decode(), password


if __name__ == "__main__":
    p12_b64, password = make()
    print(f"PDF_SEAL_P12_BASE64={p12_b64}")
    print(f"PDF_SEAL_PASSWORD={password}")
