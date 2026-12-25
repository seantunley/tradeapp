

def test_the_authenticator_set_up_comes_with_a_qr_code():
    """The set-up shows a QR code to scan, made on the server from the same otpauth link (no outside service)."""
    import re
    for k in ("JWT_SECRET", "ADMIN_PASSWORD"):
        __import__("os").environ.setdefault(k, "test-only")
    from core import mfa
    svg = mfa._qr_svg("otpauth://totp/TradeApp:a%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=TradeApp")
    assert svg.startswith("<svg") and "viewBox" in svg and "xmlns" in svg and "<script" not in svg and "class=" not in svg
    # The mobile renderer deliberately consumes only the generated numeric geometry (#911).
    root = re.fullmatch(r'<svg\b([^<>]*)>((?:<path\b[^<>]*/>\s*){1,2})</svg>', svg.strip())
    assert root and not re.search(r'\s(?:style|class|id|on\w+|href|transform)=', svg, re.I)
    box = re.search(r'\sviewBox="0 0 (\d{2,3}) (\d{2,3})"', root[1])
    assert box and box[1] == box[2] and int(box[1]) in range(25, 182, 4)
    dark = [tag for tag in root[2].split("<path") if ' stroke="#000"' in tag]
    assert len(dark) == 1 and len(svg) <= 131_072
    assert re.search(r' d="M\d{1,3} \d{1,3}\.5h\d{1,3}(?:m-?\d{1,3} \d{1,3}h\d{1,3})*"', dark[0])
