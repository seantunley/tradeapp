"""Every short order of events around a reversed payment (#1615), checked against the contract rather than the code.

The contract: once a payment is reversed, only a payment recorded in TradeApp pays the invoice. Lago is only ever told
"succeeded", and only of an invoice that is paid here. A "succeeded" from Lago on a reopened invoice emails the owner. An
invoice that was never reversed is still paid by Lago. The credits, the hold and the client's thanks always follow the
invoice's state.

`World.do(event)` makes one event happen, in the app and in a small stateful Lago behind the real client, and keeps what the
contract says must be true now. `World.wrong()` compares. The search goes breadth first from a new invoice, so a failure is
printed with a shortest order that shows it. Two orders that leave the same database rows, the same Lago and the same
expectations have the same future, so only the first is followed further; the others are still counted. Everything runs in
transactions that are never committed, which is what makes thousands of orders affordable. The named orders at the end are
committed for real."""
import copy
import json
import re
from collections import Counter
from dataclasses import dataclass

import httpx
import pytest

import docstore
from billing import client as lago_client
from billing import credits, dunning, invoices, notices, webhooks
from core import notify_outbox
from test_api_core import URL
from test_billing_core import bill
from test_billing_payments import _partial, fresh, open_invoice, post, with_app

assert fresh  # an autouse fixture: importing it is what switches it on
pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
# Every collection these events change, and the fields that tell two states apart (None: all of them).
ROWS = {invoices.COLL: None, credits.BALANCES: ("balance",), invoices.PAYMENTS: None, "billing_holds": ("active",),
        credits.REQUESTS: None, credits.LEDGER: ("id", "delta"), notify_outbox.COLL: ("id",), dunning.STATE: ("id",)}
INV, PAYER, TOTAL, CREDITS = "inv-1", "dlr-DA", 11500, 10
OLD = "2026-12-10T08:00:00Z"  # earlier than anything Lago says here
KNOWN_OWNER_MAIL = {"paid", "payment", "reversed"}  # any other email to the owner is the warning about a payment in Lago

# What Lago does with a job's PUT, and what happens in TradeApp before the answer is back.
ANSWERS = {"ok": ("", "reverse", "reverse,record", "reverse,webhook"), "refused": ("", "reverse", "reverse,record"),
           "lost before it applied": ("", "reverse", "reverse,record"),
           "lost after it applied": ("", "reverse", "reverse,record", "reverse,webhook"),
           "lost and applied later": ("", "reverse", "reverse,record"), "worker dies": ("", "reverse")}
PASSES = [f"pass: {a}" + (f" + {d}" if d else "") for a, during in ANSWERS.items() for d in during]
FORGED = {"later": "succeeded", "equal": "succeeded", "earlier": "succeeded", "undated": "succeeded", "unpaid later": "pending"}


class WorkerDied(Exception):
    pass


@dataclass
class Told:
    """All there is outside TradeApp's database: Lago itself, and what the contract expects. Copied to go back to a state,
    so its fields are never changed in place."""
    lago: str = "pending"
    at: int = 0
    clock: int = 0
    messages: tuple = (("pending", 0, True),)  # Lago's webhooks: (status, time, delivered)
    applying: bool = False                     # a PUT whose answer was lost and that Lago has not applied yet (two are one)
    state: str = "open"
    pid: str | None = None                     # the recorded payment that can be reversed
    reversals: int = 0
    thanks: int = 0                            # how many times it was paid in full
    lago_knows: bool = False                   # of the payment recorded last
    warned: int = 0                            # emails to the owner before the last reversal
    reported: frozenset = frozenset()          # the times of Lago's "succeeded" since that reversal, while open
    reported_before: frozenset = frozenset()   # and before it
    answered: frozenset = frozenset()          # the same, in an answer to a job


def stamp(n: int) -> str:
    return f"2026-12-10T09:{n // 60:02d}:{n % 60:02d}Z"


