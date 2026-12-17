"""Bounded projections of the business ledger. Never prepare collections on a monitoring request."""
from __future__ import annotations

import json
from datetime import date, datetime, time, timezone

import docstore
from billing.items import ITEMS
from billing.sync import MAX_ATTEMPTS
from core.billing_wall import SAST, month_start

CAP = 4000
DETAIL_CAP = 20000


class LimitReached(Exception):
    """Withhold a whole snapshot instead of advertising incomplete financial totals."""


async def _rows(conn, sql, *args):
    rows = await conn.fetch(f"{sql} LIMIT {CAP + 1}", *args)
    if len(rows) > CAP:
        raise LimitReached
    return [dict(row) for row in rows]


async def _ledger(conn, db, start, stop, oldest, details):
    table = db["billing_invoices"]._tbl
    valid = "doc->>'state' IN ('open','paid') AND doc->>'currency' = 'ZAR'"
    selected = "(doc->>'issuing_date' >= $1 AND doc->>'issuing_date' < $2)"
    history = await _rows(conn, f"""
        SELECT left(doc->>'issuing_date',7) AS month, count(*) AS count,
               sum((doc->>'total_cents')::bigint)::bigint AS gross,
               sum(CASE WHEN doc->>'state'='paid' THEN (doc->>'total_cents')::bigint
                        ELSE coalesce((doc->>'paid_cents')::bigint,0) END)::bigint AS collected
        FROM {table} WHERE {valid} AND {selected} GROUP BY 1""", oldest, stop)
    # In summary mode no number, line array or dealership name crosses the wire.
    params = [start, stop]
    extra = ""
    if details:
        params.append(list(ITEMS))
        extra = """, doc->>'number' AS number, doc->>'issuing_date' AS issued,
             (SELECT jsonb_agg(jsonb_build_array(
                 CASE WHEN fee->>'type'='subscription' THEN 'subscription'
                      WHEN fee->>'type'='charge' AND fee->>'code'=ANY($3::text[]) THEN fee->>'code' ELSE 'other' END,
                 fee->'units',fee->'amount_cents'))
              FROM jsonb_array_elements(doc->'lines') fee)::text AS lines"""
    invoices = await _rows(conn, f"""
        SELECT doc->>'id' AS id, doc->>'payer' AS payer, doc->>'due_date' AS due,
               doc->>'state' AS state, {selected} AS selected,
               (doc->>'total_cents')::bigint AS total, (doc->>'subtotal_cents')::bigint AS net,
               (doc->>'vat_cents')::bigint AS vat, coalesce((doc->>'paid_cents')::bigint,0) AS paid,
               CASE WHEN doc->>'pdf_at' IS NOT NULL THEN 'sealed'
                    WHEN doc->>'pdf_error' IS NOT NULL THEN 'blocked' ELSE 'waiting' END AS pdf,
               doc->>'lago_mark' AS mark, coalesce(doc->>'check','incomplete') AS check_state
               {extra}
        FROM {table} WHERE {valid} AND (doc->>'state'='open' OR {selected})""", *params)
    if details:
        for invoice in invoices:
            invoice["lines"] = json.loads(invoice["lines"] or "[]")
        if sum(len(row["lines"]) for row in invoices) > DETAIL_CAP:
            raise LimitReached
    mix = await _rows(conn, f"""
        SELECT CASE WHEN fee->>'type'='subscription' THEN 'subscription'
                    WHEN fee->>'type'='charge' AND fee->>'code'=ANY($3::text[]) THEN fee->>'code'
                    ELSE 'other' END AS code,
               sum((fee->>'units')::numeric)::float8 AS units,
               sum((fee->>'amount_cents')::bigint)::bigint AS amount
        FROM {table} CROSS JOIN LATERAL jsonb_array_elements(doc->'lines') fee
        WHERE {valid} AND {selected} GROUP BY 1""", start, stop, list(ITEMS))
    # Calendar receipts include prior-cycle invoices. Only local payments have a reliable paid_on.
    columns = "sum((p.doc->>'amount_cents')::bigint)::bigint AS amount, count(*) AS n"
    if details:
        columns = """(p.doc->>'amount_cents')::bigint AS amount, 1 AS n,
                     i.doc->>'number' AS number, i.doc->>'payer' AS payer"""
    receipts = await _rows(conn, f"""
        SELECT p.doc->>'paid_on' AS day, {columns}
        FROM {db['billing_payments']._tbl} p JOIN {table} i ON i.doc->>'id'=p.doc->>'invoice_id'
        WHERE p.doc->>'paid_on' >= $1 AND p.doc->>'paid_on' < $2
          AND i.doc->>'state' IN ('open','paid') AND i.doc->>'currency'='ZAR'
        {'' if details else 'GROUP BY 1'}""", start, stop)
    return {"history": history, "invoices": invoices, "mix": mix, "receipts": receipts}


