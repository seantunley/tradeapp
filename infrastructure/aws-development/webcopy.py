"""Capture only the published public development export and verify it after isolated restoration."""
import hashlib
import json
from pathlib import Path
import shutil
import sys

LIVE = Path("/srv/ta")
REQUIRED = ("index.html", "helpdesk.html", "sw.js", "manifest.webmanifest",
            "helpdesk.webmanifest", "zxing_reader.wasm")
SUFFIXES = set(".html .js .css .json .webmanifest .wasm .mp4 .vtt .wav .jpg .jpeg "
               ".png .ico .svg .webp .gif .txt .ttf .otf .woff .woff2 .xml .avif".split())


def manifest(root):
    if root.is_symlink() or not root.is_dir():
        raise ValueError("expected a local export")
    entries = {}
    for p in sorted(root.rglob("*")):
        rel = p.relative_to(root)
        if p.is_symlink() or any(s.startswith(".") or s in ("api", "_worker.js") for s in rel.parts):
            raise ValueError("unexpected asset path")
        if p.is_dir():
            continue
        if not p.is_file() or p.suffix.lower() not in SUFFIXES or p.stat().st_size > 25 * 1024**2:
            raise ValueError("unexpected file type or size")
        entries[rel.as_posix()] = hashlib.sha256(p.read_bytes()).hexdigest()
    if not all(k in entries and (root / k).stat().st_size for k in REQUIRED):
        raise ValueError("missing entry point")
    if not any(k.startswith("_expo/static/") and k.endswith(".js") for k in entries):
        raise ValueError("missing Expo bundle")
    return json.dumps(entries, sort_keys=True, separators=(",", ":"))


def capture(data):
    expected = manifest(LIVE)
    web = data / "web"
    shutil.copytree(LIVE, web, symlinks=True)
    if manifest(web) != expected or manifest(LIVE) != expected:
        raise ValueError("export changed during backup")
    (data / "web-manifest.json").write_text(expected)
    print("web export captured", len(json.loads(expected)))


def verify(data):
    saved = (data / "web-manifest.json").read_text()
    if manifest(data / "web") != saved:
        raise ValueError("restored web files differ from the sealed manifest")
    print("web files verified", len(json.loads(saved)))
    return hashlib.sha256(saved.encode()).hexdigest()


if __name__ == "__main__":
    mode, path = sys.argv[1:]
    if mode == "capture":
        capture(Path(path))
    elif mode == "verify":
        print(verify(Path(path)))
    else:
        raise SystemExit("expected capture or verify")
