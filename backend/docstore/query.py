"""Mongo query matching in Python, and the SQL that narrows candidate rows (always a superset)."""
from __future__ import annotations

import datetime as _dt
import hashlib
import json
import math
import re
from decimal import Decimal
from typing import Any, NamedTuple

from bson import ObjectId
from bson.decimal128 import Decimal128

from .values import _cmp, _eq, _is_num, _key, _values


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


# ----------------------------------------------------------------------------- derived fields (#556)
# A derived value ends in "#" and the md5 of the fields it was worked out from, each as "<jsonb type>:<text>" the way
# Postgres prints them (jsonb_typeof, ->>), joined by \x1f. Python and SQL produce the same text for strings, booleans,
# null, missing fields and ordinary numbers; where they might not (an object, a date, an unusual number) the value
# just doesn't count as fresh, so a reader works it out instead. Equal texts mean equal values, so a fresh value is
# never one worked out from other fields than those stored now.

def _typed_text(doc: dict, field: str) -> str:
    if field not in doc:
        return "missing:"
    v = doc[field]
    if v is None:
        return "null:"
    if isinstance(v, bool):
        return "boolean:" + ("true" if v else "false")
    if isinstance(v, str):
        return "string:" + v
    if isinstance(v, int) or (isinstance(v, float) and math.isfinite(v)):
        return "number:" + json.dumps(v)
    return "other:" + repr(v)  # never matches SQL's text: such a value is never fresh


def derived_digest(doc: dict, depends) -> str:
    return hashlib.md5("\x1f".join(_typed_text(doc, f) for f in depends).encode("utf-8")).hexdigest()


def derived_fresh(doc: dict, field: str, depends) -> bool:
    value = doc.get(field)
    return isinstance(value, str) and value.endswith("#" + derived_digest(doc, depends))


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


class _StringSet(frozenset):
    """Only for the in-memory recheck of large, entirely string membership lists."""


def _for_recheck(flt):
    if not isinstance(flt, dict):
        return flt
    prepared = dict(flt)
    for field, spec in flt.items():
        if field in ("$and", "$or", "$nor") and isinstance(spec, (list, tuple)):
            prepared[field] = [_for_recheck(child) for child in spec]
        elif not field.startswith("$") and isinstance(spec, dict):
            for op in ("$in", "$nin"):
                values = spec.get(op)
                if isinstance(values, (list, tuple)) and len(values) >= 32 and all(type(x) is str for x in values):
                    prepared[field] = {**prepared[field], op: _StringSet(values)}
    return prepared


def _op_match(values: list, op: str, arg: Any, spec: dict) -> bool:
    if op in ("$in", "$nin") and isinstance(arg, _StringSet):
        found = any(isinstance(v, str) and v in arg for v in _expand(values))
        return found if op == "$in" else not found
    if op == "$eq":
        return _eq_match(values, arg)
    if op == "$ne":
        return not _eq_match(values, arg)
    if op == "$in":
        if any(isinstance(v, str) and v in arg for v in _expand(values)):  # a string in a long list: no test per entry
            return True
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
        elif key == "$derived":  # {"field", "depends", "fresh"}: is the field's value fresh, as wanted? (#556)
            if derived_fresh(doc, spec["field"], spec["depends"]) != bool(spec["fresh"]):
                return False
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

# Index-matchable SQL for a top-level field with a plain name (the only names inlined into SQL text; any other
# path stays a parameter). query_indexes.py builds B-tree indexes on exactly these expressions, so they must
# not change without changing the indexes.
_PLAIN = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,62}\Z")
IN_LIST_MAX = 10  # a longer list of strings is one array test, not a test per value (string_in, #933)
                  # (any list, for the fields in _Where.one_pass)
NUL_ROWS = "position(chr(92) || 'u0000' in raw) > 0"  # a string holding NUL: jsonb dropped it, raw has it


def plain_field(key: str) -> bool:
    return bool(_PLAIN.match(key)) and key != "_id"


def string_key(field: str) -> str:
    """The field's text when it is a string, compared byte-wise as Mongo does; NULL when missing or null."""
    return f"((doc ->> '{field}') COLLATE \"C\")"


def not_string(field: str) -> str:
    """Rows whose value is neither a string nor null/missing: arrays, numbers, objects, dates, booleans."""
    return f"(jsonb_typeof(doc -> '{field}') NOT IN ('string', 'null'))"