class World:
    def __init__(self, api, db):
        self.api, self.db, self.s, self.broken, self.nonce, self.puts = api, db, Told(), [], 0, 0
        self.answer = self.during = ""

    async def start(self, monkeypatch):
        await docstore.prepare(self.db, (webhooks.DELIVERIES, dunning.STATE, *invoices.TABLES))
        await bill(self.db, billing_email="pay@a.example")
        asked = await credits.request(PAYER, {"id": "b1", "name": "Ten", "credits": CREDITS, "price_cents": 10000}, "ua")
        await self.db.billing_credit_requests.update_one({"id": asked["id"]}, {"$set": {"state": "invoiced"}})
        await open_invoice(self.db, INV, PAYER, total=TOTAL, credit_request=asked["id"], credits=CREDITS,
                           lago_updated_at=stamp(0), lago_payment_status="pending", pdf_at="x",
                           lines=invoices.trim(_partial())["lines"])
        await self._hold()
        monkeypatch.setattr(dunning, "Lago", lambda url, key: lago_client.Lago(url, key, httpx.MockTransport(self.lago)))

        async def not_today(now=None):
            """The daily reminders go by the calendar; _hold() stands in for them."""
        monkeypatch.setattr(dunning, "daily", not_today)

        async def always():
            return True
        monkeypatch.setattr(dunning, "_lease", always, raising=False)  # one server here

        async def one(payer):
            return ["pay@a.example"]
        monkeypatch.setattr(notices, "client_recipients", one)

    # ------------------------------------------------------------ Lago

    def _change(self, status: str) -> None:
        """Lago's own copy changes: a new time, and a webhook that waits to be delivered. None when it already is so."""
        s = self.s
        if s.lago != status:
            s.clock += 1
            s.lago, s.at, s.messages = status, s.clock, (*s.messages, (status, s.clock, False))
        s.lago_knows = s.lago_knows or status == "succeeded"

    async def lago(self, request: httpx.Request) -> httpx.Response:
        assert request.url.path == f"/api/v1/invoices/{INV}", request.url.path
        if request.method == "PUT":
            self.puts += 1
            answer, during, self.answer, self.during = self.answer, self.during, "ok", ""  # a repeat gets a normal answer
            told = json.loads(request.content)["invoice"]["payment_status"]
            if told != "succeeded":
                self.broken.append(f'3: TradeApp sent payment_status "{told}" to Lago')
            elif self.s.state != "paid" and self.puts == 1:  # a repeat by the client itself is still the first claim
                self.broken.append("3: Lago was told of a payment on an invoice that is open here")
            if answer in ("ok", "lost after it applied", "worker dies"):
                self._change(told)
            elif answer == "lost and applied later":
                self.s.applying = True
            elif answer == "refused":
                self.s.lago_knows = True  # as far as it can
            for event in filter(None, during.split(",")):
                if event == "webhook":
                    await self._deliver(len(self.s.messages) - 1)
                elif self.can(event):
                    await self.do(event)
            if answer == "worker dies":
                raise WorkerDied()
            if answer.startswith("lost"):
                raise httpx.ReadTimeout("lost", request=request)
            if answer == "refused":
                return httpx.Response(405, json={"status": 405})
        if self._reopened() and self.s.lago == "succeeded":
            self.s.answered |= {stamp(self.s.at)}
        return httpx.Response(200, json={"invoice": _partial(payment_status=self.s.lago, updated=stamp(self.s.at))})

    # ------------------------------------------------------------ the events

    def events(self) -> list[str]:
        s = self.s
        paid_there = any(m[0] == "succeeded" for m in s.messages)
        return [e for e in ("record", "reverse", "paid in Lago", "corrected in Lago", "lost PUT applied") if self.can(e)] \
            + PASSES + [f"webhook {i}" for i in range(len(s.messages))] \
            + [f"webhook: {when}" for when, status in FORGED.items() if status == "pending" or paid_there]

    def can(self, event: str) -> bool:
        s = self.s
        return {"record": s.state == "open", "reverse": s.pid is not None, "paid in Lago": s.lago == "pending",
                "corrected in Lago": s.lago == "succeeded", "lost PUT applied": s.applying}.get(event, True)

    async def do(self, event: str) -> None:
        s = self.s
        if event == "record":
            got = await invoices.record_payment(INV, TOTAL, "2026-12-10", "EFT 1", {"id": "adm"})
            s.state, s.pid, s.thanks, s.lago_knows = "paid", got["id"], s.thanks + 1, s.lago == "succeeded"
        elif event == "reverse":
            s.warned = len(self._warnings(await self._mail()))
            await invoices.reverse_payment(INV, s.pid, "Wrong invoice", {"id": "adm"})
            await self._hold()
            s.state, s.pid, s.reversals = "open", None, s.reversals + 1
            s.reported_before, s.reported, s.answered = s.reported_before | s.reported, frozenset(), frozenset()
        elif event == "paid in Lago":
            self._change("succeeded")
        elif event == "corrected in Lago":  # by hand, by the owner
            self._change("pending")
        elif event == "lost PUT applied":
            s.applying = False
            self._change("succeeded")
        elif event.startswith("pass: "):
            self.answer, _, self.during = event.removeprefix("pass: ").partition(" + ")
            await self._pass()
        elif event.startswith("webhook: "):
            when = event.removeprefix("webhook: ")
            stored = (await self._row())["lago_updated_at"]
            s.clock += when.endswith("later")
            await self._message(FORGED[when], {"equal": stored, "earlier": OLD, "undated": ""}.get(when, stamp(s.clock)))
        else:
            await self._deliver(int(event.removeprefix("webhook ")))

    async def _pass(self) -> None:
        self.puts = 0
        try:
            await dunning.run_once()
        except WorkerDied:  # its claim runs out before anything else happens
            await self.db.billing_invoices.update_one({"id": INV, "lago_mark": "sending"}, {"$set": {"lago_mark_until": ""}})

    async def _deliver(self, i: int) -> None:
        status, at, _ = self.s.messages[i]
        self.s.messages = (*self.s.messages[:i], (status, at, True), *self.s.messages[i + 1:])
        await self._message(status, stamp(at))

    async def _message(self, status: str, at: str) -> None:
        """One webhook, through the signed route. Each has its own bytes, so a duplicate is never dropped for being the same
        delivery: Lago can send the same news twice, in two events."""
        s, stored = self.s, (await self._row())["lago_updated_at"]
        self.nonce += 1
        inv = {**_partial(payment_status=status, updated=at), "file_url": f"https://lago.test/{self.nonce}"}
        if not at:
            inv.pop("updated_at")
        got = await post(self.api, "invoice.payment_status_updated", inv)
        assert got.status_code == 200 and got.json() == {"ok": True}, got.text
        if status == "succeeded" and self._reopened():
            s.reported |= {at}
        elif status == "succeeded" and s.state == "open" and at >= stored:  # never reversed: as before
            s.state, s.thanks = "paid", s.thanks + 1

    def _reopened(self) -> bool:
        return self.s.state == "open" and self.s.reversals > 0

    async def _hold(self) -> None:
        """An unpaid invoice has put its payer on hold, as the daily run does."""
        await self.db.billing_holds.update_one({"id": PAYER}, {"$set": {
            "id": PAYER, "active": True, "reason": "unpaid", "invoice_id": INV, "since": "2026-12-21T07:00:00+00:00"}}, upsert=True)

    # ------------------------------------------------------------ the checks

    async def _row(self) -> dict:
        return await self.db.billing_invoices.find_one({"id": INV}, {"_id": 0})

    async def _mail(self) -> list[str]:
        return [r["id"] for r in await self.db.notify_outbox.find({}, {"_id": 0, "id": 1}).to_list(None)]

    @staticmethod
    def _warnings(mail: list[str]) -> list[str]:
        return [m for m in mail if m.startswith("billing:owner:") and m.split(":")[2] not in KNOWN_OWNER_MAIL]

    async def look(self) -> list[list[dict]]:
        """Every row these events can change (ROWS), in one read."""
        return await docstore.read_together(self.db, [(n, {}) for n in ROWS])

    async def put(self, rows, s: Told) -> None:
        """Back to a state seen before."""
        for name, part in zip(ROWS, rows):
            await self.db[name].delete_many({})
            if part:
                await self.db[name].insert_many(copy.deepcopy(part))
        self.s = copy.copy(s)

    def key(self, rows) -> str:
        """The state without what no order can depend on: random ids, TradeApp's own times (all of them later than Lago's
        here), and Lago's times but for their order. OLD stays as it is."""
        s = copy.copy(self.s)
        s.pid, s.clock, s.messages = bool(s.pid), 0, tuple(sorted((stamp(at), st, seen) for st, at, seen in s.messages))
        s.at = stamp(s.at)
        for f in ("answered", "reported", "reported_before"):
            setattr(s, f, sorted(getattr(s, f) - (s.reported if f == "answered" else set())))
        text = json.dumps([[sorted(json.dumps({k: r.get(k) for k in fields or r}, sort_keys=True, default=str) for r in part)
                            for fields, part in zip(ROWS.values(), rows)], s.__dict__])
        text = re.sub(r"pay-[0-9a-f]{20}|\d{4}-\d\d-\d\dT[\d:.]+\+00:00", "@", text)
        order = {t: f"T{i}" for i, t in enumerate(sorted(set(re.findall(r"2026-12-10T09:\d\d:\d\dZ", text))))}
        return re.sub(r"2026-12-10T09:\d\d:\d\dZ", lambda m: order[m[0]], text)

    def wrong(self, rows) -> list[str]:
        """What breaks the contract now, each with the number of its rule."""
        s, out, self.broken = self.s, self.broken, []
        inv, balance, hold = rows[0][0], sum(r["balance"] for r in rows[1]), rows[3][0]["active"]
        mail = [r["id"] for r in rows[6]]
        thanks, warnings = sum(m.startswith("billing:paid:") for m in mail), len(self._warnings(mail)) - s.warned
        if inv["state"] != s.state:
            out.append(f"{1 if s.reversals else 5}: the invoice is {inv['state']}, not {s.state}")
        if hold is not (s.state == "open"):
            out.append(f"{1 if s.reversals else 5}: the hold is {'on' if hold else 'off'} while the invoice should be {s.state}")
        if balance != (CREDITS if s.state == "paid" else 0) or balance != sum(r["delta"] for r in rows[5]):
            out.append(f"6: {balance} credits on an invoice that should be {s.state}")
        if thanks != s.thanks:
            out.append(f"6: the client was thanked {thanks} times for {s.thanks} payments in full")
        if s.reported - s.reported_before and warnings < 1:
            out.append("2: Lago reported a reopened invoice paid and the owner was not emailed")
        if warnings > len(s.reported | s.answered):
            out.append(f"2: {warnings} emails to the owner for {len(s.reported | s.answered)} times reported by Lago")
        return out

    async def settle(self) -> list[str]:
        """Lago answers, applies what it still had to, delivers everything it hasn't, and the jobs run."""
        if self.s.applying:
            await self.do("lost PUT applied")
        for _ in range(4):
            await self.do("pass: ok")
            waiting = [i for i, m in enumerate(self.s.messages) if not m[2]]
            for i in waiting:
                await self._deliver(i)
            if not waiting:
                break
        rows = await self.look()
        out, mark = self.wrong(rows), rows[0][0].get("lago_mark")
        if await dunning.pending_lago():
            out.append(f"4: something still waits for Lago (mark {mark!r})")
        if self.s.state == "open" and mark in ("pending", "sending"):
            out.append(f"4: an open invoice is marked {mark!r}, to be told")
        if self.s.pid and not self.s.lago_knows:
            out.append("3: Lago was never told of the payment recorded last")
        return [f"{o} (after the settle step)" for o in out]


