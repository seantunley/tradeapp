

def test_the_authenticator_set_up_comes_with_a_qr_code():
    """The set-up shows a QR code to scan, made on the server from the same otpauth link (no outside service)."""
    for k in ("JWT_SECRET", "ADMIN_PASSWORD"):
        __import__("os").environ.setdefault(k, "test-only")
    from core import mfa
    svg = mfa._qr_svg("otpauth://totp/TradeAPP:a%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=TradeAPP")
    assert svg.startswith("<svg") and "viewBox" in svg and "xmlns" in svg and "<script" not in svg and "class=" not in svg
