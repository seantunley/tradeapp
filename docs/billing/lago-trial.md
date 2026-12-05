# Lago billing trial

Issue #328, part of #47. The code is in `backend/billing_trial/`.

## What it does

- It counts usage for a few chosen dealerships and sends it to a self-hosted Lago (v1.57.0).
- It counts four things, each once per record:

  | TradeAPP record | Counted when | Lago event | Dealership taken from | Extra |
  |---|---|---|---|---|
  | `submissions` | it is created | `submission_created` | `dealership_id` | |
  | `report_orders` | its status first becomes `delivered` | `vehicle_report_ordered` | `dealership_id` | `report_type` = the order's `type` |
  | `vin_report_orders` | its status first becomes `completed` | `vin_report_ordered` | `dealership_id` | `report_type` = the order's `report_type` |
  | `cover_offers` | it is created | `cover_placed` | `agent_dealership_id` | |

  The table lives in one place: `MAPPING` in `backend/billing_trial/config.py`. An order is created as "processing" or "pending". One that fails is moved to the trash or marked failed, and is never counted.
- It reads the usage from the audit trail (`audit_events`). It only reads it and never writes to it.
- Each Lago event's `transaction_id` is `<collection>:<record id>`. Lago keeps one event per id, so a record is counted once however often it is sent.
- For each chosen dealership, it creates one Lago customer and one subscription, both with the id `trial-<dealership id>`, on the plan `tradeapp_trial`. The `trial-` ids keep it off any customer made in Lago for anything else.
- It receives Lago's webhooks and keeps a short record of each one for 30 days.
- Admins can see its state at `GET /api/admin/billing-trial/status`.

## What it doesn't do

