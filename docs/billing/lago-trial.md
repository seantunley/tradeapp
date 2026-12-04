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

The app needs nothing else. No other code imports the trial.

## Not done yet

- No prices. Billing rules are undecided (#47).
- No payment gateway.
- No invoices or PDFs sent to dealers.
- No screen in the app. The status is an API for admins.
- Counts and the circuit state in the status are this server's own, since it last started. The cursor is stored.
