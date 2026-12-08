# Audit and logging

One rule: **nothing fails silently.** A failure is either handled and recorded, or it is shown to someone.

Tracking issue: #294. Built in six pull requests (#301, #302, #303, #306, #309 and the screens).

## What is recorded

| Store | Holds | Kept |
| --- | --- | --- |
| `audit_events` | Every database change (who, what, before and after, when, from where), every request that changes something, every document handed out, every refusal, named business events, and views of sensitive records | Indefinitely |
| `system_logs` | Every warning and error, unhandled exceptions, the web server's own errors, and errors the phone and web app report | 90 days |
| `audit_seals` | A digest of each audit entry, chained to the one before | Indefinitely |
| `audit_findings` | What the log scans found, open until acknowledged | Indefinitely (no retention yet) |
| `trash` | Deleted records, restorable | `TRASH_RETENTION_DAYS` |

### Views of sensitive records (#283)

Reading is recorded for a short list only (owner's decision, 5 December 2026): an admin opening a user's, dealer's or dealership's details (`viewed.user_details`), reading the audit trail or a record's history (`viewed.audit_trail`), reading the system log (`viewed.system_log`), and anyone, dealers included, opening a paid vehicle report's contents or PDF (`viewed.paid_report`). Lists of users, findings, reports and exports are not views (reports and exports have their own events).

- One entry per person per thing per 10 minutes (`VIEW_REPEAT_S`): a refresh, a poll or the next page is the same view. The thing is the record, the question asked (a list's filters: different filters are a new view) and the paid reports the answer carried, by type and order (`details.reports`, for example `lightstone:<order id>`): another report on the same car is another view, and so is a PDF, the original or the certificate after the report itself.
- A view's key (`details.view_key`) is a SHA-256 digest (first 32 hex characters) of those parts as canonical JSON, so filter text can't make two views collide and no filter value is kept in it. This is pseudonymisation, not anonymisation: the parts are often guessable (a person's id, a short search) and anyone with a guess can hash it and compare. The key only finds a repeat; it is personal data like the rest of the entry.
- Cost: a repeat on the same server is answered from memory (at most `VIEW_SEEN_MAX` views, oldest dropped), with no database work. A first sighting reads the trail once, so a view another server recorded in the window isn't recorded again. That check is best effort: two servers seeing the same view at the same moment can both record it (a duplicate, never a missed view). A view counts as recorded only once its entry is written, in its own small transaction so a failure is seen. While one request writes it, others for the same view wait: written, they record nothing more; failed, they try themselves. A failed write leaves nothing remembered, so the next request records the view again (its queued copy may also land: a duplicate is possible, a missing view is not).
- A view is recorded once the content is in hand: after the record is read, and for a PDF after it is built and the caller checked again. A failed build is not a view. The write is best effort: a failed write is logged, counted and retried like any event outside a transaction, and never stops the person seeing the record.
- **What a view keeps.** Who, when, from where, the record and the reports, as for any event. Of the filters, only those on an allowlist (`VIEW_FILTERS`) whose value has the expected shape are kept as given: record ids (which must hold a letter, so an ID or phone number typed into one is not kept), names such as a collection or event, dates, and the errors-only flag. Typed search text (`q`), unknown filters and values of any other shape are kept only as their length, since they can hold a name, e-mail address or ID number. Summaries name what was opened, never the person's details.

## How a change reaches the trail

- **Data changes.** `docstore` calls the audit hook inside the same transaction as the write: a change cannot commit without its entry. This covers every write method, including a collection drop. A test runs each method and requires an entry.
- **Named events.** `core/business_events.py` lists every business action (`cover.reduced`, `submission.deal_recorded`, ...). `emit` writes one plain line with the record, the dealership and the values that matter. Events about access, credentials, accounts and reward balances (`SAME_TRANSACTION`) are **guaranteed**: each is emitted inside `async with business_events.change():`, so the event and the change commit together or not at all. That is enforced when the code runs: `emit` raises for one of these events outside a transaction, or where it could only be written after the commit, and the change rolls back. The rest are **not guaranteed** (#326): they are written straight after the change, and if that write fails it is kept in memory and retried. The change's own entry is on the trail either way.
- **Requests.** `GovernanceMiddleware` records every non-GET request, every refusal (401/403) and every response that hands out a document, whatever its path is called. One exception: `POST /api/client-errors` is open to anyone and built for volume, so it is not written to the trail; each report is a system log line and each refusal is counted.
- **Outside the middleware.** The origin gate, the size limit and the session-cookie check refuse requests before the middleware. They are counted in `core/edge_refusals.py`.
- **Scripts and jobs.** A maintenance script runs through `governance.run_script` and writes as `script:<name>`. A background job runs through `core/job_loop.py` and writes under its own name.

## Background jobs and economy mode

Every repeating job runs through `core/job_loop.py`, which records each pass and tells the operations cockpit the job's real next run. In economy mode (development, where the database is meant to sleep when idle, #314) no job polls on a fixed interval. Each says what it needs:

| Schedule | Jobs | In economy mode |
| --- | --- | --- |
| shared | retention sweeps, the hourly seal pass, daily verification, weekly summaries | The shared wake-up every six hours |
| activity | sealing, the log scans | Sleep while nothing is written; run within a minute of a write, while the database is still awake from it |
| own deadline | the notice outbox, cover expiry | The next retry or the next cover falling due; a new notice wakes it at once |

So an alert is not held back for six hours: a write wakes the scan, which runs within a minute of it. Neon suspends after five idle minutes, so following a write costs about a minute of extra awake time, not five more. A pass that leaves work unfinished brings the scan back without waiting for a write: within a minute for open transactions, rules behind, or e-mails that could not be queued; within fifteen for e-mails still being delivered. With nothing left it sleeps. Outside economy mode the scan runs every five minutes.

Warnings about requests refused before the app (the origin gate, the size limit, the session-cookie check) reach the system log at most once a minute, and at most once an hour in economy mode, so bots on a public development address can't keep the database awake. The counts are kept either way (governance health).

## The trail is append-only against mistakes, and tamper-evident

`core/audit_integrity.py`. **Evident, not preventive**, with the deployment as it is: the application's database role owns the audit tables and holds UPDATE and DELETE on them, so it can change the trail. What the code guarantees is that such a change is recorded and found. Preventing it needs the separate owner role in #325, under which the application's role holds only INSERT and SELECT. A test builds that role model on a real database and shows the database itself refusing UPDATE, DELETE and TRUNCATE, with the maintenance setting open. Until #325 is applied, trail health lists it as a production gap.

Each layer, and what it does not stop:

1. **A database trigger** refuses UPDATE, DELETE and TRUNCATE on the audit table and the seals. It stops a bug, a stray script or an accidental statement. It does not stop a deliberate one by whoever owns the tables: they can drop the trigger. Every verification reads the triggers actually in place (table, events, enabled, function body) and reports a missing or disabled one.
2. **Maintenance** is the one door, for redaction and retention. The door is a setting the trigger reads, and any database session can set it. So the trigger keeps its own record: every statement it lets through adds a row to `tradeapp_audit_bypass`, a table that cannot be changed at all. `maintenance(db, reason)` writes a signed `audit.maintenance` event with its transaction id and reason. Verification matches the two, and reports a change that was let through unless an event is signed for the same transaction with the same reason. Once a seal key is in use, a plain (unkeyed) signature, which anyone can compute, is accepted only from the sealed history before the key. TRUNCATE is refused even in maintenance. The two changes go through narrow database functions, `tradeapp_audit_remove` and `tradeapp_audit_redact` (owner's decision on #325, 5 December 2026). Each runs only inside maintenance and checks what it is given: the record of maintenance is never touched; a redaction may change only fields that can hold personal details (`changes`, `document`, `details`, `summary`, `actor_name`, `actor_email`, `ip`, `user_agent`), never what happened, who did it, when or to what. It may only remove values or replace them with the one marker `[REDACTED]`, at any depth, never write new text, add a key or grow an array (not even with null or the marker; the check fails closed) (the app hides a partly masked value whole). The entry is compared as the app reads it, NULs included, so a NUL slipped into who did it is refused. A seal may only be marked removed or rewritten, with exactly `at` (within a day) and this maintenance's own reason, and signed again, never re-chained. Under the separate owner role the functions are owned by it (`SECURITY DEFINER`) and the app's role is granted only EXECUTE (`AUDIT_APP_ROLE`), so it needs no UPDATE or DELETE on the trail. `check_guard` checks each function exactly: one per name (no overload), its arguments and result, its body, `SECURITY DEFINER`, `search_path = pg_catalog, pg_temp`, an owner that is the audit table's owner, and that nobody but the owner and the app's role may call it (never PUBLIC). `install_guard` puts a tampered function back: overloads dropped, the owner restored, other callers revoked.

   **The maintenance setting is not authorization.** Any session, the app's role included, can set it and call the functions. The setting and the functions make the door narrow and recorded: a change is limited in what it can be, written to the bypass record, and must match a signed `audit.maintenance` event. Against someone using the app's role on purpose, the proof is the seals signed with `AUDIT_SEAL_KEY` (held outside the database) and the anchor kept outside TradeAPP. Verifying both stays mandatory.
3. **Seals.** A job seals each entry about a minute after it is written: a digest, chained to the seal before, with a running number, and signed over everything in the seal that can change. A signed checkpoint holds the newest seal. An hourly pass over the whole table seals entries that committed too late for the minute-by-minute pass.
4. **Verification** runs daily over every seal, on one snapshot of the database (so sealing or maintenance running beside it cannot produce a false result), and reports `failed`, `incomplete` or `ok`. It finds: an altered entry; a missing one; a broken chain; a forged digest or "removed" mark; seals cut from the end; all seals gone; a change with no signed maintenance event; a missing trigger. It is `incomplete`, not `ok`, when entries are overdue for a seal.

**The seal key.** With `AUDIT_SEAL_KEY` set, signatures are HMAC-SHA256 with a secret the server holds and the database does not: rewriting the trail then needs both. Without it they are plain SHA-256, which catches an accident but could be recomputed by someone with database access; trail health says which. Set it before the first deploy and keep it only in the hosting platform's secrets.

**The anchor.** No check inside a database can find a rollback of everything at once to an earlier, consistent state. So the newest seal is kept outside it, as `<number>:<chain value>`: in each server's memory (updated only after a sealing pass commits, and never replaced by a different chain at the same number), in the daily log line (as its own field, so the console's masking of long tokens does not hide it), and in the weekly e-mail. Trail health has "Verify against an anchor": paste one saved earlier, and it fails if the chain no longer contains it.

**Before production.** These are gates, not optional hardening. Trail health lists whichever are still open, and in production they are one standing finding:

1. `AUDIT_SEAL_KEY` set. Without it, verification in production is `incomplete`, never `ok`.
2. A separate owner role for the audit tables (#325).

Production warns and does not refuse to start while a gap is open (owner's decision on #325, 5 December 2026). `AUDIT_GUARD_REQUIRED=true` remains for a deployment that wants start-up to fail if the trigger cannot be installed; it is off by default and not a gap.

**What only the deployment can close.** The application's database role owns the audit tables, so it could drop the trigger. Giving the tables a separate owner role closes that: the owner role installs the triggers and the two maintenance functions (start the server once as the owner, with `AUDIT_APP_ROLE` set to the app's role so it is granted EXECUTE on the functions), and the app's role is granted only INSERT and SELECT on the audit tables. Trail health shows whether it is open.

## When recording itself fails

| Failure | What happens |
| --- | --- |
| A named event cannot be written outside a transaction | Counted, kept in memory (up to 2,000), written again every 30 seconds. It leaves the queue only when its write is confirmed, so a cancelled retry loses nothing |
| A named event is recorded inside a transaction | It commits with the change. If the transaction rolls back, the event goes with it |
| An audit entry cannot be built | The business write succeeds; a stub with `error` is stored; counted |
| A system log line cannot be stored | Kept (up to 2,000) and retried every 10 seconds; printed to the console, masked; the writer job shows as failing with its backlog; lines lost over the cap are counted |
| The app cannot send an error report | Kept in the app's memory (up to 20) and sent again on a timer, when the browser is back online, and after any request succeeds; what is given up is counted and reported |
| A log line arrives before the system log has started | Buffered (200) and written at start |
| A background job stops or fails a pass | The operations cockpit shows it failed or overdue |
| A catch-all error handler hides an error | CI fails unless it re-raises or logs on every path, or carries `# silent-ok: <reason>` with a real reason |

`GET /api/admin/governance/health` shows every counter. The log scans raise a finding when one grows.

## Log scans

`core/log_scans.py` runs twelve rules every five minutes, in three kinds: security, system failures and data handling. A finding stays open until an admin acknowledges it with a note. Thresholds are constants at the top of the file.

- **One pass at a time, in one transaction.** A database lock lets one pass run across all servers; a second (another server, or "Scan now") is skipped and says so. Findings, the e-mails queued for them and each rule's place commit together.
- **Each rule keeps its own place** in each stream of events it reads, and the place is in the order transactions **committed**, not the order their times say. The audit trail and the system log record the inserting transaction on every row (a `txid` column a trigger fills on every insert, whatever the writer sends). A pass reads only rows from transactions that had finished when it began. So a row is never passed over because it committed late: a slow transaction, a database outage, or an audit event written later by the retry queue with its original time is read by the first pass after it commits. Each row is read once, so nothing is counted twice. The place moves only when the rule ran and its findings were stored. If there is more than one pass reads, it carries on next pass and is reported as behind.
- **A transaction left open** holds back every row committed after it (held, not lost). One open for more than ten minutes is itself a finding.
- **Rules over a window of time** (failed sign-ins within 15 minutes, the same error within an hour, an error rise, app error bursts, downloads within a day) are driven by the same reading, not by the clock. Each newly read event is checked in every window that contains it, against the events around it in time, whenever they committed. So a burst is found however late its events commit, and whether or not scans were running when it happened. The events around are read per key (an address, an account, an error signature) and per stretch of time, page by page, with no cap, so unrelated events can't crowd a window out. A pass has a budget of rows for this; stretches it doesn't reach are saved as pending work (`log_scan_pending`, in the rule's own savepoint) and read first by the next pass, which comes within one interval. Until they are read, coverage shows them and is not complete. The Findings tab shows a scan that was not complete.
- **The `txid` column** is added to an existing table without rewriting it, under a five-second lock timeout. If that fails (a long transaction in the way, or a role that does not own the table, as under #325), the app keeps working, the failure is logged, and the scans report the rules that can't run; the next start tries again. Its index is built concurrently, in the background, so writes carry on. While the column or its trigger is missing or disabled, the reader refuses to read (the rules fail and their places stay put), and rows written meanwhile have no transaction id: they are read by row number once stamping is back, so none is passed over. Removing the trigger needs the table's owner, which the app role won't be under #325.
- **E-mail.** Every critical or high finding is owed to every active admin (and `AUDIT_ALERT_EMAILS`) until it has been queued for them, oldest first, whether or not it has been acknowledged. Each recipient's delivery is kept on the finding and follows the outbox: queued, delivered, undeliverable, or unknown if the outbox row is gone.
- **Counters in a server's memory** (lost events, refusals before the audit layer) are compared with that server's own previous reading, so a restart or a second server cannot hide new failures.

## Reports

`core/audit_reports.py`: activity, sign-in and access, data handling, admin actions and system health, for any period up to a year, as tables and CSV. Each column says what it counts: requests carried out are counted apart from requests refused or failed, and deletions count records, not audit entries (a bulk delete is one summary entry for many records; its per-record entries are not counted again). A weekly summary is e-mailed from Monday morning; a server that was down on Monday sends it when it is back. It carries the trail's anchor.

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
| `AUDIT_SEAL_KEY` | (empty) | The secret that signs the trail's seals: 32+ random characters, kept only in the hosting platform's secrets |
| `AUDIT_SEAL_KEY_PREVIOUS` | (empty) | The old key while changing it, so existing seals still verify |
| `AUDIT_GUARD_REQUIRED` | false | `true`: start-up fails if the append-only trigger cannot be installed |
| `AUDIT_APP_ROLE` | (empty) | Under the separate owner role (#325): the app's database role, granted EXECUTE on the retention and redaction functions when the owner installs them |

## Not built

- Scans for money and pricing (not chosen).
- A retention period for findings.
- A separate database owner role for the audit tables (a deployment change; see "What only the deployment can close").
- A copy of the anchor sent to a store outside TradeAPP automatically. Today it is in the hosting log and the weekly e-mail.
- Named events for stock, covers, submissions and reports committing in the same transaction as their change. They are retried from memory if their write fails.
