"""Enforce same-PR engineering reference updates without a per-PR form."""
import argparse
from pathlib import Path
from common import Git, INDEX, REGISTRY, NON_SOURCE, Invalid, SECTIONS, dump, registry
from detect_impact import detect
from quality import blocks, check_document, check_links, meaningful

BASELINE = "docs/documentation-baseline.json"

# These legacy references previously required both diagram kinds. Other
# historical references retain their existing diagrams; new modules require
# component and sequence diagrams in the same dedicated reference.
LEGACY_SEQUENCE = {
    "frontend-architecture", "tenancy-architecture", "security-architecture",
    "data-governance", "operations-control-centre", "workflow-architecture",
    "integrations-architecture", "reporting-architecture"
}


def ledger(git, ref, optional=False):
    if BASELINE not in git.tree(ref):
        if optional:
            return {}
        raise Invalid("missing baseline debt ledger")
    data = git.json(ref, BASELINE)
    if not isinstance(data, dict):
        raise Invalid("invalid baseline debt ledger")
    for path, rules in data.items():
        if not path.startswith("docs/architecture/") or not path.endswith(".md"):
            raise Invalid("invalid historical baseline path")
        if not isinstance(rules, list) or any(
                not isinstance(rule, str) or not (rule.startswith("section:") or
                rule.startswith("diagram-kind:") or rule in {"evidence-status", "source-sha", "source-links"})
                for rule in rules):
            raise Invalid("baseline cannot waive links, placeholders or diagram safety")
    return data


def validate(git, base, head):
    report = detect(git, base, head)
    before = report["merge_base"]
    policy = registry(git, head)
    errors = ["unmapped source: " + p for p in report["unknown_paths"]]
    missing, satisfied = [], []
    for path in report["required_documents"]:
        old = git.read(before, path, optional=True)
        new = git.read(head, path, optional=True)
        if not new or not meaningful(old, new):
            missing.append(path)
        else:
            satisfied.append(path)
    errors += ["substantive update required: " + p for p in missing]

    previous = ledger(git, before, optional=report["bootstrap"])
    proposed = ledger(git, head)
    if not report["bootstrap"]:
        for path, rules in proposed.items():
            if path not in previous or set(rules) - set(previous[path]):
                errors.append("baseline cannot expand: " + path)
        # Retain an empty entry once a historical reference is fully remediated
        # so later changes remain subject to the full structural standard.
        for path in previous:
            if path not in proposed:
                errors.append("retain historical baseline key with an empty list after remediation: " + path)
    for path in proposed:
        if path not in git.tree(before):
            errors.append("new documents cannot receive baseline exemptions: " + path)

    new_docs = set(report["new_documents"])
    for path in new_docs:
        if not path.startswith("docs/modules/"):
            errors.append("new module needs a dedicated docs/modules reference: " + path)
        if path in proposed:
            errors.append("new module cannot inherit baseline exemptions: " + path)
    docs = {m["doc"] for m in policy["modules"]}
    docs.update(p for p in git.tree(head) if p.startswith(("docs/architecture/", "docs/modules/")) and p.endswith(".md"))
    docs.update(p for p in report["paths"] if p.endswith(".md") and p in git.tree(head))
    diagrams, issues, debt = [], {}, {}
    for path in sorted(docs):
        text = git.read(head, path)
        old_text = git.read(before, path, optional=True)
        strict = path in proposed or path in previous or path.startswith("docs/modules/") or path in new_docs
        sections = SECTIONS if strict else ()
        kinds = ("component", "sequence") if path.startswith("docs/modules/") or path in new_docs or (
            strict and Path(path).stem in LEGACY_SEQUENCE) else ()
        findings = check_document(text, sections, kinds) + check_links(git, head, path, text)
        if path == ".github/pull_request_template.md":
            findings = [f for f in findings if f != "title"]
        if path == "docs/templates/module-architecture.md":
            findings = [f for f in findings if f != "placeholder"]
        old_findings = check_document(old_text, sections, kinds) if old_text else []
        permitted = set(proposed.get(path, [])) & set(old_findings)
        actual = sorted(set(findings) - permitted)
        if actual:
            issues[path] = actual
        if set(findings) & permitted:
            debt[path] = sorted(set(findings) & permitted)
        if text != old_text:
            try:
                diagrams += [{"path": path, **block} for block in blocks(text)]
            except Invalid:
                pass  # check_document already records the invalid fence
    errors += [path + ": " + rule for path, rules in issues.items() for rule in rules]
    report.update(errors=sorted(set(errors)), missing_changes=missing, satisfied=satisfied,
                  quality=issues, baseline_debt=debt, diagrams=diagrams,
                  independent_review_required=True)
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=".")
    parser.add_argument("--base", required=True)
    parser.add_argument("--head", required=True)
    parser.add_argument("--output", default="documentation-report.json")
    parser.add_argument("--render-input", default="documentation-diagrams.json")
    parser.add_argument("--summary")
    args = parser.parse_args()
    try:
        result = validate(Git(args.repo), args.base, args.head)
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