class Via(NamedTuple):
    """In a docstore.read_together() filter, instead of a value: any string that top-level `field` holds (alone or in a
    list) in the documents of read number `part`, an earlier one of the same call. So a car, its covers, their agents
    and the agents' dealerships are one read, not four that each wait for the one before."""
    part: int
    field: str

    def strings(self, docs) -> list[str]:
        held = (v for d in docs for v in _expand(_values(d, [self.field])))
        return list(dict.fromkeys(v for v in held if isinstance(v, str)))


class _Where:
    """Translate the parts of a filter SQL can narrow on. The SQL result is always a SUPERSET of the matches
    (rows are re-checked with _match in Python); `exact` stays True only while every clause was translated
    with exactly Mongo's meaning, so the SQL alone can be trusted (used for count(*)). `odd` lists conditions
    for the rare rows where a string range can't be judged in SQL: exactness then holds for every other row."""

    def __init__(self, tbl: str | None = None):
        self.args: list[Any] = []
        self.exact = True
        self.odd: list[str] = []
        self.tbl = tbl  # the table whose raw_only flags derived() may use, when trustworthy (_read_whole_sql)
        self.indexed: frozenset = frozenset()  # fields with an index of their own (Collection._filter_sql)
        self.one_pass: frozenset = frozenset()  # fields whose lists are always one test, however short
        self.nul = NUL_ROWS  # how the table being filtered tells such a row (Collection._nul)

    def arg(self, v: Any) -> str:
        self.args.append(v)
        return f"${len(self.args)}"

    def field_eq(self, key: str, value: Any) -> str | None:
        if key == "_id":
            if isinstance(value, str) and "\x00" in value:
                return "FALSE"  # no stored _id can contain NUL (PostgreSQL text can't), so nothing matches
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
        if isinstance(value, str) and key in self.indexed:
            return self.string_is(key, [value])
        forms = dict.fromkeys(json.dumps(f) for f in _containment_forms(parts, value))
        return "(" + " OR ".join(f"doc @> {self.arg(f)}::jsonb" for f in forms) + ")"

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

    def string_range(self, field: str, ops: dict) -> str:
        """All string range operators on a plain field as one index-usable clause. Only strings can match a string
        range (Mongo compares like with like), so the SQL keeps strings in range plus the rows it can't judge:
        other types (an array may hold a match) and NUL-bearing strings; the Python re-check decides those."""
        cond = " AND ".join(f"{string_key(field)} {_RANGE_SQL[op]} {self.arg(v)}" for op, v in ops.items())
        self.odd.append(f"{not_string(field)} OR {self.nul}")
        return f"(({cond}) OR {not_string(field)} OR {self.nul})"

    def string_in(self, field: str, values) -> str:
        """`$in` with strings on a plain field, as one test against an array (#933). One containment test per value
        made Postgres read the whole row once for each: 500 ids against 6,000 cars took 19 s. It matches a string equal
        to one of the values, or an array holding one, exactly but for rows holding NUL (jsonb dropped it), which a
        count checks in Python. Both halves are the expressions query_indexes.py indexes, so a field listed there is
        looked up in an index; any other field costs one pass over the rows the rest of the filter leaves."""
        self.odd.append(self.nul)
        return self.string_is(field, values)

    def string_is(self, field: str, values) -> str:
        """The field is one of these strings, or an array holding one."""
        return self._string_among(field, f"{self.arg(sorted(set(values)))}::text[]")

    def string_via(self, field: str, via) -> str:
        """The field is, or holds, one of the strings an earlier read of this statement found (docstore.Via)."""
        self.exact = False
        held = f"doc -> '{via.field}'"
        return self._string_among(field, (
            f"ARRAY(SELECT v FROM r{via.part}, jsonb_array_elements_text(CASE jsonb_typeof({held}) WHEN 'array' THEN {held} "
            f"WHEN 'string' THEN jsonb_build_array({held}) ELSE '[]' END) v)"))

    @staticmethod
    def _string_among(field: str, wanted: str) -> str:
        value = f"doc -> '{field}'"
        return (f"(({string_key(field)} = ANY({wanted}) AND jsonb_typeof({value}) = 'string') OR "
                f"({not_string(field)} AND jsonb_typeof({value}) = 'array' AND ({value}) ?| {wanted}))")

    def field(self, key: str, spec: Any) -> str | None:
        if isinstance(spec, Via):
            return self.string_via(key, spec)
        if not _is_ops(spec):
            return self.field_eq(key, spec)
        clauses = []
        ranges = {op: v for op, v in spec.items() if op in _RANGE_SQL}
        if ranges and plain_field(key) and all(isinstance(v, str) and "\x00" not in v for v in ranges.values()):
            clauses.append(self.string_range(key, ranges))
            spec = {op: v for op, v in spec.items() if op not in ranges}
        for op, arg in spec.items():
            mark = len(self.args)
            if op == "$eq":
                c = self.field_eq(key, arg)
            elif op == "$in" and isinstance(arg, (list, tuple)) and not arg:
                c = "FALSE"  # one of nothing: no document matches, so no table is read (#1459)
            elif (op == "$in" and isinstance(arg, (list, tuple)) and None in arg and plain_field(key)
                  and all(a is None or isinstance(a, str) and "\x00" not in a for a in arg)):
                # One of these strings, or not set. Only a string that is none of them is dropped; anything else (missing,
                # null, an array) is re-checked. Left out, a list read every row the rest of the filter named (#1444).
                listed = self.arg(sorted({a for a in arg if a is not None}))
                c = f"({string_key(key)} = ANY({listed}::text[]) OR jsonb_typeof(doc -> '{key}') IS DISTINCT FROM 'string' OR {self.nul})"
                self.exact = False
            elif op == "$in" and isinstance(arg, (list, tuple)) and all(_pushable_scalar(a) or isinstance(a, ObjectId) for a in arg):
                if key == "_id":
                    c = f"_id = ANY({self.arg([_key(a) for a in arg])}::text[])"
                elif (len(arg) > (1 if key in self.one_pass else IN_LIST_MAX) and plain_field(key)
                      and all(isinstance(a, str) for a in arg)):
                    c = self.string_in(key, arg)
                else:
                    subs = [self.field_eq(key, a) for a in arg]
                    c = None if any(s is None for s in subs) else "(" + " OR ".join(subs) + ")"
            elif op == "$not" and arg == {"$type": "string"} and plain_field(key):
                # Not a string (missing, null or any other type): a superset, re-checked in Python like the rest.
                c = f"(jsonb_typeof(doc -> '{key}') IS DISTINCT FROM 'string' OR {self.nul})"
                self.exact = False
            elif op == "$ne" and (type(arg) is int or (type(arg) is float and math.isfinite(arg))) \
                    and key != "_id" and not any(p.isdigit() or p.startswith("$") for p in key.split(".")):
                # Drops only rows whose value, read straight down the path, is that number (jsonb compares numbers
                # by value, 4 = 4.0): those can't match. Anything else (missing, an array on the way) is re-checked.
                c = f"(doc #> {self.arg(key.split('.'))}::text[]) IS DISTINCT FROM {self.arg(json.dumps(arg))}::jsonb"
                self.exact = False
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

    def derived(self, spec: dict) -> str:
        """`$derived` (#556): the field's value is fresh (it ends in the digest of its fields as stored now,
        derived_digest), or not. Checked per row by the reading statement itself, on `doc`. `doc` is lossy where
        `raw` holds a NUL (jsonb drops it) or a number in exponent form (jsonb rewrites it), and its text of anything but
        a string, number, boolean or null isn't what Python digests. On such a row SQL can't tell, so the row is a
        candidate either way (fresh or not) and Python, reading `raw`, decides: SQL's candidates are always a superset of
        Python's matches (review of #574)."""
        texts, plain = [], []
        for f in spec["depends"]:
            p = f"{self.arg([f])}::text[]"
            texts.append(f"coalesce(jsonb_typeof(doc #> {p}), 'missing') || ':' || coalesce(doc #>> {p}, '')")
            plain.append(f"coalesce(jsonb_typeof(doc #> {p}), 'null') IN ('string', 'number', 'boolean', 'null')")
        v = f"{self.arg([spec['field']])}::text[]"
        fresh = (f"coalesce(jsonb_typeof(doc #> {v}) = 'string' AND right(doc #>> {v}, 33) = "
                 f"'#' || md5(concat_ws(chr(31), {', '.join(texts)})), false)")
        from . import _read_whole_sql  # the read-whole check, exactly as the projection decides it
        unsure = f"({_read_whole_sql(self.tbl, self.args)} OR NOT ({' AND '.join(plain)}))"
        self.exact = False
        return f"({unsure} OR {fresh})" if spec["fresh"] else f"({unsure} OR NOT {fresh})"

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
                    either = "(" + " OR ".join(subs) + ")"
                    # Postgres unpacks the document again for every field a clause names, and `$derived` names some
                    # forty: judged on one unpacked copy it costs a fifth (#1444). No index serves such an OR.
                    clauses.append(f"(SELECT {either} FROM (SELECT doc || '{{}}'::jsonb AS doc OFFSET 0) unpacked)"
                                   if any("$derived" in f for f in spec) else either)
                else:
                    self.exact = False
                    del self.args[mark:]  # one branch can't be narrowed, so the OR can't be either
            elif key == "$derived":
                clauses.append(self.derived(spec))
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
