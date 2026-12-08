"""Rollback of #546: put every car's photos back on its submission record (live and in the trash), so a server from
before the photo store shows and prints them; and the supplier's ownership PDFs (#588), sealed in place as before. Fails closed: exits 1 unless every stored photo is verified back on its
record. Cutover and rollback (see PR #552):

1. Pause the move: unset PHOTOS_OFF_RECORD (this build then keeps photos on records for every new write, and the
   start-up move doesn't run) and let the deploy finish, so only this build runs.
2. Run, with this build:  cd backend && PYTHONPATH=. python scripts/photos_back_on_records.py
   Pause writers while it runs (submissions, drafts, ad slots, and moves into and out of the trash): it puts back
   recon line photos, drafts' photos and ad images too (#590-#592), and drops their references, so no sweep from an
   older build can leave one dangling.
3. Only if it exits 0: deploy the older build.
"""
import asyncio
import sys


async def main() -> int:
    from core import photo_store, user_photos
    if photo_store.flag_set():
        print("PHOTOS_OFF_RECORD is set: unset it and redeploy first (new writes would keep photos off records)")
        return 1
    await photo_store.withdraw_cutover()  # no server moves or sweeps again until a new confirmation
    from services import cartrust_files
    await cartrust_files.withdraw_cutover()  # #588: nor writes supplier PDFs off the records
    result = await photo_store.restore_inline()
    print(f"photos restored on {result['restored']} records ({result['recon']} with recon lines), {result['trash']} trash"
          f" entries, {result['drafts']} drafts and {result['ads']} ad slots; supplier PDFs on "
          f"{result['cartrust']}")
    people = await user_photos.restore_inline()  # people's profile and cover pictures (#585)
    print(f"pictures restored on {people['restored']} user records and {people['trash']} trash entries")
    result = {k: result[k] + people[k] for k in ("failed", "uncovered")}
    if result["failed"] or result["uncovered"]:
        print(f"NOT SAFE to deploy an older build: {len(result['failed'])} failed, "
              f"{len(result['uncovered'])} without all their photos on the record; run again or investigate")
        return 1
    print("every stored photo is on its record: safe to deploy an older build")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
