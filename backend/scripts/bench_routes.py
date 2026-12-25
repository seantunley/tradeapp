"""Speed benchmark: what every hot API route costs in database round trips (#1444).

    python scripts/bench_routes.py [--only REGEX] [--trace] [--out FILE.json] [--compare FILE.json] [--latency 9] [--open 1]
                                   [--cars 300] [--dealerships 12] [--keep NAME]

In production the API and the database are in different cities, so each round trip costs about 9 ms however quick the
query is. This creates its own database, fills it with made-up cars, covers, reports and people, and calls each route
through the real app (real sessions, middleware and SQL). Between the app and PostgreSQL sits a small relay that holds
every message back for half the latency each way and reads the protocol, so what it counts is what crossed the wire:
statements, prepares, BEGIN, COMMIT, session resets and connection set-up alike.

Per route, once warm (its statements prepared on the connection):
  trips  every database round trip
  path   the longest chain of trips that waited for each other before the answer left: what the person waits for (a
         change's own request entry on the audit trail is written after it, so it counts in trips only)
  db KB  what the database sent; json KB: the answer; sent KB: the answer as it leaves the server, compressed
  ms     time to the whole answer, at the simulated latency
  first  trips on the path when no connection is open, as after an idle minute in economy mode
--trace prints each trip's SQL. --cars 10000 --dealerships 300 measures a grown business: one dealership with a tenth of the
cars, a group of 25, and people, covers, alerts and audit entries to match. --keep builds that database once and uses it again. Local databases only; its database is dropped at the end. No supplier is ever called."""
from __future__ import annotations

import argparse
import asyncio
import base64
import io
import itertools
import json
import multiprocessing
import os
import queue
import random
import re
import socket
import statistics
import struct
import sys
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
READY = b"Z\x00\x00\x00\x05"  # ReadyForQuery


# ----------------------------------------------------------------------------- the relay (its own process)

def relay(port, control, latency_s):
    """Forward bytes both ways, each held back latency/2, and record the round trips."""
    trips, lock, tracing = [], threading.Lock(), [True]

    def pump(source, target, see):
        line: queue.Queue = queue.Queue()

        def send():
            while (item := line.get()) is not None:
                due, data = item
                if (wait := due - time.perf_counter()) > 0:
                    time.sleep(wait)
                try:
                    target.sendall(data)
                except OSError:
                    return
            try:
                target.shutdown(socket.SHUT_WR)
            except OSError:  # silent-ok: the other side is already closed
                pass
        threading.Thread(target=send, daemon=True).start()
        while True:
            try:
                data = source.recv(1 << 20)
            except OSError:
                data = b""
            if not data:
                return line.put(None)
            see(data)
            line.put((time.perf_counter() + latency_s / 2, data))

    def serve(client, number):
        server = socket.create_connection(("127.0.0.1", port))
        for s in (client, server):
            s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        state = {"trip": None, "up": False, "live": False, "buffer": b"", "names": {}}

        def messages(data):
            """What the client asked for, from the wire protocol's own messages."""
            state["buffer"] += data
            while len(state["buffer"]) >= 5:
                kind, size = state["buffer"][:1], struct.unpack("!I", state["buffer"][1:5])[0]
                if len(state["buffer"]) < size + 1:
                    return
                body, state["buffer"] = state["buffer"][5:size + 1], state["buffer"][size + 1:]
                if kind == b"Q":
                    yield "simple: " + body.split(b"\0")[0].decode("utf-8", "replace")
                elif kind == b"P":
                    name, sql = body.split(b"\0")[:2]
                    state["names"][name] = sql.decode("utf-8", "replace")
                    yield "prepare: " + state["names"][name]
                elif kind == b"B":
                    yield "run: " + state["names"].get(body.split(b"\0")[1], "?")
                elif kind == b"C":
                    yield "close"

        def asked(data):
            now = time.perf_counter()
            with lock:
                if not state["up"]:  # the first bytes since an answer: a new round trip
                    state["up"] = True
                    state["trip"] = {"conn": number, "start": now, "end": now, "down": 0, "sql": []}
                    trips.append(state["trip"])
                if not state["live"]:
                    state["trip"]["sql"] = ["connect"]
                elif tracing[0]:
                    state["trip"]["sql"] += messages(data)

        def answered(data):
            with lock:
                state["up"] = False
                if READY in data:
                    state["live"] = True
                state["trip"]["end"] = time.perf_counter() + latency_s / 2  # when the app has it
                state["trip"]["down"] += len(data)

        threading.Thread(target=pump, args=(client, server, asked), daemon=True).start()
        pump(server, client, answered)

    listener = socket.create_server(("127.0.0.1", 0))
    control.send(listener.getsockname()[1])

    def accept():
        number = 0
        while True:
            client, _ = listener.accept()
            number += 1
            threading.Thread(target=serve, args=(client, number), daemon=True).start()
    threading.Thread(target=accept, daemon=True).start()
    while control.recv() == "take":
        with lock:
            control.send([dict(t) for t in trips])
            trips.clear()


def critical_path(trips) -> list:
    """The most trips that never overlap: each could only start once the one before had answered."""
    path, free = [], float("-inf")
    for t in sorted(trips, key=lambda t: t["end"]):
        if t["start"] >= free - 0.001:  # the clock of the relay, to a millisecond
            path.append(t)
            free = t["end"]
    return path


# ----------------------------------------------------------------------------- made-up data

