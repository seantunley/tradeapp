"""Cutover of #546: move the photos off the records (the destructive step), once it is safe. Refuses unless every
precondition is stated and the build runs with PHOTOS_OFF_RECORD=1; records the confirmation, then runs the move and
the sweep. Until it is confirmed, no server moves or sweeps anything. The rollback script withdraws it. See PR #552.

Stage 2 (drafts, ads and recon line photos, #590-#592): the confirmation records this build's sweep version, and those
writers name the store only once it is recorded by a build whose sweep knows them. After deploying such a build over
a cutover #552's build recorded, run this again (old servers drained), then restart the service.

The supplier's ownership PDFs (#588) are recorded with it, for the record types this build's sweep knows: after
deploying a build that adds one over an older confirmation, run this again (old servers drained), then restart.

    cd backend && PYTHONPATH=. python scripts/photos_cutover.py --old-servers-drained --backup-taken --rollback-rehearsed

--old-servers-drained   every instance of an older build has stopped (Railway: the deploy shows only this build)
--backup-taken          a restorable copy of the database exists (Neon: a branch or a point-in-time restore point)
--rollback-rehearsed    scripts/photos_back_on_records.py ran on a copy and exited 0
"""
import asyncio
import getpass
import sys

STEPS = ("--old-servers-drained", "--backup-taken", "--rollback-rehearsed")


async def main(argv: list) -> int:
    from core import photo_store
    missing = [s for s in STEPS if s not in argv]
    if missing:
        print("Not confirmed. Each precondition must be stated: " + " ".join(missing))
        return 1
    if not photo_store.flag_set():
        print("PHOTOS_OFF_RECORD is not set to 1 for this build: set it (only after the old servers are drained) first")
        return 1
    await photo_store.confirm_cutover(getpass.getuser(),  # who ran it, for the record (not a setting)
                                      {s.strip("-"): True for s in STEPS})
    from services import cartrust_files  # #588: with this build's holders, so the supplier PDFs move too
    await cartrust_files.confirm_cutover(getpass.getuser())
    moved = await photo_store.move_existing()
    print(f"cutover confirmed; photos moved off {moved} records. Restart the service: a server reads the confirmation"
          " at start-up, so until then it keeps writing photos on records (the safe direction)")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1:])))
