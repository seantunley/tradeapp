"""Deterministic, source-aware baseline remediation queue. No model or app execution."""
import argparse
from pathlib import Path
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=".")
    parser.add_argument("--head", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    try:
        git = Git(args.repo)
        ref = git.commit(args.head)
        queue = plan(git, ref)
        Path(args.output).write_text(dump(queue), encoding="utf-8")
        print("Baseline reference queue: " + str(len(queue)))
        for item in queue:
            print("- " + item["document"] + ": " + str(len(item["structural_gaps"])) +
                  " structural gaps; independent source review required")
    except (Invalid, OSError, ValueError, KeyError):
        raise SystemExit("Documentation remediation failed; inspect trusted runner. No raw payload emitted.")
