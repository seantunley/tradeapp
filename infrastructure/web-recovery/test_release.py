import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
from zipfile import ZipFile

from bundle import ALTERNATE, PRIMARY, sha, pack, restore, verify
from release import archive, inventory, select, stage, activate, run

REV = "c" * 40
ENTRY = "_expo/static/js/web/entry-" + "a"*32 + ".js"
CHUNK = "_expo/static/js/web/panel-" + "b"*32 + ".js"
FILES = {
    "index.html": ('<script src="/' + ENTRY + '"></script>').encode(),
    "manifest.webmanifest": b"{}", "zxing_reader.wasm": b"\x00asm", "sw.js": b"sw",
    "offline.html": b"fallback", ENTRY: (PRIMARY+" "+CHUNK).encode(), CHUNK: PRIMARY.encode()
}


class Vault:
    def __init__(self):
        self.objects = {}
        self.bad = False

    def get_paginator(self, name):
        return self

    def paginate(self, **kwargs):
        rows = [{"Key": k, "LastModified": i} for i, k in enumerate(self.objects)]
        return [{"Contents": rows[:15]}, {"Contents": rows[15:]}]

    def put_object(self, Key, Body, **kwargs):
        self.objects[Key] = Body
        return {"ChecksumSHA256": kwargs["ChecksumSHA256"]}

    def get_object(self, Key, **kwargs):
        return {"Body": io.BytesIO(b"bad" if self.bad else self.objects[Key])}

    def delete_object(self, Key, **kwargs):
        del self.objects[Key]


