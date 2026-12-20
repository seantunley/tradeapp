import base64
import io
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
from zipfile import ZipFile

from bundle import ALTERNATE, PRIMARY, sha, pack, recovery_for_site, restore, startup, verify
from release import archive, inventory, require_main_tip, select, smoke, stage, activate, run

REV = "c" * 40
ENTRY = "_expo/static/js/web/entry-" + "a"*32 + ".js"
CHUNK = "_expo/static/js/web/panel-" + "b"*32 + ".js"
FILES = {
    "index.html": ('<script src="/' + ENTRY + '"></script>').encode(),
    "manifest.webmanifest": b"{}", "zxing_reader.wasm": b"\x00asm", "sw.js": b"sw",
    "offline.html": b"fallback", ENTRY: (PRIMARY+" "+CHUNK).encode(), CHUNK: PRIMARY.encode()
}
COMMON = "_expo/static/js/web/__common-" + "c"*32 + ".js"
DETAIL = "_expo/static/js/web/[id]-" + "d"*32 + ".js"
FALLBACK = "_expo/static/js/web/+not-found-" + "e"*32 + ".js"
SPLIT = {
    **FILES,
    "index.html": f'<script src="/{COMMON}" defer></script>'.encode() + FILES["index.html"],
    COMMON: f'fetch("{PRIMARY}/api/app-config")'.encode(),
    ENTRY: f'["/{DETAIL}","/{FALLBACK}"]'.encode(),
    DETAIL: f'["{PRIMARY}","/{CHUNK}"]'.encode(),
    FALLBACK: b"fallback",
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
    def test_split_archive_and_site_rewrite_reachable_chunks(self):
        raw = pack(SPLIT, REV)
        self.assertEqual(raw, pack(SPLIT, REV))
        with ZipFile(io.BytesIO(raw)) as z:
            for path, body in SPLIT.items():
                self.assertEqual(z.read("primary/" + path), body)
        portable = verify(raw, REV, sha(raw))
        host = "https://d123.cloudfront.net"
        site = recovery_for_site(portable, host)
        for tree, origin in ((portable, ALTERNATE), (site, host)):
            scripts = startup(tree)
            self.assertIn(origin.encode(), tree[scripts["__common"]])
            detail, fallback = json.loads(tree[scripts["entry"]])
            self.assertIn("/route-id-", detail)
            self.assertEqual(tree[fallback[1:]], b"fallback")
            url, nested = json.loads(tree[detail[1:]])
            self.assertEqual(url, origin)
            self.assertEqual(tree[nested[1:]], origin.encode())
            self.assertTrue(all("[" not in path and "+" not in path for path in tree))
        self.assertNotIn(startup(portable)["entry"], site)
        self.assertFalse(any(ALTERNATE.encode() in body for body in site.values()))

    def test_reject_invalid_split_export(self):
        for changes in (
            {COMMON: b""}, {ENTRY: b""}, {DETAIL: b""},
            {COMMON: (PRIMARY + ".invalid").encode()},
            {"index.html": SPLIT["index.html"].replace(b"defer", b'type="application/json"')},
            {"index.html": FILES["index.html"] + f'<!-- <script src="/{COMMON}"></script> -->'.encode()},
            {"index.html": f'<script src="/{COMMON}"></script>'.encode()},
            {DETAIL.replace("[id]", "route-id"): b"collision"},
            {CHUNK: b"tradeapp-test.infrastructure-040.workers.dev"},
            {DETAIL: f'"/{ENTRY}"'.encode()},
        ):
            with self.subTest(keys=list(changes)), self.assertRaises(ValueError):
                pack({**SPLIT, **changes}, REV)

    def test_brackets_only_in_generated_dynamic_routes(self):
        for path in ("[id].js", "assets/[id].js", DETAIL.replace("[id]", "[vin]"), "bad\nname.js",
                     DETAIL.replace("[id]", "../[id]"), DETAIL.replace("d"*32, "abc")):
            with self.subTest(path=path):
                with self.assertRaisesRegex(ValueError, "Unsafe asset") as caught:
                    pack({**FILES, path: b"x"}, REV)
                self.assertIn(ascii(path), str(caught.exception))

    def test_probe_checks_one_renamed_route_and_rejects_stale_bytes(self):
        host = "https://d123.cloudfront.net"
        raw = pack(SPLIT, REV)
        tree = recovery_for_site(verify(raw, REV, sha(raw)), host)
        detail, fallback = (url[1:] for url in json.loads(tree[startup(tree)["entry"]]))
        larger = DETAIL.replace("[id]", "route-id")
        tree[larger] = tree[detail] + b" "
        requested = []

        def fetch(url):
            path = url.removeprefix(host + "/")
            if "/route-" in path:
                requested.append(path)
            body = tree["index.html" if path == "login" else path]
            return body, {"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "connect-src 'self'"}

        with patch("release.fetch", side_effect=fetch):
            smoke(host, tree)
            self.assertEqual(requested, [detail])
            with self.assertRaisesRegex(ValueError, "content mismatch"):
                smoke(host, {**tree, detail: b"stale"})
            requested.clear()
            smoke(host, {p: data for p, data in tree.items() if p not in (detail, larger)})
            self.assertEqual(requested, [fallback])

    def test_deployment_probes_shared_script(self):
        def fetch(url):
            path = url.split(".net/")[1]
            body = SPLIT["index.html" if path == "login" else path]
            return (b"stale" if path == COMMON else body), {
                "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "connect-src 'self'"}

        with patch("release.fetch", side_effect=fetch), self.assertRaisesRegex(ValueError, "content mismatch"):
            smoke("https://d123.cloudfront.net", SPLIT)

    def test_recovery_viewer_gate(self):
        case = Path(__file__).with_name("site-gate.test.cjs")
        subprocess.run(["node", "--test", str(case)], check=True, timeout=15)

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

    def test_sound_assets_are_archived_and_served_as_audio(self):
        sound = "assets/assets/sounds/pop." + "e"*32 + ".wav"
        s = Vault()
        s.put_object = Mock(side_effect=lambda **kw: {"ChecksumSHA256": kw["ChecksumSHA256"]})
        raw = pack({**FILES, sound: b"RIFF"}, REV)
        stage(s, "static", "f"*64, verify(raw, REV, sha(raw)))
        types = {c.kwargs["Key"]: c.kwargs["ContentType"] for c in s.put_object.call_args_list}
        self.assertEqual(types["site/" + "f"*64 + "/" + sound], "audio/wav")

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
        _key, archive_tree = archive(s, "vault", REV, FILES)
        session = Mock()
        kv = session.create_client.return_value
        kv.describe_key_value_store.return_value = {"ETag": "before", "ItemCount": 0}
        kv.exceptions.ResourceNotFoundException = KeyError
        kv.get_key.side_effect = KeyError
        host = "d123.cloudfront.net"
        tree = recovery_for_site(archive_tree, "https://" + host)
        self.assertTrue(any(("https://" + host).encode() in body for body in tree.values()))
        self.assertTrue(all(ALTERNATE.encode() not in body and PRIMARY.encode() not in body for body in tree.values()))

        def fetch(url, origin=None):
            if url == "https://" + host + "/api/app-config":
                kv.put_key.assert_not_called()
                return b'{"latest_version":"1.0.7","min_app_version":"1.0.7"}', {}
            kv.put_key.assert_called_once()
            path = url.removeprefix("https://" + host + "/")
            return tree["index.html" if path == "login" else path], {
                "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "connect-src 'self'"}

        with patch.dict("os.environ", RELEASE=REV, WEB_HOST=host, WEB_SITE_BUCKET="site", WEB_KVS_ARN="arn"), \
                patch("release.fetch", side_effect=fetch):
            run("deploy", s, "vault", session)
        pointer = kv.put_key.call_args.kwargs["Value"]
        self.assertNotEqual(pointer, sha(s.objects[_key]))
        self.assertEqual(s.objects[f"site/{pointer}/index.html"], tree["index.html"])
        report = json.loads(s.objects["reports/deploy.json"])
        self.assertEqual(report["status"], "passed")
        self.assertEqual(report["digest"], sha(s.objects[_key]))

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

    def test_private_repository_tip_uses_the_job_token_outside_the_command_line(self):
        token = "ghs_" + "x" * 36
        with patch.dict("os.environ", GITHUB_TOKEN=token), \
                patch("release.subprocess.check_output", return_value=REV + "\trefs/heads/main\n") as call:
            require_main_tip(REV)
        argv, env = call.call_args.args[0], call.call_args.kwargs["env"]
        self.assertNotIn(token, " ".join(argv))
        self.assertEqual(env["GIT_CONFIG_KEY_0"], "http.https://github.com/.extraheader")
        self.assertEqual(env["GIT_CONFIG_VALUE_0"],
                         "AUTHORIZATION: basic " + base64.b64encode(("x-access-token:" + token).encode()).decode())

    def test_archive_reports_s3_error_and_propagates_to_the_job(self):
        vault = Vault()
        vault.bad = True
        with patch.dict("os.environ", GITHUB_SHA=REV), patch("release.collect", return_value=FILES), \
                patch("release.subprocess.check_output", return_value=REV + "\trefs/heads/main\n"), \
                self.assertRaises(ValueError):
            run("archive", vault, "vault", None)
        self.assertEqual(json.loads(vault.objects["reports/archive.json"])["status"], "failed")
