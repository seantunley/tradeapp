# Lago billing trial

Issue #328, part of #47. The code is in `backend/billing_trial/`.

## What it does

- It counts usage for a few chosen dealerships and sends it to a self-hosted Lago (v1.57.0).
- It counts four things. Each one is the first save of a record:

  | TradeAPP record saved | Lago event | Dealership taken from | Extra |
  |---|---|---|---|
  | `submissions` | `submission_created` | `dealership_id` | |
  | `report_orders` | `vehicle_report_ordered` | `dealership_id` | `report_type` = the order's `type` |
  | `vin_report_orders` | `vin_report_ordered` | `dealership_id` | `report_type` = the order's `report_type` |
  | `cover_offers` | `cover_placed` | `agent_dealership_id` | |

  The table lives in one place: `MAPPING` in `backend/billing_trial/config.py`.
- It reads the usage from the audit trail (`audit_events`). It only reads it and never writes to it.
- Each Lago event's `transaction_id` is the audit entry's id. Lago keeps one event per id, so sending one again is harmless.
- For each chosen dealership, it creates one Lago customer and one subscription (`trial-<dealership id>`) on the plan `tradeapp_trial`.
- It receives Lago's webhooks and keeps a short record of each one.
- Admins can see its state at `GET /api/admin/billing-trial/status`.

## What it doesn't do

- It doesn't charge anything. The plan costs 0 and every charge on it is 0. Billing rules are still undecided (#47).
- It doesn't use a payment gateway.
- It doesn't make or send invoices or PDFs.
- It doesn't change any screen, route, record or rule in the app.
- It doesn't send past usage. It counts from the first time it runs.
- It doesn't count a renewed cover (that is an update, not a new cover). It doesn't count a save of more than 50 records at once (the audit trail keeps one summary entry for those).

## Settings

Set these on the backend service. None of them has a value in the repo.

| Name | What it is |
|---|---|
| `LAGO_TRIAL_ENABLED` | `true` switches the trial on. Anything else leaves it off. |
| `LAGO_API_URL` | Lago's API address, without `/api/v1`. For example the Railway private address of the Lago API service. |
| `LAGO_API_KEY` | An API key from Lago (Developers, API keys). |
| `LAGO_TRIAL_DEALERSHIPS` | Dealership ids, separated by commas. Empty sends nothing. There is no "all". |
| `LAGO_WEBHOOK_HMAC_KEY` | The HMAC key of the Lago organisation. Empty refuses every webhook. |

The trial is off unless `LAGO_TRIAL_ENABLED` is `true` and both `LAGO_API_URL` and `LAGO_API_KEY` are set. When it is off, the code isn't even imported. No route exists and no loop runs.

## Switching it on

1. Set `LAGO_API_URL` and `LAGO_API_KEY` in your shell, then from `backend/` run `python -m billing_trial.setup_lago`. It creates the four billable metrics and the plan. You can run it again: it leaves what already exists alone. It prints only names and statuses.
2. In Lago, add a webhook endpoint pointing at `https://<api host>/api/billing-trial/lago/webhooks`. Choose HMAC signing (`signature_algo: hmac`). Copy the organisation's HMAC key into `LAGO_WEBHOOK_HMAC_KEY`.
3. Set `LAGO_TRIAL_ENABLED=true`, `LAGO_API_URL` and `LAGO_API_KEY` on the backend.
4. Put the dealership's id in `LAGO_TRIAL_DEALERSHIPS`. Add more with commas.
5. Restart the backend. On its next pass, the dealership appears in Lago as a customer with a subscription.

To stop counting a dealership, take its id out of `LAGO_TRIAL_DEALERSHIPS` and restart. Its customer and subscription stay in Lago until you end them there.

## Safeguards