class Recovery(unittest.TestCase):
    def test_round_trip_nested_chunks_and_original(self):
        raw = pack(FILES, REV)
        self.assertEqual(raw, pack(FILES, REV))
        tree = verify(raw, REV, sha(raw))
        entry = tree["index.html"].decode().split('"')[1][1:]
        self.assertNotEqual(entry, ENTRY)
        chunk = tree[entry].decode().split()[1]
        self.assertNotEqual(chunk, CHUNK)
        self.assertEqual(tree[chunk].decode(), ALTERNATE)
        with ZipFile(io.BytesIO(raw)) as z:
            self.assertEqual(z.read("primary/" + ENTRY), FILES[ENTRY])

    def test_reject_corruption_wrong_revision_and_missing_files(self):
        raw = pack(FILES, REV)
        for data, rev in ((raw + b"x", REV), (raw, "d"*40)):
            with self.assertRaises(ValueError):
                verify(data, rev, sha(raw))
        for path in ("../x.js", ".env", "api/data.json", "/tmp/run.js", "bad.js.map"):
            with self.assertRaises(ValueError):
                pack({**FILES, path: b"x"}, REV)
        with self.assertRaises(ValueError):
            pack({**FILES, "sw.js": b""}, REV)

    def test_only_verified_releases_rotate_and_retries_are_safe(self):
        s = Vault()
        s.objects["reports/verify.json"] = b"prior"
        keys = [archive(s, "vault", f"{i:040x}", FILES)[0] for i in range(30)]
        s.bad = True
        with self.assertRaises(ValueError):
            archive(s, "vault", REV, FILES)
        self.assertIn(keys[0], s.objects)
        s.bad = False
        new, _ = archive(s, "vault", REV, FILES)
        self.assertNotIn(keys[0], s.objects)
        self.assertEqual(len(s.objects), 31)
        self.assertEqual(select([new], REV), new)
        self.assertIn("reports/verify.json", s.objects)
        with self.assertRaises(ValueError):
            select([new, new], REV)
        with self.assertRaises(ValueError):
            select([], "../bad")

    def test_deployment_never_receives_primary(self):
        s = Vault()
        key, tree = archive(s, "vault", REV, FILES)
        stage(s, "static", "f"*64, tree)
        self.assertTrue(all(PRIMARY.encode() not in b for k,b in s.objects.items() if k != key))

    def test_failed_probe_reverts_by_etag(self):
        kv = Mock()
        kv.describe_key_value_store.return_value = {"ETag": "a"}
        kv.get_key.return_value = {"Value": "0"*64}
        kv.put_key.return_value = {"ETag": "b"}
        with patch("release.time.sleep"), self.assertRaises(ValueError):
            activate(kv, "arn", "1"*64, Mock(side_effect=ValueError))
        kv.put_key.assert_called_with(KvsARN="arn", Key="active", Value="0"*64, IfMatch="b")

    def test_bad_api_does_not_switch_or_claim_success(self):
        s = Vault()
        archive(s, "vault", REV, FILES)
        with patch.dict("os.environ", WEB_HOST="d123.cloudfront.net", RELEASE="latest"), \
                patch("release.fetch", return_value=(b"{}", {})), self.assertRaises(ValueError):
            run("deploy", s, "vault", Mock())
        self.assertEqual(json.loads(s.objects["reports/deploy.json"])["status"], "failed")
        self.assertFalse(any(k.startswith("site/") for k in s.objects))

    def test_verify_only_uses_archive_and_receipt(self):
        s = Vault()
        archive(s, "vault", REV, FILES)
        with patch.dict("os.environ", RELEASE="latest"):
            run("verify", s, "vault", None)
        self.assertEqual(json.loads(s.objects["reports/verify.json"])["commit"], REV)

    def test_first_deployment_checks_site_after_switch(self):
        s = Vault()
        key, tree = archive(s, "vault", REV, FILES)
        session = Mock()
        kv = session.create_client.return_value
        kv.describe_key_value_store.return_value = {"ETag": "before", "ItemCount": 0}
        kv.exceptions.ResourceNotFoundException = KeyError
        kv.get_key.side_effect = KeyError
        host = "d123.cloudfront.net"

        def fetch(url, origin=None):
            if origin:
                self.assertEqual(origin, "https://" + host)
                self.assertEqual(url, ALTERNATE + "/api/app-config")
                return b"{}", {"Access-Control-Allow-Origin": origin}
            kv.put_key.assert_called_once()
            path = url.removeprefix("https://" + host + "/")
            return tree["index.html" if path == "login" else path], {
                "X-Content-Type-Options": "nosniff", "Content-Security-Policy": ALTERNATE}

        with patch.dict("os.environ", RELEASE=REV, WEB_HOST=host, WEB_SITE_BUCKET="site", WEB_KVS_ARN="arn"), \
                patch("release.fetch", side_effect=fetch):
            run("deploy", s, "vault", session)
        kv.put_key.assert_called_once_with(KvsARN="arn", Key="active", Value=sha(s.objects[key]), IfMatch="before")
        self.assertEqual(json.loads(s.objects["reports/deploy.json"])["status"], "passed")

    def test_offline_restore_requires_verified_identity_and_new_directory(self):
        with TemporaryDirectory() as work:
            raw = pack(FILES, REV)
            zip_path, out = Path(work)/"data.zip", Path(work)/"static"
            zip_path.write_bytes(raw)
            with self.assertRaises(ValueError):
                restore(zip_path, out, REV, "0"*64)
            self.assertFalse(out.exists())
            self.assertEqual(restore(zip_path, out, REV, sha(raw)), len(FILES))
            self.assertTrue((out/"index.html").is_file())
            with self.assertRaises(FileExistsError):
                restore(zip_path, out, REV, sha(raw))

    def test_stale_rerun_cannot_replace_latest_or_its_receipt(self):
        vault = Vault()
        tip = REV + "\trefs/heads/main\n"
        with patch.dict("os.environ", GITHUB_SHA=REV), patch("release.collect", return_value=FILES), \
                patch("release.subprocess.check_output", return_value=tip):
            run("archive", vault, "vault", None)
        before = vault.objects.copy()
        latest = select(inventory(vault, "vault"), "latest")
        self.assertIn(REV, latest)
        self.assertEqual(json.loads(before["reports/archive.json"])["status"], "passed")
        for remote in (tip, "", "d"*40 + "\trefs/heads/other\n"):
            with patch.dict("os.environ", GITHUB_SHA="d"*40), patch("release.collect") as collect, \
                    patch("release.subprocess.check_output", return_value=remote), self.assertRaises(ValueError):
                run("archive", vault, "vault", None)
            collect.assert_not_called()
            self.assertEqual(vault.objects, before)
            self.assertEqual(select(inventory(vault, "vault"), "latest"), latest)

    def test_archive_reports_s3_error_and_propagates_to_the_job(self):
        vault = Vault()
        vault.bad = True
        with patch.dict("os.environ", GITHUB_SHA=REV), patch("release.collect", return_value=FILES), \
                patch("release.subprocess.check_output", return_value=REV + "\trefs/heads/main\n"), \
                self.assertRaises(ValueError):
            run("archive", vault, "vault", None)
        self.assertEqual(json.loads(vault.objects["reports/archive.json"])["status"], "failed")
