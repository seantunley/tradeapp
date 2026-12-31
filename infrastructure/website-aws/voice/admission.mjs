import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { STARTS, DURATION, validOffer } from "../../ava-demo/guard.mjs";

const ttl = 120000;
const closeGrace = 16000;
const fail = status => ({status});
const mac = (seed, value) => createHmac("sha256", seed).update(value).digest("hex");

// The metric filter in runtime.json matches this fixed marker. Never log a
// ticket, caller, session ID, credential or provider response.
const unconfirmed = () => console.warn("AvaPreviewReservationUnconfirmed");

// Continue supervising after the streamed answer. An elapsed deadline tells
// us to page the operator, never that it is safe to admit another paid call.
export async function superviseReservation(gate, claim, run) {
  let closed, timer;
  const released = new Promise(resolve => { closed = resolve; });
  const release = async () => {
    try { closed(await gate.release(claim.nonce)); }
    catch { closed(null); }
  };
  try {
    await run(release);
  } finally {
    const wait = Math.max(0, claim.deadline + closeGrace - Date.now());
    const timeout = new Promise(resolve => { timer = setTimeout(resolve, wait); });
    const result = await Promise.race([released, timeout]);
    clearTimeout(timer);
    if (result?.status !== 200) unconfirmed();
  }
}

// A failed cleanup expires after 100 seconds. It must never discard a successful
// reservation or release the separate call lock before the supervisor is done.
export async function withCheckLease(admit, cleanup) {
  try {
    return await admit();
  } finally {
    try { await cleanup(); }
    catch {
      console.warn("Preview check lease cleanup failed. Waiting for expiry.");
    }
  }
}

// One short, bounded document. A conditional write is the only way to claim a call.
// Never seed a missing record. The first successful check or start in a new
// South African day commits the rollover in the same conditional write.
export const sastDay = at => Math.floor((at + 2 * 3600000) / 86400000);
export function admissions({ read, replace, now = Date.now, allowedHosts }) {
  async function update(change, claimId) {
    let doc = await read();
    for (let attempt = 0; attempt < 4; attempt++) {
      if (!doc || !Number.isSafeInteger(doc.version)) return fail(503);
      const next = structuredClone(doc);
      const result = change(next);
      if (result.status !== 200) return result;
      next.version++;
      if (claimId) next.claimId = claimId;
      let uncertain = false;
      try {
        if (await replace(doc.version, next)) return result;
      } catch (error) {
        if (!claimId) throw error;
        uncertain = true;
      }
      // A retry after a committed write can return a version conflict. Only this
      // invocation may recover it. A concurrent replay has the same ticket nonce.
      try { doc = await read(); }
      catch (error) {
        if (uncertain) unconfirmed();
        throw error;
      }
      if (claimId && doc?.claimId === claimId && doc.active === result.nonce) return result;
      if (uncertain) {
        unconfirmed();
        return fail(503);
      }
    }
    return fail(429);
  }
  function take(doc, host, ip, presented) {
    const at = now();
    const day = sastDay(at);
    if (!doc.enabled || !doc.seed || !(at >= doc.notBefore) ||
        !Number.isSafeInteger(doc.quotaDay) || doc.quotaDay > day ||
        !Number.isSafeInteger(doc.used) || doc.used < 0) return fail(503);
    if (doc.active) {
      if (Number.isSafeInteger(doc.reservedAt) && doc.reservedAt <= at &&
          at - doc.reservedAt < DURATION + closeGrace) return fail(429);
      // Also catch legacy locks and a supervisor that died before reporting.
      unconfirmed();
      return fail(503);
    }
    if (doc.quotaDay < day) {
      // A ticket can straddle midnight. Keep the prior nonces and unexpired
      // cooldowns, and leave the rolling browser-check window untouched.
      doc.previousSeen = doc.quotaDay === day - 1 ? doc.seen : [];
      doc.seen = [];
      doc.recent = Object.fromEntries(Object.entries(doc.recent).filter(([, when]) => when > at - 600000));
      doc.quotaDay = day;
      doc.used = 0;
    }
    if (doc.used >= STARTS) return {status:429, dailyLimit:true};
    const visitor = mac(doc.seed, "visitor:" + ip);
    if (doc.recent[visitor] > at - 600000) return fail(429);
    if (!presented) {
      if (at >= doc.reset) { doc.reset = at + 60000; doc.checks = 0; }
      if (doc.checks >= 24) return fail(429);
      doc.checks++;
      const id = at + "." + randomBytes(16).toString("hex");
      return {status:200, ticket:id + "." + mac(doc.seed, [host, visitor, id].join("/"))};
    }
    const [time, nonce, signature] = presented.split(".");
    const id = time + "." + nonce;
    const expected = mac(doc.seed, [host, visitor, id].join("/"));
    if (+time > at || +time + ttl < at || !timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) return fail(403);
    if (doc.seen.includes(nonce) || doc.previousSeen?.includes(nonce)) return fail(409);
    doc.seen.push(nonce);
    doc.active = nonce;
    doc.reservedAt = at;
    doc.used++;
    doc.recent[visitor] = at;
    return {status:200, visitor, nonce, deadline:at + DURATION};
  }
  return {
    async handle(event) {
      const h = event.headers || {}, host = h["x-ava-host"], ip = h["x-ava-source"];
      if (!allowedHosts.includes(host) || !isIP(ip || "")) return fail(403);
      const method = event.requestContext?.http?.method;
      if (event.rawPath === "/ava/available" && method === "GET")
        return update(doc => take(doc, host, ip));
      if (event.rawPath !== "/ava/start" || method !== "POST" || h.origin !== "https://" + host ||
          h["content-type"] !== "application/json") return fail(403);
      if (typeof event.body !== "string" || event.body.length > 94000) return fail(400);
      const raw = Buffer.from(event.body, event.isBase64Encoded ? "base64" : "utf8");
      if (raw.length > 70000) return fail(413);
      let data;
      try { data = JSON.parse(raw.toString("utf8")); } catch { return fail(400); }
      if (!validOffer(data?.sdp) || typeof data.token !== "string" ||
          !/^\d{13}\.[0-9a-f]{32}\.[0-9a-f]{64}$/.test(data.token)) return fail(400);
      const claim = await update(doc => take(doc, host, ip, data.token), randomUUID());
      return claim.status === 200 ? {...claim, sdp:data.sdp} : claim;
    },
    release(nonce) {
      return update(doc => {
        if (!nonce || doc.active !== nonce) return fail(409);
        doc.active = null;
        delete doc.claimId;
        delete doc.reservedAt;
        return {status:200};
      });
    },
  };
}
