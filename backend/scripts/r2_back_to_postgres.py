"""#148, the way back from scripts/r2_drop_postgres_copies.py: every car photo and stored PDF anything names (live, in
the trash, or a pending upload) intact in Postgres again, then certified so, so R2 can be switched off.

    cd backend && PYTHONPATH=. python scripts/r2_back_to_postgres.py --r2-servers-drained

--r2-servers-drained   every instance runs with MEDIA_STORE=postgres (restarted since the switch): none writes to R2

Refuses, changing nothing, unless MEDIA_STORE=postgres (in this run's settings too) with the R2 settings still set,
and the drained state is stated. Each referenced file's Postgres copy is checked against its hash; a missing or damaged
one is read from R2, checked, written and read back. Then a fresh, coherent snapshot of every reference is checked
again in Postgres alone. Leaves the R2 copies where they are. Safe to stop and run again. The result is recorded in
db.migrations ("r2-rollback").

Prints counts and bytes only. Exits 0 only when certified: every referenced file intact in Postgres, with no server
writing to R2. Only then may R2 be switched off and its settings removed. Exits 1 otherwise (`missing`: in neither
store intact, each also logged; `unresolved`: not intact in Postgres at the certification): keep R2 and its settings,
and run it again.
"""
import asyncio
import getpass
import sys


async def main(argv: list) -> int:
    from core import r2
    try:
        result = await r2.back_to_postgres(drained="--r2-servers-drained" in argv, by=getpass.getuser())
    except RuntimeError as e:
        print(e)
        return 1
    print(", ".join(f"{k} {v:,}" for k, v in result.items()))
    if not result["certified"]:
        print("NOT certified: keep R2 switched on and its settings set; run this again")
        return 1
    print("certified: every referenced file is intact in Postgres. R2 may be switched off once no server has been "
          "started with MEDIA_STORE=r2 since this run")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1:])))
