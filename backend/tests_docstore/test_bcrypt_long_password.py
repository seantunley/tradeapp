"""#576: sign-in checks the first 72 bytes of a password, as bcrypt 4 did, so a stored password longer than 72 bytes
(set before the cap existed) still signs in on bcrypt 5, which refuses longer input instead of ignoring it."""
import os

import bcrypt

for _k in ("JWT_SECRET", "ADMIN_PASSWORD", "DB_NAME"):  # as the app's config needs, so core.auth imports
    os.environ.setdefault(_k, "unused" if _k == "DB_NAME" else "test-only")


def test_a_long_legacy_password_still_signs_in():
    from core.auth import MAX_PASSWORD_BYTES, verify_password
    long_pw = "correct horse battery staple " * 4  # 116 bytes
    assert len(long_pw.encode()) > MAX_PASSWORD_BYTES
    legacy = bcrypt.hashpw(long_pw.encode()[:72], bcrypt.gensalt(4)).decode()  # what bcrypt 4 stored
    assert verify_password(long_pw, legacy)
    assert not verify_password("wrong " + long_pw, legacy)
    short = bcrypt.hashpw(b"a-normal-password", bcrypt.gensalt(4)).decode()
    assert verify_password("a-normal-password", short) and not verify_password("a-normal-passwords", short)
