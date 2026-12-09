"""Replica-local bounded batch reader for durable scoped change hints.

No permanent database worker or listener. Polls and active waits share one on-demand
query per batch. Each return uses a committed snapshot including the authorization fence.
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import os
import time
from collections import OrderedDict
from dataclasses import dataclass

from core import durable_changes as durable, economy, live_changes

PROFILE_TTL = 90.0
PROFILE_MAX = 5000
BATCH_MAX = 100
BATCH_WINDOW = 0.05
QUERY_TIMEOUT = 2.0
WAIT_INTERVAL = 1.0


def enabled() -> bool:
    return durable.enabled() and os.getenv("DURABLE_CHANGE_TRANSPORT_ENABLED", "").lower() == "true" and not economy.enabled()


def _identity(token: str, acting: str | None) -> tuple[str, str]:
    return hashlib.sha256(token.encode()).hexdigest(), acting or ""


def _scope_keys(user: dict) -> frozenset[str]:
    scopes = set(live_changes.scopes_of_user(user))
    if user.get("role") != "admin":
        scopes.add("u:" + str(user["id"]))
    return frozenset(k for scope in scopes for k in durable.scope_keys(scope))


@dataclass(frozen=True)
class Profile:
    uid: str
    fence: tuple[str, str]
    keys: frozenset[str]
    expires: float


class Replica:
    def __init__(self):
        self.profiles = OrderedDict()
        self.pending = []
        self.worker = None
        self.waiting = set()
        self.recovering = set()
        self.health = {"batches": 0, "failed": 0, "busy": 0, "profile_recoveries": 0}

    async def before_auth(self, db, claims: dict) -> tuple[str, str] | None:
        uid = claims.get("sub")
        if not isinstance(uid, str) or not uid:
            return None
        try:
            return await asyncio.wait_for(durable.profile_fence(db, uid), QUERY_TIMEOUT)
        except Exception:  # silent-ok: fail closed; record hint failure without exposing auth details
            self.health["failed"] += 1
            # Only disable the hint. The normal canonical authentication still runs.
            return None

    def forget(self, token: str, acting: str | None):
        self.profiles.pop(_identity(token, acting), None)

    async def recover_profile(self, db, token, acting, claims):
        """An ordinary signed session may land on a replica that has never seen it.
        Recover once through canonical authentication, not from token roles. Limit
        concurrent recoveries; wait loops never call this method or hold a DB connection.
        A failed fence leaves no usable profile.
        """
        if self._profile(token, acting, claims) is not None:
            return
        identity = _identity(token, acting)
        if identity in self.recovering or len(self.recovering) >= BATCH_MAX:
            self.health["busy"] += 1
            return
        from core.auth import _user_from_token
        self.recovering.add(identity)
        self.health["profile_recoveries"] += 1
        try:
            await asyncio.wait_for(_user_from_token(token, acting=acting), QUERY_TIMEOUT * 2)
        except TimeoutError:
            self.health["failed"] += 1
            self.forget(token, acting)
        finally:
            self.recovering.discard(identity)

    def remember(self, token: str, acting: str | None, user: dict, fence: tuple[str, str]):
        key = _identity(token, acting)
        profile = Profile(str(user["id"]), fence, _scope_keys(user), time.monotonic() + PROFILE_TTL)
        if len(profile.keys) > durable.MAX_KEYS - 3:
            return
        self.profiles.pop(key, None)
        self.profiles[key] = profile
        while len(self.profiles) > PROFILE_MAX:
            self.profiles.popitem(last=False)

    def _profile(self, token, acting, claims):
        key = _identity(token, acting)
        p = self.profiles.get(key)
        if not p or p.uid != claims.get("sub") or p.expires <= time.monotonic():
            self.profiles.pop(key, None)
            return None
        return p

    async def _batch(self, db, keys):
        if len(self.pending) >= BATCH_MAX:
            self.health["busy"] += 1
            return None
        future = asyncio.get_running_loop().create_future()
        self.pending.append((db, keys, future))
        if self.worker is None or self.worker.done():
            self.worker = asyncio.create_task(self._drain())
        try:
            return await asyncio.wait_for(future, QUERY_TIMEOUT + BATCH_WINDOW + 0.5)
        except TimeoutError:
            return None

    async def _drain(self):
        try:
            while self.pending:
                await asyncio.sleep(BATCH_WINDOW)
                requests, self.pending = self.pending, []
                requests = [(db, keys, f) for db, keys, f in requests if not f.done()]
                if not requests:
                    continue
                # A replica serves one configured DB. Do not mix isolated test/tenant databases.
                db = requests[0][0]
                keys = set()
                accepted = []
                for request_db, wanted, f in requests:
                    if request_db is not db or len(keys | wanted) > durable.MAX_KEYS:
                        f.set_result(None)
                        self.health["busy"] += 1
                    else:
                        keys.update(wanted)
                        accepted.append((wanted, f))
                if not accepted:
                    continue
                self.health["batches"] += 1
                try:
                    values = await asyncio.wait_for(durable.read_versions(db, keys), QUERY_TIMEOUT)
                except Exception:  # silent-ok: bounded health counter; never disclose query or identity
                    self.health["failed"] += 1
                    values = None
                for wanted, f in accepted:
                    if not f.done():
                        f.set_result(None if values is None else {k: values[k] for k in wanted if k in values})
        finally:
            for _, _, f in self.pending:
                if not f.done():
                    f.set_result(None)
            self.pending = []
            self.worker = None

    async def version(self, db, token, acting, claims) -> str | None:
        p = self._profile(token, acting, claims)
        if p is None:
            return None
        auth_key = durable.user_auth_key(p.uid)
        values = await self._batch(db, set(p.keys) | {durable.GLOBAL_AUTH, auth_key, durable.EPOCH_KEY})
        # A newer normal authentication, expiration, failed batch or revocation cannot authorize an old result.
        if values is None or self._profile(token, acting, claims) is not p:
            return None
        if (values.get(durable.GLOBAL_AUTH, ""), values.get(auth_key, "")) != p.fence:
            self.profiles.pop(_identity(token, acting), None)
            return None
        epoch = values.get(durable.EPOCH_KEY)
        if not epoch or len(epoch) != 64:
            return None
        state = ",".join(f"{k}={values.get(k, '')}" for k in sorted(p.keys))
        digest = hmac.new(epoch.encode(), state.encode(), hashlib.sha256).hexdigest()[:16]
        return f"{epoch[:8]}.{digest}"

    async def wait(self, db, token, acting, claims, since, timeout=live_changes.WAIT_SECONDS):
        uid = claims.get("sub")
        if uid in self.waiting or len(self.waiting) >= live_changes.WAIT_MAX:
            self.health["busy"] += 1
            raise live_changes.WaitBusy()
        self.waiting.add(uid)
        try:
            deadline = time.monotonic() + timeout
            while True:
                current = await self.version(db, token, acting, claims)
                if current != since or time.monotonic() >= deadline:
                    return current
                await asyncio.sleep(min(WAIT_INTERVAL, max(0, deadline - time.monotonic())))
        finally:
            self.waiting.discard(uid)


replica = Replica()