SMALL = 300  # cars with details of their own; the rest repeat them, so a grown business builds in minutes
DEALERSHIPS, CARS, PASSWORD = 12, SMALL, "Correct-Horse-1"
MAKES = [("Toyota", "Hilux", "2.8 GD-6 Legend"), ("Volkswagen", "Polo", "1.0 TSI Life"), ("Ford", "Ranger", "2.0 BiTurbo Wildtrak"),
         ("BMW", "3 Series", "320d M Sport"), ("Suzuki", "Swift", "1.2 GL"), ("Hyundai", "Tucson", "2.0 Premium")]
PROVINCES = ("Gauteng", "Western Cape", "KwaZulu-Natal")
STAFF = {
    "manager": {"id": "u-manager", "role": "dealer", "dealership_id": "D0", "is_manager": True, "is_cover_agent": True},
    "dealer": {"id": "u-dealer", "role": "dealer", "dealership_id": "D0", "is_manager": False, "is_cover_agent": True},
    "group": {"id": "u-group", "role": "dealer", "dealership_id": "D0", "is_manager": True, "is_cover_agent": True,
              "dealer_group_id": "G1"},
    "regional": {"id": "u-regional", "role": "regional_manager", "reporting_group_id": "G1", "reporting_mode": "group"},
    "admin": {"id": "u-admin", "role": "admin", "security_operator": True},
    "desk": {"id": "u-desk", "role": "helpdesk_manager"},
}


def _ago(days: float) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()


WORDS = ("alloy wheel headlight heated seat leather trim rear view camera park distance control sport suspension panoramic roof adaptive cruise audio "
         "navigation folding mirror interior light package black chrome climate steering paddle warning triangle first aid lane assist").split()


def _text(rnd, size: int) -> str:
    out = ""
    while len(out) < size:
        out += rnd.choice(WORDS) + " "
    return out[:size]


def _picture(rnd) -> str:
    """A list photo as core.storage.thumbnail makes it: a real JPEG, 480 px, about 39 KB as the data link that is stored."""
    from PIL import Image
    small = Image.frombytes("RGB", (120, 90), rnd.randbytes(120 * 90 * 3))
    out = io.BytesIO()
    small.resize((480, 360), Image.BICUBIC).save(out, "JPEG", quality=rnd.randint(44, 60))
    return "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode()


