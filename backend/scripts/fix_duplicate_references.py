"""Give every submission that shares its reference with an earlier one the next free reference.

The earliest submission (by created_at) keeps the reference; each later one is renumbered through the
normal reference generator, and the change is on the audit trail (actor "fix-duplicate-references").
Dry run by default; pass --apply to write.

    DATABASE_URL=... DB_NAME=... python scripts/fix_duplicate_references.py [--apply]
"""
import asyncio
import os
import sys
from collections import defaultdict

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("JWT_SECRET", "script-only")
os.environ.setdefault("ADMIN_PASSWORD", "script-only")

import governance  # noqa: E402
import server  # noqa: E402  (uses DATABASE_URL / DB_NAME from the environment or backend/.env)


async def main(apply: bool) -> None:
    db = server.db
    if apply:
        await governance.start(db)
        governance._system_actor.set("fix-duplicate-references")
    groups = defaultdict(list)
    async for s in db.submissions.find({"reference": {"$type": "string"}}, {"_id": 0, "id": 1, "reference": 1, "created_at": 1,
                                                                          "make_name": 1, "model_name": 1}):
        groups[s["reference"]].append(s)
    changes = 0
    for ref, subs in sorted(groups.items()):
        if len(subs) < 2:
            continue
        subs.sort(key=lambda s: s.get("created_at") or "")
        print(f"{ref}: kept by {subs[0]['id']} ({subs[0].get('make_name')} {subs[0].get('model_name')}, {subs[0].get('created_at')})")
        for s in subs[1:]:
            new_ref = await server.next_reference_number() if apply else "(next free reference)"
            print(f"  {s['id']} ({s.get('make_name')} {s.get('model_name')}, {s.get('created_at')}) -> {new_ref}")
            if apply:
                await db.submissions.update_one({"id": s["id"], "reference": ref},
                                                {"$set": {"reference": new_ref, "previous_reference": ref}})
            changes += 1
    print(f"{changes} submission(s) {'renumbered' if apply else 'would be renumbered (dry run; pass --apply)'}")
    if apply:
        await governance.flush()


if __name__ == "__main__":
    asyncio.run(main("--apply" in sys.argv))
