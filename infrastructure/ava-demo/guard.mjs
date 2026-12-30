// One private SQLite file for this preview. No app, dealer, recording or billing connections.
export const STARTS = 20;
export const DURATION = 60_000;
const COOLDOWN = 600_000;

export function ledger(db) {
  db.exec("CREATE TABLE IF NOT EXISTS starts (token TEXT PRIMARY KEY, visitor TEXT, at INTEGER, active INTEGER)");
  const count = db.prepare("SELECT COUNT(*) AS n, MAX(active) AS busy FROM starts");
  const repeat = db.prepare("SELECT 1 FROM starts WHERE token=? OR (visitor=? AND at>?)");
  const add = db.prepare("INSERT INTO starts VALUES (?,?,?,1)");
  const finish = db.prepare("UPDATE starts SET active=0 WHERE token=?");
  return {
    reserve(visitor, token, now) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const { n, busy } = count.get();
        if (n >= STARTS || busy || repeat.get(token, visitor, now - COOLDOWN)) return false;
        add.run(token, visitor, now);
        return true;
      } finally {
        db.exec("COMMIT");
      }
    },
    finish(token) { finish.run(token); },
    available() {
      const { n, busy } = count.get();
      return n < STARTS && !busy;
    },
  };
}

export function validOffer(sdp) {
  if (typeof sdp !== "string" || sdp.length > 60000 || !sdp.startsWith("v=0\r\n")) return false;
  const media = sdp.split(/\r?\n/).filter(v => v.startsWith("m="));
  return media.length === 2 && media.some(v => v.startsWith("m=audio ")) &&
    media.some(v => v.startsWith("m=application "));
}

// The preview is allowed only on its own exact origin. No wildcards or credentials.
export function previewCors(req, origin) {
  if (!origin || req.headers.get("origin") !== origin) return {};
  return { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "GET, POST",
    "Access-Control-Allow-Headers": "Content-Type", "Vary": "Origin" };
}

export function gate({ host, previewOrigin, until, budget, identify, verify, open, now = Date.now }) {
  // Bound the cost of verification too, including a flood of invalid tokens.
  let windowEnd = 0, checks = 0, checking = 0;
  return async (req) => {
    const origin = req.headers.get("origin");
    if (req.method !== "POST" || !origin || (origin !== "https://" + host && origin !== previewOrigin) ||
        req.headers.get("content-type") !== "application/json") return { status: 403 };
    const ip = req.headers.get("x-real-ip");
    if (!ip || ip.length > 64 || !(Number(req.headers.get("content-length")) > 0) ||
        Number(req.headers.get("content-length")) > 70000) return { status: 400 };
    if (!(now() + DURATION < until) || !budget.available()) return { status: 429 };
    if (now() >= windowEnd) { checks = 0; windowEnd = now() + 60000; }
    if (checks >= 24 || checking >= 3) return { status: 429 };
    checks++;
    checking++;
    try {
      const data = await req.json().catch(() => null);
      if (!validOffer(data?.sdp) || typeof data.token !== "string" ||
          !data.token.length || data.token.length > 2048) return { status: 400 };
      const result = await verify(data.token, ip);
      if (result?.success !== true || result.hostname !== new URL(origin).hostname || result.action !== "ava_demo")
        return { status: 403 };
      const visitor = identify("visitor:" + ip), ticket = identify("challenge:" + data.token);
      const start = now();
      if (!(start + DURATION < until) || !budget.reserve(visitor, ticket, start)) return { status: 429 };
      // A crash or lost supervision leaves the reservation locked until reviewed.
      const sdp = await open(data.sdp, visitor, start + DURATION, () => budget.finish(ticket));
      const ms = start + DURATION - now();
      if (!sdp || ms < 1000) return { status: 503 };
      return { status: 200, body: { sdp, ms } };
    } catch {
      return { status: 503 };
    } finally {
      checking--;
    }
  };
}
