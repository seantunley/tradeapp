import { age, evidence, sourceKey, when, type Summary } from "./model";

const aws = "AWS S3 · Cape Town";
export const routes = [
  {
    id: "db",
    art: "db",
    title: "TradeApp database",
    provider: "Neon · PostgreSQL",
    box: "snap",
    target: "Database snapshots",
  },
  {
    id: "vault",
    art: "db",
    title: "TradeApp database",
    provider: "Neon · PostgreSQL",
    box: "aws",
    target: "Offsite database copy",
  },
  {
    id: "media",
    art: "r2",
    title: "Photos & documents",
    provider: "Cloudflare R2",
    box: "aws",
    target: "Media archive",
  },
  {
    id: "ops",
    art: "ops",
    title: "Operations database",
    provider: "Neon · PostgreSQL",
    box: "snap",
    target: "Operations snapshots",
  },
  {
    id: "billing",
    art: "bill",
    title: "Billing database",
    provider: "Railway · PostgreSQL",
    box: "rail",
    target: "Database volume",
  },
  {
    id: "redis",
    art: "redis",
    title: "Billing cache",
    provider: "Railway · Redis",
    box: "rail",
    target: "Cache volume",
  },
  {
    id: "web",
    art: "web",
    title: "Web frontend",
    provider: "Cloudflare Workers",
    box: "vault",
    target: "Frontend archive",
  },
  {
    id: "kit",
    art: "kit",
    title: "Configuration",
    provider: "Railway · App settings",
    box: "keys",
    target: "Encrypted recovery kit",
  },
] as const;
export type RouteId = (typeof routes)[number]["id"];
export type Tone = "ok" | "saved" | "bad" | "unknown" | "review";
type LegacyRoute = ReturnType<typeof backupRoutes>[number];
export type Route = Omit<LegacyRoute, "title" | "provider" | "target"> & {
  title: string; provider: string; target: string;
};

// The provider region describes the source, never the location of a managed snapshot.
function source(s: Summary, route: (typeof routes)[number]) {
  const row = s.sources[route.id === "vault" ? "db" : route.id];
  const city = row?.fresh && row.code === "ok" && row.data.location;
  return city ? route.provider + " · " + city : route.provider;
}

export const beforeMedia = (stage?: string | null) =>
  !!stage && ["configuration", "database_snapshot", "capture_blocks"].includes(stage);

export function backupRoutes(s: Summary, blocked: boolean, simulate = false) {
  return routes.map((route) => {
    const { id, box } = route;
    const key = sourceKey(id),
      row = s.sources[key],
      d = row?.data,
      r = d?.recovery;
    const offsite = box === "rail" && d?.offsite;
    const native = (box === "rail" && !offsite) || box === "snap";
    // The pulse excludes receipt-only changes. The overview owns source freshness.
    const current = row?.code === "ok" && row.fresh && !blocked;
    const problem = s.alerts.find((a) => a.source === key);
    const latest = key === "vault" ? r?.copied : d?.latest;
    const limit = s.settings.limits[box === "rail" ? "railway" : "age"];
    // The time on the wire is when the job finished. Offsite RPO uses the protected point.
    const basis = offsite ? d?.point : key === "vault" && d?.status === "healthy" ? r?.point : latest;
    const elapsed = basis ? (s.now - basis) / 3600 : 0;
    const missing = current && native && !latest && d?.count === 0;
    const preview =
      simulate && id === "media" && current && !!latest && !problem && d?.status === "healthy" && elapsed < limit[0];
    const at = preview ? s.now - (limit[1] + 1) * 3600 : latest;

    function classify(): [Tone, string] {
      if (blocked) return ["unknown", "Last known"];
      if (!row || row.code === "disabled") return ["unknown", row ? "Off" : "Unknown"];
      if (row.code !== "ok") return ["unknown", row.code === "denied" ? "Denied" : "Unavailable"];
      if (!row.fresh) return ["bad", "Stale data"];
      if (key === "vault" && d?.status === "failed" && r?.stage) {
        if (id === "media" && r.job !== "restore" && beforeMedia(r.stage)) return ["review", "Blocked"];
        return ["bad", "Failed"];
      }
      if (missing) return ["bad", "No backup"];
      if (
        preview ||
        (key !== "web" && elapsed >= limit[1]) ||
        (key === "web" && d?.verify_at && s.now - d.verify_at > 8 * 86400)
      )
        return ["bad", "Stale"];
      if (offsite && d?.stage === "prepare") return ["review", "Test unavailable"];
      if (problem?.severity === "critical" || d?.status === "failed") return ["bad", "Check"];
      if (problem || (key !== "web" && elapsed >= limit[0])) return ["review", "Review"];
      if (!at || at > s.now + 60) return ["unknown", "Unknown"];
      if (key === "vault") {
        return r?.point &&
          r.restored &&
          r.restored >= at &&
          r.point <= at &&
          d?.status === "healthy" &&
          (id !== "media" || (!!r.objects && !!r.mirrored))
          ? ["ok", "Verified"]
          : ["review", "Review"];
      }
      if (key === "web") {
        if (d?.archive_status !== "passed") return ["review", "Review"];
        return evidence(s, id).color === "green" && !!d.verify_at && d.verify_at <= s.now + 60
          ? ["ok", "Tested"]
          : ["review", "Review"];
      }
      if (offsite) return evidence(s, id).color === "green" ? ["ok", "Verified"] : ["bad", "Check"];
      if (key === "kit") return ["ok", "Checked"];
      if (!d?.schedules) return ["review", "Review"];
      return ["saved", "Captured"];
    }
    const [tone, status] = classify();
    const count = current ? d?.schedules : undefined;
    const schedule =
      count == null
        ? "Schedule unknown"
        : count === 0
          ? "No schedule"
          : count === 1
            ? "1 schedule"
            : count + " schedules";
    const policy = box === "snap" && count === 1 && d?.retention_days ? d.retention_days + "-day retention" : schedule;
    const destination = native ? (box === "rail" ? "Railway" : "Neon") + " · " + policy : aws;
    return {
      ...route,
      box: offsite ? ("aws" as const) : route.box,
      target: offsite ? (id === "billing" ? "Billing database archive" : "Billing cache archive") : route.target,
      source: source(s, route),
      destination,
      tone,
      status,
      at,
      preview,
      time: at ? when(at).replace(", ", " · ") : missing ? "No backup" : status === "Blocked" ? "Blocked" : status === "Failed" ? "Failed" : "—",
      ago: missing ? "0 snapshots" : !at && status === "Blocked" ? "Upstream failure"
        : !at && status === "Failed" ? age(r?.attempted, s.now) : age(at, s.now),
      threshold: key === "web" ? "Test within 8 days" : limit[1] + " hours",
      proof: offsite
        ? d?.restored
        : key === "vault"
          ? r?.restored
          : key === "web" && tone === "ok"
            ? d?.verify_at
            : undefined,
    };
  });
}

export function isCurrent(route: Route) {
  return route.tone === "ok" || route.tone === "saved";
}
