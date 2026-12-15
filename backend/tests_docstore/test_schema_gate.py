"""The schema-migration check's decision (#1103): fails closed, and only an exact, current declaration passes."""
from scripts.schema_gate import decide, declarations, shape_hash

BASE = ["table:a", "table:b"]
HEAD = BASE + ["table:share_links"]


def body(*lines: str) -> str:
    return "\n".join(["## What and why", "Something.", "## Database migration", *lines, "## Release notes", ""])


def test_bootstrap_and_unchanged_shapes_pass():
    assert decide(None, HEAD, "")[0]  # base without shape support: the one-time bootstrap
    assert decide(BASE, BASE, "")[0]
    assert decide(HEAD, BASE, "")[0]  # removing items needs no owner job


def test_an_added_item_needs_the_exact_current_declaration():
    want = shape_hash(HEAD)
    ok, message = decide(BASE, HEAD, body("Owner job: none"))
    assert not ok and "table:share_links" in message and f"for shape {want}" in message
    assert decide(BASE, HEAD, body(f"Owner job: done in development for shape {want}"))[0]
    assert decide(BASE, HEAD, body(f"  Owner job: done in development for shape {want}  "))[0]  # spacing only


def test_misleading_declarations_fail():
    want = shape_hash(HEAD)
    line = f"Owner job: done in development for shape {want}"
    assert not decide(BASE, HEAD, f"{line}\n## Database migration\nOwner job: none\n")[0]  # outside the section
    assert not decide(BASE, HEAD, body(line + " (later)"))[0]  # with a suffix
    assert not decide(BASE, HEAD, body("owner job: done in development"))[0]  # the old, unhashed form
    assert not decide(BASE, HEAD, body(f"<!-- {line} -->"))[0]  # inside a comment
    assert not decide(BASE, HEAD, body(line, "Owner job: done in development for shape " + "0" * 16))[0]  # two
    assert declarations(body(line)) == [want]


def test_a_later_commit_that_changes_the_shape_needs_a_new_declaration():
    declared = body(f"Owner job: done in development for shape {shape_hash(HEAD)}")
    later = HEAD + ["query:new_index:0000aaaa"]
    ok, message = decide(BASE, later, declared)
    assert not ok and shape_hash(later) in message


def test_the_hash_matches_the_owner_jobs():
    from scripts import database_roles

    items = database_roles.shape()
    assert shape_hash(items) == database_roles.shape_hash(items)
