"""
docstore — the MongoDB driver API that TradeAPP's code was written against, stored in PostgreSQL.

Why this exists: the backend (157 endpoints, ~34k lines) talks to its database through Motor's
`db.<collection>.find/update_one/...` API. Porting it to Postgres by rewriting every query would
risk changing behaviour; instead this module implements the same API on top of Postgres, so the
application code is unchanged and every byte of data lives in Postgres.

Storage: one schema per database name, one table per collection:
    seq   bigserial  -- insertion order (Mongo "natural order")
    _id   text PK    -- the document's _id, type-tagged (o:<objectid> / s:<string> / i:<int> / j:<json>)
    raw   text       -- the document as MongoDB Extended JSON, key order preserved exactly
    doc   jsonb      -- the same document, indexed (GIN) so filters are pushed down to SQL

Semantics follow MongoDB for the subset used by this codebase: query operators ($eq $ne $gt $gte
$lt $lte $in $nin $exists $regex $type $size $all $elemMatch $not $or $and $nor), update operators
($set $unset $inc $mul $min $max $push $addToSet $pull $pop $rename $setOnInsert $currentDate),
upserts, projections, sort/skip/limit, distinct, count_documents, find_one_and_update, unique /
partial / sparse / TTL indexes, and aggregation ($match $group $sort $limit $skip $project $unwind
$count). Anything else raises NotImplementedError loudly instead of silently misbehaving.

Every filter is evaluated in Python with Mongo semantics; SQL push-down only narrows the candidate
rows (it is always a superset), so correctness never depends on the SQL translation.
"""
from __future__ import annotations

import asyncio
import copy
import datetime as _dt
import json
import os
import re
import time
import weakref
import zlib
from collections import deque
from decimal import Decimal
from typing import Any, Iterable

import asyncpg
from bson import ObjectId, json_util
from bson.decimal128 import Decimal128
from bson.json_util import JSONMode, JSONOptions
from pymongo.errors import DuplicateKeyError, OperationFailure
from pymongo.results import DeleteResult, InsertManyResult, InsertOneResult, UpdateResult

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


# ----------------------------------------------------------------------------- query matching

_TYPE_ALIASES = {
    "double": lambda v: isinstance(v, float), "string": lambda v: isinstance(v, str),
    "object": lambda v: isinstance(v, dict), "array": lambda v: isinstance(v, list),
    "objectId": lambda v: isinstance(v, ObjectId), "bool": lambda v: isinstance(v, bool),
    "date": lambda v: isinstance(v, _dt.datetime), "null": lambda v: v is None,
    "int": lambda v: isinstance(v, int) and not isinstance(v, bool) and -2**31 <= v < 2**31,
    "long": lambda v: isinstance(v, int) and not isinstance(v, bool),
    "decimal": lambda v: isinstance(v, (Decimal, Decimal128)), "number": _is_num,
    "regex": lambda v: isinstance(v, re.Pattern),
}
_TYPE_CODES = {1: "double", 2: "string", 3: "object", 4: "array", 7: "objectId", 8: "bool", 9: "date",
               10: "null", 11: "regex", 16: "int", 18: "long", 19: "decimal"}


def _regex(pattern: Any, options: str = "") -> re.Pattern:
    if isinstance(pattern, re.Pattern):
        return pattern if not options else re.compile(pattern.pattern, pattern.flags | _re_flags(options))
    if hasattr(pattern, "try_compile"):  # bson.regex.Regex
        return pattern.try_compile()
    return re.compile(pattern, _re_flags(options))


def _re_flags(options: str) -> int:
    f = 0
    for c in options or "":
        f |= {"i": re.I, "m": re.M, "s": re.S, "x": re.X}.get(c, 0)
    return f


def _expand(values: list) -> list:
    """Values plus the elements of any array values (how Mongo compares against arrays)."""
    out = []
    for v in values:
        out.append(v)
        if isinstance(v, list):
            out.extend(v)
    return out


def _eq_match(values: list, target: Any) -> bool:
    if isinstance(target, re.Pattern) or hasattr(target, "try_compile"):
        rx = _regex(target)
        return any(isinstance(v, str) and rx.search(v) for v in _expand(values))
    if target is None and not values:
        return True
    return any(_eq(v, target) for v in _expand(values))


def _op_match(values: list, op: str, arg: Any, spec: dict) -> bool:
    if op == "$eq":
        return _eq_match(values, arg)
    if op == "$ne":
        return not _eq_match(values, arg)
    if op == "$in":
        return any(_eq_match(values, a) for a in arg)
    if op == "$nin":
        return not any(_eq_match(values, a) for a in arg)
    if op in ("$gt", "$gte", "$lt", "$lte"):
        cands = _expand(values) if values else ([None] if arg is None else [])
        for v in cands:
            c = _cmp(v, arg)
            if c is None:
                continue
            if (op == "$gt" and c > 0) or (op == "$gte" and c >= 0) or (op == "$lt" and c < 0) or (op == "$lte" and c <= 0):
                return True
        return False
    if op == "$exists":
        return bool(values) == bool(arg)
    if op == "$regex":
        rx = _regex(arg, spec.get("$options", ""))
        return any(isinstance(v, str) and rx.search(v) for v in _expand(values))
    if op == "$options":
        return True  # consumed by $regex
    if op == "$type":
        names = arg if isinstance(arg, list) else [arg]
        checks = [_TYPE_ALIASES[_TYPE_CODES.get(n, n) if isinstance(n, int) else n] for n in names]
        return any(chk(v) for v in values for chk in checks)
    if op == "$size":
        return any(isinstance(v, list) and len(v) == arg for v in values)
    if op == "$all":
        return all(_eq_match(values, a) for a in arg)
    if op == "$elemMatch":
        for v in values:
            if isinstance(v, list):
                for el in v:
                    if _is_ops(arg):
                        if _field_match([el], arg):
                            return True
                    elif isinstance(el, dict) and _match(el, arg):
                        return True
        return False
    if op == "$not":
        if isinstance(arg, dict):
            return not _field_match(values, arg)
        return not _op_match(values, "$regex", arg, {})
    raise NotImplementedError(f"docstore: query operator {op} is not supported")


def _is_ops(spec: Any) -> bool:
    return isinstance(spec, dict) and bool(spec) and all(isinstance(k, str) and k.startswith("$") for k in spec)


def _field_match(values: list, spec: Any) -> bool:
    if _is_ops(spec):
        return all(_op_match(values, op, arg, spec) for op, arg in spec.items())
    return _eq_match(values, spec)


