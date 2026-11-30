"""The aggregation pipeline stages and expressions this codebase uses."""
from __future__ import annotations

import copy
from typing import Any

from .query import _match
from .updates import _norm_sort, _project, _sorted
from .values import _get, _is_num, _key, _MISSING, _set, _sort_key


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
