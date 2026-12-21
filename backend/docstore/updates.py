"""Update operators ($set, $inc, $push, ...), projections and sorting."""
from __future__ import annotations

import copy
import datetime as _dt
from typing import Any, Iterable

from pymongo.errors import OperationFailure

from .query import _field_match, _is_ops, _match
from .values import _eq, _get, _MISSING, _set, _sort_key, _unset, _values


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
    return _project_many([doc], projection)[0]


def _project_many(docs: list[dict], projection: Any) -> list[dict]:
    """Build one projection tree per result set, never shared across requests."""
    if not docs:
        return docs
    if projection is None:
        return docs
    if isinstance(projection, (list, tuple)):
        projection = {k: 1 for k in projection}
    if not projection:
        return docs
    keep_id = bool(projection.get("_id", 1))
    fields = {k: v for k, v in projection.items() if k != "_id"}
    if any(isinstance(v, dict) for v in fields.values()):
        raise NotImplementedError("docstore: projection operators ($slice, $elemMatch) are not supported")
    if not fields:
        return docs if keep_id else [{k: v for k, v in doc.items() if k != "_id"} for doc in docs]
    if any(bool(v) for v in fields.values()):
        tree = _proj_tree(fields)
        if keep_id:
            tree["_id"] = True
        if all(v is True for v in tree.values()):
            return [{k: v for k, v in doc.items() if k in tree} for doc in docs]
        return [_include(doc, tree) for doc in docs]
    tree = _proj_tree(fields)
    if not keep_id:
        tree["_id"] = True
    return [_exclude(doc, tree) for doc in docs]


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