# ---------------------------------------------------------------- the search

class _Undo(Exception):
    pass


async def _undone(world: World, fn):
    """`fn()`, and then nothing of it happened: neither in the database nor in Lago."""
    before, out = copy.copy(world.s), None
    try:
        async with docstore.transaction(world.db):
            out = await fn()
            raise _Undo
    except _Undo:
        pass
    world.s = before
    return out


async def search(world: World, depth: int, first: tuple):
    """Every order of up to `depth` events after `first`. Returns (failures as {what: [(order, what, Lago's webhooks)]}, how
    many orders that is, how many different states they led to)."""
    failures: dict[str, list] = {}
    after: dict[str, list] = {}  # state -> the state each event leads to

    async def step(path, event, new) -> tuple[str, int]:
        await world.do(event)
        sent, s, rows = world.puts, copy.copy(world.s), await world.look()
        key, bad = world.key(rows), world.wrong(rows)
        if not bad and key not in after:
            after[key] = []
            bad = await world.settle()
            if not bad:
                new.append(((*path, event), rows, s, key))
        for what in bad:
            rule = re.sub(r"\d+ (times|emails|payments|credits)", r"n \1", what)
            failures.setdefault(rule, []).append(((*path, event), what, world.s.messages))
        return key, sent

    async def explore(path, rows, s, here) -> list:
        """The orders one event longer than `path` that lead to a new state."""
        await world.put(rows, s)
        new, sent, same = [], 1, ""
        for event in world.events():
            if event in PASSES[1:] and not sent:
                after[here].append(same)  # nothing was sent to Lago, so it makes no difference how it answers
                continue
            to, puts = await _undone(world, lambda: step(path, event, new))
            after[here].append(to)
            if event == PASSES[0]:
                same, sent = to, puts
        return new

    async def begin():
        for event in first:
            await world.do(event)
        rows = await world.look()
        return first, rows, copy.copy(world.s), world.key(rows)
    level = [await _undone(world, begin)]
    start = level[0][3]
    after[start] = []
    for _ in range(depth):
        level = [longer for at in level for longer in await _undone(world, lambda: explore(*at))]
    ends, orders = Counter({start: 1}), 0
    for _ in range(depth):
        ends, now = Counter(), ends
        for state, n in now.items():
            for to in after.get(state, ()):
                ends[to] += n
        orders += sum(ends.values())
    return failures, orders, len(after)


