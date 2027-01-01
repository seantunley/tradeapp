# Private running costs

## Development hosting on 31 December 2026

The development owner mapping was verified against the copied admin and the encrypted cost book opened. AWS is the app host, R2 is live storage and Railway and Neon are recovery providers. Old measurements may predate cutover. Keep a missing reader visible and exclude stale readings from current estimates. Paid Cost Explorer polling stays off until explicitly configured.

[Current architecture, verification and recovery](aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Earlier reference and implementation details

## Recon usage (#1414)

The [usage counters](../../backend/core/running_costs/tokens.py) separate `recon_research` from `recon_photo`. The owner’s current and production estimates add USD 0.01 per counted web search to research token costs. This is a planning rate in source. Check missing usage and compare with provider billing before relying on totals. The estimate endpoint only reads local and cached evidence. An opted-in inspection can automatically initiate paid research for missing repair prices. See [recon estimates](recon-estimates.md).

## Identity and scope

TradeAPP Engineering owns `running-costs`. This source reference covers #1169 against main `79191162382d482b31f74c8b9ffd4c598fab2232`. It merged in #1173. [Technical library](../architecture/technical-reference.md). The checks use synthetic data. The figures are planning estimates before tax and exchange fees.

## Architecture

```mermaid
flowchart TD
  A["Daily job"] --> B["Claim UTC date"]
  B --> C["Read provider aggregates"]
  C --> D["Encrypted owner settings and history"]
  F["AI response"] --> G["Allowlisted token counters"]
  G --> H["Encrypted monthly groups"]
  D --> I["Owner API"]
  H --> I
  I --> J["Operations running costs"]
  J --> K["Save after fresh verification"]
  K --> D
```

Select **Operations → Running costs**. Switch from the core application to the optional billing trial to see its incremental cost. Select a service to check the measurement window, allocation rule and action for missing data. Edit monthly amounts in USD, exchange rate, budget and additional costs. An explicit zero means a confirmed zero. Clear the override to resume automatic estimation. The web CSV contains private amounts. Store it securely.

## Activation and privacy

Set `COST_OWNER_USER_ID` to the internal user ID of an active administrator already granted security operator access. Configure all replicas consistently and restart the API. Removing the setting and restarting hides the shortcut, denies access and stops new readings. Changing owners starts a separate book. The existing field encryption keyring must remain available to open earlier records. The service stores two sealed JSON payloads under owner-derived keys in `operations_settings`. No schema migration or new client secret is required.

The ordinary Operations response includes only a visibility flag. [The route](../../backend/routes/running_costs.py) independently checks the logged-in owner for each GET and PUT at `/api/operations/running-costs`. The response is private and non-cacheable. A write takes the expected revision and full validated preferences, requires a fresh passkey or authenticator session within ten minutes and checks the locked operator record again. A changed revision returns 409. Reopen the editor before retrying. When the last passkey or authenticator code is over ten minutes old, the page asks for it on the spot and saves once more (#1499). Cancelling saves nothing and keeps what was typed. Audit metadata carries the new revision. No amount is included in the event. Dashboard refresh reads the database, never a billing API.

## Provider setup and reconciliation

Set these values on the server only. Scope credentials to the designated accounts and read operations. The [collectors](../../backend/core/running_costs/sources.py) use fixed HTTPS origins and bounded requests. Where access is absent, compare against a supplier invoice and enter an explicit monthly override. A failed read keeps the last good amount for up to seven days, marked with its date. An automatic amount drops out of the subtotal after seven days of failures or 36 hours without any check. Overrides continue to apply. Totals with any missing component remain partial.

| Service | Inputs | Estimation rule and first check |
| --- | --- | --- |
| Railway | `COST_RAILWAY_TOKEN`, `COST_RAILWAY_WORKSPACE_ID`, `COST_RAILWAY_PROJECT_ID`, optional `COST_RAILWAY_TRIAL_ID` | Check workspace plan and seven days of project usage. Hobby (USD 5) and Pro (USD 20) each include that much usage. The plan uses one minimum for core plus trial. The trial line only adds the difference. Other workspace projects can share the minimum in practice. Check the bill and adjust if necessary. |
| Neon | `COST_NEON_API_KEY`, `COST_NEON_ORG_ID`, comma-separated `COST_NEON_PROJECT_IDS` | Select up to ten projects. Launch and Scale use seven days of compute, storage, restore, snapshots and transfer where reported. Each project has its own 500 GB transfer allowance. Compare the editable compute price with account terms. Mixed plans or absent projects need review. |
| Cloudflare | Existing `OPS_CF_ACCOUNT_ID`, `OPS_CF_WORKER`, `OPS_CF_ANALYTICS_TOKEN`, optional `R2_BUCKET` and `AUDIT_R2_BUCKET` | Worker traffic and available R2 peaks and operations are usage evidence. Confirm the shared plan and monthly allocation manually. No DNS change is involved. |
| Postmark | Existing server settings under Notifications | Check seven days of sends against server scope. Set the monthly allocation manually if the plan is shared. |
| AWS | `COST_AWS_ENABLED=1`, `COST_AWS_PROJECT_TAG`, `COST_AWS_ACCESS_KEY_ID`, `COST_AWS_SECRET_ACCESS_KEY`, optional `COST_AWS_SESSION_TOKEN` | Off by default. Enabling authorises one billable Cost Explorer request per daily claim. Activate the Project cost allocation tag and grant GetCostAndUsage. Seven lagged days of tagged unblended USD charges exclude untagged costs. Check credits, empty results and discounts against billing. No account-wide fallback. |

## API billing and forecasts

[Token aggregation](../../backend/core/running_costs/tokens.py) runs only when an owner ID is set. It groups SDK usage by UTC month, provider, allowlisted model, task and input length tier. Prompts, photos, answers and account or vehicle references stay out of the book. Unknown models are grouped as other. Calls with missing usage count as incomplete, even if the provider returned an error. Each worker buffers up to 4,096 calls, groups writes after 250 ms and drains on shutdown. The database transaction runs outside the request context. A crash, a full buffer or a failed batch can understate spend. Failed writes and overflow log warnings. An ambiguous commit is never automatically replayed. Old request quotas cannot reconstruct token counts.

Current spend uses measured API rates and an optional development subscription allocation. The commercial environment ignores that allocation. The production scenario replaces text charges with the selected API price and keeps Gemini disc reading separate. A change of model conservatively reprices all input without assuming cache hits. Cache reads and writes stay distinct for the same API model. Output includes reported reasoning once. The volume multiplier applies to AI and paid supplier calls. The standalone calculator is a separate what-if estimate. Neither setting changes the active model, provider, or credentials.

The first month starts on the first recorded call. Later forecasts include quiet days from the first of the UTC month and the partial current day. Short samples can be volatile. History retains the last saved or collected estimate for each of twelve months, not final invoices. Daily collection and rollover close the previous month using its final token counts while preserving the cloud snapshot. The immediately preceding group is retained privately for late batches from another replica. Compare estimates to provider reports before using them for budgeting. This meter only covers calls made through TradeAPP. External development tools and other consumers of the same API key are outside its scope.

Rate card reviewed 16 December 2026 against [OpenAI](https://developers.openai.com/api/docs/models/gpt-5.2), [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing) and [Gemini](https://ai.google.dev/gemini-api/docs/pricing). Confirm rates before rollout, especially long inputs and the scheduled January Gemini change. Standard prices exclude optional tools and negotiated rates. Update the server price table and boundary tests together when rates change.

## Verification and recovery

Check that a different admin and a dealer cannot open the dashboard. With the owner, save a budget and repeat an old revision. Confirm rejection, readable history and a revision-only audit event. Inspect one example per enabled provider after the daily pass and verify scoped usage against its console. Compare the current and production views after a measured call. Test a missing connection and clear any temporary override. A failed free reading is tried again an hour later, at most twice a day. If a job crashes after claiming a day, the next UTC date retries. Investigate key availability before attempting a restore. Never overwrite an unreadable book with an empty estimate.

[Backend checks](../../backend/tests_docstore/test_running_costs.py) exercise synthetic responses, access, sealing, daily contention, token arithmetic and missing data. [Client checks](../../mobile/__tests__/runningCosts.test.ts) cover scoped totals, CSV safety and forecasts. Live credentials, real charges and deployed device behaviour require separate verification.

## Vercel removed (#1265)

The Vercel row, its billing reader, the build chart and the build-savings pane are removed. Settings saved earlier still load: `pro_fee`, `pro_credit` and a Vercel override are dropped when read, and a stored Vercel reading is ignored. A new save may not name Vercel.

## Inspection voice (draft PR #1349)

The inspection sideband records the provider's terminal duration in the encrypted monthly book as `inspection_live`. Confirmed total seconds and, if available, active and standby seconds remain separate from tokens; absent or invalid final usage increments the missing count. Total-only reports are classified as unclassified duration. The inspector and CSV expose these counters. The [GPT-Live-1.2 model rate](https://developers.openai.com/api/docs/models/gpt-live-1.2), checked 18 December 2026, is USD 0.05/min active audio and 0.02/min standby. Total-only reports use the active rate as a conservative estimate. Missing final usage is not priced. The production forecast keeps voice pricing separate from the selected text model. For GPT-Live-1.2, the [cost calculation](../../backend/core/running_costs/tokens.py) adds USD 0.02 per estimated camera minute (#1639). Camera time uses sharing signals capped at measured session duration. A missing camera measurement adds to the coverage warning. The [Ava dashboard](ava.md) is a separate aggregate estimate. No supplier billing reconciliation is implied. No per-vehicle identifiers are stored in this book. No live provider or UI verification has been completed for this change.

## Read and display performance (#1444)

Cost labels reuse one number formatter per precision. Small positive dollar amounts retain six decimals below one cent and other amounts retain two. Formatting happens after cost calculation.

## Keep good readings (#1465)

A provider that fails to answer used to replace its last good amount with nothing. When that happened on the last day of a month, the month was saved without it. The [book](../../backend/core/running_costs/model.py) now keeps the last good reading beside the failure. The service shows **Older reading** with the date and the reason the last check failed, and the amount stays in the total for seven days.

| Situation | What the dashboard shows | In the total |
| --- | --- | --- |
| Read today | The amount | Yes |
| Last check failed, good reading under seven days old | **Older reading**, its date and the failure | Yes |
| Last check failed, good reading older than seven days | **Reading failed or incomplete** | No |
| No service has a price yet | **No figure yet**, never USD 0 | No |

Only free readings that failed are retried: one hour later, at most twice a day. AWS Cost Explorer charges for each request, so it is never retried. A connection that was never set up is not a failure and is not retried.

Each saved month keeps the amount per service. A month with nothing priced reads **No figure** in the history instead of zero. Months saved before this change keep their single total.

The monthly forecast divides by the hours that have passed instead of whole calendar days, with a floor of one day. On the morning of the second day it no longer halves the estimate. Provider prices were checked on 22 December 2026 against [Neon](https://neon.com/pricing) and [Railway](https://railway.com/pricing): Neon compute at USD 0.106 (Launch) and 0.222 (Scale) per CU-hour, 500 GB transfer per project, then USD 0.09 per GB.

## Paid supplier calls (#1465)

Every outbound request already passes one [counter](../../backend/core/ops_telemetry.py). It now also tells the [supplier book](../../backend/core/running_costs/suppliers.py) when the request went to a service that charges per call. Only the service and whether it answered are kept: never the vehicle, the dealer, the phone number or the reply. The counts share the encrypted monthly book, the 250 ms batches and the owner setting of the token meter. With no owner set, nothing is counted.

| Service on the dashboard | Request counted |
| --- | --- |
| Market searches | Fixed Cars.co.za actor start endpoint only. Excludes dataset reads and cache hits. |
| TransUnion values | Kredo `/public/tu_values` |
| CarTrust ownership reports | Kredo `/public/cartrust_pdf` |
| Accident and claims history | Kredo `/vinhistory` |
| Service history | Kredo `/vehicle/outvin` |
| OutVIN factory options | OutVIN `/vehicle/` |
| BMW factory options | Bimmervin `/vehicle-order-json` |
| SMS messages | BulkSMS `/messages` |

Open **Paid supplier calls** and enter what each supplier charges for one answered call, in rand before VAT. Contracts are private, so no price is in the code. The amount is answered calls times that price. The forecast divides by the time since the first counted call of the month and later months count from the first. A service with calls and no price shows **Add prices**, counts as incomplete and is never treated as free. Enter zero for a call that is free. Production view multiplies supplier calls by the same volume as the AI calls.

A closed month keeps its own supplier prices and exchange rate, saved with it in the encrypted history. A call that arrives late is added at those prices. Changing a price or the rate affects the current month only. A service that had no price when its month closed stays incomplete there. The dashboard's answer leaves the saved price lists out, because only closing a month needs them.

Compare the counts with each invoice, because the counter sees the HTTP answer and not the bill:

- A reply that says no value or no record exists counts as answered. The supplier did the lookup.
- A refused, failed or timed-out request counts as no answer and costs nothing here, even if the supplier charges for it. A 401 is left out, because the client signs in again and repeats the call.
- A long SMS counts as one message and can use more credits.
- Fixed monthly fees belong under **Additional services**.
- The Land Rover portal is free and is not counted. A new paid supplier needs a line in `ROUTES`.

A page opened before this change saves without the prices. The [route](../../backend/routes/running_costs.py) then keeps the stored ones.

The standalone market worker installs the outbound counter and flushes it on shutdown. Set the same cost owner as on the API. The owner can enter a rand price per answered start to estimate spend. The actor charges by result, so reconcile the estimate with the provider invoice. A timeout can consume a reservation even when there is no confirmed answer. The shared daily limit is enforced independently.

## Budget colour and alert (#1468)

The [NOC overview](noc-status.md) compares this month's estimate, including token use and supplier calls, with the monthly budget set here. Over budget is red and sends an alert to the owner. From 80% it is amber. Without a budget the card says so and nothing is sent. A service that can't be read is amber, and an alert for being over budget stays open until every service can be read again. The card says how many suppliers have no price, because their calls are not in the estimate. Only the owner sees the card or gets the message, and the message has no amount.

`/operations?panel=costs` opens this dashboard once the server has confirmed access. The close button now says **Back**.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-16 | 1.0 | Reference baseline for owner-only running costs (#1169, in review at that date). |
