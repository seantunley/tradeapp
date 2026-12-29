"""What an AutoTrader advert's own page says about the car (#1529): previous owners, service history, when the advert
was last updated and the seller's note. The search page live listings read carries none of these.

One small page per advert (about 29 KB compressed), read at most once a day for all dealers. It comes second to
searches: one process reads one advert at a time, so searches keep the site's other slot, the shared worker takes
waiting searches first, and no advert is read once half of the hour's requests are used
(live_listings_net.ADVERT_PER_HOUR). The live listings switch and kill switch apply.

The page's data must carry the requested advert's own number, so another car's details are never shown. Kept in memory
or Redis for the day only, never in the vehicle market database (market_listings: no advert notes there).
"""
from __future__ import annotations

import asyncio
import html
import json
import logging
import re
import time
import unicodedata
from collections import OrderedDict
from datetime import datetime
from typing import Optional
from urllib.parse import urlsplit

from anyio.lowlevel import RunVar

from services import live_listings as ll
from services import live_listings_net as net

logger = logging.getLogger(__name__)

SITE = "autotrader"
MAX_ADVERTS = 10          # adverts in one request
KEEP_S = 24 * 3600        # an advert's details, for every dealer
CACHE_MAX = 1000          # adverts kept in one process (about 2 KB each)
MAX_IN_FLIGHT = 100
WAIT_S = 2.0              # how long one request waits for the first of its adverts (#1540)
DEADLINE_S = 40           # one advert, its wait for a turn included
NOTE_MAX = 4000
RETRY_MS = 1250

_PATH = re.compile(r"/car-for-sale(?:/[A-Za-z0-9][A-Za-z0-9._+-]{0,79}){2,4}/([0-9]{5,12})")
_MARKER = "Views_Desktop_Listing(), "

# Single-process mode only. {} = the advert is no longer there; None = it couldn't be read just now.
_cache: "OrderedDict[str, tuple[float, Optional[dict]]]" = OrderedDict()
_inflight: dict[str, asyncio.Task] = {}
_turn: RunVar[asyncio.Semaphore] = RunVar("advert-details-turn")


def advert_path(url) -> Optional[str]:
    """The path of an AutoTrader advert's own page, from its link, else None. Nothing else is ever requested."""
    safe = net.safe_url(url, SITE, "page")
    path = urlsplit(safe).path if safe else ""
    return path if _PATH.fullmatch(path) else None


def advert_id(path: str) -> str:
    return _PATH.fullmatch(path).group(1)


# ---- What the note says happened to the car ----
_SENTENCE = re.compile(r"[.!;|*•\r\n]+")  # not at "?": "Rebuilt? No"
_PART = r"(?:engines?|motor|gearbox|transmission|turbo(?:charger)?|diff(?:erential)?|clutch|suspension|interior)"
_WARNINGS = (
    ("Stolen and recovered", re.compile(r"\bstolen\s*(?:(?:and|then|&|/|,|-)\s*)*recovered\b|\brecovered\s+stolen\b")),
    # "Code 3" is the registration status of a rebuilt car. A rebuilt engine or gearbox is not a rebuilt car.
    ("Rebuilt", re.compile(rf"\bre-?built\b(?!(?:\s+\w+){{0,2}}\s+{_PART}\b)|\bcode[\s-]*3\b")),
    ("Accident damaged", re.compile(r"\baccident[\s-]+damaged?\b")),
)
_PART_BEFORE = re.compile(rf"\b{_PART}\b")
_CLAUSE = re.compile(r",(?!\d)|\s[–—-]\s")
_TURN = re.compile(r"\b(?:but|however|although|because|due to|as (?:it|this))\b")  # a denial before it ends there
_DENIAL = r"\b(?:no|not|none|nothing|never|non|nor|neither|nil|without|zero|free (?:of|from)|(?:is|are|was|has|have|do|does)n['’]?t)\b"
_DENIED = re.compile(_DENIAL)
_DENIES_A_LIST = re.compile(_DENIAL + r"\W+\w")  # not an answer: "Rebuilt: no, accident damaged"
_LISTED = re.compile(r"\b(?:or|nor)\b")
_STATED = re.compile(r"\b(?:is|was|has|been)\b")
# Sale terms and paperwork: "No finance available, stolen and recovered" denies the finance only.
_TERMS = re.compile(r"\b(?:financ\w*|available|warrant\w*|guarantees?|negotiable|time[\s-]?wasters?|trade[\s-]?ins?|refunds?|returns?|"
                    r"offers?|test[\s-]?drives?|deliver\w*|deposits?|runner|running|roadworthy|licen[cs]ed?|papers?|keys?|service)\b")
