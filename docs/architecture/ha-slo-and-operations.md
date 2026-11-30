# HA service objectives, operating runbooks and decision register

**Added in revision 2** (review of PR #39, issue #40, HA-R8). These are **definitions and targets, not commitments**.
No figure is promised to anyone until it has been measured in drills under agreed failure assumptions (brief 9).

## 1. How availability is measured

| Term | Definition |
|---|---|
| Measured service | The public API hostname, probed from **outside** the hosting provider, plus the static web hostname. |
| Good minute | A minute in which at least 99% of synthetic probe requests to `GET /api/health/ready` and to one authenticated read journey (sign-in token check plus the dealer's submission list) succeed within 2 s. |
| Availability | Good minutes ÷ minutes in the period, over a calendar month. |
| Excluded | Scheduled maintenance announced 48 hours ahead, capped at 4 hours a month. Client-side network faults. |
| Latency objective | p95 under 500 ms and p99 under 1.5 s for API requests, excluding vendor-bound endpoints (report lookups, CarTrust), which get their own objective once measured. |
| Error budget | 100% minus the availability target. At the brief's 99.99%, that is about 4.4 minutes a month, which is not achievable with one provider and one region (see [ha-target.md](ha-target.md)). An interim target is set after a month of measurement. |

## 2. Thresholds and alerts

| Signal | Warn | Page | Owner |
|---|---|---|---|
| Synthetic probe failing | 2 consecutive minutes | 5 consecutive minutes | On-call engineer **[CLIENT: named]** |
| p99 latency | over 1.5 s for 10 minutes | over 3 s for 10 minutes | On-call engineer |
| Pool saturation | over 80% for 5 minutes | acquire timeouts occurring | On-call engineer |
| Replication lag (once a replica exists) | over 5 s | over 60 s, or replica unreachable | On-call engineer |
| Job lease not renewed (HA-05a) | 2 × TTL | 4 × TTL | On-call engineer |
| Invoicing paused (`BillingPaused`) | immediately | after 24 hours | Finance owner **[CLIENT: named]** |
| Catalogue unverified | immediately | after 24 hours | Operations owner **[CLIENT: named]** |
| Backup not completed | 26 hours since the last one | 50 hours | On-call engineer |

**Escalation:** warn notifies the team channel. A page goes to on-call, then to the engineering lead after 15
minutes without acknowledgement, then to the Client contact after 60 minutes **[CLIENT: names and channels]**.

## 3. Recovery objectives and how they are measured

| Objective | Initial target (from the brief) | Measured by |
|---|---|---|
| Application failover | under 30 s | Drill: kill the primary backend; time to the first good probe through the router |
| Database recovery (provider-managed) | under 5 min | Drill on a non-production branch: from forced compute restart to `ready` |
| Disaster restore (independent copy) | to be measured | Drill: restore the latest independent backup into a fresh database; time to `ready` with data checks passing |
| RPO | under 5 s where supported | The time between the last write before the drill and the newest write in the restored or promoted copy. **For payments, the Client decides whether 0 is required (ADR-HA-1).** |

All four are **provisional** until two consecutive drills meet them.

## 4. Runbooks to write in HA-07 (contents required)

| Runbook | Must contain |
|---|---|
| `failover.md` | The ADR-HA-1 procedure: external fencing (credentials, network, session termination), position check, endpoint switch, integrity checks (unique rules, invoice ledger, wallet against ledger, payments against invoices), reopen. Decision authority and the manual override. |
| `failback.md` | Resynchronise, the same procedure in reverse, and reconciliation of transactions acknowledged during the failover window. |
| `backup-restore.md` | The independent encrypted backup schedule and retention, a quarterly restore drill, and restore with the importer (staged, locked cut-over, rollback) after a rehearsal on a production copy. Evidence recorded each time. |
| `incident-response.md` | Severity levels, roles, communication, immediate revocation of a compromised key (ADR-HA-7), POPIA breach notification steps and deadlines, and the post-incident review. |
| `object-storage-recovery.md` | Storage versioning and replication status, restore of deleted objects, and **reconciliation between database references and stored objects**: every referenced photo or PDF exists, and orphans are listed. A database backup alone does not restore files. |

## 5. Cost and budget

Each infrastructure phase states its monthly cost before approval: replicas, the standby provider, backups,
monitoring and egress **[CLIENT: budget owner]**. A drill's cost is recorded with its results.

## 6. Decision register

| # | Decision | Owner | Status |
|---|---|---|---|
| D-HA-1 | Primary region, and the DR copy's region (POPIA cross-border basis, processor terms) | Client | Open |
| D-HA-2 | Backup geography and retention | Client | Open |
| D-HA-3 | RPO for financial records (0 or bounded) | Client | Open |
| D-HA-4 | Neon plan capabilities relied on (HA, replicas, PITR window, independent copy) | Client + Engineering | Open: verify against the plan |
| D-HA-5 | Standby provider and traffic manager | Client | Open |
| D-HA-6 | Monitoring provider and on-call rota | Client | Open |
| D-HA-7 | Readiness policy: "degraded, not unready" for the catalogue and paused invoicing | Reviewer | Proposed (ADR-HA-6) |
| D-HA-8 | Interim availability target after a month of measurement | Client | Open |
| D-HA-9 | New collections for jobs, outbox and tokens | Client | Open |
