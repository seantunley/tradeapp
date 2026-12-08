"""#148, the way back from scripts/r2_drop_postgres_copies.py: every car photo and stored PDF anything names (live, in
the trash, or a pending upload) intact in Postgres again, so R2 can be switched off with nothing lost.

    cd backend && PYTHONPATH=. python scripts/r2_back_to_postgres.py

Refuses, changing nothing, unless MEDIA_STORE=postgres (set on the service and restarted, and in this run's settings)
with the R2 settings still set. Each file's Postgres copy is checked against its hash; a missing or damaged one is read
from R2, checked, written and read back. Leaves the R2 copies where they are. Safe to stop and run again.

Prints counts and bytes only. Exits 1 when it refused, when any file is in neither store intact (`missing`, each one
also logged), or when anything is still not in Postgres at the end (`unresolved`): then keep R2 and its settings, and
run it again. Only an exit 0 means R2 can be switched off.
"""
import asyncio
import sys


async def main() -> int:
    from core import r2
    try:
        result = await r2.back_to_postgres()
    except RuntimeError as e:
        print(e)
        return 1
    print(", ".join(f"{k} {v:,}" for k, v in result.items()))
    return 1 if result["missing"] or result["unresolved"] else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
