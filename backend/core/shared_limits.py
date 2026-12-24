"""Atomic admission across instances. Use server time, short-lived keys and opaque identities."""
import hashlib
import math
import uuid

from fastapi import HTTPException

from core import scale_store


def digest(value):
    return hashlib.sha256(str(value).encode()).hexdigest()


async def _eval(script, keys, *args):
    try:
        client = scale_store.redis_client()
        # Send a short digest on hot paths. A script-cache miss is the only safe
        # retry because the server confirmed it never executed the operation.
        return await client.register_script(script)(keys=[scale_store.key(k) for k in keys], args=args)
    except Exception:
        # Never let a timeout turn into a second, local allowance.
        raise HTTPException(503, "Temporarily unavailable. Please try again.", headers={"Retry-After": "5"}) from None


# One hash per fixed minute, bounded fields. An independent hour starts on the
# first classified read. Refused requests consume no other category or identity.
_ADMIT = """
local now = tonumber(redis.call('TIME')[1])
local wait = 60 - now % 60
local over, full, hourly, first = 0, 0, 0, 0
local limit = tonumber(ARGV[3])
if limit > 0 then
    local reads = tonumber(redis.call('GET', KEYS[2]) or 0)
    if reads >= limit then
        hourly = math.max(1, redis.call('TTL', KEYS[2]))
        if reads == limit then
            redis.call('INCR', KEYS[2])
            first = 1
        end
        if ARGV[4] == 'enforce' then return {0,0,0,hourly,first} end
    end
end
local missing = 0
for i=6,#ARGV,2 do
    local value = redis.call('HGET', KEYS[1], ARGV[i])
    local cap = tonumber(ARGV[i+1])
    if not value then missing = missing + 1 end
    if cap > 0 and tonumber(value or 0) >= cap then over = 1 end
end
if missing > 0 and redis.call('HLEN', KEYS[1]) + missing > tonumber(ARGV[2]) then full = 1 end
if (full == 1 or over == 1) and ARGV[1] == 'enforce' then return {wait,over,full,hourly,first} end
if limit > 0 and hourly == 0 and redis.call('INCR', KEYS[2]) == 1 then
    redis.call('EXPIRE', KEYS[2], ARGV[5])
end
local result = {0,over,full,hourly,first}
if full == 0 and #ARGV >= 6 then
    for i=6,#ARGV,2 do
        table.insert(result, redis.call('HINCRBY', KEYS[1], ARGV[i], 1))
    end
    redis.call('EXPIREAT', KEYS[1], now + wait)
end
return result
"""


async def admit(meter, keys, max_keys, account, kind, hourly_limit, mode, window):
    fields = []
    for category, slot, identity in keys:
        fields.extend((f"{category}:{slot}:{digest(identity)}", meter.limits[category][slot] if meter.limits else 0))
    return await _eval(_ADMIT, ["work", f"reads:{kind}:{digest(account)}"],
                       meter.mode, max_keys, hourly_limit, mode, window, *fields)


_LOGIN = """
local t = redis.call('TIME')
local now = t[1] * 1000000 + t[2]
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - 60000000)
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[1]) then return 0 end
redis.call('ZADD', KEYS[1], now, ARGV[2])
redis.call('EXPIRE', KEYS[1], 60)
return 1
"""


async def login(cap):
    return await _eval(_LOGIN, ["admissions"], cap, uuid.uuid4().hex)


_SIGNALS = """
local t = redis.call('TIME')
local now = t[1] * 1000000 + t[2]
local seconds = tonumber(ARGV[1])
local found = {}
local function record(name, idx)
    if (ARGV[8] ~= '1' or name == 'probing')
       and redis.call('SET', KEYS[idx], '1', 'NX', 'EX', seconds) then
        table.insert(found, name)
    end
end
local function sample(idx, name, member, cap)
    local key = KEYS[idx]
    redis.call('ZREMRANGEBYSCORE', key, '-inf', now - seconds * 1000000)
    if member ~= '' then
        redis.call('ZADD', key, now, member)
        redis.call('EXPIRE', key, seconds)
    end
    local n = redis.call('ZCARD', key)
    if n > cap then redis.call('ZREMRANGEBYRANK', key, 0, n-cap-1) end
    if n >= cap then record(name, idx + 4) end
end
sample(1, 'probing', ARGV[2], tonumber(ARGV[5]))
sample(2, 'breadth', ARGV[3], tonumber(ARGV[6]))
sample(3, 'rate', ARGV[4], tonumber(ARGV[7]))
if ARGV[9] == '1' then
    redis.call('SET', KEYS[4], '1', 'EX', seconds)
    record('automation', 8)
end
return {found, redis.call('EXISTS', KEYS[4])}
"""


