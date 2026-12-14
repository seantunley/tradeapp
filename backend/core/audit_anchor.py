"""Provider-neutral comparison contract for #641. No external adapter is installed.

Only independently attested, append-only evidence may be supplied by a future adapter.
The application cannot create a store, bootstrap an empty history or choose a provider here.
"""
from __future__ import annotations

import re
from typing import Iterable, Protocol


class Unconfirmed(RuntimeError):
    """Evidence is missing, ambiguous or inconsistent."""


class RetainedStore(Protocol):
    """A trusted integration must verify origin, complete history and retention on every read.

    Raise if any guarantee cannot be established. Appends are conditional, immutable and
    cannot replace an existing seal. The caller owns the lifetime of the integration.
    """

    def read_retained(self) -> Iterable[tuple[int, str]]: ...

    def append_once(self, number: int, digest: str) -> None: ...


def _validate(number: int, digest: str) -> None:
    if (type(number) is not int or not 0 < number < 10**19
            or not isinstance(digest, str) or not re.fullmatch("[a-f0-9]{64}", digest)):
        raise Unconfirmed("invalid anchor")


def snapshot(store: RetainedStore) -> dict[int, str]:
    """Reject duplicate numbers before converting to a map. Never accept a partial history."""
    result = {}
    for number, digest in store.read_retained():
        _validate(number, digest)
        if number in result or len(result) >= 32000:
            raise Unconfirmed("ambiguous or excessive anchor history")
        result[number] = digest
    if not result:
        raise Unconfirmed("independently checked starting anchor required")
    return result


def publish(store: RetainedStore, previous: dict[int, str], head: dict) -> None:
    """Expose only a verified head's number and digest, then require a fresh matching read."""
    if not previous:
        raise Unconfirmed("missing independent history")
    number, digest = head["n"], head["chain"]
    _validate(number, digest)
    latest = max(previous)
    if number == latest and digest == previous[latest]:
        return
    if number <= latest:
        raise Unconfirmed("head behind or inconsistent with stored anchor")
    store.append_once(number, digest)
    if snapshot(store) != {**previous, number: digest}:
        raise Unconfirmed("anchor history changed during publication")
