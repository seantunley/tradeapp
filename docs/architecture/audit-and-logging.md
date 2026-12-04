# Audit and logging

One rule: **nothing fails silently.** A failure is either handled and recorded, or it is shown to someone.

Tracking issue: #294. Built in six pull requests (#301, #302, #303, #306, #309 and the screens).

## What is recorded

| Store | Holds | Kept |
| --- | --- | --- |
| `audit_events` | Every database change (who, what, before and after, when, from where), every request that changes something, every document handed out, every refusal, and named business events | Indefinitely |
| `system_logs` | Every warning and error, unhandled exceptions, the web server's own errors, and errors the phone and web app report | 90 days |
| `audit_seals` | A digest of each audit entry, chained to the one before | Indefinitely |
| `audit_findings` | What the log scans found, open until acknowledged | Indefinitely (no retention yet) |
| `trash` | Deleted records, restorable | `TRASH_RETENTION_DAYS` |

## How a change reaches the trail

- **Data changes.** `docstore` calls the audit hook inside the same transaction as the write: a change cannot commit without its entry. This covers every write method, including a collection drop. A test runs each method and requires an entry.
- **Named events.** `core/business_events.py` lists every business action (`cover.reduced`, `submission.repriced`, ...). `emit` writes one plain line with the record, the dealership and the values that matter.
- **Requests.** `GovernanceMiddleware` records every non-GET request, every refusal (401/403) and every response that hands out a document, whatever its path is called.
- **Outside the middleware.** The origin gate, the size limit and the session-cookie check refuse requests before the middleware. They are counted in `core/edge_refusals.py`.
- **Scripts and jobs.** A maintenance script runs through `governance.run_script` and writes as `script:<name>`. A background job runs through `core/job_loop.py` and writes under its own name.

## The trail is append-only

`core/audit_integrity.py`:

1. A database trigger refuses UPDATE, DELETE and TRUNCATE on the audit table and the seals.
2. `maintenance(db, reason)` is the one door for redaction and retention. It records an `audit.maintenance` event.
3. A job seals each entry about a minute after it is written. `verify` finds altered entries, entries missing without a maintenance record, and chain breaks. It runs daily.

The trigger stops accidents and scripts, not someone who owns the database. The seals are what would show that.

## When recording itself fails

| Failure | What happens |
| --- | --- |
| A named event cannot be written outside a transaction | Counted, kept in memory, written again every 30 seconds |
| An audit entry cannot be built | The business write succeeds; a stub with `error` is stored; counted |
| A system log line cannot be stored | Counted; printed to the server console |
| A log line arrives before the system log has started | Buffered (200) and written at start |
| A background job stops or fails a pass | The operations cockpit shows it failed or overdue |
| A catch-all error handler hides an error | CI fails unless it re-raises, logs, or carries `# silent-ok: <reason>` |

`GET /api/admin/governance/health` shows every counter. The log scans raise a finding when one grows.

## Log scans

`core/log_scans.py` runs twelve rules every five minutes, in three kinds: security, system failures and data handling. A finding stays open until an admin acknowledges it with a note. Critical and high findings are e-mailed to every active admin as one digest per pass. Thresholds are constants at the top of the file.

## Reports

`core/audit_reports.py`: activity, sign-in and access, data handling, admin actions and system health, for any period up to a year, as tables and CSV. A weekly summary is e-mailed on Monday morning.

## The admin screen

`mobile/src/features/governance/` (route `/governance`, "Audit and logs" in the admin sidebar, with the count of open findings beside it): Findings, Audit trail, System log, Reports, Trail health and Trash.

Deep links: `/governance?tab=audit&collection=submissions&entity_id=<id>` opens a record's history; `?tab=audit&request_id=<id>` everything one request did; `?tab=system&request_id=<id>` its log lines.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `SYSTEM_LOG_RETENTION_DAYS` | 90 | How long system log lines are kept |
| `AUDIT_WORK_HOURS` | 6-20 | Local hours admins normally work |
| `AUDIT_TIMEZONE` | Africa/Johannesburg | The time zone for those hours and the weekly summary |
| `AUDIT_ALERT_EMAILS` | (empty) | Extra addresses for finding e-mails, besides every active admin |

## Not built

- Recording who **viewed** sensitive records (#283, awaiting a decision).
- Scans for money and pricing (not chosen).
- A retention period for findings.
