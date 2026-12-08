"""Migrate dealer/user email snapshots from @fourbuy.co.za → @tradeapp.co.za
inside submissions + drafts. Idempotent — safe to re-run."""
import sys as _sys, pathlib as _pl
_sys.path.insert(0, str(_pl.Path(__file__).resolve().parents[1]))  # backend/ for docstore
import asyncio
import os
from docstore import AsyncIOMotorClient  # Postgres
from dotenv import load_dotenv

load_dotenv("/app/backend/.env")


async def main() -> None:
    client = AsyncIOMotorClient(os.environ["DATABASE_URL"])
    db = client[os.environ["DB_NAME"]]
    import governance  # late: the script sets its path and environment first
    governance.use_database(db)  # its named events (governance.record) are stored here too

    collections = ["submissions", "drafts"]
    fields = [
        "dealer_email",
        "submitted_by_email",
        "created_by_email",
        "email",
    ]
    total = 0
    for coll in collections:
        for field in fields:
            cursor = db[coll].find(
                {field: {"$regex": r"@fourbuy\.co\.za$", "$options": "i"}},
                {"id": 1, field: 1},
            )
            async for doc in cursor:
                old = doc.get(field)
                if not isinstance(old, str):
                    continue
                new = old.replace("@fourbuy.co.za", "@tradeapp.co.za")
                if new != old:
                    await db[coll].update_one({"_id": doc["_id"]}, {"$set": {field: new}})
                    total += 1
    print(f"Updated {total} email snapshots across submissions/drafts.")


if __name__ == "__main__":
    import governance  # this script's writes go on the audit trail under its own name (#297)
    asyncio.run(governance.run_script("migrate-email-snapshots", main))