"""Private, one-shot development billing export. Never log connection or backup data."""
import base64
import hashlib
import http.client
import os
import re
import subprocess
import tempfile
import time
import uuid
from pathlib import Path
from urllib.parse import unquote, urlsplit

from botocore.auth import SigV4Auth
from botocore.awsrequest import AWSRequest
from botocore.credentials import Credentials
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

LIMIT = 64 * 1024 * 1024
REGION = "af-south-1"


def seal(public, bucket, path, data):
    if not 0 < len(data) <= LIMIT or public.key_size != 3072:
        raise ValueError()
    raw, iv = os.urandom(32), os.urandom(12)
    wrapped = public.encrypt(raw, padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
    aad = ("tradeapp/dev/1/" + bucket + "/" + path).encode("ascii")
    return b"TAB1" + wrapped + iv + AESGCM(raw).encrypt(iv, data, aad)


def deposit(bucket, path, body):
    if not re.fullmatch("tradeapp-dev-billing-recovery-vault-[a-z0-9]+", bucket):
        raise ValueError()
    host = bucket + ".s3." + REGION + ".amazonaws.com"
    digest = hashlib.sha256(body).digest()
    checksum = base64.b64encode(digest).decode()
    headers = {"If-None-Match": "*", "x-amz-server-side-encryption": "AES256",
               "x-amz-content-sha256": digest.hex(), "x-amz-checksum-sha256": checksum}
    request = AWSRequest(method="PUT", url="https://" + host + "/" + path, data=body, headers=headers)
    auth = Credentials(os.environ["DEPOSIT_ID"], os.environ["DEPOSIT_SECRET"])
    SigV4Auth(auth, "s3", REGION).add_auth(request)
    conn = http.client.HTTPSConnection(host, timeout=75)
    try:
        conn.request("PUT", "/" + path, body, dict(request.headers))
        result = conn.getresponse()
        if result.status != 200 or result.getheader("x-amz-checksum-sha256") != checksum:
            raise ValueError()
    finally:
        conn.close()


def capture(target, output):
    # Only the selected engine credentials reach its process. No passwords on the command line.
    env = {"PATH": "/usr/bin:/bin", "HOME": str(output.parent), "LC_ALL": "C"}
    if target == "billing":
        url = urlsplit(os.environ["BILLING_DATABASE_URL"])
        name = unquote(url.path.lstrip("/"))
        if (url.scheme not in ("postgres", "postgresql") or url.hostname != os.environ["PG_SOURCE"]
                or not url.password or not url.username or not re.fullmatch("[a-zA-Z0-9_-]+", name)):
            raise ValueError()
        env.update(PGHOST=url.hostname, PGPORT=str(url.port or 5432), PGUSER=unquote(url.username),
                   PGPASSWORD=unquote(url.password), PGDATABASE=name, PGCONNECT_TIMEOUT="12",
                   PGOPTIONS="-c timezone=UTC -c default_transaction_read_only=on -c statement_timeout=120000")
        cmd = ["pg_dump", "--no-password", "--format=custom", "--no-owner", "--no-acl",
               "--lock-wait-timeout=5s", "--file", str(output)]
        magic = b"PGDMP"
    else:
        env["REDISCLI_AUTH"] = os.environ["CACHE_PASSWORD"]
        cmd = ["redis-cli", "-h", os.environ["CACHE_SOURCE"], "-p", os.environ["CACHE_PORT"],
               "--rdb", str(output)]
        magic = b"REDIS"
    subprocess.run(cmd, env=env, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=180)
    if not 0 < output.stat().st_size <= LIMIT:
        raise ValueError()
    data = output.read_bytes()
    if not data.startswith(magic):
        raise ValueError()
    return data


def main():
    os.umask(0o077)
    bucket = os.environ["BILLING_BUCKET"]
    public = serialization.load_der_public_key(base64.b64decode(os.environ["BILLING_PUBLIC"], validate=True))
    failed = False
    for target in ("billing", "redis"):
        stage = "export"
        try:
            point = str(int(time.time())) + "-" + uuid.uuid4().hex
            path = "sealed/" + target + "/" + point
            with tempfile.TemporaryDirectory() as temp:
                data = capture(target, Path(temp) / "dump")
                stage = "seal"
                body = seal(public, bucket, path, data)
                stage = "deposit"
                deposit(bucket, path, body)
                print(target, "deposited", point, flush=True)
                del data, body
        except Exception as exc:
            failed = True
            print(target, stage, "failed", type(exc).__name__, getattr(exc, "returncode", ""), flush=True)
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
