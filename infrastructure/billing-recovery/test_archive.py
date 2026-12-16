"""Run in this directory with botocore and cryptography available. No live resources."""
import unittest
from datetime import datetime, timezone
from unittest.mock import Mock, patch

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from capture import seal
from verify import decrypt, newest, table_proof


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

    def test_older_archive_cannot_pass_as_todays_copy(self):
        point = 1800000000
        s3 = Mock()
        s3.list_objects_v2.return_value = {"Contents": [{"Key": "sealed/redis/" + str(point) + "-" + "a"*32,
            "LastModified": datetime.fromtimestamp(point+1, timezone.utc), "Size": 1000}]}
        with patch("verify.time.time", return_value=point+86400), self.assertRaises(ValueError):
            newest(s3, "trial", "redis")


if __name__ == "__main__":
    unittest.main()
