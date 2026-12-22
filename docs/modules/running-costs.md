# Private running costs

## Recon usage (#1414, in review)

The [usage counters](../../backend/core/running_costs/tokens.py) separate `recon_research` from `recon_photo`. The owner’s current and production estimates add USD 0.01 per counted web search to research token costs. This is a planning rate in source. Check missing usage and compare with provider billing before relying on totals. The estimate endpoint only reads local and cached evidence. An opted-in inspection can automatically initiate paid research for missing repair prices. See [recon estimates](recon-estimates.md).

## Identity and scope

TradeAPP Engineering owns `running-costs`. This source reference covers #1169 against main `79191162382d482b31f74c8b9ffd4c598fab2232`. Status is in review as of 16 December 2026. [Technical library](../architecture/technical-reference.md). The checks use synthetic data. The figures are planning estimates before tax and exchange fees.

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

The ordinary Operations response includes only a visibility flag. [The route](../../backend/routes/running_costs.py) independently checks the logged-in owner for each GET and PUT at `/api/operations/running-costs`. The response is private and non-cacheable. A write takes the expected revision and full validated preferences, requires a fresh passkey or authenticator session within ten minutes and checks the locked operator record again. A changed revision returns 409. Reopen the editor before retrying. Audit metadata carries the new revision. No amount is included in the event. Dashboard refresh reads the database, never a billing API.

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

Current spend uses measured API rates and an optional development subscription allocation. The commercial environment ignores that allocation. The production scenario replaces text charges with the selected API price and keeps Gemini disc reading separate. A change of model conservatively reprices all input without assuming cache hits. Cache reads and writes stay distinct for the same API model. Output includes reported reasoning once. The volume multiplier applies to AI only. The standalone calculator is a separate what-if estimate. Neither setting changes the active model, provider, or credentials.

The first month starts on the first recorded call. Later forecasts include quiet days from the first of the UTC month and the partial current day. Short samples can be volatile. History retains the last saved or collected estimate for each of twelve months, not final invoices. Daily collection and rollover close the previous month using its final token counts while preserving the cloud snapshot. The immediately preceding group is retained privately for late batches from another replica. Compare estimates to provider reports before using them for budgeting. This meter only covers calls made through TradeAPP. External development tools and other consumers of the same API key are outside its scope.

Rate card reviewed 16 December 2026 against [OpenAI](https://developers.openai.com/api/docs/models/gpt-5.2), [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing) and [Gemini](https://ai.google.dev/gemini-api/docs/pricing). Confirm rates before rollout, especially long inputs and the scheduled January Gemini change. Standard prices exclude optional tools and negotiated rates. Update the server price table and boundary tests together when rates change.

## Verification and recovery

Check that a different admin and a dealer cannot open the dashboard. With the owner, save a budget and repeat an old revision. Confirm rejection, readable history and a revision-only audit event. Inspect one example per enabled provider after the daily pass and verify scoped usage against its console. Compare the current and production views after a measured call. Test a missing connection and clear any temporary override. A failed free reading is tried again an hour later, at most twice a day. If a job crashes after claiming a day, the next UTC date retries. Investigate key availability before attempting a restore. Never overwrite an unreadable book with an empty estimate.

[Backend checks](../../backend/tests_docstore/test_running_costs.py) exercise synthetic responses, access, sealing, daily contention, token arithmetic and missing data. [Client checks](../../mobile/__tests__/runningCosts.test.ts) cover scoped totals, CSV safety and forecasts. Live credentials, real charges and deployed device behaviour require separate verification.

## Vercel removed (#1265)

The Vercel row, its billing reader, the build chart and the build-savings pane are removed. Settings saved earlier still load: `pro_fee`, `pro_credit` and a Vercel override are dropped when read, and a stored Vercel reading is ignored. A new save may not name Vercel.

## Inspection voice (draft PR #1349)

The inspection sideband records the provider's terminal duration in the encrypted monthly book as `inspection_live`. Confirmed total seconds and, if available, active and standby seconds remain separate from tokens; absent or invalid final usage increments the missing count. Total-only reports are classified as unclassified duration. The inspector and CSV expose these counters. The [GPT-Live-1.2 model rate](https://developers.openai.com/api/docs/models/gpt-live-1.2), checked 18 December 2026, is USD 0.05/min active audio and 0.02/min standby. Total-only reports use the active rate as a conservative estimate. Missing final usage is not priced. The production forecast keeps voice pricing separate from the selected text model. Video is disabled in this integration; the distinct video rate is not used. No per-vehicle identifiers are stored in this book. No live provider or UI verification has been completed for this change.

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

TransUnion, Kredo and other paid supplier calls are not in these figures yet. They follow in a separate change under #1465.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-16 | 1.0 | Reference baseline for owner-only running costs (#1169, in review at that date). |
