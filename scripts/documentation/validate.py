"""Validate exact Git objects, emit a deterministic report and fail closed."""
import argparse
import datetime
import json
from pathlib import Path
from common import Git, INDEX, INVENTORY, REGISTRY, Invalid, SECTIONS, dump, keys, registry
from detect_impact import detect
from detect_new_modules import validate_candidates
from generate_reference import inventory
from quality import blocks, check_document, check_links, meaningful

BASELINE = "docs/documentation-baseline.json"
DECLARATIONS = "docs/documentation-changes/"


def approved(review, head, author):
    # Input supplied only by the trusted workflow, never from the head tree.
    return any(r.get("state") == "APPROVED" and r.get("commit_id") == head
               and r.get("user", {}).get("login") == "seantunley"
               and r["user"]["login"] != author for r in review)


def declaration(git, report):
    paths = [p for p in report["paths"] if p.startswith(DECLARATIONS) and p.endswith(".json")]
    if len(paths) != 1:
        raise Invalid("change exactly one PR-specific docs/documentation-changes/<issue>.json declaration")
    value = git.json(report["head"], paths[0])
    keys(value, ["schema_version", "base", "classification", "modules", "contracts", "documents",
                 "evidence", "diagrams", "candidates", "exceptions", "retirements", "architectural_decision"])
    if value["schema_version"] != 1 or value["base"] != report["merge_base"]:
        raise Invalid("declaration must bind to the exact merge base")
    if value["classification"] not in ("material", "review_required", "non_material"):
        raise Invalid("invalid impact classification")
    for field in ("contracts", "evidence", "diagrams"):
        if not isinstance(value[field], str) or len(value[field].split()) < 8:
            raise Invalid("specific explanation required: " + field)
    if not isinstance(value["architectural_decision"], bool):
        raise Invalid("architectural_decision must be boolean")
    for field in ("modules", "documents", "retirements"):
        if not isinstance(value[field], list) or not all(isinstance(x, str) for x in value[field]):
            raise Invalid("invalid declaration list: " + field)
    if not isinstance(value["candidates"], dict) or not isinstance(value["exceptions"], list):
        raise Invalid("invalid declaration mappings")
    return value


def exception_docs(value, report, reviews, author, today):
    allowed = set()
    for item in value["exceptions"]:
        keys(item, ["document", "rule", "justification", "expires", "component"])
        if value["classification"] == "material" or report["new_modules"]:
            raise Invalid("material or new-module changes cannot use routine exceptions")
        if item["document"] not in report["required_documents"] or item["component"] not in report["paths"]:
            raise Invalid("exception must identify an impacted document and exact changed component")
        if item["rule"] not in report["rules"] or item["rule"] in {"security", "persistence", "api", "governance"}:
            raise Invalid("exception cannot waive critical contract/governance controls")
        if len(item["justification"].split()) < 12:
            raise Invalid("exception justification is not specific")
        expiry = datetime.date.fromisoformat(item["expires"])
        if not today <= expiry <= today + datetime.timedelta(days=14):
            raise Invalid("exception expired or exceeds 14 days")
        if not approved(reviews, report["head"], author):
            raise Invalid("exception requires independent owner APPROVED review on exact head")
        allowed.add(item["document"])
    return allowed


