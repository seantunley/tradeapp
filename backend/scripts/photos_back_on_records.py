"""Rollback of #546: put every car's photos back on its submission record, so a server from before the photo store
shows and prints them. Run with THIS build, before deploying the older one:

    cd backend && PYTHONPATH=. python scripts/photos_back_on_records.py

Idempotent and verified per car (core/photo_store.restore_inline); the photo store keeps its copies. Starting this
build again moves the photos off the records again (that is rolling forward).
"""
import asyncio


async def main() -> None:
    from core import photo_store, user_photos
    print(f"photos restored on {await photo_store.restore_inline()} submission records")
    print(f"pictures restored on {await user_photos.restore_inline()} user records (#585)")


if __name__ == "__main__":
    asyncio.run(main())