def _match(doc: dict, flt: dict | None) -> bool:
    if not flt:
        return True
    for key, spec in flt.items():
        if key == "$and":
            if not all(_match(doc, f) for f in spec):
                return False
        elif key == "$or":
            if not any(_match(doc, f) for f in spec):
                return False
        elif key == "$nor":
            if any(_match(doc, f) for f in spec):
                return False
        elif key == "$comment":
            continue
        elif key.startswith("$"):
            raise NotImplementedError(f"docstore: top-level operator {key} is not supported")
        elif not _field_match(_values(doc, key.split(".")), spec):
            return False
    return True


# ----------------------------------------------------------------------------- SQL push-down
# Produces a WHERE clause that is a SUPERSET of the true matches (Python re-checks every row).

def _containment_forms(parts: list[str], value: Any) -> list[Any]:
    """jsonb shapes a doc may contain for parts=value under Mongo array-traversal rules."""
    if not parts:
        return [value, [value]]
    forms = []
    for inner in _containment_forms(parts[1:], value):
        forms.append({parts[0]: inner})
        forms.append({parts[0]: [inner]})
    return forms


def _pushable_scalar(v: Any) -> bool:
    if isinstance(v, str):
        return "\x00" not in v  # jsonb can't hold NUL; such values are matched in Python instead
    return isinstance(v, bool) or (isinstance(v, (int, float)) and v == v)


_RANGE_SQL = {"$gt": ">", "$gte": ">=", "$lt": "<", "$lte": "<="}


class _Where:
    """Translate the parts of a filter SQL can narrow on. The SQL result is always a SUPERSET of the matches
    (rows are re-checked with _match in Python); `exact` stays True only while every clause was translated
    with exactly Mongo's meaning, so the SQL alone can be trusted (used for count(*))."""

    def __init__(self):
        self.args: list[Any] = []
        self.exact = True

    def arg(self, v: Any) -> str:
        self.args.append(v)
        return f"${len(self.args)}"

    def field_eq(self, key: str, value: Any) -> str | None:
        if key == "_id":
            if isinstance(value, (str, ObjectId)) or (isinstance(value, int) and not isinstance(value, bool)):
                return f"_id = {self.arg(_key(value))}"
            self.exact = False
            return None
        parts = key.split(".")
        if any(p.isdigit() or p.startswith("$") for p in parts) or len(parts) > 3 or not _pushable_scalar(value):
            self.exact = False
            return None
        if len(parts) > 1:
            self.exact = False  # dotted paths through arrays: trust the Python re-check, not the SQL
        forms = _containment_forms(parts, value)
        return "(" + " OR ".join(f"doc @> {self.arg(json.dumps(f))}::jsonb" for f in forms) + ")"

    def field_range(self, key: str, op: str, value: Any) -> str | None:
        """$gt/$gte/$lt/$lte on a string (ISO dates) or number. Mongo only compares like with like, so the
        SQL constrains rows whose value has that JSON type and lets every other row (missing, arrays,
        other types) through to the Python re-check. Strings compare byte-wise (COLLATE "C"), as Mongo does."""
        parts = key.split(".")
        if key == "_id" or any(p.isdigit() or p.startswith("$") for p in parts) or len(parts) > 3:
            return None
        if isinstance(value, str) and "\x00" not in value:
            typ = "string"
        elif isinstance(value, (int, float)) and not isinstance(value, bool) and value == value:
            typ = "number"
        else:
            return None
        path = f"{self.arg(parts)}::text[]"  # the path is a parameter too: field names never enter the SQL text
        expr = f"(doc #>> {path}) COLLATE \"C\"" if typ == "string" else f"(doc #>> {path})::numeric"
        return (f"(jsonb_typeof(doc #> {path}) IS DISTINCT FROM '{typ}' OR "
                f"CASE WHEN jsonb_typeof(doc #> {path}) = '{typ}' THEN {expr} {_RANGE_SQL[op]} {self.arg(value)} END)")

    def field(self, key: str, spec: Any) -> str | None:
        if not _is_ops(spec):
            return self.field_eq(key, spec)
        clauses = []
        for op, arg in spec.items():
            mark = len(self.args)
            if op == "$eq":
                c = self.field_eq(key, arg)
            elif op == "$in" and isinstance(arg, (list, tuple)) and arg and all(_pushable_scalar(a) or isinstance(a, ObjectId) for a in arg):
                if key == "_id":
                    c = f"_id = ANY({self.arg([_key(a) for a in arg])}::text[])"
                else:
                    subs = [self.field_eq(key, a) for a in arg]
                    c = None if any(s is None for s in subs) else "(" + " OR ".join(subs) + ")"
            elif op in _RANGE_SQL:
                c = self.field_range(key, op, arg)
                self.exact = False  # type-gated superset: rows of other types are left to the re-check
            else:
                c = None
            if c is None:
                self.exact = False
            if c:
                clauses.append(c)
            else:
                del self.args[mark:]  # drop parameters of a clause we didn't use
        return " AND ".join(clauses) if clauses else None

    def filter(self, flt: dict | None) -> str | None:
        if not flt:
            return None
        clauses = []
        for key, spec in flt.items():
            if key == "$and":
                subs = [self.filter(f) for f in spec]
                clauses += [s for s in subs if s]
            elif key == "$or":
                mark = len(self.args)
                subs = [self.filter(f) for f in spec]
                if subs and all(subs):
                    clauses.append("(" + " OR ".join(subs) + ")")
                else:
                    self.exact = False
                    del self.args[mark:]  # one branch can't be narrowed, so the OR can't be either
            elif key.startswith("$"):
                self.exact = False
                continue
            else:
                c = self.field(key, spec)
                if c:
                    clauses.append(c)
                else:
                    self.exact = False
        return " AND ".join(clauses) if clauses else None


# ----------------------------------------------------------------------------- updates

