"""Run as a separate process by test_operations_status: publish one snapshot (an API incident) to the operations
store named by OPS_DATABASE_URL, as its own server instance, then print that instance id."""
import asyncio
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
for name in ("JWT_SECRET", "ADMIN_PASSWORD", "DB_NAME"):
    os.environ.setdefault(name, "test-only")

from core import operations_store as ops  # noqa: E402


async def main():
    store = ops.OperationsStore()
    try:
        await store.publish({"instance": ops.IDENTITY, "services": [], "cleared": [],
                             "incidents": [{"severity": "P2", "service": "api", "message": "m"}]})
    finally:
        await store.close()
    print(ops.INSTANCE)


asyncio.run(main())
