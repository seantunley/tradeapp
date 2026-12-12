"""Git-object-only input boundary for documentation checks (no application imports)."""
import hashlib
from functools import lru_cache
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


@lru_cache(maxsize=4096)
def compiled_glob(pattern):
    safe_path(pattern, pattern=True)
    regex = re.escape(pattern).replace(r"\*\*", ".*").replace(r"\*", "[^/]*")
    return re.compile(regex)


def matches(path, pattern):
    return compiled_glob(pattern).fullmatch(path) is not None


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


NON_SOURCE = "docs/documentation-non-source.json"


def governance_path(path):
    # Repository-wide owner review remains the policy boundary for these files.
    return (path in {"AGENTS.md", "CLAUDE.md", "DOCUMENTATION_STANDARD.md",
                     ".github/CODEOWNERS", ".github/pull_request_template.md"}
            or path.startswith(("scripts/documentation/", ".github/documentation-tools/",
                                "docs/documentation-"))
            or bool(re.fullmatch(r"\.github/workflows/documentation(?:-[a-z-]+)?\.yml", path)))


def non_source(git, ref):
    data = git.json(ref, NON_SOURCE)
    keys(data, ["globs", "paths"])
    # Only reviewed test roots may have broad exemptions; assets remain exact.
    test_globs = {"backend/tests_docstore/**", "mobile/__tests__/**",
                  "infrastructure/cloudflare/worker.test.mjs"}
    if not isinstance(data["globs"], list) or not isinstance(data["paths"], list):
        raise Invalid("invalid non-source classification")
    if set(data["globs"]) - test_globs:
        raise Invalid("non-source glob outside approved test roots")
    for path in data["paths"]:
        safe_path(path)
        if not (path.startswith(("mobile/assets/", "mobile/public/icons/", "data/", "zip/"))
                and (path.rsplit(".", 1)[-1].lower() in
                     {"jpeg", "jpg", "png", "svg", "ttf", "mp4", "bak", "json", "sha256", "xlsx"}
                     or path.endswith("/LICENSE"))):
            raise Invalid("non-source path outside reviewed asset types")
    return data


def exempt(path, policy):
    return (path.endswith(".md") or path.startswith("docs/") or governance_path(path)
            or path in policy["paths"] or any(matches(path, g) for g in policy["globs"]))


# Cross-cutting selectors update their corresponding system references, but
# cannot alone establish ownership of a new capability. Map new source to a
# named file or an existing named feature subtree.
CROSS_CUTTING = frozenset({"backend/routes/*.py", "backend/services/*.py",
                          "backend/models/*.py", "backend/*.sql", "backend/*indexes.py",
                          "backend/core/*outbox.py", "backend/core/ops_*.py",
                          "backend/routes/operations*.py"})


def owned(path, policy):
    return any(g not in CROSS_CUTTING and matches(path, g)
               for m in policy["modules"] for g in m["globs"])


def registry(git, ref):
    data = git.json(ref, REGISTRY)
    keys(data, ["schema_version", "modules"])
    if data["schema_version"] != 2 or not isinstance(data["modules"], list):
        raise Invalid("unsupported registry version")
    ids, documents = set(), set()
    index = git.read(ref, INDEX)
    for module in data["modules"]:
        keys(module, ["id", "globs", "doc"])
        mid = module["id"]
        if not isinstance(mid, str) or not re.fullmatch(r"[a-z0-9][a-z0-9-]*", mid) or mid in ids:
            raise Invalid("duplicate or invalid module ID")
        ids.add(mid)
        if not isinstance(module["globs"], list) or not module["globs"]:
            raise Invalid("module needs owned sources: " + mid)
        for glob in module["globs"]:
            safe_path(glob, pattern=True)
            # A feature root must be named, not an entire application catch-all.
            if glob in {"backend/**", "backend/*", "backend/routes/**", "backend/routes/*",
                        "mobile/**", "mobile/*", "mobile/src/**", "mobile/src/features/**",
                        "mobile/src/redesign/**", "mobile/app/**"}:
                raise Invalid("unbounded module glob: " + glob)
        path = safe_path(module["doc"])
        if not path.startswith(("docs/architecture/", "docs/modules/")) or not path.endswith(".md"):
            raise Invalid("module reference must be a Markdown engineering document: " + mid)
        if path in documents:
            raise Invalid("duplicate module reference; combine its globs: " + path)
        documents.add(path)
        git.read(ref, path)
        relative = posixpath.relpath(path, posixpath.dirname(INDEX))
        if f"]({relative})" not in index and f"](<{relative}>)" not in index:
            raise Invalid("missing index entry: " + path)
    return data