def _apply_update(doc: dict, update: dict, *, is_insert: bool) -> dict:
    if not update:
        raise ValueError("update cannot be empty")
    if not all(k.startswith("$") for k in update):
        # Replacement document: keep _id, replace everything else.
        new = {"_id": doc["_id"]} if "_id" in doc else {}
        new.update({k: copy.deepcopy(v) for k, v in update.items() if k != "_id"})
        return new
    new = copy.deepcopy(doc)
    for op, fields in update.items():
        if op == "$setOnInsert":
            if not is_insert:
                continue
            op = "$set"
        for path, val in fields.items():
            cur = _get(new, path)
            if op == "$set":
                _set(new, path, copy.deepcopy(val))
            elif op == "$unset":
                _unset(new, path)
            elif op == "$inc":
                _set(new, path, val if cur is _MISSING or cur is None else cur + val)
            elif op == "$mul":
                _set(new, path, 0 * val if cur is _MISSING else cur * val)
            elif op in ("$min", "$max"):
                if cur is _MISSING or (_sort_key(val) < _sort_key(cur) if op == "$min" else _sort_key(val) > _sort_key(cur)):
                    _set(new, path, copy.deepcopy(val))
            elif op in ("$push", "$addToSet"):
                arr = [] if cur is _MISSING or cur is None else cur
                if not isinstance(arr, list):
                    raise OperationFailure(f"The field '{path}' must be an array")
                items = val["$each"] if isinstance(val, dict) and "$each" in val else [val]
                arr = list(arr)
                for it in items:
                    if op == "$push" or not any(_eq(it, x) for x in arr):
                        if op == "$push" and isinstance(val, dict) and "$position" in val:
                            arr.insert(val["$position"] + items.index(it), copy.deepcopy(it))
                        else:
                            arr.append(copy.deepcopy(it))
                if isinstance(val, dict) and "$slice" in val:
                    n = val["$slice"]
                    arr = arr[:n] if n >= 0 else arr[n:]
                _set(new, path, arr)
            elif op == "$pull":
                if isinstance(cur, list):
                    def keep(x):
                        if isinstance(val, dict) and not _is_ops(val):
                            return not (isinstance(x, dict) and _match(x, val))
                        if _is_ops(val):
                            return not _field_match([x], val)
                        return not _eq(x, val)
                    _set(new, path, [x for x in cur if keep(x)])
            elif op == "$pop":
                if isinstance(cur, list) and cur:
                    _set(new, path, cur[:-1] if val == 1 else cur[1:])
            elif op == "$rename":
                if cur is not _MISSING:
                    _unset(new, path)
                    _set(new, val, cur)
            elif op == "$currentDate":
                now = _dt.datetime.now(_dt.timezone.utc).replace(tzinfo=None)
                _set(new, path, now.replace(microsecond=now.microsecond // 1000 * 1000))
            else:
                raise NotImplementedError(f"docstore: update operator {op} is not supported")
    return new


def _upsert_seed(flt: dict | None) -> dict:
    """The document an upsert starts from: the filter's equality conditions."""
    seed: dict = {}
    for key, spec in (flt or {}).items():
        if key == "$and":
            for f in spec:
                for k, v in _upsert_seed(f).items():
                    seed[k] = v
        elif key.startswith("$"):
            continue
        elif _is_ops(spec):
            if "$eq" in spec:
                _set(seed, key, copy.deepcopy(spec["$eq"]))
        else:
            _set(seed, key, copy.deepcopy(spec))
    return seed


# ----------------------------------------------------------------------------- projection & sort

def _proj_tree(paths: Iterable[str]) -> dict:
    tree: dict = {}
    for p in paths:
        node = tree
        parts = p.split(".")
        for part in parts[:-1]:
            nxt = node.get(part)
            if nxt is True:
                break
            node = node.setdefault(part, {})
        else:
            node[parts[-1]] = True
    return tree


def _include(v: Any, tree: dict) -> Any:
    if isinstance(v, list):
        return [_include(x, tree) for x in v if isinstance(x, (dict, list))]
    if not isinstance(v, dict):
        return _MISSING
    out = {}
    for k, x in v.items():
        if k in tree:
            if tree[k] is True:
                out[k] = x
            else:
                sub = _include(x, tree[k])
                if sub is not _MISSING:
                    out[k] = sub
    return out


def _exclude(v: Any, tree: dict) -> Any:
    if isinstance(v, list):
        return [_exclude(x, tree) for x in v]
    if not isinstance(v, dict):
        return v
    out = {}
    for k, x in v.items():
        if k in tree:
            if tree[k] is True:
                continue
            out[k] = _exclude(x, tree[k])
        else:
            out[k] = x
    return out


def _project(doc: dict, projection: Any) -> dict:
    if projection is None:
        return doc
    if isinstance(projection, (list, tuple)):
        projection = {k: 1 for k in projection}
    if not projection:
        return doc
    keep_id = bool(projection.get("_id", 1))
    fields = {k: v for k, v in projection.items() if k != "_id"}
    if any(isinstance(v, dict) for v in fields.values()):
        raise NotImplementedError("docstore: projection operators ($slice, $elemMatch) are not supported")
    if not fields:
        return doc if keep_id else {k: v for k, v in doc.items() if k != "_id"}
    if any(bool(v) for v in fields.values()):
        tree = _proj_tree(fields)
        if keep_id:
            tree["_id"] = True
        return _include(doc, tree)
    tree = _proj_tree(fields)
    if not keep_id:
        tree["_id"] = True
    return _exclude(doc, tree)


def _norm_sort(key_or_list: Any, direction: Any = None) -> list[tuple[str, int]]:
    if key_or_list is None:
        return []
    if isinstance(key_or_list, str):
        return [(key_or_list, int(direction or 1))]
    if isinstance(key_or_list, dict):
        return [(k, int(d)) for k, d in key_or_list.items()]
    return [(k, int(d)) for k, d in key_or_list]


def _sorted(docs: list[dict], spec: list[tuple[str, int]]) -> list[dict]:
    for path, direction in reversed(spec):
        def k(d, path=path, direction=direction):
            vals = _values(d, path.split("."))
            if not vals:
                return _sort_key(None)
            elems = []
            for v in vals:
                if isinstance(v, list):
                    elems.extend(v if v else [None])
                else:
                    elems.append(v)
            keys = [_sort_key(e) for e in elems]
            return min(keys) if direction > 0 else max(keys)
        docs = sorted(docs, key=k, reverse=direction < 0)
    return docs


# ----------------------------------------------------------------------------- aggregation

def _expr(e: Any, doc: dict) -> Any:
    if isinstance(e, str) and e.startswith("$") and not e.startswith("$$"):
        cur: Any = doc
        for p in e[1:].split("."):
            if isinstance(cur, dict):
                cur = cur.get(p, _MISSING)
            elif isinstance(cur, list):
                cur = [x.get(p) for x in cur if isinstance(x, dict) and p in x]
            else:
                return _MISSING
            if cur is _MISSING:
                return _MISSING
        return cur
    if isinstance(e, list):
        return [_expr(x, doc) for x in e]
    if isinstance(e, dict):
        if len(e) == 1 and next(iter(e)).startswith("$"):
            op, a = next(iter(e.items()))
            return _expr_op(op, a, doc)
        return {k: _expr(v, doc) for k, v in e.items()}
    return e


def _val(x: Any) -> Any:
    return None if x is _MISSING else x


def _expr_op(op: str, a: Any, doc: dict) -> Any:
    if op == "$literal":
        return a
    args = a if isinstance(a, list) else [a]
    if op == "$cond":
        if isinstance(a, dict):
            c, t, f = a["if"], a["then"], a["else"]
        else:
            c, t, f = a
        return _expr(t, doc) if _truthy(_expr(c, doc)) else _expr(f, doc)
    vals = [_val(_expr(x, doc)) for x in args]
    if op in ("$eq", "$ne", "$gt", "$gte", "$lt", "$lte", "$cmp"):
        ka, kb = _sort_key(vals[0]), _sort_key(vals[1])
        c = (ka > kb) - (ka < kb)
        return {"$eq": c == 0, "$ne": c != 0, "$gt": c > 0, "$gte": c >= 0, "$lt": c < 0, "$lte": c <= 0, "$cmp": c}[op]
    if op == "$and":
        return all(_truthy(v) for v in vals)
    if op == "$or":
        return any(_truthy(v) for v in vals)
    if op == "$not":
        return not _truthy(vals[0])
    if op == "$ifNull":
        return next((v for v in vals if v is not None), None)
    if op in ("$add", "$multiply"):
        if any(v is None for v in vals):
            return None
        out = 0 if op == "$add" else 1
        for v in vals:
            out = out + v if op == "$add" else out * v
        return out
    if op == "$subtract":
        return None if None in vals[:2] else vals[0] - vals[1]
    if op == "$divide":
        return None if None in vals[:2] else vals[0] / vals[1]
    if op == "$toLower":
        return (vals[0] or "").lower() if isinstance(vals[0], (str, type(None))) else str(vals[0]).lower()
    if op == "$toUpper":
        return (vals[0] or "").upper() if isinstance(vals[0], (str, type(None))) else str(vals[0]).upper()
    if op == "$concat":
        return None if any(v is None for v in vals) else "".join(vals)
    if op == "$size":
        return len(vals[0])
    raise NotImplementedError(f"docstore: aggregation expression {op} is not supported")


def _truthy(v: Any) -> bool:
    return not (v is None or v is _MISSING or v is False or (_is_num(v) and v == 0))


def _group(docs: list[dict], spec: dict) -> list[dict]:
    id_expr = spec["_id"]
    groups: dict[str, dict] = {}
    for d in docs:
        gid = _val(_expr(id_expr, d))
        if isinstance(gid, dict):
            gid = {k: v for k, v in gid.items() if v is not _MISSING}
        k = _key(gid)
        g = groups.get(k)
        if g is None:
            g = groups[k] = {"_id": gid, "_acc": {f: [] for f in spec if f != "_id"}}
        for field, acc in spec.items():
            if field == "_id":
                continue
            (aop, aexpr), = acc.items()
            g["_acc"][field].append(_expr(aexpr, d) if aop != "$count" else 1)
    out = []
    for g in groups.values():
        row = {"_id": g["_id"]}
        for field, acc in spec.items():
            if field == "_id":
                continue
            (aop, _), = acc.items()
            vals = g["_acc"][field]
            present = [v for v in vals if v is not _MISSING]
            if aop in ("$sum", "$count"):
                nums = [v for v in present if _is_num(v)]
                row[field] = sum(nums) if nums else 0
            elif aop == "$avg":
                nums = [v for v in present if _is_num(v)]
                row[field] = sum(nums) / len(nums) if nums else None
            elif aop in ("$max", "$min"):
                cands = [v for v in present if v is not None]
                row[field] = (max if aop == "$max" else min)(cands, key=_sort_key) if cands else None
            elif aop == "$first":
                row[field] = _val(vals[0]) if vals else None
            elif aop == "$last":
                row[field] = _val(vals[-1]) if vals else None
            elif aop == "$push":
                row[field] = present
            elif aop == "$addToSet":
                seen, res = set(), []
                for v in present:
                    if _key(v) not in seen:
                        seen.add(_key(v))
                        res.append(v)
                row[field] = res
            else:
                raise NotImplementedError(f"docstore: accumulator {aop} is not supported")
        out.append(row)
    return out


def _aggregate(docs: list[dict], pipeline: list[dict]) -> list[dict]:
    for stage in pipeline:
        (name, arg), = stage.items()
        if name == "$match":
            docs = [d for d in docs if _match(d, arg)]
        elif name == "$group":
            docs = _group(docs, arg)
        elif name == "$sort":
            docs = _sorted(docs, _norm_sort(arg))
        elif name == "$limit":
            docs = docs[:arg]
        elif name == "$skip":
            docs = docs[arg:]
        elif name == "$count":
            docs = [{arg: len(docs)}] if docs else []
        elif name == "$unwind":
            path = arg if isinstance(arg, str) else arg["path"]
            keep = isinstance(arg, dict) and arg.get("preserveNullAndEmptyArrays")
            field = path[1:]
            nxt = []
            for d in docs:
                v = _get(d, field)
                if isinstance(v, list) and v:
                    for el in v:
                        nd = copy.deepcopy(d)
                        _set(nd, field, el)
                        nxt.append(nd)
                elif keep or (v is not _MISSING and v is not None and not isinstance(v, list)):
                    nxt.append(d)
            docs = nxt
        elif name == "$project":
            computed = {k: v for k, v in arg.items() if not (v in (0, 1, True, False))}
            plain = {k: v for k, v in arg.items() if k not in computed}
            included = {k: 1 for k, v in plain.items() if k != "_id" and v}
            keep_id = bool(plain.get("_id", 1))
            nxt = []
            for d in docs:
                if computed or included:  # inclusion mode: only listed + computed fields (and _id unless excluded)
                    nd = _project(d, {**included, "_id": 1}) if included else ({"_id": d["_id"]} if "_id" in d else {})
                    if not keep_id:
                        nd.pop("_id", None)
                else:  # exclusion mode
                    nd = _project(d, plain)
                for k, e in computed.items():
                    v = _expr(e, d)
                    if v is not _MISSING:
                        _set(nd, k, v)
                nxt.append(nd)
            docs = nxt
        else:
            raise NotImplementedError(f"docstore: aggregation stage {name} is not supported")
    return docs


# ----------------------------------------------------------------------------- connection

class _Pool:
    """One asyncpg pool per event loop (tests and scripts each run their own loop)."""

    def __init__(self, url: str):
        self.url = url
        # Keyed by the loop object itself (weakly): id(loop) can be reused by a later loop after the
        # first is garbage-collected, which would hand out a pool bound to a dead loop.
        self._pools: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncpg.Pool]" = weakref.WeakKeyDictionary()
        self._locks: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock]" = weakref.WeakKeyDictionary()

    async def get(self) -> asyncpg.Pool:
        loop = asyncio.get_running_loop()
        pool = self._pools.get(loop)
        if pool is not None and not pool.is_closing():
            return pool
        lock = self._locks.setdefault(loop, asyncio.Lock())
        async with lock:
            pool = self._pools.get(loop)
            if pool is None or pool.is_closing():
                pool = await asyncpg.create_pool(self.url, min_size=1, max_size=int(os.environ.get("DB_POOL_SIZE", "10")))
                self._pools[loop] = pool
        return pool

    async def close(self):
        current = asyncio.get_running_loop()
        for loop, p in list(self._pools.items()):
            if loop is current:
                await p.close()
            else:
                try:  # a pool from a finished loop can't be awaited from this one; drop its sockets
                    p.terminate()
                except Exception:
                    pass
        self._pools.clear()


