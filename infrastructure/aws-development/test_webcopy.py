"""Exercise the export and observer without network, Docker or a running deployment."""
import contextlib
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import observe
import webcopy


class ExportTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.live = self.root / "live"
        js = self.live / "_expo/static/entry.js"
        js.parent.mkdir(parents=True)
        js.write_bytes(b"development")
        for k in webcopy.REQUIRED:
            (self.live / k).write_bytes(b"hello")
        config = patch.object(webcopy, "LIVE", self.live)
        config.start()
        self.addCleanup(config.stop)

    def test_restore_and_freshness(self):
        with contextlib.redirect_stdout(io.StringIO()):
            webcopy.capture(self.root)
            digest = webcopy.verify(self.root)
        receipt = self.root / "web-drill"
        receipt.write_text("cpt-dev-full-20261231T132040-SAST.aes\n" + digest + "\n")
        os.utime(receipt, (1000, 1000))
        self.assertTrue(observe.web_drill(self.root, 1000))
        self.assertFalse(observe.web_drill(self.root, 999))
        self.assertFalse(observe.web_drill(self.root, 1000 + 7 * 86400))
        (self.live / "sw.js").write_bytes(b"new release")
        self.assertFalse(observe.web_drill(self.root, 1000))
        (self.root / "web/index.html").write_bytes(b"changed")
        with self.assertRaises(ValueError):
            webcopy.verify(self.root)

    def test_non_public_files(self):
        for k in (".env", "file.pem", "data.key", "bundle.map", "api/private.js", "_worker.js"):
            item = self.live / k
            item.parent.mkdir(exist_ok=True)
            item.touch()
            with self.assertRaises(ValueError):
                webcopy.manifest(self.live)
            item.unlink()
        (self.live / "api").rmdir()
        link = self.live / "external.js"
        try:
            link.symlink_to(self.root, target_is_directory=True)
        except OSError:
            if os.name != "nt":
                raise
            link.touch()
            with patch.object(Path, "is_symlink", lambda path: path == link), self.assertRaises(ValueError):
                webcopy.manifest(self.live)
            return
        with self.assertRaises(ValueError):
            webcopy.manifest(self.live)

    @unittest.skipUnless(hasattr(os, "O_NOFOLLOW"), "Linux-only host receipt checks")
    def test_private_recovery_receipts(self):
        state = self.root / "state"
        state.mkdir()
        archive = "cpt-dev-full-20261231T132040-SAST.aes"
        now = int(observe.datetime(2026, 12, 31, 13, 24, tzinfo=observe.SAST).timestamp())
        valid = dict(scope="kit", at=now, archive=archive, verified=True)
        path = state / "kit-drill"
        self.assertFalse(observe.drill(state, "kit", now))
        path.write_text(json.dumps(valid))
        path.chmod(0o600)
        original = os.fstat

        def as_root(fd):
            attrs = list(original(fd))
            attrs[4] = 0  # GitHub's unprivileged runner simulates the owner of the protected receipt
            return os.stat_result(attrs)

        with patch.object(os, "fstat", as_root):
            self.assertTrue(observe.drill(state, "kit", now))
            self.assertFalse(observe.drill(state, "kit", now - 1))
            self.assertFalse(observe.drill(state, "kit", now + observe.WEEK))
            with patch.object(observe, "ROOT", self.root), patch.object(observe, "run", return_value=None), \
                    patch.object(observe.time, "time", return_value=now):
                doc = observe.report()
                self.assertTrue(doc["kit_verified"])
                self.assertFalse(doc["railway_verified"])
                self.assertNotIn("gateway", doc)
            for change in (dict(verified=1), dict(scope="railway"), dict(at=True), dict(archive=""),
                           dict(archive=archive.replace("1231", "1220")), dict(archive=archive.replace("1320", "1420"))):
                path.write_text(json.dumps({**valid, **change}))
                self.assertFalse(observe.drill(state, "kit", now))
            path.write_text(json.dumps(valid))
            path.chmod(0o644)
            self.assertFalse(observe.drill(state, "kit", now))
            path.chmod(0o600)
            (state / "railway-drill").symlink_to(path)
            path.write_text(json.dumps(dict(valid, scope="railway")))
            self.assertFalse(observe.drill(state, "railway", now))
            path.replace(state / "railway-drill")
            self.assertTrue(observe.drill(state, "railway", now))

    def test_copy_in_progress(self):
        good = dict(at=300, copy=290, media=8, bytes=3000, matched=True)
        observe.preserve_receipt(good, self.root, "verified", 290)
        new = dict(at=400, matched=False)
        observe.preserve_receipt(new, self.root, "aws", 370)
        self.assertEqual(new["copy"], 290)
        for job, clock in (("verified", 370), ("failed", 370), ("offsite", 3000), ("aws", 369)):
            new = dict(at=clock, matched=False)
            observe.preserve_receipt(new, self.root, job, 370)
            self.assertFalse(new["matched"])
        (self.root / "last-matching-copy").write_text(json.dumps(dict(copy=True)))
        bad = dict(at=430, matched=False)
        observe.preserve_receipt(bad, self.root, "media", 370)
        self.assertFalse(bad["matched"])


if __name__ == "__main__":
    unittest.main()