_FREE = re.compile(r"^(?:\s+(?:or|and)\s+\w+)?[\s-]*free\b")
_NO = r"(?:no|none|never|nope|nil|n/?a|n)\b"
# "Rebuilt? No", "Rebuilt - no". A dash before a sale term is no answer: "Code 3 - no finance".
_ANSWER = re.compile(rf"(?P<mark>[:=?])\W*(?P<said>\w+(?:/\w+)?)?"
                     rf"|^\s*[–—-]\s*{_NO}(?!\s+(?:\w+\s+){{0,2}}?{_TERMS.pattern}[^–—:=?-]*$)|[–—-]\s*{_NO}(?=\s*(?:$|,))")
_NOT_THIS_CAR = re.compile(r"\b(?:we (?:(?:also|only|even|can|do|will) )*(?:buy|purchase|sell|stock|finance|deal)|speciali[sz]\w*|specialists?|"
                           r"wanted|cover(?:s|ed|age)?|polic(?:y|ies))\b")
_CARS = re.compile(r"\b(?:cars|vehicles|bakkies)\b")  # "accident damaged vehicles": more than this one
_TRADE_IN = re.compile(r"\btrade[\s-]?ins?\b")
_TAKEN_IN = re.compile(r"\b(?:or|too|also|as well|included|welcome|accepted|considered|cars|vehicles)\b")


def _answered_no(lead: str, after: str) -> bool:
    """One answer closes the whole question: "stolen and recovered, accident damaged or rebuilt? No" denies all three, up
    to a sale term with its own answer ("stolen and recovered, spare key: no"). A question without a yes says nothing,
    and a yes to "accident damaged or rebuilt?" doesn't say which."""
    answer = _ANSWER.search(after)
    if not answer:
        return False
    between, said = after[:answer.start()], answer["said"] or ""
    apart = _CLAUSE.search(between)
    joined = not apart or not _TERMS.search(between)
    if not answer["mark"] or re.fullmatch(_NO, said):
        return joined
    yes, question = said in ("yes", "y"), answer["mark"] == "?"
    if joined and _LISTED.search(lead + " " + between):
        return yes or question
    return question and not apart and not yes


def _denied(before: str, after: str) -> bool:
    """A denial holds in its own clause and through the list it starts ("no rust, dents or accident damage"), but a
    denied sale term doesn't reach the next clause."""
    *earlier, lead = _CLAUSE.split(_TURN.split(before)[-1])
    if _DENIED.search(lead) or _FREE.search(after) or _answered_no(lead, after):
        return True
    listed = _LISTED.search(lead + " " + _CLAUSE.split(after)[0])
    if _STATED.search(lead) and not listed:
        return False
    for clause in reversed(earlier):
        if _TERMS.search(clause) and not listed:
            return False
        if _DENIES_A_LIST.search(clause):
            return True
    return False


def _advertising(before: str, said: str, after: str) -> bool:
    """The dealer's own business, not this car. "We buy" and "covers" reach the rest of the sentence. "Trade-ins welcome"
    is a clause of its own, unless the next one lists what is taken in ("code 3 included")."""
    tail = _CLAUSE.split(after, maxsplit=1)[0]
    clause = _CLAUSE.split(before)[-1] + said + tail
    return bool(_NOT_THIS_CAR.search(before + clause) or _CARS.search(tail) or _TRADE_IN.search(clause)
                or (_TRADE_IN.search(before) and _TAKEN_IN.search(clause)))