async def signals(identity, denied, record, automated, admin, limits, window):
    prefix = "signals:" + digest(identity)
    keys = [f"{prefix}:{i}" for i in range(8)]
    nonce = uuid.uuid4().hex
    found, agent = await _eval(_SIGNALS, keys, window, nonce if denied else "", digest(record) if record else "",
                               nonce, limits["probing"], limits["breadth"], limits["rate"], int(admin), int(automated))
    return found, bool(agent)



async def block(identity, seconds):
    return await _eval("""
        if redis.call('PTTL', KEYS[1]) < tonumber(ARGV[1]) * 1000 then
            redis.call('SET', KEYS[1], '1', 'EX', ARGV[1])
        end
        return 1
    """, ["blocked:" + digest(identity)], seconds)


LONGEST_BLOCK_S = 24 * 3600  # one made by hand (routes/security_ops.BlockBody)


async def unblock(identity):
    """The time of the release is kept for as long as any block lasts: a server that made one this list didn't take asks
    for it later (take_over)."""
    return await _eval("""
        local t = redis.call('TIME')
        redis.call('SET', KEYS[2], t[1] * 1000 + math.floor(t[2] / 1000), 'EX', ARGV[1])
        return redis.call('DEL', KEYS[1])
    """, ["blocked:" + digest(identity), "released:" + digest(identity)], LONGEST_BLOCK_S)


async def take_over(held):
    """Take the blocks a server enforced on its own while this list didn't answer: {identity: (seconds it has left,
    seconds since it was made)}. One released after it was made, on any server, stays released. Ages, as the clocks
    of two servers differ: this list's own clock decides which came last. Answers as blocks_left does."""
    left = await _eval("""
        local t = redis.call('TIME')
        local now = t[1] * 1000 + math.floor(t[2] / 1000)
        local out = {}
        for i = 1, #KEYS, 2 do
            local left, made = tonumber(ARGV[i]), now - tonumber(ARGV[i + 1])
            if made > tonumber(redis.call('GET', KEYS[i + 1]) or 0) and redis.call('PTTL', KEYS[i]) < left then
                redis.call('SET', KEYS[i], '1', 'PX', left)
            end
            table.insert(out, redis.call('PTTL', KEYS[i]))
        end
        return out
    """, [k for i in held for k in ("blocked:" + digest(i), "released:" + digest(i))],
                       *(max(1, int(s * 1000)) for pair in held.values() for s in pair)) if held else []
    return _seconds(held, left)


def _seconds(identities, left):
    return {i: max(0, math.ceil(int(ms) / 1000)) for i, ms in zip(identities, left)}


async def blocks_left(identities):
    """Seconds each is still refused for, 0 when it isn't. The list keeps only one-way codes, so it can be asked about
    a name but never read out."""
    identities = list(identities)
    left = await _eval("local out = {} for i=1,#KEYS do out[i] = redis.call('PTTL',KEYS[i]) end return out",
                       ["blocked:" + digest(i) for i in identities]) if identities else []
    return _seconds(identities, left)


async def first_decoy(identity, seconds):
    return await _eval("return redis.call('SET',KEYS[1],'1','EX',ARGV[1],'NX')",
                       ["decoy:" + digest(identity)], seconds)


async def allow_event(bucket, cap):
    return await _eval("""
        local now = tonumber(redis.call('TIME')[1])
        local n = redis.call('INCR', KEYS[1])
        if n == 1 then redis.call('EXPIREAT', KEYS[1], now + 60 - now % 60) end
        return n <= tonumber(ARGV[1]) and 1 or 0
    """, ["events:" + bucket], cap)
