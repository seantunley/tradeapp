import { expect, test } from "@jest/globals";
import { backupRoutes, isCurrent, type RouteId } from "../src/features/backups/routes";
import { overviewFinding, overviewProgress, overviewState } from "../src/features/backups/overview";
import { day, evidence, type Summary } from "../src/features/backups/model";

const now = 1800000000;
const reading = { code: "ok", fresh: true, at: now };
const recovery = { copied: now - 180, point: now - 300, restored: now - 60, objects: 10, mirrored: 7 };
const web = {
  latest: now - 360,
  archive_status: "passed",
  archive_digest: "digest",
  archive_commit: "commit",
  verify_status: "passed",
  verify_digest: "digest",
  verify_commit: "commit",
  verify_at: now - 120,
};
const sample: Summary = {
  now,
  enabled: true,
  operator: false,
  strong: false,
  actions: { verify: false, retry: false },
  sources: {
    db: {
      ...reading,
      data: { latest: now - 600, location: "Frankfurt", schedules: 1, history: 21600, retention_days: 7 },
    },
    vault: { ...reading, data: { status: "healthy", recovery } },
    billing: { ...reading, data: { count: 0, schedules: 0, location: "Amsterdam" } },
    redis: { ...reading, code: "denied", fresh: false, data: { count: 0, location: "Amsterdam" } },
    web: { ...reading, data: web },
    kit: { ...reading, data: { latest: now - 30 } },
  },
  settings: { revision: 0, limits: { age: [24, 26], railway: [25, 30], restore: [600, 1080], task: [15, 20] } },
  history: [],
  history_limited: false,
  feed: [],
  alerts: [],
};
function route(id: RouteId, s: Summary = sample, simulate = false) {
  return backupRoutes(s, false, simulate).find((r) => r.id === id)!;
}

test("manual snapshots retain their readings after four minutes while actions time out", () => {
  const s = { ...sample, heartbeat: now - 60 };
  const cached = overviewState(s, true, false, now - 60, now + 600);
  expect(cached.unavailable).toBe(false);
  expect(cached.paused).toBe(true);
  expect(backupRoutes(s, cached.unavailable).filter(isCurrent).length).toBe(5);
  expect(overviewState(s, false, false, now - 60, now + 600).unavailable).toBe(true);
  expect(overviewState(s, true, true, now, now).unavailable).toBe(true);
  expect(overviewState({ ...s, heartbeat: now - 241 }, true, false, now, now).unavailable).toBe(true);
  expect(overviewState({ ...s, heartbeat: now - 240 }, true, false, now - 240, now).paused).toBe(false);
  expect(overviewState(sample, true, false, undefined, now).unavailable).toBe(true);
});

test("a slow display clock cannot make a healthy server pulse look stale", () => {
  const live = overviewState(sample, false, false, now, now - 120);
  expect(live.unavailable).toBe(false);
  expect(live.paused).toBe(false);
  expect(overviewState({ ...sample, heartbeat: now + 61 }, true, false, now, now).unavailable).toBe(true);
});

test("the overview surfaces unacknowledged findings even when the map has its own alerts", () => {
  const alert = { source: "vault", problem: "Archive failed", severity: "critical", action: "Check", id: null };
  const journal = { ...alert, source: "journal", ack: { at: now, actor: "operator" } };
  const verify = { ...alert, source: "verify", problem: "Restore failed" };
  expect(overviewFinding([alert, journal, verify])?.problem).toBe("Restore failed");
  expect(overviewFinding([alert, journal])?.source).toBe("journal");
  expect(overviewFinding([alert])).toBe(undefined);
  expect(overviewFinding([verify, alert])).toBeUndefined();
  expect(overviewFinding([journal])).toBeUndefined();
});

test("Current backups follows the pulse across a threshold and never claims paused coverage", () => {
  const current = {
    ...sample,
    sources: {
      ...sample.sources,
      ops: sample.sources.db,
      billing: { ...reading, data: { latest: now, schedules: 1 } },
      redis: { ...reading, data: { latest: now, schedules: 1 } },
      web: { ...reading, data: { ...web, verify_at: now - 8 * day } },
    },
  };
  const live = backupRoutes(current, false);
  expect(overviewProgress(live, false)).toEqual({
    count: 8, total: 8, percent: 100, color: "green", note: "All current",
  });
  const next = backupRoutes({ ...current, now: now + 1 }, false);
  expect(next.find((r) => r.id === "web")?.status).toBe("Stale");
  expect(overviewProgress(next, false)).toEqual({
    count: 7, total: 8, percent: 87.5, color: "amber", note: "Check 1 workload",
  });
  for (const routes of [live, backupRoutes(current, true)]) {
    expect(overviewProgress(routes, true)).toEqual({
      count: "—", total: 8, percent: 0, color: "grey", note: "Unconfirmed",
    });
  }
});

