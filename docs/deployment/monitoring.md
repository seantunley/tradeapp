# Monitoring and alerts (#164)

Three layers, from cheapest to most complete. Layer 1 runs as soon as this is merged; layers 2 and 3 need the owner.

## 1. External uptime check (GitHub Actions, free)

GitHub runs [the uptime check](../../.github/workflows/uptime.yml) every ten minutes. The development web probe goes through the public Cloudflare gateway. A gateway failure can therefore trigger a web outage while the static Worker is healthy. Compare the API liveness reading with gateway logs and the static deployment before rolling back. A repository override for the retired development Vercel hostname produces a warning and the probe uses the gateway. Remove that override in Actions settings. Other configured hosts remain supported.

Before deployment, check Operations for an open `backup_vercel` incident. Record its last evidence and retire it under the operator process if present. Removing this collector stops new observations, so it cannot supply the two healthy readings that would close an existing Operations incident. Preserve its history.

- **What it checks:** `GET {API}/api/operations/live` and `GET {WEB}/`. The liveness endpoint checks the API process only, so it never wakes Neon in economy mode.
- **Before calling it down:** each check is tried three times, 15 seconds apart.
- **Down:** one issue labelled `outage`, assigned to the repository owner. GitHub e-mails the assignee; turn on mobile notifications in the GitHub app for a push alert.
- **Recovered:** it comments with how long the outage lasted and closes the issue.
- **Other environments:** point it elsewhere with the repository variables `UPTIME_API_URL` and `UPTIME_WEB_URL` (Settings › Secrets and variables › Actions › Variables). The defaults are the hosted development URLs.
- **Limits:**
  - GitHub can start scheduled runs a few minutes late.
  - GitHub pauses schedules after 60 days without repository activity.
  - It is a backstop, not a sub-minute monitor. For tighter checks, add a dedicated monitor (Better Stack, UptimeRobot) on the same two URLs.

After merging, set `OPS_EXTERNAL_MONITOR_URL` on Railway to the workflow's page (`https://github.com/seantunley/tradeapp/actions/workflows/uptime.yml`), so the Operations Centre shows that an outside monitor exists.

## 2. Operations store (incidents and trends that survive restarts)

The Operations Centre records incidents, history and alert events in a **separate** PostgreSQL database. It refuses the business database, and in economy mode it also refuses another database on the same compute: it must not go down with what it watches.

1. **Create the database.** In Neon, create a separate project `tradeapp-ops` (Frankfurt, PostgreSQL 18, Free plan, scale to zero allowed). Note that its compute is billed separately, and an ops store that writes heartbeats keeps that compute awake.
2. **Create two roles.**
   - The project owner applies the schema.
   - A runtime role, `tradeapp_ops_app`, is what the API uses.
3. **Apply the schema** with the owner role. It is version 5, idempotent and runs in one transaction:
   ```sh
   psql "$OPS_OWNER_URL" -v ON_ERROR_STOP=1 -f backend/operations_schema.sql
   ```
4. **Grant the runtime role** exactly what the API checks at connect (`core/operations_store.WRITES`):
   ```sql
   GRANT USAGE ON SCHEMA ops TO tradeapp_ops_app;
   GRANT SELECT ON ops.meta TO tradeapp_ops_app;
   GRANT SELECT, INSERT, UPDATE, DELETE ON ops.snapshots, ops.incidents, ops.actions, ops.history,
         ops.alert_events, ops.operator_actions TO tradeapp_ops_app;
   GRANT USAGE ON ALL SEQUENCES IN SCHEMA ops TO tradeapp_ops_app;
   ```
5. **Connect the API.** On Railway set `OPS_DATABASE_URL` to the runtime role's direct URI, with exactly one `sslmode=verify-full` and no `channel_binding`. Redeploy.
6. **Verify.** The Operations Centre overview shows the store connected at schema 5, and its independence as `separate`.

## 3. Alert delivery (someone is told)

With the store connected, set:
- `OPS_ALERT_WEBHOOK_URL`: an HTTPS receiver;
- `OPS_ALERT_WEBHOOK_TOKEN`: a random secret of 24 characters or more, kept in the vault.

Every incident change (opened, worse, reopened, resolved, handed over) is POSTed as JSON:

```
POST {OPS_ALERT_WEBHOOK_URL}
Authorization: Bearer {OPS_ALERT_WEBHOOK_TOKEN}
Idempotency-Key: ops-<namespace>-<id>-<created µs>
{"id", "event", "incident", "service", "severity", "message", "instance", "sequence", "occurred_at", "replayed"}
```

- Any 2xx counts as delivered. Failures are retried with back-off and dead-lettered after 12 attempts; operators can replay them from the console.
- The receiver must check the token and ignore repeated `Idempotency-Key`s.
- Slack, Teams and e-mail don't accept this shape directly, so put a small relay in front of them. For example, a Cloudflare Worker (free tier):

```js
export default {
  async fetch(req, env) {
    if (req.headers.get("Authorization") !== `Bearer ${env.OPS_ALERT_WEBHOOK_TOKEN}`) return new Response("no", { status: 401 });
    const a = await req.json();
    const text = `${a.severity.toUpperCase()} ${a.event}: ${a.service}: ${a.message}${a.replayed ? " (replayed)" : ""}`;
    const r = await fetch(env.SLACK_WEBHOOK_URL, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }) });
    return new Response(null, { status: r.ok ? 204 : 502 });
  },
};
```

The Operations Centre shows "Alerts are off on this server" until both settings and the store are in place.