def _ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def _table_name(collection: str) -> str:
    if re.fullmatch(r"[a-z_][a-z0-9_]{0,62}", collection):
        return collection
    return "c_" + re.sub(r"[^a-z0-9_]", "_", collection.lower())[:40] + f"_{zlib.crc32(collection.encode()):08x}"


def _to_raise(e: Exception) -> Exception:
    if isinstance(e, asyncpg.exceptions.UniqueViolationError):
        return DuplicateKeyError(f"E11000 duplicate key error: {e.detail or e}", 11000)
    return e


# ----------------------------------------------------------------------------- cursors

class Cursor:
    def __init__(self, coll: "Collection", flt, projection, sort=None, skip=0, limit=0):
        self._c, self._flt, self._proj = coll, flt, projection
        self._sort = _norm_sort(sort)
        self._skip, self._limit = skip or 0, limit or 0
        self._buf: list | None = None

    def sort(self, key_or_list, direction=None):
        self._sort = _norm_sort(key_or_list, direction)
        return self

    def skip(self, n: int):
        self._skip = n
        return self

    def limit(self, n: int):
        self._limit = abs(n)
        return self

    def batch_size(self, _n):
        return self

    async def _docs(self) -> list:
        if self._limit and not self._sort:
            # Only the first skip+limit matches are needed: read in insertion-order batches and stop early.
            docs = (await self._c._first_matches(self._flt, self._skip + self._limit))[self._skip:]
            return [_project(d, self._proj) for d in docs]
        if self._limit:
            docs = await self._c._sorted_matches(self._flt, self._sort, self._skip + self._limit)
            if docs is not None:
                return [_project(d, self._proj) for d in docs[self._skip:]]
        docs = [d for _, d in await self._c._select(self._flt)]
        if self._sort:
            docs = _sorted(docs, self._sort)
        docs = docs[self._skip:]
        if self._limit:
            docs = docs[: self._limit]
        return [_project(d, self._proj) for d in docs]

    async def _run(self) -> deque:
        if self._buf is None:
            self._buf = deque(await self._docs())
        return self._buf

    async def to_list(self, length=None):
        buf = await self._run()
        n = len(buf) if length is None else min(length, len(buf))
        return [buf.popleft() for _ in range(n)]

    def __aiter__(self):
        return self

    async def __anext__(self):
        buf = await self._run()
        if not buf:
            raise StopAsyncIteration
        return buf.popleft()