- **Off by default.** Nothing runs without the three settings.
- **Allowlist only.** Only the listed dealerships are sent. Empty means none.
- **Little data leaves.** Lago gets the dealership's id and trading name, `currency: ZAR` and `country: ZA`. No email, phone, people's names, VAT number or ID number. Events carry only the audit entry's id, a code, a time, the subscription id and, for reports, the report type.
- **Read-only on the audit trail.** The trial keeps its own state in `billing_trial_state` and `billing_trial_webhooks`. Those writes are on the audit trail like any other.
- **Nothing is lost or counted twice.** The cursor (the last audit entry handled) moves only after Lago accepted the events. A batch sent again is recognised by Lago and counted once.
- **A Lago outage can't hurt the app.** Each call has a 5 second connect limit and a 15 second total limit. It is tried 3 times, with a short wait between. If it still fails, the pass stops: the circuit opens, no more calls are made until the next pass, and the cursor stays where it was. Nothing is raised into the app.
- **Quiet logs.** A failure is logged at most once an hour, by its type only. The API key, the webhook key and Lago's answers are never logged.
- **Signed webhooks.** A webhook must carry a valid `X-Lago-Signature` (HMAC-SHA256 of the body with the organisation's key, base64), checked in constant time. Unsigned, wrongly signed or JWT-signed requests get 401. Bodies over 256 KB get 413.
- **Each webhook kept once.** Webhooks are kept by `X-Lago-Unique-Key`. A retry or a replay answers 200 and stores nothing new. Only the webhook type, the object type, the Lago object id, the key and the time received are kept.
- **Admin only status.** The status endpoint needs an admin. It shows no keys and no addresses.
- **HTTPS only.** On a production-mode server (the hosted development site is one), the trial stays off unless `LAGO_API_URL` starts with `https://`, so the API key never travels unencrypted.
- **No usage before the start.** Lago ignores events dated before a subscription starts. A new subscription therefore starts when the audit entry at the cursor was written, and event times are sent to the millisecond.

## Where Lago runs

- **Its own Railway project, `tradeapp-billing-trial`.** It is separate from TradeAPP's `tradeapp-dev` project, in the same region (EU West).
- **Services:**
  - `lago-api`, `lago-worker` and `lago-clock` run `getlago/api:v1.57.0`;
  - `lago-front` runs `getlago/front:v1.57.0`;
  - `Postgres` runs `getlago/postgres-partman:15.0-alpine` (Lago's own image; its schema needs pg_partman);
  - `Redis` is Railway's managed Redis, password-protected.
- **Public addresses:** only the API and the web screen have one, both HTTPS. Postgres and Redis are reachable on Railway's private network only (no TCP proxy).
- **Settings:** public sign-up off (`LAGO_DISABLE_SIGNUP=true`); the Sidekiq web panel off; telemetry off; PDF generation off. The first organisation and its admin are created from settings at start-up (`LAGO_CREATE_ORG`). Every secret was generated once and lives only in Railway's variables.
- **Cost cap:** each service has a CPU and memory limit:
  - API and worker: 1 vCPU / 1 GB;
  - clock: 0.5 vCPU / 1 GB (it peaks near 0.9 GB while starting);
  - web screen: 0.5 / 0.5;
  - Postgres: 1 / 1;
  - Redis: 0.5 / 0.5.

  Measured idle use is about 1.25 GB of memory in total and almost no CPU: roughly USD 14 a month at Railway's usage rates. At their caps all month, the services could not pass about USD 140.
- **Pausing:** stopping each service's deployment in Railway stops the compute charges. The Postgres and Redis volumes keep Lago's data, settings and admin login; only that storage is charged (cents). To resume, redeploy Postgres and Redis first, then the API, worker, clock and web screen. While Lago is paused, this module's passes fail and are retried on the next pass; the app is unaffected, and the cursor only moves once Lago accepts the events, so nothing is lost. The trial was paused on 4 December 2026 until testing starts.

**Checked live on 4 December 2026:**
- the API's health check answers v1.57.0;
- a public sign-up attempt is refused (`signup_disabled`);
- the Sidekiq panel answers 404;
- the API refuses calls without a key (401);
- `setup_lago.py` created the four metrics and the plan, and a second run created nothing;
- a pass of this module against a throwaway database sent four events, and Lago counted exactly one of each metric. The test customer was then removed from Lago.

## Performance

- One background loop. It never runs inside a request.
- It runs every 5 minutes. In economy mode it waits for the shared wake-up (every 6 hours), so the Neon database can sleep.
- It reads the audit trail in pages of 500 entries, by `seq`, and at most 20 pages a pass. Only the few fields it needs are read.
- It sends events in batches of up to 100 (Lago's limit).
- It skips audit entries younger than 5 minutes, so a save still being committed is not missed. Those are sent on the next pass. A save that took longer than 5 minutes to commit could be missed; the database's own time limits make that very unlikely.
- It shows as the `billing_trial` job in the operations console.

## Removing it

1. Delete the folder `backend/billing_trial/`.
2. Delete `backend/tests_docstore/test_billing_trial.py`.
3. Delete this file, `docs/billing/lago-trial.md`.
4. In `backend/server.py`, delete the three lines that start with `if os.environ.get("LAGO_TRIAL_ENABLED"`.
5. In `backend/.env.example`, delete the "Lago billing trial" block.
6. Remove the five `LAGO_` settings from the backend service.
7. Optional: drop the `billing_trial_state` and `billing_trial_webhooks` collections. Nothing else reads them.
8. Delete the Railway project `tradeapp-billing-trial`. That removes Lago, its database and its Redis. Nothing in `tradeapp-dev` depends on it.

The app needs nothing else. No other code imports the trial.

## Not done yet

- No prices. Billing rules are undecided (#47).
- No payment gateway.
- No scheduled backups of Lago's database: Railway offers them only on Pro workspaces. The trial holds test data only; real billing needs backups first.
- PDF invoices are off: the API, worker and clock don't share a disk on Railway, so PDFs need object storage (S3-compatible) first.
- No invoices or PDFs sent to dealers.
- No screen in the app. The status is an API for admins.
- Counts and the circuit state in the status are this server's own, since it last started. The cursor is stored.
