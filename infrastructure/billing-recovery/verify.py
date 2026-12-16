"""Fresh development copies only. Restore each archive in a disposable, disconnected engine."""
import hashlib
import json
import os
import re
import subprocess
import time
import uuid
from contextlib import contextmanager

from cryptography.hazmat.primitives.ciphers.aead import AESGCM


def require(ok):
    if not ok:
        raise ValueError("invalid evidence")


def decrypt(kms, key, bucket, path, body):
    require(body.startswith(b"TAB1") and 416 < len(body) <= 64 * 1024 * 1024 + 416)
    raw = kms.decrypt(KeyId=key, CiphertextBlob=body[4:388], EncryptionAlgorithm="RSAES_OAEP_SHA_256")["Plaintext"]
    aad = ("tradeapp/dev/1/" + bucket + "/" + path).encode("ascii")
    return AESGCM(raw).decrypt(body[388:400], body[400:], aad)


def docker(*args, data=None, timeout=120):
    return subprocess.run(["docker", *args], input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          timeout=timeout, check=True).stdout


def prepare(target):
    repository, variable = {
        "billing": ("getlago/postgres-partman", "POSTGRES_DIGEST"),
        "redis": ("redis", "REDIS_DIGEST"),
    }[target]
    digest = os.environ[variable]
    require(re.fullmatch(r"sha256:[0-9a-f]{64}", digest))
    image = repository + "@" + digest
    docker("pull", image, timeout=175)
    return image


@contextmanager
def engine(image, user):
    name = "check-" + uuid.uuid4().hex
    try:
        options = ("--env", "PGOPTIONS=-c timezone=UTC") if user == "postgres" else ()
        docker("run", "--pull=never", "-d", "--name", name, "--user", user, *options,
               "--network", "none", "--cap-drop", "ALL",
               "--security-opt", "no-new-privileges", "--memory", "2g", "--pids-limit", "128",
               "--entrypoint", "sleep", image, "600")

        def run(*args, data=None):
            return docker("exec", "-i", name, *args, data=data)
        yield run
    finally:
        docker("rm", "--force", "--volumes", name)


def table_proof(sql):
    # Compare every COPY section as a multiset, without logging names, content or hashes.
    tables, current, records = {}, None, []
    for line in sql.split(b"\n"):
        if current is None:
            if line.startswith(b"COPY ") and line.endswith(b" FROM stdin;"):
                require(line not in tables)
                current, records = line, []
        elif line == b"\\.":
            tables[current] = len(records), hashlib.sha256(b"".join(sorted(records))).digest()
            current = None
        else:
            records.append(hashlib.sha256(line).digest())
    require(current is None and tables)
    return tables


def postgres(data, image):
    require(data.startswith(b"PGDMP"))
    with engine(image, "postgres") as run:
        run("initdb", "-D", "/tmp/pg", "--no-locale", "-E", "UTF8", "-U", "postgres",
            "--auth-local=trust", "--auth-host=reject")
        run("pg_ctl", "-D", "/tmp/pg", "-l", "/tmp/pg.log", "-o", "-k /tmp -c listen_addresses=''", "-w", "start")
        conn = ("-h", "/tmp", "-U", "postgres", "-d", "postgres")
        run("sh", "-ec", "umask 077; cat > /tmp/dump", data=data)
        before = table_proof(run("pg_restore", "--data-only", "--no-owner", "--no-acl", "-f", "-", "/tmp/dump"))
        run("pg_restore", *conn, "--no-acl", "--no-owner", "--exit-on-error", "--single-transaction", "/tmp/dump")
        check = run("psql", *conn, "-XAt", "-v", "ON_ERROR_STOP=1", "-c",
                    "SELECT count(*) FROM public.schema_migrations; SELECT count(*) FROM public.organizations;")
        migrations, organizations = map(int, check.splitlines())
        require(migrations > 0 and organizations >= 0)
        after = table_proof(run("pg_dump", *conn, "--data-only", "--no-owner", "--no-acl"))
        require(before == after)
        return {"tables": len(after), "rows": sum(t[0] for t in after.values())}