class AggCursor(Cursor):
    def __init__(self, coll: "Collection", pipeline: list):
        self._c, self._pipeline = coll, pipeline
        self._buf = None

    async def _docs(self) -> list:
        first = self._pipeline[0] if self._pipeline else {}
        flt = first.get("$match") if "$match" in first else None
        docs = [d for _, d in await self._c._select(flt)]
        return _aggregate(docs, self._pipeline[1:] if flt is not None else self._pipeline)


# ----------------------------------------------------------------------------- audit hook

# Set by governance.start(): fn(collection_name, op, [(before, after), ...]) -> list of audit documents.
# Every insert, update and delete calls it and stores what it returns in AUDIT_COLLECTION on the same
# connection, inside the same transaction as the change: a change can't commit without its audit entry.
AUDIT_HOOK = None
AUDIT_COLLECTION = "audit_events"

# ----------------------------------------------------------------------------- collection

class Collection:
    def __init__(self, database: "Database", name: str):
        self.database, self.name = database, name
        self._pool = database.client._pool
        self._tbl = f"{_ident(database._schema)}.{_ident(_table_name(name))}"
        self._ready = False
        self._ttl: list[tuple[str, int]] = database._ttl.setdefault(name, [])
        self._last_purge = float("-inf")  # monotonic() counts from boot: 0 would skip purges on a fresh machine

    @property
    def full_name(self) -> str:
        return f"{self.database.name}.{self.name}"

    def __getattr__(self, item):
        # Deliberately no Mongo-style sub-collections: a driver method this module doesn't
        # implement must fail loudly, not turn into a collection called "users.bulk_write".
        raise _Unsupported(f"docstore: Collection.{item} is not supported")

    async def _conn_pool(self):
        pool = await self._pool.get()
        if not self._ready:
            await self.database._ensure_schema(pool)
            async with pool.acquire() as conn:
                async with conn.transaction():
                    await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", self._tbl)
                    await conn.execute(
                        f"CREATE TABLE IF NOT EXISTS {self._tbl} ("
                        "seq bigserial, _id text PRIMARY KEY, raw text NOT NULL, doc jsonb NOT NULL)"
                    )
                    base = _table_name(self.name)[:40]
                    await conn.execute(f"CREATE INDEX IF NOT EXISTS {_ident(base + '__doc')} ON {self._tbl} USING gin (doc jsonb_path_ops)")
                    await conn.execute(f"CREATE INDEX IF NOT EXISTS {_ident(base + '__seq')} ON {self._tbl} (seq)")
            self._ready = True
        if AUDIT_HOOK is not None and self.name != AUDIT_COLLECTION:
            audit = self.database[AUDIT_COLLECTION]
            if not audit._ready:  # create the audit table before a write needs it inside a transaction
                await audit._conn_pool()
        if self._ttl and time.monotonic() - self._last_purge > 60:
            self._last_purge = time.monotonic()
            async with pool.acquire() as conn:
                for field, secs in self._ttl:
                    path = "{" + ",".join(field.split(".")) + ",$date}"
                    # CASE guards the cast: only ISO strings (how dates are stored) are compared.
                    await conn.execute(
                        f"DELETE FROM {self._tbl} WHERE CASE WHEN jsonb_typeof(doc #> '{path}') = 'string' "
                        f"THEN (doc #>> '{path}')::timestamptz < now() - make_interval(secs => $1) ELSE false END",
                        float(secs),
                    )
        return pool

    async def _select(self, flt, conn=None, for_update=False) -> list[tuple[str, dict]]:
        w = _Where()
        where = w.filter(flt)
        sql = f"SELECT _id, raw FROM {self._tbl}" + (f" WHERE {where}" if where else "") + " ORDER BY seq"
        if for_update:
            sql += " FOR UPDATE"
        if conn is None:
            pool = await self._conn_pool()
            async with pool.acquire() as c:
                rows = await c.fetch(sql, *w.args)
        else:
            rows = await conn.fetch(sql, *w.args)
        out = []
        for r in rows:
            d = _load(r["raw"])
            if _match(d, flt):
                out.append((r["_id"], d))
        return out

    async def _first_matches(self, flt, need: int) -> list[dict]:
        """The first `need` documents matching `flt` in insertion order, fetched in batches."""
        w = _Where()
        where = w.filter(flt)
        n = len(w.args)
        batch = max(need * 2, 200)
        sql = (f"SELECT seq, raw FROM {self._tbl} WHERE seq > ${n + 1}" + (f" AND ({where})" if where else "")
               + f" ORDER BY seq LIMIT {batch}")
        out: list[dict] = []
        last = 0
        pool = await self._conn_pool()
        async with pool.acquire() as c:
            while len(out) < need:
                rows = await c.fetch(sql, *w.args, last)
                for r in rows:
                    d = _load(r["raw"])
                    if _match(d, flt):
                        out.append(d)
                if len(rows) < batch:
                    break
                last = rows[-1]["seq"]
        return out[:need]

    async def _sorted_matches(self, flt, spec, need: int) -> list[dict] | None:
        """The first `need` matches in `spec` order, sorted by Postgres. Mongo's order is reproduced for sort
        values that are missing, null, numbers or strings (byte order, ties in insertion order, as _sorted);
        if any candidate row has anything else (array, object, bool, date, a path through an array, or a NUL
        that jsonb drops), returns None and the caller sorts in Python."""
        if any(p.isdigit() or p.startswith("$") for path, _ in spec for p in path.split(".")):
            return None
        w = _Where()
        where = w.filter(flt)
        odd, order = ["position(chr(92) || 'u0000' in raw) > 0"], []
        for path, direction in spec:
            parts = path.split(".")
            p = f"{w.arg(parts)}::text[]"  # field names are parameters, never SQL text
            typ = f"jsonb_typeof(doc #> {p})"
            odd.append(f"{typ} NOT IN ('string', 'number', 'null')")
            odd += [f"jsonb_typeof(doc #> ({p})[1:{i}]) = 'array'" for i in range(1, len(parts))]
            d = "DESC" if direction < 0 else "ASC"
            order += [f"CASE {typ} WHEN 'number' THEN 2 WHEN 'string' THEN 3 ELSE 1 END {d}",
                      f"CASE WHEN {typ} = 'number' THEN (doc #>> {p})::numeric END {d}",
                      f"(CASE WHEN {typ} = 'string' THEN doc #>> {p} END) COLLATE \"C\" {d}"]
        base = f"FROM {self._tbl} WHERE " + (f"({where})" if where else "true")
        batch = max(need * 2, 200)
        sql = f"SELECT raw {base} ORDER BY {', '.join(order)}, seq LIMIT {batch} OFFSET ${len(w.args) + 1}"
        out: list[dict] = []
        pool = await self._conn_pool()
        async with pool.acquire() as c, c.transaction(isolation="repeatable_read", readonly=True):
            if await c.fetchval(f"SELECT 1 {base} AND ({' OR '.join(odd)}) LIMIT 1", *w.args):
                return None
            offset = 0
            while len(out) < need:
                rows = await c.fetch(sql, *w.args, offset)
                out += [d for d in (_load(r["raw"]) for r in rows) if _match(d, flt)]
                if len(rows) < batch:
                    break
                offset += batch
        return out[:need]

    # ---- reads

    def find(self, filter=None, projection=None, *, sort=None, skip=0, limit=0, **_ignored):
        return Cursor(self, filter, projection, sort=sort, skip=skip, limit=limit)

    async def find_one(self, filter=None, projection=None, *args, sort=None, skip=0, **_ignored):
        if filter is not None and not isinstance(filter, dict):
            filter = {"_id": filter}
        docs = await Cursor(self, filter, projection, sort=sort, skip=skip, limit=1).to_list(1)
        return docs[0] if docs else None

    async def count_documents(self, filter=None, *, skip=0, limit=0, **_ignored):
        w = _Where()
        where = w.filter(filter or {})
        if w.exact:  # the SQL is the exact filter: let Postgres count instead of loading every row
            pool = await self._conn_pool()
            async with pool.acquire() as c:
                n = await c.fetchval(f"SELECT count(*) FROM {self._tbl}" + (f" WHERE {where}" if where else ""), *w.args)
        else:
            n = len(await self._select(filter or {}))
        n = max(0, n - (skip or 0))
        return min(n, limit) if limit else n

    async def estimated_document_count(self, **_ignored):
        pool = await self._conn_pool()
        async with pool.acquire() as c:
            return await c.fetchval(f"SELECT count(*) FROM {self._tbl}")

    async def distinct(self, key, filter=None, **_ignored):
        seen, out = set(), []
        for _, d in await self._select(filter):
            for v in _values(d, key.split(".")):
                for x in (v if isinstance(v, list) else [v]):
                    k = _key(float(x) if _is_num(x) and not isinstance(x, Decimal128) else x)
                    if k not in seen:
                        seen.add(k)
                        out.append(x)
        return out

    def aggregate(self, pipeline, **_ignored):
        return AggCursor(self, list(pipeline))

    # ---- writes

    async def _insert(self, conn, doc: dict):
        raw = _dump(doc)
        try:
            await conn.execute(
                f"INSERT INTO {self._tbl} (_id, raw, doc) VALUES ($1, $2, $3::jsonb)",
                _key(doc["_id"]), raw, _jsonb_text(raw),
            )
        except asyncpg.exceptions.UniqueViolationError as e:
            raise _to_raise(e) from None

    async def _record(self, conn, op: str, pairs: list) -> None:
        """Store the audit entries for a write, on the write's own connection and transaction."""
        if AUDIT_HOOK is None or not pairs or self.name == AUDIT_COLLECTION:
            return
        audit = self.database[AUDIT_COLLECTION]
        for entry in AUDIT_HOOK(self.name, op, pairs):
            entry.setdefault("_id", ObjectId())
            await audit._insert(conn, entry)

    async def insert_one(self, document, **_ignored):
        if "_id" not in document:
            document["_id"] = ObjectId()
        pool = await self._conn_pool()
        async with pool.acquire() as conn:
            async with conn.transaction():
                await self._insert(conn, document)
                await self._record(conn, "insert", [(None, document)])
        return InsertOneResult(document["_id"], True)

    async def insert_many(self, documents, ordered=True, **_ignored):
        documents = list(documents)
        for d in documents:
            if "_id" not in d:
                d["_id"] = ObjectId()
        pool = await self._conn_pool()
        first_err = None
        async with pool.acquire() as conn:
            rows = []
            for d in documents:
                raw = _dump(d)
                rows.append((_key(d["_id"]), raw, _jsonb_text(raw)))
            async with conn.transaction():
                try:
                    async with conn.transaction():  # savepoint: a duplicate falls back to one-by-one
                        await conn.executemany(f"INSERT INTO {self._tbl} (_id, raw, doc) VALUES ($1, $2, $3::jsonb)", rows)
                    inserted = documents
                except asyncpg.exceptions.UniqueViolationError:
                    # Mongo semantics: ordered keeps the docs before the first duplicate and stops;
                    # unordered inserts every other doc and then reports the first duplicate.
                    inserted = []
                    for d in documents:
                        try:
                            async with conn.transaction():
                                await self._insert(conn, d)
                            inserted.append(d)
                        except DuplicateKeyError as e:
                            first_err = first_err or e
                            if ordered:
                                break
                await self._record(conn, "insert", [(None, d) for d in inserted])
        if first_err:
            raise first_err
        return InsertManyResult([d["_id"] for d in documents], True)

    async def _write(self, conn, key: str, doc: dict):
        raw = _dump(doc)
        try:
            await conn.execute(f"UPDATE {self._tbl} SET raw = $2, doc = $3::jsonb WHERE _id = $1", key, raw, _jsonb_text(raw))
        except asyncpg.exceptions.UniqueViolationError as e:
            raise _to_raise(e) from None

    async def _lock_targets(self, conn, filter, many: bool, sort=None) -> list[tuple[str, dict]]:
        """Find the rows a write will touch WITHOUT locking, then lock only those rows and re-check them.

        Locking every candidate row (SELECT ... FOR UPDATE over whatever the SQL push-down can't exclude)
        would lock whole tables for filters that aren't pushed down. Re-checking under the lock keeps
        the write correct if a row changed between the read and the lock.
        """
        for _ in range(5):
            rows = await self._select(filter, conn=conn)
            if sort and rows:
                order = _sorted([d for _, d in rows], _norm_sort(sort))
                by_id = {id(d): (k, d) for k, d in rows}
                rows = [by_id[id(d)] for d in order]
            targets = rows if many else rows[:1]
            if not targets:
                return []
            keys = [k for k, _ in targets]
            locked = await conn.fetch(f"SELECT _id, raw FROM {self._tbl} WHERE _id = ANY($1::text[]) ORDER BY seq FOR UPDATE", keys)
            fresh = {r["_id"]: _load(r["raw"]) for r in locked}
            still = [(k, fresh[k]) for k in keys if k in fresh and _match(fresh[k], filter)]
            if many or still:
                return still
            # The single target changed or vanished between read and lock: look again.
        return []

    async def _update(self, filter, update, *, many: bool, upsert: bool, sort=None, return_doc=None, projection=None):
        """Shared engine for update_one / update_many / find_one_and_update. Locks only the target rows."""
        pool = await self._conn_pool()
        async with pool.acquire() as conn:
            async with conn.transaction():
                rows = await self._lock_targets(conn, filter, many, sort)
                if not rows and upsert:
                    # Serialise concurrent upserts on this collection, then re-check.
                    await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", self._tbl + ":upsert")
                    rows = await self._lock_targets(conn, filter, many, sort)
                if not rows:
                    if not upsert:
                        return UpdateResult({"n": 0, "nModified": 0}, True), None, None
                    new = _apply_update(_upsert_seed(filter), update, is_insert=True)
                    if "_id" not in new:
                        new = {"_id": ObjectId(), **new}
                    await self._insert(conn, new)
                    await self._record(conn, "insert", [(None, new)])
                    return UpdateResult({"n": 1, "nModified": 0, "upserted": new["_id"]}, True), None, new
                modified = 0
                before = after = None
                changed = []
                for key, doc in (rows if many else rows[:1]):
                    new = _apply_update(doc, update, is_insert=False)
                    if "_id" in doc and not _eq(new.get("_id"), doc["_id"]):
                        raise OperationFailure("Performing an update on the path '_id' would modify the immutable field '_id'", 66)
                    if _dump(new) != _dump(doc):
                        await self._write(conn, key, new)
                        modified += 1
                        changed.append((doc, new))
                    before, after = doc, new
                await self._record(conn, "update", changed)
                return UpdateResult({"n": len(rows) if many else 1, "nModified": modified}, True), before, after

    async def update_one(self, filter, update, upsert=False, **_ignored):
        return (await self._update(filter, update, many=False, upsert=upsert))[0]

    async def update_many(self, filter, update, upsert=False, **_ignored):
        return (await self._update(filter, update, many=True, upsert=upsert))[0]

    async def replace_one(self, filter, replacement, upsert=False, **_ignored):
        if any(k.startswith("$") for k in replacement):
            raise ValueError("replacement can not include $ operators")
        return (await self._update(filter, replacement, many=False, upsert=upsert))[0]

    async def find_one_and_update(self, filter, update, projection=None, sort=None, upsert=False, return_document=False, **_ignored):
        _, before, after = await self._update(filter, update, many=False, upsert=upsert, sort=sort)
        doc = after if return_document else before
        return _project(doc, projection) if doc is not None else None

    async def find_one_and_replace(self, filter, replacement, projection=None, sort=None, upsert=False, return_document=False, **_ignored):
        return await self.find_one_and_update(filter, replacement, projection, sort, upsert, return_document)

    async def _delete(self, filter, many: bool, sort=None):
        pool = await self._conn_pool()
        async with pool.acquire() as conn:
            async with conn.transaction():
                rows = await self._lock_targets(conn, filter, many, sort)
                if rows:
                    await conn.execute(f"DELETE FROM {self._tbl} WHERE _id = ANY($1::text[])", [k for k, _ in rows])
                    await self._record(conn, "delete", [(d, None) for _, d in rows])
                return rows

    async def delete_one(self, filter, **_ignored):
        return DeleteResult({"n": len(await self._delete(filter, False))}, True)

    async def delete_many(self, filter, **_ignored):
        return DeleteResult({"n": len(await self._delete(filter, True))}, True)

    async def find_one_and_delete(self, filter, projection=None, sort=None, **_ignored):
        rows = await self._delete(filter, False, sort=sort)
        return _project(rows[0][1], projection) if rows else None

    # ---- indexes & admin

    async def create_index(self, keys, **kwargs):
        spec = _norm_sort(keys)
        name = kwargs.get("name") or "_".join(f"{k}_{d}" for k, d in spec)
        ttl = kwargs.get("expireAfterSeconds")
        if ttl is not None:
            entry = (spec[0][0], int(ttl))
            if entry not in self._ttl:
                self._ttl.append(entry)
        if not kwargs.get("unique"):
            return name  # the GIN index already serves equality look-ups on any field
        pool = await self._conn_pool()
        exprs = ", ".join("(doc #>> '{" + ",".join(k.split(".")) + "}')" for k, _ in spec)
        preds = []
        if kwargs.get("sparse"):
            preds += [f"doc #> '{{{','.join(k.split('.'))}}}' IS NOT NULL" for k, _ in spec]
        for k, v in (kwargs.get("partialFilterExpression") or {}).items():
            path = "{" + ",".join(k.split(".")) + "}"
            if isinstance(v, dict) and set(v) == {"$type"}:
                t = {"string": "string", "number": "number", "bool": "boolean", "object": "object", "array": "array"}[v["$type"]]
                preds.append(f"jsonb_typeof(doc #> '{path}') = '{t}'")
            elif isinstance(v, dict) and set(v) == {"$exists"} and v["$exists"]:
                preds.append(f"doc #> '{path}' IS NOT NULL")
            elif _pushable_scalar(v):
                preds.append(f"doc #> '{path}' = '{json.dumps(v)}'::jsonb")
            else:
                raise NotImplementedError(f"docstore: partialFilterExpression {k}={v!r} is not supported")
        idx = _ident((_table_name(self.name)[:30] + "__" + re.sub(r"\W", "_", name))[:63])
        sql = f"CREATE UNIQUE INDEX IF NOT EXISTS {idx} ON {self._tbl} ({exprs})" + (f" WHERE {' AND '.join(preds)}" if preds else "")
        async with pool.acquire() as conn:
            try:
                await conn.execute(sql)
            except asyncpg.PostgresError as e:
                raise OperationFailure(f"index build failed: {e}") from None
        return name

    async def create_indexes(self, indexes, **_ignored):
        return [await self.create_index(i.document["key"].items(), **{k: v for k, v in i.document.items() if k != "key"}) for i in indexes]

    async def drop(self, **_ignored):
        pool = await self._pool.get()
        async with pool.acquire() as conn:
            await conn.execute(f"DROP TABLE IF EXISTS {self._tbl}")
        self._ready = False
        self.database._collections.pop(self.name, None)


