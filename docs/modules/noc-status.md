# NOC overview, status page and alerts

## Development hosting on 31 December 2026

[The five-panel reader](../../backend/core/noc_status.py) attaches Cape Town evidence after each authorised reading. A confirmed stop of the API, gateway, market or notification worker, tunnel or active billing service is red. With billing switched off, a stopped or unobserved Lago group contributes no warning or incident. Missing evidence is amber and cannot clear a previous red incident. Host monitoring uses the separate aggregate uptime signal, so a failed copy can alert even while application email is paused. A failed read remains unknown. The costs panel still requires its configured owner. The desktop cockpit and phone status use the same decisions. Never infer zone firewall health from the retired gateway’s counters.

[Current architecture, verification and recovery](aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Earlier reference and implementation details

## Identity and scope

TradeAPP Engineering owns `noc-status`. This reference covers #1468 at `dbf935fafb455699abe21c9df30d8a9cb1d66452`. It merged in #1469. It documents the code, automated tests and a local run on synthetic data. No hosted setting, balance or device was inspected, and no real push or email was sent.

It answers one question for administrators: is anything wrong, and where? It gives Operations, Security, Billing, Running costs and Backups one colour each. The same answer feeds the wide overview board, the phone page and the alerts, so they can't disagree. Investigation stays in each panel. Cloudflare readings on the Security panel (part four of #1468) and a profit view are not part of this module.

## Architecture

```mermaid
flowchart TD
  OPS[(Operations store)] --> S["core/noc_status.py"]
  BIZ[(Business database)] --> S
  MEM["Readings held in the API process"] --> S
  S --> R["GET /api/operations/panels"]
  R --> B["Overview board, wide screens"]
  R --> P["Status page, phones"]
  S --> A["core/noc_alerts.py"]
  A --> Q["Notice queue: push and email"]
  A -->|"Queue unreachable, Operations and Backups only"| D["Ring known devices directly"]
```

## Implementation

- `backend/core/noc_status.py` holds the rules. Each panel is a pure function of stored readings and returns a tone, a headline, its problems and a few figures. `read` runs the panels side by side, each with its own six-second limit, and shares an answer for 15 seconds. A panel that fails becomes `unknown` and never hides the others.
- `backend/core/noc_alerts.py` compares each answer with what was last told. `step` is the pure decision. `_tell` repeats it under a transaction lock and queues the messages in the same transaction.
- `backend/routes/noc_status.py` owns the two routes. `backend/core/operations_store.py` (`open_incidents`) and `backend/core/security_wall.py` (`open_findings`) add one small read each.
- `mobile/app/status.tsx` is the route. `mobile/src/features/noc-status/` holds the board and list, the card, the alert settings and the ordering rules. The alert settings offer Turn on for a device where push was turned off in Profile, as for one never turned on (#1613).

### What each colour means

| Panel | Red | Amber |
| --- | --- | --- |
| Operations | An open P0 to P2 incident. One that a stopped server handed over and one of the same kind on a running server count as two (#1499) | An open P3 incident, or a technical alert that never arrived in the last seven days |
| Security | An open critical finding, or the audit trail failed its check | An open high finding, the security scan is failing, or the audit trail has no verdict: not checked yet since a restart, or not fully checked |
| Billing | Client conflicts, a failed sync or daily check, accounts on hold, or payments refused by the billing system | The other items in the Billing panel's own list, or no result yet from the sync or the daily checks since a restart |
| Running costs | The monthly estimate is over budget | It reached 80% of budget, or a service can't be read |
| Backups | A critical item on the Backup panel | Any other item on it, or an incident that is still open while the panel no longer lists its problem |

`green` needs every reading to arrive and nothing to be wrong. `unknown` means the readings did not arrive. `off` means the module is switched off, or there is nothing to compare with, such as no budget. The Billing rules repeat `exceptions` in `billingWall/model.ts`. Change both together.

The Running costs card also shows how many suppliers answered calls without a price, because the estimate can't count those calls.

## Data model

There is no new table or index. One `operations_settings` row, `noc-alerts`, holds for each panel the open red problems that were told, with their counts, and a sequence number. It is saved whenever that list changes, with or without a message, and never while a panel stays the same. The sequence goes up with each message and makes the notice keys, `noc-alert:<panel>:<sequence>`, so a retry can't send a message twice. The row holds no names, amounts or addresses. The switches are the existing `notification_preferences` and `notification_email` maps on the user, under the key `noc_alerts`.

## API and events

| Route | Access | Result |
| --- | --- | --- |
| `GET /api/operations/panels` | Administrator | `panels`: id, name, tone, headline, note, problems, figures and time. `Cache-Control: private, no-store`. Running costs is left out for anyone but its owner. |
| `POST /api/operations/panels/test-alert` | Administrator | One push now and one queued email, to the caller only. Returns the devices, the deliveries and whether an email was queued. 429 within a minute of the last test. |

`/operations?panel=operations`, `security`, `billing` or `costs` opens that panel. Closing it returns to where the link was opened. Any other name opens the Operations console. Running costs waits for the server to confirm access before it opens.

### When a message goes out

1. A red problem that was not told yet, or more of the same kind than was told, sends "*Panel*: needs attention". Several new problems share one message. A problem that shrank or went while others stayed red is told again when it grows or returns.
2. When every red problem that was told has gone, one "*Panel*: back to normal" goes out. Operations and Backups must stay clear for ten minutes first, because a server problem can come and go.
3. `unknown` sends nothing and clears nothing. `off` forgets what was open and sends nothing.
4. One problem inside a panel can also be impossible to judge. If it was told, it stays open until a reading can judge it, and other problems on that panel still send their own message. The page shows an amber line meanwhile, never "All clear":
   - **Security:** a failed audit check stays open until a check passes. A check that has not run since a restart, or could not finish, is not a pass.
   - **Billing:** a failed sync or daily check stays open while that job has not run since a restart.
   - **Running costs:** an estimate over budget stays open while a service can't be read, because its cost is missing from the estimate.
   - **Backups:** a problem stays open until its incident is resolved, which needs a confirmed recovery.
5. A backup problem waits for its confirmed incident, which needs a second reading.
6. Amber sends nothing.

The first check after this module is released tells what is already red.

## Configuration

No new setting or secret. `OPS_DATABASE_URL` switches on the 30-second watch of Operations and Backups. Without it, those two panels say so. `COST_OWNER_USER_ID` decides who sees Running costs and gets its alerts. Browser push needs the existing web push keys. Email uses the existing notice queue and provider. Each administrator switches push and email separately on the status page. Both start on.

## Security and privacy

- The server checks for an administrator on every read. Hiding the route in the app is only presentation.
- A lock screen shows one of the fixed labels in `push_direct.SAFE_TITLES`. The problem itself is fetched by the signed-in app.
- Emails name the problem and never an amount. They go only to active administrators who are not locked or on a security hold.
- Figures such as the overdue balance appear only on the signed-in page.
- A failed read logs the class of the error only, at most once an hour for each panel, because a database message can carry an address.
- The API process keeps the administrators' device tokens in memory so it can ring them while the business database is down. Only Operations and Backups use them, because every administrator may see those two. They are rung side by side, up to 20 at once and within 20 seconds in all, so one slow push service doesn't hold up the rest (#1499). A Running costs alert goes to its owner alone, through the queue. The tokens are never logged or returned.

## Performance and scale

Measured on a local copy with 1,920 invoices and 60,000 security events. These are not hosted figures.

| Reading | Result |
| --- | --- |
| Five panels, first read | About 110 ms |
| Five panels within 15 seconds | 10 to 15 ms |
| Sent for each read | 591 bytes compressed, 1,765 before |
| Script for the `/status` page | 14 KB before compression, loaded only on that route |

An open page reads once a minute while it is visible. In economy mode it reads once, then only when asked or when the app returns to the front after 30 seconds. The alert check for Security, Billing and Running costs follows a write to the business database, at most every five minutes, so it does not wake a sleeping database. The watch of Operations and Backups reads the operations store alone. No supplier, provider or billing service is called.

## Reliability and failure

- **Restart or second server:** the decision is taken again under a database lock, against the stored row. The row also keeps what shrank or went without a message, so a restart in between doesn't hide its return.
- **Business database down:** the message can't be queued. For Operations and Backups, the devices read earlier are rung once for each new problem with the fixed label, and the full message follows when the database answers. Security, Billing and Running costs are not rung. Their next check queues the message.
- **A server that is fully down** can't tell anyone. The GitHub uptime check covers that case.
- **Old answer on screen:** after two minutes (five in economy mode) the colours go grey, the words say "Last known" and the top line says "Status not current".

## Monitoring and operations

The jobs `noc_alerts` and `noc_watch` appear with the other background jobs in the Operations console, with their last run and failures. Use **Send me a test** to check delivery to your own devices and mailbox. A message that was queued but not delivered is in the notice queue under its `noc-alert:` key.

## Deployment and recovery

Deploy the API before the web app. An older app ignores the new routes. A newer app on an older API shows "No reading". No migration or owner job is needed for this module. Rolling back leaves one unused settings row. After a restore, the row may list problems that have since cleared. The next check sends one "back to normal" for each.

## Testing

`backend/tests_docstore/test_noc_status.py` covers the colour rules, privacy of Running costs, one message for each problem, a problem that returns while the panel stays red, a problem that a reading can't judge and its amber line on the page, a failed audit check through a restart, restarts, the clear delay, the switches, fixed lock-screen labels, a database that is down and a queue that fails for each private panel. `mobile/__tests__/nocStatus.test.tsx` covers the order, old readings, economy mode, the phone list, the board, the test button and the links into one panel. A browser run checked the board at 1024, 1280, 1440, 1920 and 3840 pixels wide, a tablet and a 390 by 844 phone.

## Known limitations and decisions

- A panel that can't be read for a long time shows on the page but sends no alert.
- Alerts compare counts. If one critical finding is acknowledged and another opens between two checks, the count is the same and no push goes out. The new finding still sends its own email from the security scan.
- The full panels still need a computer or a tablet. The phone page lists the problems only.
- Security sends a push but no email from here, because each serious finding already has its own.
- Wall screens stay signed in only as long as the session does.
- The owner chose alerts, the overview and the phone page on 22 December 2026, and put the profit view on hold.

## After the UX check of 25 December 2026 (#1536)

The page sits inside the cockpit's menu and header, without its own back button there. It lays its four panels out in the space the frame leaves. Full screen hides the frame for a wall display. Alerts open in the cockpit's one pop-up. The checks and their minute are unchanged.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-23 | 1.3 | After the third review: Billing and Backups show amber while a recovery is not confirmed (#1468). |
| 2026-12-23 | 1.2 | After the second review: a problem that a reading can't judge stays open, the audit check with no verdict has its own amber line, and direct rings are for Operations and Backups only (#1468). |
| 2026-12-23 | 1.1 | After review: the told row is saved on every change, a seven-day window for technical alerts, and suppliers with no price (#1468). |
| 2026-12-22 | 1.0 | First reference, with the shared status, alerts, overview board and phone page (#1468). |
