"""Git-object-only input boundary for documentation checks (no application imports)."""
import hashlib
import json
import posixpath
import re
import subprocess
from pathlib import PurePosixPath

REGISTRY = "docs/documentation-registry.json"
INDEX = "docs/architecture/technical-reference.md"
INVENTORY = "docs/architecture/source-inventory.json"
SECTIONS = ["Identity and scope", "Architecture", "Implementation", "Data model",
            "API and events", "Configuration", "Security and privacy", "Performance and scale",
            "Reliability and failure", "Monitoring and operations", "Deployment and recovery",
            "Testing", "Known limitations and decisions", "Revision history"]


class Invalid(ValueError):
    pass


def dump(value):
    return json.dumps(value, indent=2, sort_keys=True, ensure_ascii=True) + "\n"


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def safe_path(path, pattern=False):
    if not isinstance(path, str) or not path or "\\" in path or "\x00" in path:
        raise Invalid("invalid repository path")
    p = PurePosixPath(path)
    if p.is_absolute() or any(x in (".", "..", "") for x in path.split("/")):
        raise Invalid("path must be repository-relative without traversal")
    # Brackets are literal (Expo routes use [id].tsx), never shell character classes.
    if pattern and (any(c in path for c in "?{}!") or "***" in path or path in ("*", "**")):
        raise Invalid("unsupported or unbounded glob; use literal, * segment or ** subtree")
    if pattern and any("**" in segment and segment != "**" for segment in path.split("/")):
        raise Invalid("** must occupy a complete subtree segment")
    return path


def matches(path, pattern):
    safe_path(pattern, pattern=True)
    # Unlike fnmatch, * never crosses a slash; ** can. Full-path matches only.
    regex = re.escape(pattern).replace(r"\*\*", ".*").replace(r"\*", "[^/]*")
    return re.fullmatch(regex, path) is not None


def keys(obj, required, optional=()):
    if not isinstance(obj, dict) or set(obj) - set(required) - set(optional) or set(required) - set(obj):
        raise Invalid("invalid schema keys; expected " + ", ".join(sorted(required)))


class Git:
    def __init__(self, root):
        self.root = str(root)
        self.cache = {}
        self.blobs = {}

    def run(self, *args):
        result = subprocess.run(["git", "-C", self.root, *args], capture_output=True, timeout=60)
        if result.returncode:
            raise Invalid("Git comparison failed; fetch complete base/head history and verify commit IDs")
        return result.stdout

    def commit(self, ref):
        if not re.fullmatch(r"[a-fA-F0-9]{40}", ref):
            raise Invalid("base and head must be exact 40-character commit SHAs")
        return self.run("rev-parse", "--verify", ref + "^{commit}").decode().strip()

    def tree(self, ref):
        if ref not in self.cache:
            entries = {}
            for entry in self.run("ls-tree", "-rz", "--full-tree", ref).split(b"\0"):
                if entry:
                    meta, path = entry.split(b"\t", 1)
                    mode, kind, sha = meta.decode().split()
                    entries[path.decode("utf-8")] = (mode, kind, sha)
            self.cache[ref] = entries
        return self.cache[ref]

    def read(self, ref, path, optional=False):
        safe_path(path)
        entry = self.tree(ref).get(path)
        if not entry:
            if optional:
                return ""
            raise Invalid("missing tracked file: " + path)
        if entry[0] not in ("100644", "100755") or entry[1] != "blob":
            raise Invalid("symlink/submodule refused: " + path)
        if entry[2] in self.blobs:
            return self.blobs[entry[2]]
        size = int(self.run("cat-file", "-s", entry[2]))
        if size > 8_000_000:
            raise Invalid("documentation input exceeds 8 MB: " + path)
        self.blobs[entry[2]] = self.run("cat-file", "blob", entry[2]).decode("utf-8")
        return self.blobs[entry[2]]

    def json(self, ref, path):
        try:
            return json.loads(self.read(ref, path))
        except (ValueError, UnicodeError) as exc:
            raise Invalid("invalid JSON: " + path) from exc

    def comparison(self, base, head):
        self.commit(base)
        self.commit(head)
        bases = self.run("merge-base", "--all", base, head).decode().splitlines()
        if len(bases) != 1:
            raise Invalid("missing or ambiguous merge base")
        merge_base = bases[0]
        tokens = self.run("diff", "--name-status", "-z", "--find-renames", "--find-copies", "--find-copies-harder",
                          merge_base, head, "--").split(b"\0")
        if tokens[-1] != b"":
            raise Invalid("malformed NUL diff")
        tokens.pop()
        changes = []
        while tokens:
            status = tokens.pop(0).decode("ascii")
            if not re.fullmatch(r"[AMDT]|[RC]\d{1,3}", status):
                raise Invalid("unsupported diff status")
            count = 2 if status[0] in "RC" else 1
            if len(tokens) < count:
                raise Invalid("truncated diff")
            paths = [safe_path(tokens.pop(0).decode()) for _ in range(count)]
            changes.append({"status": status, "paths": paths})
        return merge_base, sorted(changes, key=lambda x: x["paths"])