test("native snapshots and the two offsite paths retain distinct evidence", () => {
  expect(backupRoutes(sample, false).length).toBe(8);
  expect(route("db").status).toBe("Captured");
  expect(route("db").destination).toBe("Neon · 7-day retention");
  expect(route("vault").source).toBe("Neon · PostgreSQL · Frankfurt");
  expect(route("vault").at).toBe(recovery.copied);
  expect(route("media").source).toBe("Cloudflare R2");
  expect(route("media").destination).toBe("AWS S3 · Cape Town");
  expect(route("media").proof).toBe(recovery.restored);
  expect(route("media").status).toBe("Verified");
  expect(route("kit").status).toBe("Checked");
});

test("zero, inaccessible and absent evidence are different, and refresh failure overrides cached results", () => {
  expect(route("billing").source).toBe("Railway · PostgreSQL · Amsterdam");
  expect(route("billing").status).toBe("No backup");
  expect(route("redis").source).toBe("Railway · Redis");
  expect(route("redis").status).toBe("Denied");
  expect(route("ops").status).toBe("Unknown");
  expect(backupRoutes(sample, true).some(isCurrent)).toBe(false);
  expect(route("db", { ...sample, sources: { db: { ...reading, fresh: false, data: { latest: now } } } }).status).toBe(
    "Stale data",
  );
});

test("source-specific limits use recovery point age and the Railway policy", () => {
  const s = {
    ...sample,
    settings: { ...sample.settings, limits: { ...sample.settings.limits, age: [2, 3] } },
    sources: {
      vault: { ...reading, data: { status: "healthy", recovery: { ...recovery, point: now - 3 * 3600 } } },
      billing: { ...reading, data: { schedules: 1, latest: now - 25 * 3600 } },
      redis: { ...reading, data: { schedules: 1, latest: now - 30 * 3600 } },
    },
  };
  expect(route("vault", s).status).toBe("Stale");
  expect(route("media", s).tone).toBe("bad");
  expect(route("billing", s).status).toBe("Review");
  expect(route("redis", s).status).toBe("Stale");
});

test("a previous restore cannot prove a new capture, nor can a missing mirror verify media", () => {
  for (const changes of [{ restored: now - 600 }, { mirrored: 0 }]) {
    const s = {
      ...sample,
      sources: { vault: { ...reading, data: { status: "healthy", recovery: { ...recovery, ...changes } } } },
    };
    expect(isCurrent(route("media", s))).toBe(false);
  }
});

test("only a matching recent verification counts for the frontend", () => {
  expect(route("web").status).toBe("Tested");
  const release = (changes: Partial<typeof web>) =>
    route("web", { ...sample, sources: { web: { ...reading, data: { ...web, ...changes } } } });
  expect(release({ verify_digest: "different" }).status).toBe("Review");
  expect(release({ verify_commit: "different" }).status).toBe("Review");
  expect(release({ verify_at: now - 8 * day - 1 }).status).toBe("Stale");
});

test("R2 simulation cannot change the shared vault, live counts or alert evidence", () => {
  expect(route("media", sample, true).status).toBe("Stale");
  expect(route("vault", sample, true).status).toBe("Verified");
  expect(route("media").at).toBe(recovery.copied);
  expect(backupRoutes(sample, false).filter(isCurrent).length).toBe(5);
  const s = {
    ...sample,
    alerts: [{ source: "vault", id: null, severity: "critical", problem: "Restore failed", action: "Check restore" }],
  };
  expect(route("media", s, true).status).toBe("Check");
  expect(route("vault", s).tone).toBe("bad");
});

test("billing archives are verified independently of native inventory and old restores", () => {
  const data = {
    offsite: true,
    point: now - 350,
    latest: now - 310,
    restored: now - 250,
    status: "passed",
    native_count: 0,
    location: "Amsterdam",
  };
  const live = {
    ...sample,
    sources: {
      billing: { ...reading, data: { ...data, tables: 12, rows: 100 } },
      redis: { ...reading, data: { ...data, loaded: 0, expired: 3 } },
    },
  };
  expect(route("billing", live).destination).toBe("AWS S3 · Cape Town");
  expect(route("billing", live).source).toBe("Railway · PostgreSQL · Amsterdam");
  expect(route("billing", live).status).toBe("Verified");
  expect(route("redis", live).proof).toBe(now - 250);
  expect(route("redis", live).status).toBe("Verified");
  const past = { ...live, now: now + 31 * 3600 };
  expect(route("redis", past).status).toBe("Stale");
  const failed = {
    ...live,
    sources: { ...live.sources, redis: { ...reading, data: { ...data, restored: now - 500 } } },
  };
  expect(route("redis", failed).tone).toBe("bad");
  expect(route("billing", failed).tone).toBe("ok");
  const pending = {
    ...live,
    sources: { ...live.sources, redis: { ...reading, data: {
      offsite: true, latest: data.latest, point: data.point, stage: "prepare", status: "unavailable",
    } } },
  };
  expect(route("redis", pending).status).toBe("Test unavailable");
  expect(route("redis", pending).tone).toBe("review");
  expect(evidence(pending, "redis").color).toBe("amber");
  expect(route("redis", { ...pending, now: past.now }).status).toBe("Stale");
  expect(route("billing", pending).status).toBe("Verified");
});
