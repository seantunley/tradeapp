"""Conservative union of base and head policy: removing a rule cannot remove impact."""
import argparse
from common import Git, INDEX, REGISTRY, Invalid, dump, matches, registry
from generate_reference import inventory


def detect(git, base, head):
    ancestor, changes = git.comparison(base, head)
    current = registry(git, head)
    previous = registry(git, ancestor) if REGISTRY in git.tree(ancestor) else current
    paths = sorted({p for change in changes for p in change["paths"]})
    required, modules, rules, unknown = set(), set(), set(), []
    for path in paths:
        mapped = False
        for policy in (previous, current):
            for module in policy["modules"]:
                if any(matches(path, g) for g in module["source_globs"]):
                    mapped = True
                    modules.add(module["id"])
                    required.add(module["canonical_doc"])
            for rule in policy["impact_rules"]:
                if any(matches(path, g) for g in rule["globs"]):
                    rules.add(rule["id"])
                    required.update(rule["required_docs"])
        documentation = path.endswith(".md") or path.startswith("docs/")
        if not mapped and not documentation and path not in previous["non_material_paths"]:
            unknown.append(path)
    previous_ids = {m["id"] for m in previous["modules"]}
    new_modules = sorted(m["id"] for m in current["modules"] if m["id"] not in previous_ids)
    if new_modules:
        required.update([REGISTRY, INDEX])
    # Facts catch changed contracts inside an existing file, including an env name
    # outside the central config module. Only domains present in this registry apply.
    old_facts, new_facts = inventory(git, ancestor)["files"], inventory(git, head)["files"]
    fact_domains = {"environment": "configuration", "lexical_environment_names": "configuration",
                    "route_contracts": "api", "models": "persistence", "db_access_names": "persistence",
                    "schema_source_sha256": "persistence",
                    "registrations": "jobs"}
    for path in sorted(set(old_facts) | set(new_facts)):
        old, new = old_facts.get(path, {}), new_facts.get(path, {})
        for field, domain in fact_domains.items():
            if old.get(field) != new.get(field):
                for policy in (previous, current):
                    for rule in policy["impact_rules"]:
                        if rule["id"] == domain:
                            rules.add(domain)
                            required.update(rule["required_docs"])
    candidates = []
    for change in changes:
        if change["status"][0] in "ARCT":
            for path in change["paths"]:
                if any(path.startswith(r + "/") for r in current["discovery_roots"]):
                    candidates.append(path)
    return {"base": base, "head": head, "merge_base": ancestor, "changes": changes,
            "paths": paths, "modules": sorted(modules), "rules": sorted(rules),
            "required_documents": sorted(required), "unknown_paths": unknown,
            "new_modules": new_modules, "module_candidates": sorted(set(candidates))}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=".")
    parser.add_argument("--base", required=True)
    parser.add_argument("--head", required=True)
    args = parser.parse_args()
    try:
        print(dump(detect(Git(args.repo), args.base, args.head)), end="")
    except Invalid as exc:
        parser.exit(1, str(exc) + "\n")
