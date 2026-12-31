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
        (self.live / "external.js").symlink_to(self.root)
        with self.assertRaises(ValueError):
            webcopy.manifest(self.live)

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
