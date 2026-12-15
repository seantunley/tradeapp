"""The schema-migration check's decision (#1103), kept here so it is tested rather than buried in the workflow.

A PR whose head adds or changes a table or index (`database_roles.shape`) against its base passes only when its body's
"## Database migration" section holds exactly one line `Owner job: done in development for shape <hash>`, where <hash>
is this head's shape hash. A later commit that changes the shape changes the hash, so the declaration must be renewed.
This is a declaration, not evidence: the reviewer confirms it against the restricted check's output.

An index whose definition changes under the same name fails whatever the body says. The owner job never drops or
rebuilds an index (a rebuild races other jobs, and an older build rolled back to would lose its index or a uniqueness
rule), so a changed definition gets a new name, and the old one is removed in a later PR once no build in use needs it.

Usage (the workflow): python -m scripts.schema_gate --head head.txt --body body.txt [--base base.txt]
Without --base the base branch has no shape support yet (the one-time bootstrap) and nothing is compared.
"""
from __future__ import annotations

import argparse
import hashlib
import re
import sys

DECLARED = re.compile(r"Owner job: done in development for shape ([0-9a-f]{16})")


def shape_hash(items: list[str]) -> str:  # the same as database_roles.shape_hash, without importing the database layer
    return hashlib.sha256("\n".join(items).encode()).hexdigest()[:16]


def declarations(body: str) -> list[str]:
    """Hashes declared on lines of their own inside the "## Database migration" section, outside HTML comments."""
    text = re.sub(r"<!--.*?-->", "", (body or "").replace("\r\n", "\n"), flags=re.S)
    found, inside = [], False
    for line in (raw.strip() for raw in text.split("\n")):
        if line.startswith("#"):
            inside = line == "## Database migration"
        elif inside and (m := DECLARED.fullmatch(line)):
            found.append(m.group(1))
    return found


def _name(item: str) -> str:
    """The item without its definition hash: "query:<name>:<hash>" -> "query:<name>"."""
    parts = item.split(":")
    return ":".join(parts[:-1]) if len(parts) >= 3 else item


def decide(base: list[str] | None, head: list[str], body: str) -> tuple[bool, str]:
    if base is None:
        return True, "The base branch has no schema shape yet (the #1103 bootstrap): nothing to compare."
    added = sorted(set(head) - set(base))
    if not added:
        return True, "No new or changed tables or indexes: no owner job needed."
    want = shape_hash(head)
    listing = "This PR adds or changes:\n" + "\n".join(added)
    if renamed := sorted({_name(i) for i in added} & {_name(i) for i in set(base) - set(head)}):
        return False, (f"{listing}\nChanged under the same name: {', '.join(renamed)}. The owner job never drops or "
                       "rebuilds an index, so an older build rolled back to keeps working. Give the new definition a new "
                       "name, and remove the old one in a later PR once no build in use needs it.")
    declared = declarations(body)
    if declared == [want]:
        return True, (f"{listing}\nDeclared: owner job done in development for shape {want}. This is a declaration: "
                      "the reviewer confirms it against the restricted check's output.")
    why = ("there is no declaration in the Database migration section" if not declared else
           f"the declaration ({', '.join(declared)}) is not exactly this head's shape {want}")
    return False, (f"{listing}\nNot declared: {why}. Run the owner job in development from this head, run the restricted "
                   f"check, then put this line, alone, in the PR body's \"## Database migration\" section:\n"
                   f"Owner job: done in development for shape {want}")


def _read(path: str) -> list[str]:
    with open(path, encoding="utf-8") as f:
        return [line.strip() for line in f if line.strip()]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--head", required=True)
    parser.add_argument("--body", required=True)
    parser.add_argument("--base")
    args = parser.parse_args()
    with open(args.body, encoding="utf-8") as f:
        body = f.read()
    ok, message = decide(_read(args.base) if args.base else None, _read(args.head), body)
    print(message)
    sys.exit(0 if ok else 1)
