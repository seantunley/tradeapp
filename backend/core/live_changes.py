"""What the lists poll to see new cars and covers (#332), without touching the database.

Every committed write to a watched collection bumps an in-memory version (governance.change_entries, after the
commit). `GET /api/changes` answers it, checking only the session token's signature, so a list left open can ask every
few seconds and Neon still sleeps in economy mode. The lists reload when the version changes.

The version is this server's: it starts from the process start, so a restart reads as a change. With several servers
behind a balancer a write on another one isn't seen here; economy mode (one development server) is what this is for,
and the lists' normal reload on focus still covers the rest.
"""
from __future__ import annotations

import time

# The collections whose writes change what a list shows: new and edited cars, covers given, changed or declined.
WATCHED = frozenset({"submissions", "cover_offers", "cover_declines"})

_START = int(time.time() * 1000)
_state = {"n": 0}


def bump() -> None:
    _state["n"] += 1


def version() -> str:
    return f"{_START}.{_state['n']}"
