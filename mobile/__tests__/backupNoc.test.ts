import { expect, test } from "@jest/globals";
import { access, coverageProgress, coverageSystems, evidence, filterQuery, metricsAdvice, metricsMessage, sastDay, statusSystems, trail, type Summary } from "../src/features/backups/model";

import { backupRoutes } from "../src/features/backups/routes";

const now = 1799990000;
const source = { data: {}, fresh: true, code: "ok", at: now };
const sample: Summary = {
  now, enabled: true, operator: false, strong: false,
  settings: { revision: 0, limits: { age: [24, 26], railway: [25, 30], restore: [60, 120], task: [15, 20] } },
  actions: { verify: false, retry: false },
  sources: {
    vault: { ...source, data: { status: "healthy", recovery: { restored: now, point: now - 60 } } },
    redis: { ...source, data: { latest: now } },
    billing: { ...source, data: { latest: now - 98000 } },
  },
  history: [], history_limited: false, feed: [],
  alerts: [{ id: "id", source: "billing", severity: "warning", problem: "Snapshot overdue", action: "Check space" }],
};

test("only a current vault restore can show verified", () => {
  expect(evidence(sample, "media").label).toBe("Verified");
  expect(evidence(sample, "redis").label).toBe("Captured");
  expect(evidence(sample, "billing").label).toBe("Overdue");
  expect(evidence(sample, "ops").label).toBe("Unknown");
  const stale = { ...sample, sources: { vault: { ...sample.sources.vault!, fresh: false } } };
  expect(evidence(stale, "vault").label).toBe("Stale");
});

test("coverage retains retry, missing and failure states and uses SAST days", () => {
  const entry = { source: "aws", occurred: now, kind: "restore", run: "r1", detail: {}, result: "passed" };
  const missed = { ...entry, result: "failed" };
  const data = { ...sample, history: [entry, missed, { ...missed, occurred: now - 86400 }] };
  expect(trail(data, "vault", 3).map(r => r.color)).toEqual(["grey", "red", "violet"]);
  expect(trail(data, "ops", 30).every(r => r.color === "grey")).toBe(true);
  expect(sastDay(22 * 3600 - 1)).not.toBe(sastDay(22 * 3600));
});

test("changes are offered to an operator, whose passkey or code is asked for in place when it is too old", () => {
  expect(access(sample)).toMatch(/security operator/);
  expect(access({ ...sample, operator: true })).toBe("");
  expect(access({ ...sample, operator: true, strong: true })).toBe("");
  expect(filterQuery({ run: "a&result=ok", cursor: "99.2" })).toBe("run=a%26result%3Dok&cursor=99.2");
});

test("frontend tests match the exact archive, never an earlier export of the same commit", () => {
  const data = {
    latest: now, archive_status: "passed", archive_commit: "c", archive_digest: "a",
    verify_status: "passed", verify_at: now, verify_commit: "c", verify_digest: "b",
  };
  const status = (patch: Partial<typeof data>) =>
    evidence({ ...sample, sources: { web: { ...source, data: { ...data, ...patch } } } }, "web").label;
  expect(status({})).toBe("Captured");
  expect(status({ verify_digest: "a" })).toBe("Archive tested");
  expect(status({ verify_digest: "a", verify_at: now - 9 * 86400 })).toBe("Captured");
  expect(status({ verify_digest: "a", verify_status: "failed" })).toBe("Captured");
});

test("overview keeps native database snapshots separate from the offsite database and media copy", () => {
  expect(coverageSystems.map((w) => w.id)).toEqual(["db", "vault", "media", "ops", "billing", "redis", "web", "kit"]);
  const data = {
    ...sample,
    sources: {
      db: { ...source, data: { latest: now, count: 1, history: 21600 } },
      vault: { ...source, fresh: false, code: "disabled", data: {} },
      redis: { ...source, data: { count: 0 } },
    },
    history: [{ source: "db", occurred: now, kind: "snapshot", run: "r1", detail: {}, result: "captured" }],
  };
  expect(evidence(data, "db").label).toBe("Captured");
  expect(evidence(data, "redis").label).toBe("No backups");
  for (const key of ["vault", "media"]) {
    expect(evidence(data, key).label).toBe("Off");
    expect(trail(data, key, 14).every((day) => day.color === "grey")).toBe(true);
  }
  expect(trail(data, "db", 14)[13].color).toBe("blue");
});

test("the progress ring fills only when every coverage row is current", () => {
  const point = { ...source, data: { latest: now } };
  const sources = { ...sample.sources, db: point, ops: point, web: point };
  const six = { ...sample, sources };
  expect(coverageProgress(six)).toEqual({ count: 6, total: 8, percent: 75 });
  const seven = { ...six, alerts: [] };
  expect(coverageProgress(seven)).toEqual({ count: 7, total: 8, percent: 87.5 });
  expect(coverageProgress({ ...seven, sources: { ...sources, kit: point } })).toEqual({
    count: 8, total: 8, percent: 100,
  });
});

test("Neon shows native databases and AWS retains offsite database and media coverage", () => {
  expect(statusSystems("neon").map((w) => w.id)).toEqual(["db", "ops"]);
  expect(statusSystems("aws").map((w) => w.id)).toEqual(["vault", "media", "web"]);
  expect(statusSystems("all")).toEqual(coverageSystems);
  expect(statusSystems("vercel")).toEqual([]);
});

test("R2 names its backup destination and uses the isolated restore", () => {
  expect(statusSystems("r2")[0].info).toBe("Cloudflare R2 → AWS S3");
  expect(evidence(sample, "media")).toEqual(evidence(sample, "vault"));
});

test("an empty but connected metrics feed is distinct from disabled or denied", () => {
  expect(metricsMessage(source, true)).toBe("Waiting for the daily S3 sample");
  expect(metricsMessage(source, false)).toBe("Waiting for S3 activity");
  expect(metricsMessage({ ...source, code: "denied" }, true)).toBe("CloudWatch access denied");
  expect(metricsMessage({ ...source, code: "disabled" }, false)).toBe("Request metrics are off");
  expect(metricsAdvice(source, true)).toContain("once a day");
  expect(metricsAdvice({ ...source, code: "disabled" }, true)).toContain("reader credentials");
  expect(metricsAdvice({ ...source, code: "denied" }, true)).toContain("permissions");
  expect(metricsAdvice({ ...source, fresh: false }, true)).toContain("last collector run");
  expect(metricsAdvice(undefined, true)).toContain("collector has started");
});

test("a failed capture blocks dependent media without losing the last restore", () => {
  const vault = { ...source, data: { status: "failed", recovery: {
    stage: "database_snapshot", point: now - 120, restored: now - 100, attempted: now - 10,
  } } };
  const s = { ...sample, sources: { vault } };
  const rows = backupRoutes(s, false);
  expect(rows.find(r => r.id === "vault")).toMatchObject({ status: "Failed", proof: now - 100 });
  expect(rows.find(r => r.id === "media")).toMatchObject({ status: "Blocked", time: "Blocked" });
  expect(backupRoutes(s, true).find(r => r.id === "media")?.status).toBe("Last known");
  vault.data.recovery.stage = "media_snapshot";
  expect(backupRoutes(s, false).find(r => r.id === "media")?.status).toBe("Failed");
});