# ----------------------------------------------------------------------------- database / client

class Database:
    def __init__(self, client: "AsyncIOMotorClient", name: str):
        self.client, self.name = client, name
        self._schema = re.sub(r"[^a-z0-9_]", "_", name.lower())[:63] or "public"
        self._collections: dict[str, Collection] = {}
        self._ttl: dict[str, list] = {}
        self._schema_ready = False

    async def _ensure_schema(self, pool):
        if not self._schema_ready:
            async with pool.acquire() as conn:
                async with conn.transaction():
                    await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", "schema:" + self._schema)
                    await conn.execute(f"CREATE SCHEMA IF NOT EXISTS {_ident(self._schema)}")
            self._schema_ready = True

    def __getitem__(self, name: str) -> Collection:
        coll = self._collections.get(name)
        if coll is None:
            coll = self._collections[name] = Collection(self, name)
        return coll

    def __getattr__(self, name: str) -> Collection:
        if name.startswith("_"):
            raise AttributeError(name)
        return self[name]

    def get_collection(self, name: str, **_ignored) -> Collection:
        return self[name]

    async def list_collection_names(self, **_ignored) -> list[str]:
        pool = await self.client._pool.get()
        async with pool.acquire() as conn:
            rows = await conn.fetch(
                "SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name", self._schema
            )
        return [r["table_name"] for r in rows]

    async def drop_collection(self, name: str, **_ignored):
        await self[name].drop()

    async def command(self, cmd, *args, **kwargs):
        name = cmd if isinstance(cmd, str) else next(iter(cmd))
        if name == "ping":
            pool = await self.client._pool.get()
            async with pool.acquire() as conn:
                await conn.fetchval("SELECT 1")
            return {"ok": 1.0}
        raise NotImplementedError(f"docstore: command {name} is not supported")


class AsyncIOMotorClient:
    """Drop-in for motor.motor_asyncio.AsyncIOMotorClient, taking a postgresql:// URL."""

    def __init__(self, url: str, *args, **kwargs):
        if not str(url).startswith(("postgres://", "postgresql://")):
            raise ValueError("docstore expects a postgresql:// URL (DATABASE_URL), not a MongoDB URL")
        self._pool = _Pool(url)
        self._dbs: dict[str, Database] = {}

    def __getitem__(self, name: str) -> Database:
        db = self._dbs.get(name)
        if db is None:
            db = self._dbs[name] = Database(self, name)
        return db

    def __getattr__(self, name: str) -> Database:
        if name.startswith("_"):
            raise AttributeError(name)
        return self[name]

    def get_database(self, name: str, **_ignored) -> Database:
        return self[name]

    def close(self):
        # Motor's close() is synchronous; schedule pool shutdown if a loop is running.
        try:
            asyncio.get_running_loop().create_task(self._pool.close())
        except RuntimeError:
            pass


AsyncIOMotorDatabase = Database
AsyncIOMotorCollection = Collection