def warnings(note: Optional[str]) -> list[str]:
    """What the seller says happened to the car: stolen and recovered, rebuilt, accident damaged. A denial ("no
    accident damage", "never been rebuilt"), a dealer's own advertising ("we buy accident damaged cars") and a rebuilt
    engine are not that. A wrong label on a dealer's advert is worse than a missing one: in doubt, none."""
    found = set()
    for text in _SENTENCE.split((note or "").lower()):
        for label, pattern in _WARNINGS:
            for m in pattern.finditer(text) if label not in found else ():
                before, after = text[:m.start()], text[m.end():]
                if not (_denied(before, after) or _advertising(before, m.group(), after)
                        or (label == "Rebuilt" and _PART_BEFORE.search(before))):
                    found.add(label)
                    break
    return [label for label, _ in _WARNINGS if label in found]


# ---- Reading the page ----
def note_text(value) -> Optional[str]:
    if not isinstance(value, str):
        return None
    text = re.sub(r"(?i)<br\s*/?>|</p>", "\n", value)
    text = html.unescape(re.sub(r"<[^<>]{1,200}>", "", text)).replace("\r\n", "\n")
    text = re.sub(r"[^\S\n]+", " ", re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", "", text))
    text = re.sub(r" ?\n ?", "\n", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip() or None


# What may be a contact detail in a note, on the wide side: a kept copy may lose a figure, never keep a number.
# Nine or more digits with anything but letters or a listing comma between them, however they are typed; what is left of a
# number that the display cut ended; anything around an "@"; a link, or any word.word that could be one.
_CONTACT = re.compile(
    r"\+?\(?\d(?:(?:,(?!\s)|[^\w,]|_){0,4}\d){8,}"
    r"|\+?\d(?:[\W_]{0,4}\d)*[\W_]{0,4}…$"
    r"|[^\s@]{0,80}\s?(?:@|[\[(]\s?at\s?[\])])\s?\S{1,120}"
    r"|https?://\S{1,300}|(?<![\w-])[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){0,5}\.[a-z]{2,24}\b(?:[/?#:]\S{0,300})?", re.I)
# Still there after that: a number spread over a list, or an address written out ("cars . co . za", "cars dot com").
_DOUBT = re.compile(r"(?<!\d)(?:0|27)(?:[\W_]{0,8}\d){8,}|\bdot\s+(?:com?|net|org|africa|za)\b|\s\.\s?(?:com?|net|org|africa|za)\b", re.I)


def without_contacts(note: Optional[str]) -> Optional[str]:
    """A seller's note as it may be kept (#1607), or None when a contact detail may be left in it. The advert itself still
    has them. A person's name or a social media name can't be told from other words."""
    if not note:
        return None
    text = "".join(ch for ch in unicodedata.normalize("NFKC", note.replace("…", "\0")) if unicodedata.category(ch) != "Cf")
    text = _CONTACT.sub("[see the advert]", text.replace("\0", "…"))
    return None if _DOUBT.search(text) else text


def seller_note(value, limit: int = NOTE_MAX) -> tuple[Optional[str], list[str]]:
    """The note as shown, cut to `limit`, and what the whole of it says happened to the car: a cut can end a sentence
    early ("Rebuilt" without its "engine") or lose one."""
    text = note_text(value)
    return text[:limit].rstrip() + "…" if text and len(text) > limit else text, warnings(text)


def _service(text: str) -> Optional[str]:
    """"Full Franchise Service History" as "Full franchise": the screen's label already says service history."""
    kind = re.sub(r"(?i)\s*service history\s*$", "", text).strip()[:40]
    if not kind or kind.lower() in ("unknown", "not available", "n/a"):
        return None
    return "None" if kind.lower() in ("no", "none") else kind[0].upper() + kind[1:].lower()


def _date(text: str) -> Optional[str]:
    try:
        return datetime.strptime(text, "%d %B %Y").date().isoformat()
    except ValueError:
        return None


def parse(page: str, wanted: str) -> dict:
    """The advert's details, or {} when the page is not this advert (it was sold or removed)."""
    i = page.find(_MARKER)
    if i < 0:
        if f"/{wanted}" in page:
            raise net.SiteUnavailable("the advert page has no data (layout changed)")
        return {}
    try:
        data = json.JSONDecoder().raw_decode(page, i + len(_MARKER))[0]
        if str(data["listingId"]) != wanted:
            return {}
        rows = data["additionalInformation"] or []
        info = {r["label"].strip().lower(): r["text"].strip() for r in rows
                if isinstance(r, dict) and isinstance(r.get("label"), str) and isinstance(r.get("text"), str)}
    except (ValueError, KeyError, TypeError, AttributeError) as e:
        raise net.SiteUnavailable("the advert's data has an unexpected shape") from e
    owners, (note, said) = info.get("previous owners", ""), seller_note(data.get("description"))
    return {"owners": int(owners) if re.fullmatch(r"[0-9]{1,2}", owners) else None,
            "service": _service(info.get("service history", "")), "updated": _date(info.get("last updated", "")),
            "note": note, "warnings": said}


async def read(path: str) -> dict:
    """One advert page, inside the site's limits. Raises when the site can't be read."""
    if not ll.enabled():
        raise net.Busy("Live listings are switched off.")
    body = await net.fetch(SITE, "GET", "https://www.autotrader.co.za" + path, hourly=net.ADVERT_PER_HOUR)
    return parse(body.decode("utf-8", "replace"), advert_id(path))


# ---- Answering dealers ----
def _keep(key: str, answer: Optional[dict]) -> None:
    _cache[key] = (time.monotonic() + (ll.FAILED_TTL_S if answer is None else KEEP_S), answer)
    _cache.move_to_end(key)
    while len(_cache) > CACHE_MAX:
        _cache.popitem(last=False)


def _known(key: str) -> tuple[bool, Optional[dict]]:
    held = _cache.get(key)
    if held is None or held[0] <= time.monotonic():
        _cache.pop(key, None)
        return False, None
    return True, held[1]


async def _load(path: str) -> None:
    key = advert_id(path)
    answer = None
    try:
        try:
            turn = _turn.get()
        except LookupError:
            turn = asyncio.Semaphore(1)
            _turn.set(turn)
        async with asyncio.timeout(DEADLINE_S), turn:
            answer = await read(path)
    except net.Busy:
        pass  # the hour's share is used up, or reads were stopped: not the site's fault
    except Exception as e:
        from core.util import warn_once
        warn_once(logger, f"advert_details:{type(e).__name__}", "Advert details could not be read (%s)", type(e).__name__)
    _keep(key, answer)


async def _local(paths: list[str], user_id: str, dealership_id: Optional[str], poll: bool) -> dict:
    """{path: details, {} or None}; a path still being read is left out."""
    tasks = []
    for path in paths:
        key = advert_id(path)
        if _known(key)[0]:
            continue
        task = _inflight.get(key)
        if task is None:
            # A status check never starts a read, and a read beyond the caller's allowance isn't started.
            if poll or len(_inflight) >= MAX_IN_FLIGHT or not net.charge_advert(user_id, dealership_id):
                continue
            task = _inflight[key] = asyncio.create_task(_load(path))
            task.add_done_callback(lambda _t, k=key: _inflight.pop(k, None))
        tasks.append(task)
    if tasks and not any(_known(advert_id(p))[0] for p in paths):
        # The others go on and are kept, even if this caller leaves.
        await asyncio.wait(tasks, timeout=WAIT_S, return_when=asyncio.FIRST_COMPLETED)
    return {p: _known(advert_id(p))[1] for p in paths if _known(advert_id(p))[0] or advert_id(p) not in _inflight}


async def details(urls: list[str], user_id: str, dealership_id: Optional[str], *, poll: bool = False) -> dict:
    """The details of these adverts by link. null: not an AutoTrader advert, gone, or not readable now. "pending":
    some are still being read, so ask again for those with poll. It answers as soon as the first one is in, so a card
    never waits out a fixed delay or a slower advert (#1540)."""
    if not ll.enabled():
        return {"status": "disabled", "adverts": {}}
    paths = {url: advert_path(url) for url in urls[:MAX_ADVERTS]}
    wanted = list(dict.fromkeys(p for p in paths.values() if p))
    if net.queued():
        from services import market_queue
        found = await market_queue.adverts(wanted, user_id, dealership_id, poll=poll)
    else:
        found = await _local(wanted, user_id, dealership_id, poll)
    adverts = {url: found.get(path) or None for url, path in paths.items() if not path or path in found}
    if len(adverts) < len(paths):
        return {"status": "pending", "retry_after_ms": 0 if adverts else RETRY_MS, "adverts": adverts}
    return {"status": "ok", "adverts": adverts}