def registry(git, ref):
    data = git.json(ref, REGISTRY)
    keys(data, ["schema_version", "discovery_roots", "modules", "impact_rules", "non_material_paths"])
    if data["schema_version"] != 1:
        raise Invalid("unsupported registry version")
    for root in data["discovery_roots"]:
        safe_path(root)
    ids = set()
    index = git.read(ref, INDEX)
    for module in data["modules"]:
        keys(module, ["id", "kind", "source_globs", "canonical_doc", "dependencies", "owner",
                      "required_sections", "required_diagrams", "status"])
        mid = module["id"]
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", mid) or mid in ids:
            raise Invalid("duplicate or invalid module ID")
        ids.add(mid)
        if module["kind"] not in ("functional", "shared", "governance") or module["status"] not in ("baseline", "accepted"):
            raise Invalid("invalid module kind/status: " + mid)
        if module["owner"] != "@seantunley":
            raise Invalid("unverified documentation owner")
        for glob in module["source_globs"]:
            safe_path(glob, pattern=True)
        if not module["source_globs"]:
            raise Invalid("module needs owned sources: " + mid)
        path = safe_path(module["canonical_doc"])
        git.read(ref, path)
        relative = posixpath.relpath(path, posixpath.dirname(INDEX))
        if f"]({relative})" not in index and f"](<{relative}>)" not in index:
            raise Invalid("missing index entry: " + path)
        if set(module["required_sections"]) - set(SECTIONS):
            raise Invalid("unknown required section")
        if set(module["required_diagrams"]) - {"component", "sequence", "state", "data", "failure"}:
            raise Invalid("unknown diagram kind")
        if module["status"] == "accepted" and set(module["required_sections"]) != set(SECTIONS):
            raise Invalid("accepted modules require the full standard")
    for module in data["modules"]:
        if set(module["dependencies"]) - ids or module["id"] in module["dependencies"]:
            raise Invalid("dangling/self module dependency: " + module["id"])
    rule_ids = set()
    for rule in data["impact_rules"]:
        keys(rule, ["id", "globs", "required_docs", "classification"])
        if rule["id"] in rule_ids or rule["classification"] not in ("material", "review_required"):
            raise Invalid("invalid impact rule")
        rule_ids.add(rule["id"])
        if not rule["globs"] or not rule["required_docs"]:
            raise Invalid("empty impact rule")
        for pattern in rule["globs"]:
            safe_path(pattern, pattern=True)
        for path in rule["required_docs"]:
            git.read(ref, safe_path(path))
    for path in data["non_material_paths"]:
        safe_path(path)  # Exact reviewed paths only; no future catch-all.
    return data
