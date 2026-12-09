"""Deterministic static facts and explicit local scaffolding; never import application code."""
import argparse
import ast
import re
import sys
from pathlib import Path
from common import Git, INVENTORY, Invalid, SECTIONS, digest, dump, safe_path


def inventory(git, ref):
    files = {}
    for path in sorted(git.tree(ref)):
        if path.startswith("backend/") and path.endswith(".py") and "/tests/" not in path and "/tests_docstore/" not in path:
            try:
                tree = ast.parse(git.read(ref, path), filename=path)
            except SyntaxError as exc:
                raise Invalid("static parse failed: " + path) from exc
            env, collections, routes, models, jobs, unknown = [], set(), [], [], [], 0
            parents = {child: parent for parent in ast.walk(tree) for child in ast.iter_child_nodes(parent)}
            for node in ast.walk(tree):
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    decorators = [d for d in node.decorator_list if isinstance(d, ast.Call)
                                  and isinstance(d.func, ast.Attribute) and d.func.attr in
                                  {"get", "post", "put", "patch", "delete", "head", "options", "api_route"}]
                    if decorators:
                        # Body excluded; dependencies/defaults/return annotations included.
                        contract = ast.dump(node.args) + str(ast.dump(node.returns) if node.returns else "")
                        routes.append({"symbol": node.name, "contract_sha256": digest(contract + "".join(ast.dump(d) for d in decorators))})
                if isinstance(node, ast.ClassDef) and any("BaseModel" in ast.unparse(b) for b in node.bases):
                    models.append({"symbol": node.name, "definition_sha256": digest(ast.dump(node))})
                if isinstance(node, ast.Call):
                    name = ast.unparse(node.func)
                    if name in ("os.getenv", "os.environ.get", "environ.get", "getenv"):
                        if node.args and isinstance(node.args[0], ast.Constant) and isinstance(node.args[0].value, str):
                            expression = node
                            while expression in parents and isinstance(parents[expression], ast.expr):
                                expression = parents[expression]
                            env.append({"name": node.args[0].value,
                                        "default_sha256": digest(ast.dump(expression))})
                        else:
                            unknown += 1
                    if name.endswith(("create_index", "create_indexes", "include_router", "add_job", "create_task", "register_job")):
                        jobs.append({"kind": name.split(".")[-1], "contract_sha256": digest(ast.dump(node))})
                if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and node.value.id == "db":
                    collections.add(node.attr)
                if isinstance(node, ast.Subscript) and isinstance(node.value, ast.Name) and node.value.id == "db":
                    if isinstance(node.slice, ast.Constant) and isinstance(node.slice.value, str):
                        collections.add(node.slice.value)
                    else:
                        unknown += 1
            fact = {"environment": sorted(env, key=lambda x: (x["name"], x["default_sha256"])),
                    "db_access_names": sorted(collections), "route_contracts": sorted(routes, key=lambda x: x["symbol"]),
                    "models": sorted(models, key=lambda x: x["symbol"]),
                    "registrations": sorted(jobs, key=lambda x: (x["kind"], x["contract_sha256"])),
                    "dynamic_manual_review": unknown}
            if env or collections or routes or models or jobs or unknown:
                files[path] = fact
            if any(part in path for part in ("/docstore/", "/models/", "indexes.py")):
                files.setdefault(path, fact)["schema_source_sha256"] = digest(ast.dump(tree))
        elif path.startswith("backend/") and path.endswith(".sql"):
            files[path] = {"schema_source_sha256": digest(git.read(ref, path))}
        elif path.startswith("mobile/") and path.endswith((".ts", ".tsx", ".js", ".mjs")) and "/__tests__/" not in path:
            names = sorted(set(re.findall(r"process\.env\.([A-Z][A-Z0-9_]+)", git.read(ref, path))))
            if names:
                files[path] = {"lexical_environment_names": names, "evidence": "lexical-only; dynamic names need review"}
    return {"schema_version": 1, "evidence": "static source only; not runtime or authorization certification",
            "canonical_api_reference": "API_REFERENCE.md", "files": files}


def scaffold(root, module_id, sources):
    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", module_id):
        raise Invalid("invalid module id")
    for source in sources:
        safe_path(source)
        candidate = (root / source).resolve()
        if not candidate.is_relative_to(root.resolve()) or not candidate.is_file():
            raise Invalid("source must exist inside repository")
    path = root / "docs" / "modules" / (module_id + ".md")
    if not path.parent.resolve().is_relative_to(root.resolve()):
        raise Invalid("module directory escapes repository")
    path.parent.mkdir(parents=True, exist_ok=True)
    text = "# " + module_id + "\n\nEvidence: proposed; incomplete scaffold, not accepted.\n\n"
    text += "\n".join(f"Source: [{p}](../../{p})" for p in sorted(set(sources))) + "\n\n"
    for section in SECTIONS:
        text += "## " + section + "\n\nFILL_ME: Explain the actual module-specific contract and evidence.\n\n"
        if section == "Architecture":
            text += "```mermaid\nflowchart TD\n  Caller --> Module\n  Module --> Dependency\n```\n\n"
            text += "```mermaid\nsequenceDiagram\n  Caller->>Module: FILL_ME actual entrypoint\n  Module-->>Caller: FILL_ME result or failure\n```\n\n"
    with path.open("x", encoding="utf-8", newline="\n") as handle:
        handle.write(text)
    return {"document": path.relative_to(root).as_posix(), "source_globs": sorted(set(sources)),
            "next": "Complete all sections; add accepted module registry entry, index link and PR declaration. No registry changes were made."}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=".")
    sub = parser.add_subparsers(dest="command", required=True)
    inv = sub.add_parser("inventory")
    inv.add_argument("--head", required=True)
    inv.add_argument("--check", action="store_true")
    mod = sub.add_parser("module")
    mod.add_argument("--id", required=True)
    mod.add_argument("--source", action="append", required=True)
    args = parser.parse_args()
    try:
        if args.command == "module":
            print(dump(scaffold(Path(args.repo), args.id, args.source)))
        else:
            if sys.version_info[:3] != (3, 12, 10):
                raise Invalid("inventory CLI requires Python 3.12.10; AST serialization varies between versions")
            git = Git(args.repo)
            git.commit(args.head)
            output = dump(inventory(git, args.head))
            target = Path(args.repo) / INVENTORY
            if args.check:
                if git.read(args.head, INVENTORY) != output:
                    raise Invalid("source inventory drift; regenerate inventory for the exact source commit")
                print("Static source inventory is current")
            else:
                if not target.resolve().is_relative_to(Path(args.repo).resolve()):
                    raise Invalid("inventory target escapes repository")
                target.write_text(output, encoding="utf-8", newline="\n")
    except (Invalid, FileExistsError) as exc:
        parser.exit(1, str(exc) + "\n")