- It doesn't charge anything, and it checks that it can't (see "The no-charge contract"). Billing rules are still undecided (#47).
- It doesn't use a payment gateway.
- It doesn't make or send invoices or PDFs.
- It doesn't change any screen, route, record or rule in the app.
- It doesn't send past usage. It counts from the first time it runs.
- It doesn't count a renewed cover (that is an update, not a new cover).
- It can't count a save of more than 50 records at once: the audit trail keeps one summary entry for those, without the records. Such a save to a counted collection is recorded as `omitted`, shown in the status, never silently lost.

## Settings

Set these on the backend service. None of them has a value in the repo.

| Name | What it is |
|---|---|
| `LAGO_TRIAL_ENABLED` | `true` switches the trial on. Anything else leaves it off. |
| `LAGO_API_URL` | Lago's public HTTPS address, a host and nothing else (no `/api/v1`, no path, no `user:password@`). Anything else, `http://` included, leaves the trial off. |
| `LAGO_API_KEY` | An API key from Lago (Developers, API keys). |
| `LAGO_TRIAL_ORGANIZATION_ID` | The trial organisation's Lago id. `setup_lago.py` prints it. |
| `LAGO_TRIAL_DEALERSHIPS` | Dealership ids, separated by commas. Empty sends nothing. There is no "all". |
| `LAGO_WEBHOOK_HMAC_KEY` | The HMAC key of the Lago organisation. Empty refuses every webhook. |

The trial is off unless `LAGO_TRIAL_ENABLED` is `true` and the address, the key and the organisation id are all valid. On a hosted server it is also off unless `APP_STAGE=development`: it never runs on the commercial service. When it is off, the code isn't even imported. No route exists and no loop runs.

## Switching it on

1. Set up the trial's own Lago organisation, used for nothing else, with no payment provider connected (no Stripe, Adyen, GoCardless or the like). The contract below checks Lago at a point in time each pass; it can't stop someone changing Lago by hand between two passes. An organisation that can't collect money is what makes that safe.
2. Set `LAGO_API_URL` and `LAGO_API_KEY` in your shell, then from `backend/` run `python -m billing_trial.setup_lago`. The first run writes nothing: it prints the key's organisation name and id and stops. Check that this is the trial's organisation, then run it again with `LAGO_TRIAL_ORGANIZATION_ID` set to that id. It then creates the four billable metrics and the plan, and prints only names and statuses. With another organisation's id it writes nothing. You can run it again: it leaves what already exists alone. If the plan already exists and charges anything, it says what and exits with an error.
3. In Lago, add a webhook endpoint pointing at the Cloudflare address of the API, `https://<cloudflare host>/api/billing-trial/lago/webhooks`. The origin gate refuses anything that doesn't come through the Worker, and this route has no exemption. Choose HMAC signing (`signature_algo: hmac`). Copy the organisation's HMAC key into `LAGO_WEBHOOK_HMAC_KEY`.
4. Set `LAGO_TRIAL_ENABLED=true`, `LAGO_API_URL`, `LAGO_API_KEY` and `LAGO_TRIAL_ORGANIZATION_ID` on the backend.
5. Put the dealership's id in `LAGO_TRIAL_DEALERSHIPS`. Add more with commas.
6. Restart the backend. On its next pass, the dealership appears in Lago as a customer with a subscription.

Leave `LAGO_TRIAL_ENABLED` off on the hosted development site until a controlled live check has passed: the contract against the real Lago, a signed webhook through the Cloudflare address, and an invoice coming to 0.

To stop counting a dealership, take its id out of `LAGO_TRIAL_DEALERSHIPS` and restart. Its customer and subscription stay in Lago until you end them there.

## The no-charge contract

Every pass checks Lago itself before it sets anything up or sends anything (`contract.py`). If any check fails, the pass sends nothing, the status shows `circuit: refused` and the reason, and the cursor stays where it was:

- the API key belongs to the organisation in `LAGO_TRIAL_ORGANIZATION_ID`;
- the plan costs 0 in ZAR, and has exactly one charge per trial metric, each `standard` at 0 with no minimum, filters or taxes. It has no fixed charges, minimum commitment, usage thresholds or taxes;
- each trial customer has no email address and no payment provider. Lago's invoice mailer then has no one to send to, and nothing can be collected or chased;
- each trial subscription belongs to that customer, is active on that plan, and its current usage comes to 0.

**Nothing is changed in Lago before it is checked.** A pass first checks the dealerships already set up. It then reads whatever Lago already has under the `trial-` ids of the new ones. If any of those breaks the contract (an email, a payment provider, a subscription of another customer or on another plan), nothing is set up for any dealership. Only then are the new ones set up, one at a time. What Lago answers for the customer is checked before its subscription is made, and what it answers for the subscription is checked before any usage is sent.

These checks hold at the moment they run. They don't stop someone changing Lago by hand between two passes, which is why the trial needs its own organisation with no payment provider (step 1 of "Switching it on").

## Safeguards

- **Off by default, never on the commercial service.** See "Settings".
- **Allowlist only.** Only the listed dealerships are sent. Empty means none.
- **Little data leaves.** Lago gets the dealership's id and trading name, `currency: ZAR` and `country: ZA`. No email, phone, people's names, VAT number or ID number. Events carry only `<collection>:<record id>`, a code, a time, the subscription id and, for reports, the report type.
- **Read-only on the audit trail.** The trial keeps its own bookkeeping in `billing_trial_state`, `billing_trial_rejected` and `billing_trial_webhooks`. They are left off the audit trail, which is kept for ever, like other housekeeping (`counters`). The webhook records are deleted after 30 days, on every pass, even while Lago is down or the contract is refused.
- **One server at a time.** A pass runs under a 10-minute lease in `billing_trial_state`. It is renewed before every step that writes: setting up a customer or a subscription, each batch of events, each cursor save, each batch of retries. Each step is bounded by the client's time limits (a few minutes at most), so it ends well inside the lease. If the lease has gone to another server, the pass stops at once: no more calls, no cursor save, no reconciliation. A second server skips its pass while the lease is held.
- **The cursor only moves forward.** It is saved with `$max`, and only after Lago answered for the page.
- **Nothing is lost silently.**
  - An event Lago refuses goes to `billing_trial_rejected` with Lago's reason (field names and error codes only) and is retried once a day. Retries take the open events of dealerships still in the trial, oldest attempt first, up to 1,000 a day. Each one tried moves to the back of the queue, so events refused for good never hold back the rest.
  - A retry whose first answer was lost is recognised by Lago and counted once.
  - Counts are stored, so they survive a restart and add up across servers: sent, already there, refused, reconciled, retried and omitted.
- **A Lago outage can't hurt the app.** Each call has a 5 second connect limit and a 15 second total limit. It is tried 3 times, with a short wait between. If it still fails, the pass stops: the circuit opens, no more calls are made until the next pass, and the cursor stays where it was. Nothing is raised into the app.
- **Quiet logs.** A failure is logged at most once an hour, by its type only. The API key, the webhook key and Lago's answers are never logged.
- **Signed webhooks.** A webhook must carry a valid `X-Lago-Signature` (HMAC-SHA256 of the body with the organisation's key, base64), checked in constant time. Unsigned, wrongly signed or JWT-signed requests get 401. Bodies over 256 KB get 413.
- **Each webhook kept once.** Lago signs the body only, not `X-Lago-Unique-Key`, so webhooks are kept by the SHA-256 of their signed body. A retry, or a captured body replayed under a new key, answers 200 and stores nothing new. Only the webhook type, the object type, the Lago object id, the key, the digest and the time received are kept.
- **Admin only status.** The status endpoint needs an admin, is sent `Cache-Control: no-store`, and shows no keys and no addresses.
- **HTTPS only.** The key only ever goes, encrypted, to the host named in `LAGO_API_URL`. `setup_lago.py` applies the same check.
- **No usage before the start.** Lago ignores events dated before a subscription starts. A new subscription therefore starts when the audit entry at the cursor was written, and event times are sent to the millisecond.

## Late commits and reconciliation

An audit entry's `seq` is handed out when it is written, not when its transaction commits. So an entry can become visible behind the cursor. Two things cover that:

- A pass only reads entries older than 5 minutes, and stops before the first younger one.
- Once a day, a reconciliation sends again every counted entry from the cursor of two reconciliations ago up to the cursor, about two days, since no transaction stays open that long. The very first pass records its starting cursor as the first mark, so an entry that commits behind the cursor during the first passes is covered too. Lago already has almost all of them; only what it never got is new, counted as `reconciled`. Then it retries the refused events.

The trial's figures are therefore approximate until reconciled, which is acceptable for a no-charge trial only. Real billing would need a commit-ordered outbox and its own reconciliation of invoices.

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
- **Pausing:** stopping each service's deployment in Railway stops the compute charges. The Postgres and Redis volumes keep Lago's data, settings and admin login; only that storage is charged (cents). To resume, redeploy Postgres and Redis first, then the API, worker, clock and web screen. While Lago is paused, this module's passes fail and are retried on the next pass; the app is unaffected, and the cursor only moves once Lago answers, so nothing is lost. The trial was paused on 4 December 2026 until testing starts.

**Checked live on 4 December 2026**, before the review changes (contract checks, the `trial-` customer ids and checks before set-up, counting delivered orders, the lease, the ledger, reconciliation):
- the API's health check answers v1.57.0;
- a public sign-up attempt is refused (`signup_disabled`);
- the Sidekiq panel answers 404;
- the API refuses calls without a key (401);
- `setup_lago.py` created the four metrics and the plan, and a second run created nothing;
- a pass of this module against a throwaway database sent four events, and Lago counted exactly one of each metric. The test customer was then removed from Lago.

The review changes are covered by tests against a mocked Lago. They are checked live when the trial resumes, together with a signed webhook arriving through the Cloudflare address and an invoice coming to 0.

## Performance

- One background loop. It never runs inside a request.
- It runs every 5 minutes. In economy mode it waits for the shared wake-up (every 6 hours), so the Neon database can sleep.
- It reads the audit trail in pages of 500 entries, by `seq`, and at most 20 pages a pass. Only the few fields it needs are read.
- It sends events in batches of up to 100 (Lago's limit).
- The contract costs a few small reads of Lago per pass: two, plus three per trial dealership (and two more for each dealership being set up).
- It shows as the `billing_trial` job in the operations console.

## Removing it

1. Delete the folder `backend/billing_trial/`.
2. Delete `backend/tests_docstore/test_billing_trial.py`.
3. Delete this file, `docs/billing/lago-trial.md`.
4. In `backend/server.py`, delete the three lines that start with `if os.environ.get("LAGO_TRIAL_ENABLED"`.
5. In `backend/.env.example`, delete the "Lago billing trial" block.
6. Remove the six `LAGO_` settings from the backend service.
7. Optional: drop the `billing_trial_state`, `billing_trial_rejected` and `billing_trial_webhooks` collections. Nothing else reads them.
8. Delete the Railway project `tradeapp-billing-trial`. That removes Lago, its database and its Redis. Nothing in `tradeapp-dev` depends on it.

The app needs nothing else. No other code imports the trial.

## Not done yet

- No prices. Billing rules are undecided (#47).
- No payment gateway.
- No scheduled backups of Lago's database: Railway offers them only on Pro workspaces. The trial holds test data only; real billing needs backups first.
- PDF invoices are off: the API, worker and clock don't share a disk on Railway, so PDFs need object storage (S3-compatible) first.
- No invoices or PDFs sent to dealers.
- No screen in the app. The status is an API for admins.
- The circuit state and the last pass in the status are this server's own. The counts, the cursor and the ledger are stored.