async def _accounts(conn, db, details):
    plan = await conn.fetchval(f"""SELECT (doc->>'subscription_cents')::bigint
        FROM {db['billing_settings']._tbl} WHERE doc->>'id'='plan'""")
    clients = await _rows(conn, f"""
        SELECT doc->>'id' AS id, doc->>'payer_mode' AS mode, coalesce(doc->>'active'='true',false) AS active,
               doc->>'started_at' AS started, doc->>'stopped_at' AS stopped,
               (doc->'overrides'->>'subscription')::bigint AS fee, doc->>'synced' AS synced,
               coalesce(doc->>'sync_pending'='true',false) AS pending
        FROM {db['billing_clients']._tbl}""")
    for row in clients:
        row["synced"] = set(json.loads(row["synced"] or "[]"))
    holds = await _rows(conn, f"""
        SELECT doc->>'id' AS id, doc->>'since' AS since, doc->>'invoice_id' AS invoice
        FROM {db['billing_holds']._tbl} WHERE doc->>'active'='true'""")
    group_ids = list({r["id"][4:] for r in clients + holds if r["id"].startswith("grp-")})
    groups, names = {}, {}
    if group_ids:
        for group in await _rows(conn, f"""
            SELECT doc->>'id' AS id, doc->>'dealership_ids' AS members
                {", left(doc->>'name',120) AS name" if details else ""}
            FROM {db['dealer_groups']._tbl} WHERE doc->>'id'=ANY($1::text[])""", group_ids):
            key = "grp-" + group["id"]
            groups[key] = json.loads(group["members"] or "[]")
            if details:
                names[key] = group["name"]
    if sum(map(len, groups.values())) > CAP:
        raise LimitReached
    return {"clients": clients, "groups": groups, "holds": holds, "plan": plan or 0, "names": names}


async def _pipeline(conn, db, start, stop):
    charges = await _rows(conn, f"""
        SELECT doc->>'item' AS code, count(*) AS total,
               count(*) FILTER (WHERE doc->>'status'='sent') AS sent,
               count(*) FILTER (WHERE doc->>'status'='pending') AS pending,
               count(*) FILTER (WHERE doc->>'status'='rejected') AS rejected
        FROM {db['billing_charges']._tbl}
        WHERE doc->>'at' >= $1 AND doc->>'at' < $2 GROUP BY 1""", start, stop)
    # Check for the optional webhook table once alongside the aggregate, including an empty ledger.
    deliveries = db["billing_webhook_deliveries"]._tbl
    backlog = dict(await conn.fetchrow(f"""
        SELECT to_regclass($4::text) IS NOT NULL AS has_register,
               count(*) FILTER (WHERE doc->>'status'='pending') AS pending,
               min(doc->>'at') FILTER (WHERE doc->>'status'='pending') AS oldest,
               count(*) FILTER (WHERE doc->>'status'='rejected') AS rejected,
               min(doc->>'at') FILTER (WHERE doc->>'status'='rejected') AS oldest_rejected,
               count(*) FILTER (WHERE doc->>'status'='rejected' AND (doc->>'attempts')::int >= $1) AS exhausted,
               count(*) FILTER (WHERE doc->'late'->>'state'='pending') AS late,
               count(*) FILTER (WHERE doc->'late'->>'state'='refused') AS late_failed,
               count(*) FILTER (WHERE doc->'late'->>'state'='sent'
                  AND doc->'late'->>'at' >= $2 AND doc->'late'->>'at' < $3) AS carried
        FROM {db['billing_charges']._tbl}""", MAX_ATTEMPTS, start, stop, deliveries))
    has_register = backlog.pop("has_register")
    hooks = dict(await conn.fetchrow(f"""
        SELECT count(*) AS received, max(doc->>'at') AS latest,
               count(*) FILTER (WHERE doc->>'type' = 'invoice.created') AS created,
               count(*) FILTER (WHERE doc->>'type' = 'invoice.payment_status_updated') AS changes
        FROM {deliveries}
        WHERE doc->>'at' >= $1 AND doc->>'at' < $2""", start, stop)) if has_register else {"received": 0, "latest": None, "created": 0, "changes": 0}
    hooks["available"] = has_register
    mail = dict(await conn.fetchrow(f"""
        SELECT count(*) FILTER (WHERE doc->>'status'='pending') AS pending,
               count(*) FILTER (WHERE doc->>'status' IN ('dead','failed')) AS failed,
               count(*) FILTER (WHERE doc->>'status'='sent' AND doc->>'sent_at'>=$1 AND doc->>'sent_at'<$2) AS sent,
               count(*) FILTER (WHERE split_part(doc->>'id',':',2) IN ('due','overdue')
                  AND doc->>'created_at'>=$1 AND doc->>'created_at'<$2) AS reminders
        FROM {db['notify_outbox']._tbl} WHERE doc->>'id' LIKE 'billing:%'""", start, stop))
    return {"charges": charges, "mail": mail, "hooks": hooks, "backlog": backlog}


def _utc(day):
    return datetime.combine(day, time.min, tzinfo=SAST).astimezone(timezone.utc).isoformat()


async def read(db, first: date, details: bool) -> dict:
    """One stable read across the fixed tables. Missing tables and timeouts fail closed."""
    end = month_start(first, 1)
    pool = await db["billing_invoices"]._pool.get()
    async with docstore._pooled(pool) as conn, conn.transaction(isolation="repeatable_read", readonly=True):
        await conn.execute("SET LOCAL statement_timeout = '1500ms'")
        result = await _ledger(conn, db, first.isoformat(), end.isoformat(), month_start(first, -5).isoformat(), details)
        result.update(await _accounts(conn, db, details))
        result.update(await _pipeline(conn, db, _utc(first), _utc(end)))
        if details:
            ids = {r["payer"][4:] for r in result["invoices"] + result["receipts"] if r["payer"].startswith("dlr-")}
            ids.update(r["id"][4:] for r in result["clients"] + result["holds"] if r["id"].startswith("dlr-"))
            ids.update(site for members in result["groups"].values() for site in members)
            if ids:
                names = await _rows(conn, f"""SELECT doc->>'id' AS id, left(doc->>'name',120) AS name
                    FROM {db['dealerships']._tbl} WHERE doc->>'id'=ANY($1::text[])""", list(ids))
                result["names"].update({"dlr-" + r["id"]: r["name"] for r in names})
        return result
