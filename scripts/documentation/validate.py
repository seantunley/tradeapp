"""Enforce same-PR engineering reference updates without a per-PR form."""
import argparse
from pathlib import Path
from common import Git, Invalid, SECTIONS, dump, registry
from detect_impact import detect
from quality import blocks, check_document, check_links, meaningful

BASELINE = "docs/documentation-baseline.json"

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

    # The historical debt ledger is an advisory remediation input only.
    # It must not make new module templates or evidence fields a merge gate.
    new_docs = set(report["new_documents"])
    for module in policy["modules"]:
        if module["doc"] in new_docs and module["doc"] != "docs/modules/" + module["id"] + ".md":
            errors.append("new module needs docs/modules/<id>.md: " + module["doc"])
    docs = {m["doc"] for m in policy["modules"]}
    docs.update(p for p in git.tree(head) if p.startswith(("docs/architecture/", "docs/modules/")) and p.endswith(".md"))
    docs.update(p for p in report["paths"] if p.endswith(".md") and p in git.tree(head))
    diagrams, issues, debt = [], {}, {}
    for path in sorted(docs):
        text = git.read(head, path)
        old_text = git.read(before, path, optional=True)
        engineering = path.startswith(("docs/architecture/", "docs/modules/"))
        findings = check_document(text, placeholders=engineering) + check_links(git, head, path, text)
        if not engineering and path not in {m["doc"] for m in policy["modules"]}:
            findings = [f for f in findings if f != "title"]
        if findings:
            issues[path] = findings
        # Full template checks are guidance only; publish findings, never fail
        # a PR for absent sections, evidence fields, or diagram kinds.
        if engineering and (path in new_docs or text != old_text):
            guidance = check_document(text, SECTIONS, ("component", "sequence"))
            advisory = sorted(set(guidance) - set(findings))
            if advisory:
                debt[path] = advisory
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
