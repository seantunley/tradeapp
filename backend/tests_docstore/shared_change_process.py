"""Isolated test-only IPC runner, never started by application code."""
import asyncio
import json
import sys

import httpx
import docstore


async def main():
    import server
    from core import durable_changes as durable, shared_changes as shared
    from core.db import db

    # Refuse any accidental use against a normal database/schema.
    if not db.name.startswith("t_") or len(db.name) != 12:
        raise RuntimeError("Shared-change process requires a disposable test schema")
    await durable.prepare(db)
    docstore.CHANGE_HOOK = durable.record
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://test") as api:
            while line := await asyncio.to_thread(sys.stdin.readline):
                try:
                    cmd = json.loads(line)
                    op = cmd["op"]
                    if op == "get":
                        response = await api.get(cmd["path"], headers={"Authorization": "Bearer " + cmd["token"]})
                        result = {"status": response.status_code, "body": response.json()}
                    elif op == "write":
                        try:
                            async with docstore.transaction(db):
                                await db.submissions.insert_one({"id": cmd["id"], "dealership_id": cmd["dealership"], "status": "declined"})
                                if cmd.get("rollback"):
                                    raise RuntimeError("test rollback")
                        except RuntimeError:
                            if not cmd.get("rollback"):
                                raise
                        result = {"ok": True}
                    elif op == "revoke":
                        await db.users.update_one({"id": cmd["uid"]}, {"$set": {"active": False}})
                        result = {"ok": True}
                    elif op == "health":
                        result = {"waiting": len(shared.replica.waiting), "recovering": len(shared.replica.recovering)}
                    else:
                        raise ValueError("Unknown test command")
                except Exception as error:
                    result = {"error": type(error).__name__, "message": str(error)}
                print("TEST_RESULT " + json.dumps(result), flush=True)
    finally:
        await docstore.close_loop_pools()


if __name__ == "__main__":
    asyncio.run(main())
