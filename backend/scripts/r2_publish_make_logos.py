"""#685: the report make logos (mobile/assets/make-logos) kept in R2 as the master copy, under their own private,
versioned prefix (namespace "brand-assets", key make-logos/v2.8.0/<slug>.png), outside the media and PDF namespaces
that the clean-up sweeps (photo_store.sweep, stored_documents.sweep_r2), so they are never collected. Nothing at run
time reads them: the server's image carries the files.

Run with the service's own settings (R2_*, FIELD_ENCRYPTION_KEY), e.g. `railway run`:

    cd backend && PYTHONPATH=. python scripts/r2_publish_make_logos.py            # upload, then verify every object
    cd backend && PYTHONPATH=. python scripts/r2_publish_make_logos.py --verify   # verify only (read back, compare)
    cd backend && PYTHONPATH=. python scripts/r2_publish_make_logos.py --restore DIR   # write the R2 copies into an
                                                                                       # empty DIR, verified, to restore

The shipped files are checked against MANIFEST.sha256 first (a changed or missing file stops it). Each object is read
back and its SHA-256 compared to the manifest. Idempotent. Prints counts only. Exit 1 on any mismatch."""
import argparse
import asyncio
import hashlib
import pathlib
import sys

DIR = pathlib.Path(__file__).resolve().parent.parent.parent / "mobile" / "assets" / "make-logos"
PREFIX = "make-logos/v2.8.0/"  # the dataset's tag the files come from (SOURCE.md)


def manifest() -> dict[str, str]:
    rows = {}
    for line in (DIR / "MANIFEST.sha256").read_text(encoding="utf-8").splitlines():
        digest, name = line.split("  ", 1)
        rows[name] = digest
    return rows


def shipped_problem(rows: dict[str, str]) -> str | None:
    files = {p.name for p in DIR.glob("*.png")}
    if files != set(rows):
        return f"the files and MANIFEST.sha256 differ: {sorted(files ^ set(rows))[:5]}"
    bad = [n for n, d in rows.items() if hashlib.sha256((DIR / n).read_bytes()).hexdigest() != d]
    return f"changed since the manifest: {bad[:5]}" if bad else None


async def main(a) -> int:
    from core import storage
    rows = manifest()
    if why := shipped_problem(rows):
        print("STOP:", why)
        return 1
    store = storage.r2_store("brand-assets")
    if store is None:
        print("STOP: R2 isn't configured here:", storage.r2_problem())
        return 1
    if a.restore:
        out = pathlib.Path(a.restore)
        out.mkdir(parents=True, exist_ok=False)
    uploaded = checked = bad = 0
    for name, digest in sorted(rows.items()):
        key = PREFIX + name
        if not (a.verify or a.restore):
            await store.put(key, (DIR / name).read_bytes(), "image/png")
            uploaded += 1
        got = await store.get(key)
        if not got or hashlib.sha256(got[0]).hexdigest() != digest:
            bad += 1
            print("MISMATCH or missing:", name)
            continue
        checked += 1
        if a.restore:
            (out / name).write_bytes(got[0])
    print(f"uploaded {uploaded}, verified {checked} of {len(rows)}, bad {bad}")
    return 1 if bad else 0


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--verify", action="store_true")
    p.add_argument("--restore", default="")
    sys.exit(asyncio.run(main(p.parse_args())))
