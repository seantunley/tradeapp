"""Portable, deterministic Expo release. Only public static files enter either tree."""
import hashlib
from html.parser import HTMLParser
import io
import json
from pathlib import Path
import re
import zipfile

# Keep this exact origin aligned with CI's EXPO_PUBLIC_BACKEND_URL guard and
# the development CSP in infrastructure/cloudflare/web/publish.mjs.
PRIMARY = "https://tradeapp-test.infrastructure-040.workers.dev"
ALTERNATE = "https://tradeapp-api-development.up.railway.app"
LIMIT = 120 * 1024 * 1024
EXT = set("html js css json webmanifest wasm mp4 vtt wav jpg jpeg png ico svg webp avif gif txt ttf otf woff woff2 xml".split())
HASHED = re.compile(r"^_expo/static/(?:[\w-]+/)*[\w-]+-([0-9a-f]{32})\.js$")
ROUTE = re.compile(r"_expo/static/js/web/(\[id\]|\+not-found)-([0-9a-f]{32})\.js")
BOOT = re.compile(r"/_expo/static/js/web/(entry|__common|__expo-metro-runtime)-[0-9a-f]{32}\.js")
CHUNK_URL = re.compile(rb"/(_expo/static/js/web/[\w+\[\]-]+-[0-9a-f]{32}\.js)")
RELEASE = re.compile(r"[0-9a-f]{40}")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def safe(path):
    if ROUTE.fullmatch(path):
        return True
    parts = path.split("/")
    return (len(path) <= 500 and re.fullmatch(r"[a-zA-Z0-9@_./+-]+", path)
            and all(part and not part.startswith(".") for part in parts)
            and parts[0].lower() != "api" and parts[-1].lower() != "_worker.js"
            and path.rsplit(".", 1)[-1].lower() in EXT)


class _Scripts(HTMLParser):
    def __init__(self):
        super().__init__()
        self.paths = {}

    def handle_starttag(self, tag, attrs):
        if tag == "script":
            sources = [value for key, value in attrs if key == "src"]
            require(len(sources) <= 1, "Duplicate script source")
            if sources and (match := BOOT.fullmatch(sources[0] or "")):
                kind = (dict(attrs).get("type") or "").strip().lower()
                require(kind in ("", "module", "text/javascript", "application/javascript"),
                        "Invalid startup script type")
                require(match[1] not in self.paths, "Duplicate startup script")
                self.paths[match[1]] = sources[0][1:]


def startup(files):
    """Only the scripts loaded by this shell can establish the API origin."""
    scripts = _Scripts()
    scripts.feed(files["index.html"].decode())
    scripts.close()
    paths = scripts.paths
    require("entry" in paths and all(files.get(p) for p in paths.values()), "Missing startup script")
    return paths


def validate(files, endpoint):
    require(0 < len(files) <= 3000 and sum(map(len, files.values())) <= LIMIT, "Release too large")
    for path, data in files.items():
        if not safe(path) or len(data) > 25 * 1024 * 1024:
            # Escape control characters so an unexpected name stays on one log line.
            raise ValueError(f"Unsafe asset {path[:500]!a}")
    for p in ("index.html", "sw.js", "offline.html", "manifest.webmanifest", "zxing_reader.wasm"):
        require(files.get(p), "Incomplete PWA")
    paths = startup(files)
    origin = re.compile(re.escape(endpoint.encode()) + rb"""(?=[/"'`\s]|$)""")
    require(any(origin.search(files[p]) for name, p in paths.items() if name in ("entry", "__common")),
            "Wrong entry or API")
    for path, data in files.items():
        if path.endswith(".js") or path == "index.html":
            for ref in CHUNK_URL.finditer(data):
                require(files.get(ref[1].decode()), "Missing Expo chunk")
    require(files["zxing_reader.wasm"].startswith(b"\x00asm"), "Invalid scanner")
    json.loads(files["manifest.webmanifest"])
    if endpoint == ALTERNATE:
        require(not any(b"tradeapp-test.infrastructure-040.workers.dev" in v for v in files.values()),
                "Primary gateway still referenced")


