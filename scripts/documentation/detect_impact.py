"""Map changed Git paths to engineering documents; no declaration or source inventory required."""
import argparse
from common import Git, INDEX, REGISTRY, NON_SOURCE, Invalid, dump, matches, registry, non_source, exempt, owned


def detect(git, base, head):
    ancestor, changes = git.comparison(base, head)
    current = registry(git, head)
    bootstrap = REGISTRY not in git.tree(ancestor)
    previous = current if bootstrap else registry(git, ancestor)
    current_exempt = non_source(git, head)
    previous_exempt = current_exempt if bootstrap else non_source(git, ancestor)
    paths = sorted({p for c in changes for p in c["paths"]})
    required, modules = set(), set()
    for path in paths:
        for policy in (previous, current):
            for module in policy["modules"]:
                if any(matches(path, g) for g in module["globs"]):
                    required.add(module["doc"])
                    modules.add(module["id"])

    # Verify all tracked paths, not only the changed paths. A removed mapping
    # cannot leave existing code silently unowned. Test/asset classification
    # is separate; base exemptions cannot hide an unclassified new source.
    unknown = {p for p in git.tree(head)
               if not exempt(p, current_exempt) and not owned(p, current)}
    # A source deleted/renamed from base still needs its old module document.
    for path in paths:
        if path in git.tree(ancestor) and not exempt(path, previous_exempt):
            if not owned(path, previous) and not owned(path, current):
                unknown.add(path)
    old_ids = {m["id"]: m for m in previous["modules"]}
    new_modules = sorted(m["id"] for m in current["modules"] if m["id"] not in old_ids)
    new_docs = set()
    for module in current["modules"]:
        if module["id"] in new_modules or (module["id"] in old_ids and old_ids[module["id"]]["doc"] != module["doc"]):
            modules.add(module["id"])
            # Register an already-landed reference without forcing a duplicate
            # document or cosmetic edit. The source-path loop above still
            # requires a substantive update whenever its mapped code changes.
            # Only a reference absent from the actual base is a new document.
            if module["doc"] not in git.tree(ancestor):
                new_docs.add(module["doc"])
                required.add(module["doc"])
            if module["id"] in old_ids:
                required.add(old_ids[module["id"]]["doc"])
                required.add(module["doc"])
    for mid, module in old_ids.items():
        if not any(m["id"] == mid for m in current["modules"]):
            required.add(module["doc"])
            modules.add(mid)
    # Mapping removal or narrowing alone also needs the former reference.
    if not bootstrap and REGISTRY in paths:
        for mid, module in old_ids.items():
            replacement = next((m for m in current["modules"] if m["id"] == mid), None)
            if replacement and set(module["globs"]) - set(replacement["globs"]):
                required.add(module["doc"])
                modules.add(mid)
    return {"base": base, "head": head, "merge_base": ancestor, "changes": changes,
            "paths": paths, "modules": sorted(modules), "required_documents": sorted(required),
            "unknown_paths": sorted(unknown), "new_modules": new_modules,
            "new_documents": sorted(new_docs), "bootstrap": bootstrap}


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