def validate(git, base, head, reviews=(), author="", today=None):
    report = detect(git, base, head)
    errors = ["unmapped source: " + p for p in report["unknown_paths"]]
    policy = registry(git, head)
    value = declaration(git, report)
    if set(value["modules"]) != set(report["modules"]):
        errors.append("declaration module IDs must match detected union")
    errors += validate_candidates(report, policy, value)
    allowed = exception_docs(value, report, reviews, author, today or datetime.date.today())
    before = report["merge_base"]
    old_policy = registry(git, before) if REGISTRY in git.tree(before) else policy
    current_modules = {m["id"]: m for m in policy["modules"]}
    for previous in old_policy["modules"]:
        current = current_modules.get(previous["id"])
        if current and previous["status"] == "accepted" and current["status"] != "accepted":
            errors.append("accepted module cannot regress to baseline: " + previous["id"])
    if value["architectural_decision"] and not any(p.startswith("docs/decisions/") and p.endswith(".md") for p in report["paths"]):
        errors.append("boundary/invariant decision requires an ADR")
    removed = {p for c in report["changes"] if c["status"][0] in "DR" for p in c["paths"][:1]}
    if removed - set(value["retirements"]):
        errors.append("deleted/renamed paths require explicit retirement/migration record")
    missing, satisfied = [], []
    for path in report["required_documents"]:
        old = git.read(before, path, optional=True)
        new = git.read(head, path, optional=True)
        if not new:
            missing.append(path)
        elif path in allowed:
            continue
        elif not meaningful(old, new):
            missing.append(path)
        else:
            satisfied.append(path)
        if path not in value["documents"] and path not in allowed:
            errors.append("declare required document: " + path)
    errors += ["substantive update required: " + p for p in missing]
    for path in value["documents"]:
        if path not in report["paths"] or path not in git.tree(head):
            errors.append("declared document was not changed: " + path)
    baseline = git.json(before, BASELINE) if BASELINE in git.tree(before) else {}
    proposed = git.json(head, BASELINE) if BASELINE in git.tree(head) else {}
    if BASELINE in git.tree(before) and BASELINE not in git.tree(head):
        errors.append("baseline ledger cannot be deleted; retire individual resolved entries")
    if BASELINE in git.tree(before):
        for path, rules in proposed.items():
            if set(rules) - set(baseline.get(path, [])):
                errors.append("baseline cannot expand: " + path)
    # Bootstrap records existing gaps only: no new document may be grandfathered.
    for path in proposed:
        if path not in git.tree(before):
            errors.append("new documents cannot receive baseline exemptions: " + path)
    docs = {m["canonical_doc"] for m in policy["modules"]}
    docs.update(p for p in git.tree(head) if p.startswith("docs/architecture/") and p.endswith(".md"))
    docs.update(p for p in report["paths"] if p.endswith(".md") and p in git.tree(head))
    # Scan all canonical references for broken links after deletion/rename as well.
    diagrams, issues, debt = [], {}, {}
    for path in sorted(docs):
        text = git.read(head, path)
        modules = [m for p in (old_policy, policy) for m in p["modules"] if m["canonical_doc"] == path]
        sections = sorted({s for m in modules for s in m["required_sections"]})
        kinds = sorted({k for m in modules for k in m["required_diagrams"]})
        findings = check_document(text, sections, kinds) + check_links(git, head, path, text)
        if path == ".github/pull_request_template.md":
            findings = [f for f in findings if f != "title"]
        if path == "docs/templates/module-architecture.md" and not modules:
            findings = [f for f in findings if f != "placeholder"]
        old_text = git.read(before, path, optional=True)
        old_findings = check_document(old_text, sections, kinds) + check_links(git, before, path, old_text) if old_text else []
        permitted = set(proposed.get(path, [])) & set(old_findings)
        # Legacy missing sections are debt; touched existing sections still cannot regress.
        actual = sorted(set(findings) - permitted)
        if actual:
            issues[path] = actual
        if set(findings) & permitted:
            debt[path] = sorted(set(findings) & permitted)
        if text != old_text or path in report["required_documents"] or not baseline:
            try:
                diagrams += [{"path": path, **b} for b in blocks(text)]
            except Invalid:
                pass
    errors += [path + ": " + rule for path, rules in issues.items() for rule in rules]
    expected = inventory(git, head)
    if git.read(head, INVENTORY, optional=True) != dump(expected):
        errors.append("static source inventory drift: run generate_reference.py inventory --head <SHA>")
    old_inventory = inventory(git, before)
    contracts = sorted(p for p in set(old_inventory["files"]) | set(expected["files"])
                       if old_inventory["files"].get(p) != expected["files"].get(p))
    if contracts and not value["classification"] == "material":
        errors.append("static contract facts changed: classification must be material")
    report.update(errors=sorted(set(errors)), missing_changes=missing, satisfied=satisfied,
                  exemptions=sorted(allowed), quality=issues, baseline_debt=debt, contract_changes=contracts,
                  diagrams=diagrams, independent_review_required=True)
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=".")
    parser.add_argument("--base", required=True)
    parser.add_argument("--head", required=True)
    parser.add_argument("--output", default="documentation-report.json")
    parser.add_argument("--render-input", default="documentation-diagrams.json")
    parser.add_argument("--summary")
    parser.add_argument("--reviews")
    parser.add_argument("--review-context")
    parser.add_argument("--author", default="")
    args = parser.parse_args()
    try:
        reviews = json.loads(Path(args.reviews).read_text()) if args.reviews else []
        if args.review_context:
            context = json.loads(Path(args.review_context).read_text())
            reviews, args.author = context["reviews"], context["author"]
        result = validate(Git(args.repo), args.base, args.head, reviews, args.author)
        diagrams = result.pop("diagrams")
        Path(args.render_input).write_text(dump(diagrams), encoding="utf-8")
        result["diagrams"] = [{"path": d["path"], "block": d["block"]} for d in diagrams]
    except (Invalid, ValueError, TypeError, KeyError, UnicodeError) as exc:
        result = {"errors": [str(exc)], "base": args.base, "head": args.head}
    Path(args.output).write_text(dump(result), encoding="utf-8")
    summary = "## Documentation governance\n\n" + ("FAILED" if result["errors"] else "Automated checks passed; independent review still required")
    summary += "\n\nBase: `" + args.base + "`\nHead: `" + args.head + "`\n"
    summary += "\n".join("- " + error.replace("\n", " ") for error in result["errors"]) + "\n"
    if args.summary:
        with open(args.summary, "a", encoding="utf-8") as handle:
            handle.write(summary)
    print(summary)
    raise SystemExit(bool(result["errors"]))