def _options(rnd, size: int) -> dict:
    rows = [{"code": f"S{rnd.randrange(16 ** 4):04X}", "kind": "OPT", "description": _text(rnd, 70).title()} for _ in range(size // 122)]
    return {"status": "ok", "vin": "WVWZZZ1KZAW000000", "options": rows, "options_total": len(rows)}


async def seed(db, password_hash: str) -> dict:
    """Records the size of the real ones: a car averages 84 KB of JSON, half of it the list photo (measured on development, #1444)."""
    rnd, grown = random.Random(1444), CARS > SMALL
    person = {"password_hash": password_hash, "active": True, "created_at": _ago(200), "session_gen": 0}
    users = [{**person, "email": f"{who}@example.com", "dealer_info": {"first_name": who.title(), "last_name": "Person", "phone": "0100000000"},
              **u} for who, u in STAFF.items()]
    users += [{**person, "id": f"u{i}", "email": f"u{i}@example.com", "role": "dealer", "dealership_id": f"D{i % DEALERSHIPS}",
               "is_cover_agent": i % 2 == 0, "is_manager": i % 5 == 0,
               "dealer_info": {"first_name": f"First{i}", "last_name": f"Last{i}", "phone": "0100000000"}} for i in range(DEALERSHIPS * 5)]
    await db.users.insert_many(users)
    await db.dealerships.insert_many([
        {"id": f"D{i}", "name": f"Dealership {i:02d}", "province": PROVINCES[i % 3], "address": f"{i} Main Road", "active": True,
         "created_at": _ago(300)} for i in range(DEALERSHIPS)])
    await db.dealer_groups.insert_one({"id": "G1", "name": "Group One", "dealership_ids": [f"D{i}" for i in range(max(3, DEALERSHIPS // 12))],
                                       "created_at": _ago(300)})
    cars, covers, orders, seq = [], [], [], 0
    from routes.submission_ai import _result_fp
    for i in range(CARS):
        dealership, age = 0 if i >= SMALL and i % 10 == 0 else i % DEALERSHIPS, rnd.uniform(0.1, 60)
        owner = f"u{dealership + DEALERSHIPS * (i % 5)}" if dealership else "u-manager" if i % 24 < 12 else "u-dealer"
        like = cars[i % SMALL] if i >= SMALL else None
        make, model, derivative = MAKES[i % len(MAKES)]
        status = "pending" if i % 9 == 0 else "declined" if i % 17 == 0 else "priced"
        car = {"id": f"car-{i}", "reference": f"TA-{i:05d}", "dealership_id": f"D{dealership}", "dealer_id": owner,
               "submitted_by_user_id": owner, "submitted_by_name": "First Last", "status": status, "created_at": _ago(age), "submitted_at": _ago(age),
               "vin": f"WVWZZZ1KZAW{i:06d}", "license_number": f"CA {i}", "year": 2015 + i % 10, "year_registered": 2015 + i % 10,
               "year_of_production": 2015 + i % 10, "make_name": make, "model_name": model, "derivative_name": derivative,
               "mm_code": f"{60000000 + i % 40}", "mileage": 20000 + i * 137, "fuel_type": "Petrol", "transmission": "Manual", "colour": "White",
               "mechanical_condition": 6, "cosmetic_condition": 9, "interior_condition": 6, "history_condition": 9, "feed_days": 14,
               "tu_values_trade": 150000 + i * 500, "tu_values_retail": 180000 + i * 500, "tu_values_fetched_at": _ago(age),
               "market_values": {"status": "ok", "fetched_at": _ago(age), "notes": _text(rnd, 520)}, "thumbnail": like["thumbnail"] if like else _picture(rnd),
               "reconditioning_items": [{"category": "Tyres", "area": "Front", "amount_zar": 4000}],
               "notes": "One owner, full history. " * 8, **({k: like[k] for k in ("tu_values_raw", "reports", "outvin_spec") if k in like} if like else {
                   "tu_values_raw": {"rows": [_text(rnd, 60) for _ in range(36)]},
                   "reports": {"outvin_spec": {"status": "ok", "ordered_at": _ago(age), "completed_at": _ago(age), "result_data": _options(rnd, 15_500)}},
                   **({"outvin_spec": _options(rnd, 41_000)} if i % 2 else {})}),
               "vehicle_insights": {"recalls": [{"title": _text(rnd, 60), "summary": _text(rnd, 300)} for _ in range(3)],
                                    "common_issues": [{"title": _text(rnd, 60), "summary": _text(rnd, 200)} for _ in range(3)]},
               "tyre_estimate": {"tyre_spec": "265/60R18", "notes": _text(rnd, 700)}}
        if age < 45:  # results made before 8 December carry no fingerprint, and cost the check more
            for kind in ("tyre_estimate", "vehicle_insights"):
                car[kind]["input_fp"] = _result_fp(kind, car)
        if status == "priced":
            car.update(price=150000 + i * 500, priced_at=_ago(age - 0.05))
        if age > 20 and i % (50 if like else 5):
            done = i % 4 == 0
            car["deal"] = {"done": done, "updated_at": _ago(age - 15), **({"sold": True, "sale_price_zar": 160000 + i * 500,
                           "buyer": {"kind": "outside"}} if done else {"no_deal_reason": "Customer kept the car"})}
        cars.append(car)
        for n in range(rnd.randint(0, 4)):
            seq += 1
            agent = {"u-id": "u-manager", "d": "D0"} if n == 0 and dealership and (not like or i % 4 == 0) else {
                "u-id": f"u{(dealership + 1 + n) % DEALERSHIPS + DEALERSHIPS * (n % 5)}",
                "d": f"D{(dealership + 1 + n) % DEALERSHIPS}"}
            if dealership in (0,) and n == 0:
                agent = {"u-id": "u2", "d": "D2"}
            covers.append({"id": f"cover-{seq}", "submission_id": car["id"], "agent_user_id": agent["u-id"], "agent_dealership_id": agent["d"],
                           "agent_name": "First Last", "price_zar": 140000 + i * 500 + n * 1000, "original_price_zar": 140000 + i * 500,
                           "status": "closed" if car.get("deal") else "active", "created_at": _ago(max(age - 0.1 * (n + 1), 0.01)), "history": []})
        if i % 3 == 0:
            orders.append({"id": f"order-{i}", "submission_id": car["id"], "dealership_id": car["dealership_id"], "user_id": owner, "type": "outvin_spec",
                           "label": "Factory options", "status": "delivered", "ordered_at": _ago(age), "delivered_at": _ago(age)})
    for i in range(0, CARS, 50):
        await db.submissions.insert_many(cars[i:i + 50])
    seen = set()
    await db.cover_offers.insert_many([c for c in covers if (k := (c["submission_id"], c["agent_user_id"])) not in seen and not seen.add(k)])
    await db.report_orders.insert_many(orders)
    if grown:  # everyone else's alerts and VIN reports: rows a dealer's own reads must pass over
        await db.alerts.insert_many([{"id": f"{u['id']}:al{n}", "user_id": u["id"], "dealership_id": u.get("dealership_id"), "title": "New cover",
                                      "message": "A dealer gave a cover", "kind": "cover", "created_at": datetime.now(timezone.utc) - timedelta(days=n),
                                      "k": f"{_ago(n)}|{u['id']}:al{n}", "read": n >= 5} for u in users[len(STAFF):] for n in range(40)])
        await db.vin_report_orders.insert_many([{"id": f"vin-{u['id']}-{n}", "user_id": u["id"], "dealership_id": u["dealership_id"], "make": "BMW",
                                                 "vin": f"WBAJB1C50KC{n:06d}", "report_type": "bimmervin", "report_label": "Factory options",
                                                 "status": "completed", "ordered_at": _ago(n), "completed_at": _ago(n), "ordered_by_name": "First Last",
                                                 "result_data": {"options": ["x" * 40] * 60}} for u in users[len(STAFF):] for n in range(4)])
    waiting = [c["id"] for c in cars if c["dealership_id"] != "D0" and c["status"] != "declined" and "deal" not in c
               and c["created_at"] > _ago(13) and (c["id"], "u-manager") not in seen]
    await db.cover_declines.insert_many([{"id": f"dec-{c}", "submission_id": c, "agent_user_id": "u-manager", "dealership_id": "D0",
                                          "reason": "price", "declined_at": _ago(1)} for c in waiting[::4]])
    await db.saved_cars.insert_many([{"id": f"saved-{c}", "submission_id": c, "user_id": "u-manager", "created_at": _ago(1)} for c in waiting[1::4]])
    await db.saved_searches.insert_many([{"id": f"ss{n}", "user_id": "u-manager", "name": f"Search {n}", "filters": {}, "channels": {"push": True},
                                          "created_at": _ago(3)} for n in range(3)])
    await db.alerts.insert_many([{"id": f"{u}:al{n}", "user_id": u, "dealership_id": "D0", "title": "New cover", "message": "A dealer gave a cover",
                                  "kind": "cover", "action_url": "/vehicle/car-0", "created_at": datetime.now(timezone.utc) - timedelta(days=n / 10),
                                  "k": f"{_ago(n / 10)}|{u}:al{n}", "read": n >= 5} for u in ("u-manager", "u-dealer") for n in range(80)])
    await db.vin_report_orders.insert_many([{"id": f"vin{n}", "user_id": "u-manager", "dealership_id": "D0", "make": "BMW", "vin": f"WBAJB1C50KB{n:06d}",
                                             "report_type": "bimmervin", "report_label": "Factory options", "status": "completed",
                                             "ordered_at": _ago(n), "completed_at": _ago(n), "ordered_by_name": "First Last",
                                             "result_data": {"options": ["x" * 40] * 60}} for n in range(30)])
    await db.suppliers.insert_many([{"id": f"sup{n}", "dealership_id": "D0", "name": f"Supplier {n}", "active": True, "created_at": _ago(9)} for n in range(8)])
    await db.stock_items.insert_many([{"id": f"st{n}", "dealership_id": "D0", "submission_id": f"car-{n * 12}", "status": "in_stock",
                                       "created_at": _ago(n), "added_at": _ago(n), "cost_zar": 100000} for n in range(12)])
    await db.submission_drafts.insert_many([{"id": f"dr{n}", "dealer_id": "u-manager", "label": f"Draft {n}", "updated_at": _ago(n), "created_at": _ago(n),
                                             "data": {"make_name": "Toyota", "model_name": "Hilux"}} for n in range(6)])
    sold = [c for c in cars if c.get("deal", {}).get("done")]
    await db.recon_costs.insert_many([{"id": f"rc{n}", "dealership_id": c["dealership_id"], "submission_id": c["id"], "kind": "actual", "index": 0,
                                       "condition_revision": 0, "operation": "respray", "estimate": 4000, "amount": 2500 + n, "revision": 1,
                                       "make": c["make_name"], "model": c["model_name"], "invoice": f"INV{n}", "as_of": _ago(n % 90)[:10]}
                                      for n, c in enumerate(sold)])
    await db.reward_ledger.insert_many([{"id": f"rl{n}", "user_id": "u-manager", "dealership_id": "D0", "delta": 1, "type": "submission", "at": _ago(n)}
                                        for n in range(60)])
    from core import helpdesk
    from routes.helpdesk import create
    dealer = {"id": "u-manager", "dealership_id": "D0"}
    tickets = [create("bug", {"subject": f"Ticket {n}", "email": "a@example.com", "dealer": "Dealership 00", "requester": "A Person"}, dealer) for n in range(max(40, 3 * DEALERSHIPS))]
    for n, t in enumerate(tickets):
        t.update(created_at=_ago(n / 10 if grown else n), updated_at=_ago(n / 10 if grown else n), visible_at=_ago(n / 10 if grown else n),
                 due_at=_ago(-1), version=3, visible_version=3)
    await db.helpdesk_tickets.insert_many(tickets)
    await db.helpdesk_events.insert_many([helpdesk.protect("helpdesk_events", {
        "id": f"{t['id']}-{v}", "ticket_id": t["id"], "dealership_id": "D0", "actor_id": "u-manager", "version": v, "at": t["created_at"],
        "action": "Reply", "attachment": False, "internal": False}, {"message": "It works now. " * 9, "author": "Dealer"}) for t in tickets for v in (1, 2, 3)])
    await db.audit_events.insert_many([{"id": f"ae{n}", "at": _ago(n / 50), "collection": "submissions", "op": "update", "entity_id": f"car-{n % CARS}",
                                        "actor_id": "u-manager", "dealership_id": "D0", "changes": {"price": [1, 2]}} for n in range(CARS * 20 // 3)])
    await db.system_logs.insert_many([{"id": f"sl{n}", "at": _ago(n / 20), "level": "WARNING", "scope": "bench", "message": "Line " + "x" * 80}
                                      for n in range(CARS * 4 // 3)])
    await db.audit_findings.insert_many([{"id": f"af{n}", "status": "open", "severity": "medium", "category": "access", "rule": "r1", "title": "Finding",
                                          "last_seen_at": _ago(n), "first_seen_at": _ago(n + 1), "created_at": _ago(n)} for n in range(20)])
    for n in range(DEALERSHIPS):
        payer = "grp-G1" if n < 3 else f"dlr-D{n}"
        await db.billing_invoices.insert_many([{"id": f"inv-{n}-{m}", "payer": payer, "dealership_id": f"D{n}", "number": f"TA-{n}-{m}", "status": "finalized",
                                                "payment_status": "succeeded" if m else "pending", "issued_on": _ago(30 * m)[:10], "issuing_date": _ago(30 * m)[:10],
                                                "due_date": _ago(30 * m - 6)[:10], "total_cents": 100000, "currency": "ZAR", "created_at": _ago(30 * m)} for m in range(6)])
        await db.billing_charges.insert_many([{"id": f"ch-{n}-{m}", "payer": payer, "client_id": payer, "dealership_id": f"D{n}", "code": "trust_report", "at": _ago(m),
                                               "status": "sent", "amount_cents": 5000} for m in range(20)])
    await db.trash.insert_many([{"id": f"tr{n}", "collection": "submissions", "entity_id": f"old{n}", "deleted_at": _ago(n), "document": {"id": f"old{n}"}}
                                for n in range(30)])
    return {"waiting": [w for i, w in enumerate(waiting) if i % 4 > 1], "own": [c["id"] for c in cars if c["dealer_id"] == "u-manager"],
            "covered": next(c["id"] for c in cars if c["dealer_id"] == "u-manager" and sum(o["submission_id"] == c["id"] for o in covers) > 1),
            "sold": next(c["id"] for c in sold if c["dealership_id"] == "D0"), "inbox": tickets[1]["id"]}


# ----------------------------------------------------------------------------- the routes, by screen

def routes(ids: dict) -> list:
    """(screen, who, path, body): a body makes it a POST, unless the path names another method."""
    car, own, covered, few = ids["waiting"][0], ids["own"][0], ids["covered"], "&".join("ids=" + i for i in ids["own"][:8])
    pictures = "&".join("ids=" + i for i in ids["waiting"][:12])
    page = {"history": False, "outcome": "progress", "q": "", "offset": 0, "pictures": False, "inline_small_page": True}
    current = {"outcome": "progress", "current": True, "sort": "feed", "direction": 1, "pictures": False}
    m, d, g, r, a, h = "manager", "dealer", "group", "regional", "admin", "desk"
    return [
        ("Session", m, "/api/auth/me?startup=1"), ("Session", m, "/api/auth/me"), ("Session", g, "/api/auth/me"),
        ("Session", m, "/api/auth/session"), ("Session", m, "/api/changes"), ("Session", m, "/api/app-config"),
        ("Session", "manager's refresh", "/api/auth/access?startup=1", {}), ("Session", "manager's refresh", "/api/auth/access", {}),
        ("Session", m, "/api/auth/login?startup=1", {"email": "dealer@example.com", "password": PASSWORD}),
        ("Session", m, "/api/alerts/unread"), ("Session", m, "/api/trading-desk/access"),
        ("Home", m, "/api/submissions/my?dashboard=1&totals=1"), ("Home", m, "/api/submissions/my?dashboard=1&pictures=0"),
        ("Home", m, "/api/cover/submissions?worklist=1&window=40&dashboard=1&totals=1"),
        ("Home", m, "/api/cover/mine?window=40&dashboard=1"), ("Home", m, "/api/cover/mine?all=1&activity=1&page=0&limit=200"),
        ("Home", m, "/api/dealer/home-analytics?months_back=0"), ("Home", m, "/api/dealer/recent-submissions-ticker?today=true&limit=20"),
        ("Home", m, "/api/ads/active?light=1"), ("Home", m, "/api/stats/covers-30d"), ("Home", m, "/api/stats/deal-outcomes"),
        ("Home", m, "/api/cover/received-batch?" + few), ("Home", g, "/api/submissions/my?dashboard=1&totals=1"),
        ("My Valuations", m, "/api/vehicle-page", page), ("My Valuations", g, "/api/vehicle-page", page),
        ("My Valuations", m, "/api/submissions/my?cover_activity=1&pictures=0"), ("My Valuations", m, "/api/submissions/photos?" + few),
        ("My Valuations", m, "/api/drafts"), ("Get cover", m, "/api/vehicle-page", current), ("Get cover", m, "/api/vehicle-page", {**current, "sort": "activity"}),
        ("Get cover", m, "/api/vehicle-page", {**current, "q": "toyota", "sort": "car"}),
        ("Find anything", m, "/api/find", {"q": "toyota"}), ("Find anything", g, "/api/find", {"q": "toyota"}),
        ("Give cover", m, "/api/cover/submissions?worklist=1&personal=1&window=40"), ("Give cover", d, "/api/cover/submissions?worklist=1&personal=1&window=40"),
        ("Give cover", m, "/api/cover/mine?window=40"), ("Give cover", m, "/api/cover/declined-submissions?window=40"),
        ("Give cover", m, "/api/cover/submissions?queue_only=1"), ("Give cover", m, "/api/cover/thumbnails?" + pictures),
        ("Give cover", m, "/api/cover/saved-searches"), ("Give cover", m, "/api/cover/preferences/makes"),
        ("Car to cover", m, "/api/cover/submissions/" + car), ("Car to cover", m, "/api/cover/submissions/" + car + "?meta=1"),
        ("Car to cover", m, f"/api/cover/submissions/{car}/history-arriving"),
        ("Car to cover", m, "/api/submissions/" + car),
        ("Own car", m, f"/api/submissions/{own}?light=1&recon_links=1&gallery=1"), ("Own car", m, f"/api/submissions/{own}/media"),
        ("Own car", m, f"/api/submissions/{covered}?light=1&recon_links=1&gallery=1"), ("Own car", m, f"/api/submissions/{covered}/covers?activity=1"),
        ("Own car", m, f"/api/submissions/{own}/covers"), ("Own car", m, f"/api/submissions/{own}/reports"),
        ("Own car", m, f"/api/kredo/cartrust/status/{own}"), ("Own car", m, f"/api/submissions/{own}/market-values"),
        ("Own car", m, f"/api/submissions/{own}/deal-log"), ("Own car", m, f"/api/submissions/{own}/condition"),
        ("Own car", m, f"/api/submissions/{own}/panel-photos"), ("Own car", m, f"/api/submissions/{own}/external-covers"),
        ("Own car", m, f"/api/submissions/{own}/trust-report/sections"), ("Own car", m, "/api/recon/actuals/" + ids["sold"]),
        ("History", m, "/api/vehicle-page", {**page, "history": True, "finished": True, "outcome": "all", "inline_small_page": False}),
        ("History", m, "/api/history?worklist=1"), ("History", m, "/api/stats/deal-outcomes/list?pictures=0"),
        ("History", m, "/api/stats/deal-outcomes/page", {}), ("History", m, "/api/stats/deal-outcomes/page", {"q": "toyota", "sort": "car", "snapshot": True}),
        ("History", m, "/api/cover/mine?all=1&page=0&limit=50&pictures=0"),
        ("Notifications", m, "/api/alerts"), ("Notifications", m, "/api/notifications/preferences"),
        ("Profile", m, "/api/my-dealership"), ("Profile", m, "/api/auth/mfa"), ("Profile", m, "/api/auth/devices"), ("Profile", m, "/api/auth/passkeys"),
        ("Saving", m, "/api/alerts/read", {}), ("Saving", m, "PUT /api/notifications/preferences", {"preferences": {"cover_offer_received": True}}),
        ("Saving", m, "PUT /api/cover/views/" + car), ("Saving", m, "PUT /api/cover/saved-cars/" + car),
        ("Saving", m, f"/api/submissions/{car}/covers", {"price_zar": 150000}), ("Saving", m, f"/api/cover/submissions/{ids['waiting'][1]}/decline", {}),
        ("Saving", m, "/api/drafts", {"id": "dr0", "data": {"make_name": "Toyota", "model_name": "Hilux", "mileage": 90000}}),
        ("VIN reports", m, "/api/vin-reports/mine"), ("VIN reports", m, "/api/vin-reports/makes"), ("VIN reports", m, "/api/vin-reports/available?make=BMW"),
        ("VIN reports", m, "/api/vin-reports/vin1"),
        ("Trading desk", m, "/api/trading-desk/receiving?limit=50&pictures=0"), ("Trading desk", m, "/api/trading-desk/giving?limit=50&pictures=0"),
        ("Trading desk", m, "/api/trading-desk/deadlines?pictures=0"), ("Trading desk", m, "/api/trading-desk/deadlines", {}),
        ("Give cover", m, "/api/cover/deadlines", {}), ("Give cover", m, "/api/cover/deadlines", {"q": "toyota"}),
        ("Stock", m, "/api/stock"), ("Suppliers", m, "/api/suppliers"), ("External dealers", m, "/api/external-dealers"),
        ("Recon", m, "/api/recon/rates"), ("Recon", m, "/api/recon/summary"), ("Rewards", m, "/api/rewards/me"),
        ("Submit", m, "/api/vehicles/options"), ("Submit", m, "/api/vehicles/options?make=Toyota"),
        ("Submit", m, "/api/vehicles/options?make=Toyota&model=Hilux"), ("Submit", m, "/api/reports/catalog"),
        ("Billing", m, "/api/billing/account"), ("Billing", m, "/api/billing/invoices"), ("Billing", m, "/api/billing/credits"),
        ("Regional", r, "/api/admin/dealer-directory/hierarchy"), ("Regional", r, "/api/admin/dealer-directory?limit=100"),
        ("Regional", r, "/api/admin/dealer-directory/analytics?days=30"), ("Regional", r, "/api/admin/dealer-directory/cars?dealership_id=D1&pictures=0"),
        ("Regional", r, "/api/admin/dealer-directory/car?id=car-1"), ("Regional", r, "/api/admin/dealer-directory/team?dealership_id=D1"),
        ("Helpdesk", h, "/api/helpdesk/tickets"), ("Helpdesk", h, "/api/helpdesk/tickets/" + ids["inbox"]), ("Helpdesk", h, "/api/helpdesk/agents"),
        ("Helpdesk", h, "/api/helpdesk/updates"),
        ("Admin overview", a, "/api/admin/submissions/counts"), ("Admin overview", a, "/api/admin/stats/home-mtd"),
        ("Admin overview", a, "/api/admin/findings/summary?badge=1"), ("Admin overview", a, "/api/admin/reward-redemptions?status=pending"),
        ("Admin cars", a, "/api/admin/submissions?state=live&limit=40&omit_images=1"), ("Admin cars", a, "/api/admin/submissions/photos?" + few),
        ("Admin cars", a, f"/api/submissions/{own}?light=1&recon_links=1"), ("Admin cars", a, f"/api/admin/submissions/{own}/records"),
        ("Admin cars", a, f"/api/admin/submissions/{own}/vin-history"),
        ("Admin cars", a, f"/api/admin/audit?collection=submissions&entity_id={own}&limit=100"), ("Admin cars", a, f"/api/submissions/{own}/covers"),
        ("Admin users", a, "/api/admin/access-network?offset=0&q="), ("Admin users", a, "/api/admin/people?group_id=G1&limit=40&offset=0"),
        ("Admin users", a, "/api/admin/people?role=network&limit=40&offset=0&q="), ("Admin users", a, "/api/admin/dealers"),
        ("Admin users", a, "/api/admin/dealers?group_choices=true"), ("Admin users", a, "/api/admin/dealerships"),
        ("Admin users", a, "/api/admin/dealerships?brief=true"), ("Admin users", a, "/api/admin/dealers/u1/summary"),
        ("Admin users", a, "/api/admin/dealer-groups"), ("Admin users", a, "/api/admin/regional-managers"), ("Admin users", a, "/api/admin/staff"),
        ("Admin users", a, "/api/admin/dealer-directory/applications?limit=50&q="), ("Admin users", a, "/api/helpdesk/staff"),
        ("Admin billing", a, "/api/admin/billing/status"), ("Admin billing", a, "/api/admin/billing/items"), ("Admin billing", a, "/api/admin/billing/clients"),
        ("Admin billing", a, "/api/admin/billing/invoices"), ("Admin billing", a, "/api/admin/billing/overdue"), ("Admin billing", a, "/api/admin/billing/credits"),
        ("Admin billing", a, "/api/operations/billing/wall?months_ago=0"),
        ("Operations", a, "/api/operations/snapshot?workflows=true&client_timings=false"), ("Operations", a, "/api/operations/snapshot?wall=true&workflows=true"),
        ("Operations", a, "/api/operations/history"), ("Operations", a, "/api/operations/database?summary=true"), ("Operations", a, "/api/operations/panels"),
        ("Operations", a, "/api/operations/security?hours=168&limit=200"), ("Operations", a, "/api/operations/security/wall"),
        ("Operations", a, "/api/operations/thresholds"), ("Operations", a, "/api/operations/remediation"), ("Operations", a, "/api/operations/ownership"),
        ("Operations", a, "/api/operations/encryption"), ("Operations", a, "/api/operations/topology"),
        ("Operations", a, "/api/operations/scan-metrics"), ("Operations", a, "/api/backups/overview"),
        ("Governance", a, "/api/admin/audit"), ("Governance", a, "/api/admin/system-logs"), ("Governance", a, "/api/admin/findings"),
        ("Governance", a, "/api/admin/trash"), ("Governance", a, "/api/admin/governance/health"), ("Governance", a, "/api/admin/reports"),
        ("Admin other", a, "/api/admin/ads?light=1"), ("Admin other", a, "/api/admin/ai"), ("Admin other", a, "/api/admin/partner-clients"),
        ("Admin other", a, "/api/admin/makes-catalogue"), ("Admin other", a, "/api/admin/vehicle-specs/status"), ("Admin other", a, "/api/admin/dealer-rating"),
        ("Admin other", a, "/api/admin/rewards/users"), ("Admin other", a, "/api/admin/rewards/leaderboard"), ("Admin other", a, "/api/admin/recon-research"),
        ("Admin other", a, "/api/admin/notifications/deliveries"), ("Admin other", a, "/api/admin/notifications/settings"),
        ("Admin other", a, "/api/admin/notifications/templates"), ("Admin other", a, "/api/admin/secrets-register"),
        ("Admin other", a, "/api/admin/dealer-directory/analytics?days=30"),
    ]


# ----------------------------------------------------------------------------- measuring

async def measure(args, control, direct_url: str) -> list:
    os.chdir(ROOT)
    sys.path.insert(0, ROOT)
    import httpx

    async def no_network(self, request):
        raise httpx.ConnectError("the benchmark never leaves this machine", request=request)
    httpx.AsyncHTTPTransport.handle_async_request = no_network

    import docstore
    import server
    from core import auth, session_access, session_family
    from query_indexes import ensure_query_indexes
    from unique_indexes import ensure_unique_indexes

    direct = docstore.AsyncIOMotorClient(direct_url)
    with docstore.unaudited("benchmark: throwaway rows in its own local database, dropped at the end"):
        db = direct[server.db.name]
        kept = await db.bench_ids.find_one({"id": "ids"}, {"_id": 0}) if args.keep else None
        ids = kept or await seed(db, await asyncio.to_thread(server.hash_password, PASSWORD))
        if args.keep and not kept:
            await db.bench_ids.insert_one({**ids, "id": "ids"})
        await docstore.prepare(db, docstore.runtime.COLLECTIONS)
        await ensure_unique_indexes(db)
        await ensure_query_indexes(db)
        await docstore.index_builds_done()
        await docstore.backfill_raw_only(db)
        pool = await direct._pool.get()
        async with pool.acquire() as conn, conn.transaction():
            await conn.execute(docstore.UNBOUNDED + "; ANALYZE")
        await docstore.prepare(server.db, docstore.runtime.COLLECTIONS)  # as at start-up: no request creates a table
        people, now = {}, time.time()
        for who, user in STAFF.items():
            fid, sid, amr = session_family.new_id(), uuid.uuid4().hex, ("pwd", "otp")
            await db.session_families.insert_one({
                "id": fid, "user_id": user["id"], "created_at": now, "last_renewed_at": 0, "deadline": now + 1800, "current_sid": sid, "prev_sid": None,
                "rotated_at": None, "amr": sorted(amr), "auth_time": now, "device_label": "Bench", "generation": 0, "revoked_at": None, "revoked_reason": None})
            session = auth.sign_token(user["id"], f"{who}@example.com", user["role"], amr=amr, ttl=1800, fid=fid, sid=sid)
            people[who] = {"Authorization": "Bearer " + session}
            if who == "manager":
                people["manager's refresh"] = {"Authorization": "Bearer " + session_access.split_session(session)["token"]}
    tasks = await server.governance.start(server.db)  # the audit hook, as in production; its workers would add noise
    for task in tasks:
        task.cancel()
    answered = [0.0]

    async def app(scope, receive, send):
        async def sending(message):
            if message["type"] == "http.response.body" and not message.get("more_body"):
                answered[0] = time.perf_counter()
            await send(message)
        await server.app(scope, receive, sending)
    api = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://bench", timeout=60)

    def take():
        control.send("take")
        return control.recv()

    prices = itertools.count()

    async def call(who, path, body):
        take()
        started = time.perf_counter()
        method, _, url = path.rpartition(" ")
        if body and "price_zar" in body:  # the same price again is no news to the owner: change it each time
            body = {"price_zar": body["price_zar"] + 1000 * next(prices)}
        response = await api.request(method or ("GET" if body is None else "POST"), url, json=body, headers=people[who])
        ms = (answered[0] - started) * 1000
        await asyncio.sleep(0.03)  # a release that overlaps the answer lands before the next call
        trips = take()
        return response, ms, trips, critical_path([t for t in trips if t["start"] < answered[0]])

    out = []
    print(f"{'screen':<16} {'who':<8} code trips path db KB json KB sent KB   ms  first ms  route")
    for screen, who, path, *body in routes(ids):
        if args.only and not re.search(args.only, path):
            continue
        body = body[0] if body else None
        await (await server.client._pool.get()).close()  # no connection open: what someone meets after an idle minute
        _, first_ms, _, first = await call(who, path, body)
        pool = await server.client._pool.get()
        for conn in [await pool.acquire() for _ in range(args.open)]:
            await pool.release(conn)
        for _ in range(2):
            await call(who, path, body)
        runs = [await call(who, path, body) for _ in range(args.rounds)]
        response, _, trips, path_trips = runs[-1]
        out.append({
            "screen": screen, "who": who, "route": path.split("?")[0] if len(path) > 90 else path if body is None or " " in path else "POST " + path, "status": response.status_code,
            "trips": len(trips), "path": len(path_trips), "db_bytes": sum(t["down"] for t in trips), "bytes": len(response.content), "sent": response.num_bytes_downloaded,
            "ms": round(statistics.median(r[1] for r in runs), 1), "first_path": len(first), "first_ms": round(first_ms, 1)})
        row = out[-1]
        print(f"{screen:<16} {who[:8]:<8} {row['status']} {row['trips']:>3} {row['path']:>3} {row['db_bytes'] / 1024:>8.1f} {row['bytes'] / 1024:>7.1f} {row['sent'] / 1024:>7.1f} "
              f"{row['ms']:>7.1f} {row['first_path']:>4} {row['first_ms']:>7.1f}  {row['route']}", flush=True)
        if args.trace:
            begin = trips[0]["start"] if trips else 0
            for t in trips:
                flat = " | ".join(" ".join(s.split())[:args.width] for s in t["sql"])
                print(f"      {(t['start'] - begin) * 1000:6.1f} ms conn {t['conn']} {t['down']:>7} B {'*' if t in path_trips else ' '} {flat}")
        if response.status_code >= 400:
            print("      " + response.text[:200])
    await api.aclose()
    await docstore.close_loop_pools()
    return out


def compare(before: list, after: list) -> None:
    old = {(r["who"], r["route"]): r for r in before}
    print("\n| Screen | Route | Trips | On the path | DB KB | JSON KB | Sent KB | ms | Faster |\n|---|---|---|---|---|---|---|---|---|")
    for r in after:
        b = old.get((r["who"], r["route"]))
        if b:
            print(f"| {r['screen']} | {r['who']} `{r['route']}` | {b['trips']} → {r['trips']} | {b['path']} → {r['path']} | "
                  f"{b['db_bytes'] / 1024:.0f} → {r['db_bytes'] / 1024:.0f} | {b['bytes'] / 1024:.1f} → {r['bytes'] / 1024:.1f} | {b['sent'] / 1024:.1f} → {r['sent'] / 1024:.1f} | "
                  f"{b['ms']:.0f} → {r['ms']:.0f} | {b['ms'] / r['ms']:.1f}x |")


def main() -> None:
    global CARS, DEALERSHIPS
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", help="a regular expression: only the routes whose path matches")
    ap.add_argument("--trace", action="store_true", help="print every trip")
    ap.add_argument("--width", type=int, default=150, help="characters of SQL per statement in a trace")
    ap.add_argument("--latency", type=float, default=9, help="milliseconds per database round trip")
    ap.add_argument("--rounds", type=int, default=3)
    ap.add_argument("--open", type=int, default=1, help="connections already open, as when a screen makes several calls at once")
    ap.add_argument("--cars", type=int, default=CARS)
    ap.add_argument("--dealerships", type=int, default=DEALERSHIPS)
    ap.add_argument("--keep", metavar="NAME", help="build the database bench_NAME once, keep it, and use it again")
    ap.add_argument("--out", help="write the figures to this JSON file")
    ap.add_argument("--compare", help="an earlier --out file to print a before-and-after table against")
    args = ap.parse_args()
    CARS, DEALERSHIPS = args.cars, args.dealerships
    if args.keep and not re.fullmatch("[a-z0-9_]{1,40}", args.keep):
        ap.error("--keep takes a name of small letters, digits and _")
    url = urlsplit(os.environ.get("DATABASE_URL", "postgresql://postgres:postgres@127.0.0.1:5433/postgres"))
    if url.hostname not in ("127.0.0.1", "localhost", "::1"):
        sys.exit("Refusing: this benchmark creates and drops a database. Point DATABASE_URL at a local PostgreSQL.")
    import asyncpg
    name = f"bench_{args.keep}" if args.keep else f"bench_routes_{uuid.uuid4().hex[:8]}"

    async def admin(sql):
        conn = await asyncpg.connect(url.geturl())
        try:
            await conn.execute(sql)
        finally:
            await conn.close()
    try:
        asyncio.run(admin(f'CREATE DATABASE "{name}"'))
    except asyncpg.DuplicateDatabaseError:
        if not args.keep:
            raise
    control, theirs = multiprocessing.Pipe()
    process = multiprocessing.Process(target=relay, args=(url.port or 5432, theirs, args.latency / 1000), daemon=True)
    process.start()
    try:
        login = url.netloc.rsplit("@", 1)[0]
        os.environ.update(
            DATABASE_URL=f"postgresql://{login}@127.0.0.1:{control.recv()}/{name}", DB_NAME="bench", APP_ENV="test", JWT_SECRET="bench-only-" + (args.keep or uuid.uuid4().hex).ljust(32, "0"),  # a kept database holds records sealed with it
            ADMIN_PASSWORD=uuid.uuid4().hex, THREAT_DETECTION_MODE="observe", APP_ECONOMY_MODE="true", REWARDS_ENABLED="true", TRADING_DESK_ENABLED="true",
            STORED_DOCUMENTS_ENABLED="true", BILLING_ENABLED="true", LAGO_API_URL="https://billing.invalid", LAGO_API_KEY="bench-only")
        rows = asyncio.run(measure(args, control, f"postgresql://{login}@127.0.0.1:{url.port or 5432}/{name}"))
    finally:
        process.terminate()
        if not args.keep:
            asyncio.run(admin(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))
    if args.out:
        with open(args.out, "w", encoding="utf-8", newline="\n") as f:
            json.dump(rows, f, indent=1)
    if args.compare:
        with open(args.compare, encoding="utf-8") as f:
            compare(json.load(f), rows)


if __name__ == "__main__":
    main()
