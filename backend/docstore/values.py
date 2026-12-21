"""Encoding documents as Extended JSON, BSON comparison order and dotted-path access."""
from __future__ import annotations

import datetime as _dt
import json
import re
from decimal import Decimal
from typing import Any

from bson import json_util, ObjectId
from bson.decimal128 import Decimal128
from bson.json_util import JSONMode, JSONOptions


class _Unsupported(AttributeError, NotImplementedError):
    """Missing driver feature. An AttributeError too, so hasattr()/getattr(default) keep working."""


_STORE = JSONOptions(json_mode=JSONMode.RELAXED)
_LOAD = JSONOptions(json_mode=JSONMode.RELAXED, tz_aware=False)  # Motor's default: naive UTC datetimes
_MISSING = object()


# ----------------------------------------------------------------------------- encoding

def _dump(doc: dict) -> str:
    if "_id" in doc and next(iter(doc)) != "_id":  # BSON always writes _id first
        doc = {"_id": doc["_id"], **{k: v for k, v in doc.items() if k != "_id"}}
    return json_util.dumps(doc, json_options=_STORE)


def _load(raw: str) -> dict:
    # Every Extended JSON type tag starts with a dollar sign (possibly
    # escaped). Plain JSON needs no per-object BSON hook, even when nested.
    if isinstance(raw, str) and "$" not in raw and r"\u0024" not in raw:
        return json.loads(raw)
    return json_util.loads(raw, json_options=_LOAD)


def _key(v: Any) -> str:
    if isinstance(v, ObjectId):
        return "o:" + str(v)
    if isinstance(v, str):
        return "s:" + v
    if isinstance(v, int) and not isinstance(v, bool):
        return "i:" + str(v)
    return "j:" + json_util.dumps(v, json_options=_STORE, sort_keys=True)


_NUL_ESCAPE = re.compile(r"(?<!\\)((?:\\\\)*)\\u0000")


def _jsonb_text(raw: str) -> str:
    # Postgres jsonb rejects the NUL escape \u0000; the exact text (with NUL) is kept in `raw`.
    # Only strip real escapes (preceded by an even number of backslashes), never a literal "\\u0000" in user text.
    return _NUL_ESCAPE.sub(r"\1", raw)


# ----------------------------------------------------------------------------- comparisons

def _norm(v: Any) -> Any:
    if isinstance(v, _dt.datetime) and v.tzinfo is not None:
        return v.astimezone(_dt.timezone.utc).replace(tzinfo=None)
    if isinstance(v, Decimal128):
        return v.to_decimal()
    return v


def _is_num(v: Any) -> bool:
    return isinstance(v, (int, float, Decimal, Decimal128)) and not isinstance(v, bool)


# BSON comparison order: null < numbers < strings < objects < arrays < ObjectId < bool < date < regex
def _rank(v: Any) -> int:
    if v is None or v is _MISSING:
        return 1
    if _is_num(v):
        return 2
    if isinstance(v, str):
        return 3
    if isinstance(v, dict):
        return 4
    if isinstance(v, (list, tuple)):
        return 5
    if isinstance(v, bytes):
        return 6
    if isinstance(v, ObjectId):
        return 7
    if isinstance(v, bool):
        return 8
    if isinstance(v, _dt.datetime):
        return 9
    if isinstance(v, re.Pattern):
        return 11
    return 12


def _sort_key(v: Any):
    v = _norm(v)
    r = _rank(v)
    if r == 1:
        return (r, 0)
    if r == 2:
        return (r, Decimal(str(v)) if isinstance(v, float) else Decimal(v))
    if r == 4:
        return (r, tuple((k, _sort_key(x)) for k, x in v.items()))
    if r == 5:
        return (r, tuple(_sort_key(x) for x in v))
    if r == 7:
        return (r, v.binary)
    if r == 11:
        return (r, v.pattern)
    if r == 12:
        return (r, repr(v))
    return (r, v)


def _eq(a: Any, b: Any) -> bool:
    a, b = _norm(a), _norm(b)
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a is b
    if _is_num(a) and _is_num(b):
        return a == b
    if isinstance(a, dict) and isinstance(b, dict):
        return list(a.keys()) == list(b.keys()) and all(_eq(a[k], b[k]) for k in a)
    if isinstance(a, (list, tuple)) and isinstance(b, (list, tuple)):
        return len(a) == len(b) and all(_eq(x, y) for x, y in zip(a, b))
    if type(a) is not type(b) and not (isinstance(a, str) and isinstance(b, str)):
        return False
    return a == b


def _cmp(a: Any, b: Any) -> int | None:
    """Compare within the same BSON type bracket (Mongo query semantics); None if incomparable."""
    a, b = _norm(a), _norm(b)
    if _rank(a) != _rank(b):
        return None
    ka, kb = _sort_key(a), _sort_key(b)
    return (ka > kb) - (ka < kb)


# ----------------------------------------------------------------------------- paths

def _values(doc: Any, parts: list[str]) -> list:
    """All values a dotted path resolves to, traversing arrays like MongoDB does."""
    if not parts:
        return [doc]
    head, rest = parts[0], parts[1:]
    if isinstance(doc, dict):
        return _values(doc[head], rest) if head in doc else []
    if isinstance(doc, list):
        out = []
        if head.isdigit() and int(head) < len(doc):
            out += _values(doc[int(head)], rest)
        for el in doc:
            if isinstance(el, dict):
                out += _values(el, parts)
        return out
    return []


def _get(doc: dict, path: str) -> Any:
    """Single value at a path (no array fan-out) or _MISSING."""
    cur: Any = doc
    for p in path.split("."):
        if isinstance(cur, dict) and p in cur:
            cur = cur[p]
        elif isinstance(cur, list) and p.isdigit() and int(p) < len(cur):
            cur = cur[int(p)]
        else:
            return _MISSING
    return cur


def _set(doc: dict, path: str, value: Any) -> None:
    parts = path.split(".")
    cur: Any = doc
    for p in parts[:-1]:
        if isinstance(cur, list):
            idx = int(p)
            while len(cur) <= idx:
                cur.append(None)
            if not isinstance(cur[idx], (dict, list)):
                cur[idx] = {}
            cur = cur[idx]
            continue
        if p not in cur or not isinstance(cur[p], (dict, list)):
            cur[p] = {}
        cur = cur[p]
    last = parts[-1]
    if isinstance(cur, list):
        idx = int(last)
        while len(cur) <= idx:
            cur.append(None)
        cur[idx] = value
    else:
        cur[last] = value


def _unset(doc: dict, path: str) -> None:
    parts = path.split(".")
    cur: Any = doc
    for p in parts[:-1]:
        if isinstance(cur, dict) and p in cur:
            cur = cur[p]
        elif isinstance(cur, list) and p.isdigit() and int(p) < len(cur):
            cur = cur[int(p)]
        else:
            return
    last = parts[-1]
    if isinstance(cur, dict):
        cur.pop(last, None)
    elif isinstance(cur, list) and last.isdigit() and int(last) < len(cur):
        cur[int(last)] = None  # Mongo $unset on an array element sets it to null