def _message(failures: dict, orders: int, states: int) -> str:
    lines = [f"{sum(map(len, failures.values()))} failing states among {orders} orders of events ({states} different states)."]
    for what, seen in sorted(failures.items()):
        lines.append(f"Rule {what}: {len(seen)}, the shortest:")
        lines += [f"    {' > '.join(path)}\n        {w}; Lago's webhooks: "
                  + ", ".join(f"{i} {st} {stamp(at)[11:19]}" for i, (st, at, _) in enumerate(messages))
                  for path, w, messages in seen[:3]]
    return "\n".join(lines)


@pytest.mark.parametrize("first, depth, least", [
    ((), 3, 13_000),
    (("record", "pass: ok", "reverse"), 2, 600),  # five events in all, where the reviews found most
], ids=["from a new invoice", "after a payment Lago was told of is reversed"])
def test_every_short_order_of_events_keeps_the_contract(monkeypatch, capsys, first, depth, least):
    async def scenario(api, tokens, db):
        world = World(api, db)
        await world.start(monkeypatch)
        return await search(world, depth, first)

    failures, orders, states = with_app(monkeypatch, scenario)
    with capsys.disabled():
        print(f"\n{orders} orders of up to {depth} events after {first or 'nothing'}, {states} different states")
    assert not failures, _message(failures, orders, states)
    assert orders >= least, "the search covers less than it did"


@pytest.mark.parametrize("order", [
    ("record", "reverse", "paid in Lago", "webhook 1", "pass: ok"),
    ("record", "reverse", "paid in Lago", "pass: ok", "webhook 1"),
    ("record", "pass: lost and applied later", "reverse", "pass: ok", "lost PUT applied", "webhook 1"),
], ids=["paid in Lago, before the worker", "paid in Lago, after the worker", "a lost PUT applied after the reversal"])
def test_the_orders_the_last_review_found_keep_the_contract(monkeypatch, order):
    async def scenario(api, tokens, db):
        world, out = World(api, db), []
        await world.start(monkeypatch)
        for event in order:
            await world.do(event)
            out += [f"{event}: {w}" for w in world.wrong(await world.look())]
        return out + await world.settle(), world.s.state

    wrong, state = with_app(monkeypatch, scenario)
    assert not wrong, f"{' > '.join(order)}: {wrong}"
    assert state == "open"
