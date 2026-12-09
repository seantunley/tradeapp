"""Deterministic, source-aware baseline remediation queue. No model or app execution."""
import argparse
import json
import os
from pathlib import Path
import urllib.request
from common import Git, Invalid, registry, digest, dump, matches, SECTIONS
from quality import check_document, check_links

BASELINE = "docs/documentation-baseline.json"
REPO = "seantunley/tradeapp"
MARKER = "<!-- tradeapp-doc-debt:"


def plan(git, ref):
    policy = registry(git, ref)
    ledger = git.json(ref, BASELINE)
    grouped = {}
    for module in policy["modules"]:
        if module["status"] == "baseline":
            grouped.setdefault(module["canonical_doc"], []).append(module)
    queue = []
    for path, modules in sorted(grouped.items()):
        text = git.read(ref, path)
        sections = sorted(set(SECTIONS) | {s for m in modules for s in m["required_sections"]})
        kinds = sorted({"component", "sequence"} | {k for m in modules for k in m["required_diagrams"]})
        gaps = sorted(set(check_document(text, sections, kinds) + check_links(git, ref, path, text)))
        source_paths = sorted(p for p in git.tree(ref) if any(
            matches(p, glob) for m in modules for glob in m["source_globs"]))
        queue.append({"id": digest(path), "document": path, "modules": sorted(m["id"] for m in modules),
                      "source_sha": ref, "source_paths": source_paths, "structural_gaps": gaps,
                      "recorded_baseline": ledger.get(path, []),
                      "semantic_review": "required; automated structure is not evidence of technical accuracy"})
    return sorted(queue, key=lambda x: (-len(x["structural_gaps"]), x["document"]))


def issue_body(item):
    sources = item["source_paths"]
    return "\n".join([
        MARKER + item["id"] + " -->",
        "## Source-depth documentation remediation",
        "Canonical reference: `" + item["document"] + "`",
        "Inspected commit: `" + item["source_sha"] + "`",
        "Baseline module IDs: " + ", ".join(item["modules"]),
        "",
        "Structural findings: " + (", ".join(item["structural_gaps"]) or "none; independent semantic review still required"),
        "",
        "Owned source paths (first 60 of " + str(len(sources)) + "; use registry for full inventory):",
        *["- `" + p + "`" for p in sources[:60]],
        "",
        "### Required work for the agent/reviewer",
        "- Read the current source for all registered capabilities, not only the existing prose.",
        "- Complete actual files/functions, execution order, fields/types/indexes, API payloads/errors, variables/defaults/ranges, security, performance, failure/recovery and monitoring contracts.",
        "- Render accurate component and sequence diagrams; add state, ER and recovery diagrams where relevant.",
        "- Distinguish source evidence, provider observations, tests, unknowns and proposals. Never invent deployed settings or run paid/vendor/customer operations.",
        "- Split large references into dedicated module documents where ownership warrants it. Update registry and index.",
        "- Record source SHA, test evidence, remaining unknowns and specific review scope for every promoted module. Remove its resolved baseline exemptions; independently review exact head and retain all existing controls.",
        "- No automatic acceptance or closure. Close only after reviewed remediation merges; no cosmetic heading-only upgrades.",
        "",
        "Generated from trusted main; this is a work queue, not a semantic review or compliance certificate."
    ])


def request(path, token, method="GET", body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request("https://api.github.com/repos/" + REPO + path, data=data, method=method,
        headers={"Authorization":"Bearer " + token, "Accept":"application/vnd.github+json",
                 "Content-Type":"application/json", "User-Agent":"TradeAPP-documentation-remediation"})
    with urllib.request.urlopen(req, timeout=20) as response:
        return json.load(response)


def publish(queue, token, limit=3):
    if os.environ.get("GITHUB_REPOSITORY") != REPO or os.environ.get("GITHUB_REF") != "refs/heads/main" or os.environ.get("GITHUB_EVENT_NAME") not in ("schedule", "workflow_dispatch"):
        raise Invalid("issue publication restricted to trusted main schedule/manual workflow")
    if not token or not 1 <= limit <= 3:
        raise Invalid("missing token or invalid bounded publication limit")
    existing = {}
    for page in range(1, 101):
        rows = request("/issues?state=all&per_page=100&page=" + str(page), token)
        if not isinstance(rows, list):
            raise Invalid("invalid issue listing")
        for row in rows:
            if row.get("pull_request"):
                continue
            body = row.get("body") or ""
            for item in queue:
                if MARKER + item["id"] + " -->" in body:
                    existing[item["id"]] = {"number":row["number"], "state":row["state"]}
        if len(rows) < 100:
            break
    else:
        raise Invalid("issue pagination exceeded safe bound; no publication")
    created = []
    for item in queue:
        if item["id"] in existing or len(created) >= limit:
            continue
        row = request("/issues", token, "POST", {"title":"Documentation remediation: " + Path(item["document"]).stem,
                                                "body":issue_body(item)})
        created.append(row["number"])
    return {"created":created, "existing":len(existing),
            "closed_but_still_baseline":[v["number"] for v in existing.values() if v["state"] == "closed"],
            "remaining":len(queue)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=".")
    parser.add_argument("--head", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--publish", action="store_true")
    args = parser.parse_args()
    try:
        git = Git(args.repo)
        ref = git.commit(args.head)
        queue = plan(git, ref)
        Path(args.output).write_text(dump(queue), encoding="utf-8")
        print("Baseline reference queue: " + str(len(queue)))
        if args.publish:
            if git.run("rev-parse", "HEAD").decode().strip() != ref:
                raise Invalid("publication requires exact checked-out main revision")
            print(dump(publish(queue, os.environ.get("GH_TOKEN", ""))))
    except (Invalid, OSError, ValueError, KeyError):
        raise SystemExit("Documentation remediation failed; inspect trusted runner. No raw payload emitted.")
