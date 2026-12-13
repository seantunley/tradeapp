"""Offline, allowlisted provider comparison. No provider writes or raw exports/logs."""
import argparse
import datetime
import json
import re
from pathlib import Path
from common import Invalid, digest, dump

# Reject unknown values even under known keys: a credential placed in 'region' must not leak.
FIELDS = {
    "cloudflare": {"source_fingerprint": "sha", "compatibility_date": "date", "observability": "bool", "traffic_percent": "percent"},
    "r2": {"jurisdiction": {"eu", "default", "fedramp"}, "public_access": "bool", "lifecycle_enabled": "bool", "lock_enabled": "bool"},
    "railway": {"revision": "sha", "replicas": "count", "health_timeout_seconds": "count", "cpu_limit": "count", "memory_mb": "count"},
    "vercel": {"revision": "sha", "deployment_protection": "bool", "node_major": "count"},
    "neon": {"postgres_major": "count", "min_cu": "count", "max_cu": "count", "suspend_seconds": "count", "recovery_seconds": "count"},
    "github": {"required_check": "bool", "codeowner_review": "bool", "dismiss_stale": "bool", "last_push_approval": "bool", "bypass_actors": "count"},
}


def valid(value, kind):
    if isinstance(kind, set):
        return isinstance(value, str) and value in kind
    if kind == "bool":
        return type(value) is bool
    if kind in ("count", "percent"):
        return type(value) in (int, float) and 0 <= value <= (100 if kind == "percent" else 10_000_000)
    if kind == "sha":
        return isinstance(value, str) and bool(re.fullmatch(r"[a-f0-9]{40}|[a-f0-9]{64}", value))
    if kind == "date":
        try:
            return isinstance(value, str) and datetime.date.fromisoformat(value).isoformat() == value
        except ValueError:
            return False
    return False


def normalize(payload):
    if not isinstance(payload, dict):
        raise Invalid("provider snapshot must be an object")
    result = {}
    for provider, fields in FIELDS.items():
        entry = payload.get(provider, {})
        if not isinstance(entry, dict):
            entry = {}
        status = entry.get("status", "unavailable")
        if status not in {"observed", "unavailable", "partial", "not_applicable"}:
            status = "unavailable"
        date = entry.get("observed_at")
        data = entry.get("fields", {})
        if not isinstance(data, dict):
            data = {}
        safe = {key: data[key] for key, kind in fields.items() if key in data and valid(data[key], kind)}
        # Applicability cannot be inferred from a failure or an author-provided string.
        if status == "not_applicable":
            status = "partial"
        if status == "observed" and (set(safe) != set(fields) or not valid(date, "date")):
            status = "partial"
        result[provider] = {"status": status, "fields": safe,
                            "observed_at": date if valid(date, "date") else None}
    return result


def compare(previous, current, today=None, max_age_days=8):
    today = today or datetime.date.today()
    before, after = normalize(previous), normalize(current)
    findings = []
    for provider, entry in after.items():
        fresh = entry["observed_at"] and 0 <= (today - datetime.date.fromisoformat(entry["observed_at"])).days <= max_age_days
        status = entry["status"]
        if status != "observed" or not fresh:
            findings.append({"fingerprint": digest(provider + ":visibility"), "provider": provider,
                             "status": "unavailable" if status == "unavailable" else "partial",
                             "severity": "visibility", "owner": "@seantunley", "field": "inspection",
                             "action": "Obtain a fresh scoped observation; do not infer deletion or health."})
            continue
        for field in FIELDS[provider]:
            known = before[provider]["fields"].get(field) if before[provider]["status"] == "observed" else None
            status = "match" if known == entry["fields"][field] else "drift"
            findings.append({"fingerprint": digest(provider + ":" + field), "provider": provider,
                             "field": field, "status": status, "severity": "review" if status == "drift" else "none",
                             "owner": "@seantunley", "evidence_date": entry["observed_at"],
                             "action": "Review canonical snapshot and affected document." if status == "drift" else "Verified comparison."})
    return {"schema_version": 1, "findings": sorted(findings, key=lambda x: x["fingerprint"]),
            "healthy": all(f["status"] == "match" for f in findings),
            "mode": "offline comparison; no provider requests or issue mutations"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", required=True)
    parser.add_argument("--current")
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    try:
        previous = json.loads(Path(args.previous).read_text())
        current = json.loads(Path(args.current).read_text()) if args.current else {}
        result = compare(previous, current)
        Path(args.output).write_text(dump(result), encoding="utf-8")
        print("Provider comparisons: " + str(len(result["findings"])) + "; healthy: " + str(result["healthy"]))
        raise SystemExit(0 if result["healthy"] else 2)
    except (ValueError, OSError):
        parser.exit(1, "Cannot read/normalize snapshot; visibility unavailable. No raw payload emitted.\n")
