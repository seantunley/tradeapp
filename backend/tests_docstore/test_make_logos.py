"""#686 review: the report make logos. A make comes from a dealer's submission, so the resolver never lets it become a
path: traversal, absolute paths, NUL, dots, spaces and unknown names all give None and the report falls back to the
white icon; real makes and the five aliases resolve to a file inside the logo folder. The shipped set matches its
MANIFEST.sha256 and every PNG decodes."""
import hashlib
import os
import pathlib

import pytest

from core.pdf_support import MAKE_LOGO_DIR, _resolve_make_icon_path, _resolve_make_logo_path

DIR = pathlib.Path(MAKE_LOGO_DIR)


@pytest.mark.parametrize("make", [
    "../make-icons/toyota", "..\\make-icons\\toyota", "/etc/passwd", "C:\\Windows\\win", "toyota\x00.png", "toyota.png",
    "..", ".", "", "   ", None, "to yota/../audi", "toyota/", "a" * 80, "\u00e9toile", "make-logos/toyota", "%2e%2e/toyota", "toyota;ls", "NUL", "con",
])
def test_a_make_that_is_not_a_plain_slug_is_never_a_path(make):
    assert _resolve_make_logo_path(make) is None


def test_unknown_makes_fall_back_and_real_makes_resolve_inside_the_folder():
    assert _resolve_make_logo_path("Zorbo Motors") is None  # a slug, but no such logo: the white icon is used
    for make in ("Toyota", "TOYOTA", " toyota ", "toyota\n", "-toyota-", "Land Rover", "Mercedes-Benz", "rolls_royce", "Volkswagen"):
        # (the app's normaliser trims whitespace and edge hyphens, as it does for the white icons)
        got = _resolve_make_logo_path(make)
        assert got and pathlib.Path(got).parent == DIR.resolve() and pathlib.Path(got).is_file(), make
    assert _resolve_make_logo_path("Hafei") and _resolve_make_icon_path("Hafei") is None  # no white icon, a colour logo
    assert _resolve_make_logo_path("BAW") is None and _resolve_make_icon_path("BAW")  # the reverse: the icon fallback


@pytest.mark.parametrize("ours", ["baic", "kinglong", "saic", "gwm", "gac-motor"])
def test_the_five_differently_named_makes_resolve(ours):
    assert _resolve_make_logo_path(ours)


def test_a_link_out_of_the_folder_is_refused(tmp_path, monkeypatch):
    outside = tmp_path / "secret.png"
    outside.write_bytes(b"\x89PNG\r\n\x1a\n")
    inside = tmp_path / "logos"
    inside.mkdir()
    try:
        os.symlink(outside, inside / "evil.png")
    except (OSError, NotImplementedError):
        pytest.skip("symlinks aren't available here")
    monkeypatch.setattr("core.pdf_support.MAKE_LOGO_DIR", inside)
    assert _resolve_make_logo_path("evil") is None  # resolves to outside the folder


def test_the_shipped_set_matches_its_manifest_and_every_png_decodes():
    from PIL import Image
    rows = dict(reversed(line.split("  ", 1)) for line in (DIR / "MANIFEST.sha256").read_text(encoding="utf-8").splitlines())
    assert set(rows) == {p.name for p in DIR.glob("*.png")} and len(rows) >= 70
    for name, digest in rows.items():
        data = (DIR / name).read_bytes()
        assert hashlib.sha256(data).hexdigest() == digest, name
        with Image.open(DIR / name) as im:
            im.load()  # the whole image, not only its header
            assert im.size == (256, 256) and im.mode == "RGBA", name
    assert "Copyright (c)" in (DIR / "LICENSE").read_text(encoding="utf-8")
