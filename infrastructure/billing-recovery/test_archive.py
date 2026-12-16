"""Run in this directory with botocore and cryptography available. No live resources."""
import io
import json
import os
import re
import subprocess
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from datetime import datetime, timezone
from unittest.mock import Mock, patch

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from capture import capture, seal
from stack import stack
from verify import decrypt, engine, newest, prepare, table_proof, verify


class Archive(unittest.TestCase):
    def test_authenticated_engine_and_tamper_detection(self):
        private = rsa.generate_private_key(public_exponent=65537, key_size=3072)
        kms = Mock()
        kms.decrypt.side_effect = lambda **args: {"Plaintext": private.decrypt(
            args["CiphertextBlob"], padding.OAEP(padding.MGF1(hashes.SHA256()), hashes.SHA256(), None))}
        plain = b"synthetic archive"
        sealed = seal(private.public_key(), "trial", "sealed/billing/point", plain)
        self.assertEqual(decrypt(kms, "key", "trial", "sealed/billing/point", sealed), plain)
        for path, body in [("sealed/redis/point", sealed), ("sealed/billing/point", sealed[:-1]),
                           ("sealed/billing/other", sealed)]:
            with self.assertRaises(InvalidTag):
                decrypt(kms, "key", "trial", path, body)

    def test_copy_comparison_preserves_duplicate_rows(self):
        def proof(rows):
            return table_proof(b"COPY public.demo (id) FROM stdin;\n" + rows + b"\\.\n")
        self.assertEqual(proof(b"1\n2\n1\n"), proof(b"2\n1\n1\n"))
        self.assertNotEqual(proof(b"1\n2\n1\n"), proof(b"2\n1\n"))
        with self.assertRaises(ValueError):
            table_proof(b"COPY public.demo (id) FROM stdin;\n1\n")

    def test_registry_failure_preserves_capture_and_skips_decryption(self):
        s3, kms, restore = Mock(), Mock(), Mock()
        point = "1800000000-" + "a"*32
        with patch.dict(os.environ, BILLING_BUCKET="test", REPORT_BUCKET="receipts",
                        POSTGRES_DIGEST="sha256:"+"a"*64), \
                patch("verify.newest", return_value=("sealed/billing/"+point, point, 1800000001)), \
                patch("verify.docker", side_effect=subprocess.CalledProcessError(1, ["docker", "pull", "image"])), \
                redirect_stdout(io.StringIO()):
            self.assertFalse(verify(s3, kms, "billing", restore))
        report = json.loads(s3.put_object.call_args.kwargs["Body"])
        self.assertEqual((report["stage"], report["status"], report["point"]), ("prepare", "unavailable", point))
        s3.get_object.assert_not_called()
        kms.decrypt.assert_not_called()
        restore.assert_not_called()

    def test_restore_error_logs_only_the_program(self):
        s3, log = Mock(), io.StringIO()
        error = subprocess.CalledProcessError(1, ["docker", "exec", "-i", "scratch", "pg_restore", "private"])
        with patch.dict(os.environ, BILLING_BUCKET="test", REPORT_BUCKET="receipts", BILLING_KEY="key"), \
                patch("verify.newest", return_value=("path", "point", 1800000001)), \
                patch("verify.prepare", return_value="image"), patch("verify.decrypt", return_value=b"dump"), \
                redirect_stdout(log):
            s3.get_object.return_value = {"ContentLength": 600, "Body": io.BytesIO(b"body")}
            self.assertFalse(verify(s3, Mock(), "billing", Mock(side_effect=error)))
        self.assertIn("Engine operation pg_restore", log.getvalue())
        self.assertNotIn("private", log.getvalue())
        report = json.loads(s3.put_object.call_args.kwargs["Body"])
        self.assertEqual((report["stage"], report["status"]), ("restore", "failed"))

    def test_both_dump_sessions_force_utc(self):
        with tempfile.TemporaryDirectory() as tmp, patch("capture.subprocess.run") as run, \
                patch.dict(os.environ, BILLING_DATABASE_URL="postgresql://test:test@local/db", PG_SOURCE="local"):
            output = Path(tmp) / "dump"
            output.write_bytes(b"PGDMP")
            capture("billing", output)
            self.assertIn("-c timezone=UTC", run.call_args.kwargs["env"]["PGOPTIONS"])
        with patch("verify.docker") as docker, engine("image", "postgres"):
            args = docker.call_args.args
            self.assertIn("PGOPTIONS=-c timezone=UTC", args)
            self.assertIn("--pull=never", args)

    def test_images_and_installation_require_content_digests(self):
        template = stack()
        source = template["Resources"]["Restore"]["Properties"]["Source"]
        install = json.loads(source["BuildSpec"])["phases"]["install"]["commands"]
        self.assertIn("--require-hashes", install[-1])
        lock = Path(__file__).with_name("requirements.txt").read_text(encoding="utf-8")
        self.assertIn(lock, install[-2])
        for line in lock.splitlines():
            if not line.startswith("#"):
                self.assertRegex(line, r"^[a-z0-9-]+==[0-9.a-z]+ --hash=sha256:[a-f0-9]{64}$")
        for target, name, param in [("billing", "POSTGRES_DIGEST", "PostgresDigest"),
                                    ("redis", "REDIS_DIGEST", "RedisDigest")]:
            digest = "sha256:" + "f"*64
            spec = template["Parameters"][param]
            self.assertNotIn("Default", spec)
            self.assertTrue(re.fullmatch(spec["AllowedPattern"], digest))
            with patch("verify.docker") as docker, patch.dict(os.environ, {name: "latest"}):
                with self.assertRaises(ValueError):
                    prepare(target)
                docker.assert_not_called()
                os.environ[name] = digest
                image = prepare(target)
                self.assertTrue(image.endswith("@"+digest))
                docker.assert_called_once_with("pull", image, timeout=175)

    def test_older_archive_cannot_pass_as_todays_copy(self):
        point = 1800000000
        s3 = Mock()
        s3.list_objects_v2.return_value = {"Contents": [{"Key": "sealed/redis/" + str(point) + "-" + "a"*32,
            "LastModified": datetime.fromtimestamp(point+1, timezone.utc), "Size": 1000}]}
        with patch("verify.time.time", return_value=point+86400), self.assertRaises(ValueError):
            newest(s3, "trial", "redis")


if __name__ == "__main__":
    unittest.main()