def redis(data, image):
    require(data.startswith(b"REDIS"))
    with engine(image, "redis") as run:
        run("sh", "-ec", "umask 077; cat > /tmp/dump.rdb", data=data)
        check = run("redis-check-rdb", "/tmp/dump.rdb")
        require(b"Checksum OK" in check)
        keys = int(re.search(rb"(\d+) keys read", check).group(1))
        run("redis-server", "--dir", "/tmp", "--dbfilename", "dump.rdb", "--port", "0", "--unixsocket",
            "/tmp/check.sock", "--appendonly", "no", "--save", "", "--daemonize", "yes", "--logfile", "/tmp/log")
        for _ in range(60):
            try:
                state = run("redis-cli", "-s", "/tmp/check.sock", "--raw", "INFO", "persistence")
                fields = dict(line.split(b":", 1) for line in state.splitlines() if b":" in line)
                if fields.get(b"loading") == b"0":
                    loaded = int(fields[b"rdb_last_load_keys_loaded"])
                    expired = int(fields[b"rdb_last_load_keys_expired"])
                    require(loaded + expired == keys)
                    require(run("redis-cli", "-s", "/tmp/check.sock", "PING").strip() == b"PONG")
                    return {"loaded": loaded, "expired": expired}
            except subprocess.CalledProcessError:
                pass
            time.sleep(0.5)
        raise TimeoutError()


def newest(s3, bucket, target):
    prefix = "sealed/" + target + "/"
    page = s3.list_objects_v2(Bucket=bucket, Prefix=prefix)
    require(not page.get("IsTruncated"))
    item = max(page.get("Contents", []), key=lambda v: v["LastModified"])
    run = item["Key"][len(prefix):]
    require(re.fullmatch(r"[0-9]{10}-[0-9a-f]{32}", run))
    copied = int(item["LastModified"].timestamp())
    require(0 <= int(time.time()) - copied <= 6 * 3600 and 0 <= copied - int(run[:10]) <= 600)
    require(416 < item["Size"] <= 64 * 1024 * 1024 + 416)
    return item["Key"], run, copied


def verify(s3, kms, target, restore):
    bucket = os.environ["BILLING_BUCKET"]
    report = {"version": 1, "target": target, "status": "failed", "stage": "inventory"}
    try:
        path, point, copied = newest(s3, bucket, target)
        report.update(point=point, copied=copied, stage="prepare", status="unavailable")
        image = prepare(target)
        report.update(stage="decrypt", status="failed")
        response = s3.get_object(Bucket=bucket, Key=path)
        require(response["ContentLength"] <= 64 * 1024 * 1024 + 416)
        data = decrypt(kms, os.environ["BILLING_KEY"], bucket, path, response["Body"].read())
        report.update(stage="restore")
        stats = restore(data, image)
        report.update(status="passed", stage="verified", **stats)
    except Exception as exc:
        print(target, report["stage"], type(exc).__name__, getattr(exc, "returncode", ""), flush=True)
        if isinstance(exc, subprocess.CalledProcessError):
            # Never print command arguments, command output or database contents.
            program = exc.cmd[4] if exc.cmd[1] == "exec" else exc.cmd[1]
            print("Engine operation", program, flush=True)
    report["at"] = int(time.time())
    s3.put_object(Bucket=os.environ["REPORT_BUCKET"], Key="state/" + target + "-offsite.json",
                  ServerSideEncryption="AES256", Body=json.dumps(report).encode(), ContentType="application/json")
    print("Development restore", json.dumps(report), flush=True)
    return report["status"] == "passed"


def main():
    import boto3
    s3 = boto3.client("s3", region_name="af-south-1")
    kms = boto3.client("kms", region_name="af-south-1")
    results = []
    for target, restore in (("billing", postgres), ("redis", redis)):
        try:
            results.append(verify(s3, kms, target, restore))
        except Exception as exc:
            print(target, "report error", type(exc).__name__, flush=True)
            results.append(False)
    return int(not all(results))


if __name__ == "__main__":
    raise SystemExit(main())