def _rewrite_origin(files, source, endpoint):
    """Re-key dependent Expo chunks and their shell after changing the API origin."""
    validate(files, source)
    # The recovery viewer forbids brackets. Give Expo's special route chunks
    # portable filenames before hashing their parents, leaving primary intact.
    aliases = {}
    for path in files:
        if match := ROUTE.fullmatch(path):
            stem = "route-id" if match[1] == "[id]" else "route-not-found"
            aliases[path] = f"_expo/static/js/web/{stem}-{match[2]}.js"
    require(all(p not in files for p in aliases.values()), "Release path collision")
    files = {aliases.get(p, p): body for p, body in files.items()}
    chunks = {p: HASHED.fullmatch(p)[1] for p in files if HASHED.fullmatch(p)}
    require(len(set(chunks.values())) == len(chunks), "Ambiguous chunk ID")
    renamed = {}
    visiting = set()

    def rewrite(data):
        data = data.replace(source.encode(), endpoint.encode())
        for original, portable in aliases.items():
            data = data.replace(original.encode(), portable.encode())
        for child, old in chunks.items():
            if old.encode() in data:
                visit(child)
                data = data.replace(old.encode(), renamed[child][0].encode())
        return data

    def visit(p):
        if p in renamed:
            return
        require(p not in visiting, "Cyclic chunk IDs require a new export")
        visiting.add(p)
        data = rewrite(files[p])
        renamed[p] = (sha(data)[:32] if data != files[p] else chunks[p], data)
        visiting.remove(p)

    out = {}
    for p, body in files.items():
        if p in chunks:
            visit(p)
            digest, body = renamed[p]
            p = p.replace(chunks[p], digest)
        elif p.endswith((".html", ".js", ".json", ".webmanifest", ".css")):
            body = rewrite(body)
        require(p not in out, "Release path collision")
        out[p] = body
    validate(out, endpoint)
    require(not any(source.encode() in body for body in out.values()), "Old API origin still referenced")
    return out


def alternate(files):
    """Keep the existing portable archive format and its deterministic recovery tree."""
    return _rewrite_origin(files, PRIMARY, ALTERNATE)


def recovery_for_site(tree, site):
    require(re.fullmatch(r"https://d[a-z0-9]+\.cloudfront\.net", site), "Invalid recovery origin")
    return _rewrite_origin(tree, ALTERNATE, site)


def collect(root):
    root = Path(root)
    require(root.is_dir() and not root.is_symlink(), "Expected build directory")
    files = {}
    for path in root.rglob("*"):
        require(not path.is_symlink(), "Links are forbidden")
        if not path.is_dir():
            require(path.is_file() and path.stat().st_size <= 25 * 1024 * 1024, "Invalid file")
            files[path.relative_to(root).as_posix()] = path.read_bytes()
    return files


def pack(files, revision):
    require(RELEASE.fullmatch(revision), "Invalid revision")
    result = io.BytesIO()
    manifest = {"version": 1, "commit": revision, "api": ALTERNATE, "files": {}}
    with zipfile.ZipFile(result, "w") as z:
        for folder, tree in (("primary", files), ("recovery", alternate(files))):
            for key, data in sorted(tree.items()):
                name = folder + "/" + key
                manifest["files"][name] = sha(data)
                z.writestr(zipfile.ZipInfo(name), data, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr(zipfile.ZipInfo("release.json"), json.dumps(manifest, sort_keys=True))
    require(result.tell() <= LIMIT * 2, "Archive too large")
    return result.getvalue()


def verify(raw, revision, expected):
    require(len(raw) <= LIMIT * 2 and sha(raw) == expected, "Archive checksum mismatch")
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        names = z.namelist()
        require(len(names) <= 6001 and len(set(names)) == len(names), "Invalid ZIP inventory")
        require(sum(i.file_size for i in z.infolist()) <= LIMIT * 2 + 4_000_000, "Oversized ZIP")
        require(z.getinfo("release.json").file_size <= 4_000_000, "Oversized manifest")
        meta = json.loads(z.read("release.json"))
        require(meta["version"] == 1 and meta["commit"] == revision and meta["api"] == ALTERNATE,
                "Incorrect release identity")
        require(set(meta["files"]) == set(names) - {"release.json"}, "Unexpected entries")
        trees = {"primary": {}, "recovery": {}}
        for name, checksum in meta["files"].items():
            folder, _, path = name.partition("/")
            require(folder in trees and safe(path) and z.getinfo(name).file_size <= 25*1024*1024,
                    "Unsafe archive path")
            data = z.read(name)
            require(sha(data) == checksum, "Asset checksum mismatch")
            trees[folder][path] = data
        require(alternate(trees["primary"]) == trees["recovery"], "Recovery copy diverged")
        return trees["recovery"]


def restore(path, target, revision, expected):
    """Write only verified portable files. Never overwrite an existing destination."""
    require(Path(path).stat().st_size <= LIMIT * 2, "Oversized ZIP")
    tree = verify(Path(path).read_bytes(), revision, expected)
    target = Path(target)
    target.mkdir(mode=0o700)
    for key, data in tree.items():
        out = target / key
        out.parent.mkdir(exist_ok=True, parents=True)
        with out.open("xb") as stream:
            stream.write(data)
    return len(tree)


if __name__ == "__main__":
    import argparse
    cli = argparse.ArgumentParser(description="Verify and extract an independent development frontend")
    cli.add_argument("archive")
    cli.add_argument("target")
    cli.add_argument("commit")
    cli.add_argument("sha256")
    args = cli.parse_args()
    print("Recovered files:", restore(args.archive, args.target, args.commit, args.sha256))
