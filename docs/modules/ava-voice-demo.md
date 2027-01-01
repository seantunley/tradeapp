# Ava voice preview

TradeAPP Engineering maintains the temporary development demo for #1630. It is a practice call for a fictional vehicle. The anonymous visitor cannot open the signed-in inspection, load a vehicle or save findings.

The public AWS site uses the [daily allowance](#aws-handover-1628). The following standalone service is retired. Its fixed trial budget and expiry apply only to that service.

## Path through the demo

```mermaid
flowchart LR
  Preview[Opt-in homepage button] --> Page[Same-page voice dialog]
  Standalone[Direct demo page] --> Check
  Page --> Check[Managed browser check]
  Check --> Start[Start and allow microphone]
  Start --> Gate[Validate origin, offer and token]
  Gate --> Limit[Reserve a start on private volume]
  Limit --> Voice[Create supervised guided call]
  Voice -->|Audio only| Page
  Voice --> Timer[Close on end or deadline]
  Timer -->|Confirmed closure| Limit
```

The [bundler](../../infrastructure/ava-demo/bundle.py) packages the development function and reads the voice setting, guided instructions and language rules from the inspection source. Run `python infrastructure/ava-demo/bundle.py` to emit one source file for the development function. The bundle contains no credentials. Rebuild and check the greeting when the source instructions change.

The [homepage dialog](../../website/src/ava-live.html) and [direct page](../../infrastructure/ava-demo/index.html) run the same browser module. The opt-in website build copies it to a content-hashed local asset. The browser imports it when the visitor opens the panel. Both entry points offer microphone consent after a bot check. The [client](../../infrastructure/ava-demo/demo.js) waits for the session-start signal before unmuting. The visitor says “Hi” first. Ava is instructed to reply in the visitor’s language and ask about bodywork. The browser ends the call on End call, dialog dismissal, hiding an active call or leaving the page. Reopening creates fresh controls and a new challenge. No recording or live audio is sent to the static host. The sample form on the main website stays separate.

## Boundaries and controls

- [Service](../../infrastructure/ava-demo/service.mjs) requires the development environment, its assigned hostname, the launch settings and a persistent volume at `/budget`. Only the preview function receives the separate widget secret and a Railway reference to the development inspection key. It has no dealer session or application database binding.
- The exact HTTPS origin of `AVA_DEMO_RETURN` is paired to the preview. The widget must allow this hostname and the direct demo hostname. Only the paired origin gets cross-origin access to `GET /available` (public widget key), the `OPTIONS /start` preflight and `POST /start` (offer and answer). No credentials or wildcard access. Each challenge must match the requesting origin's hostname. Both entry points use the same budget. Revoke the widget hostname when retiring the preview.
- [Admission](../../infrastructure/ava-demo/guard.mjs) checks the exact origin, request size, audio and data channels, browser challenge success, hostname and action. A maximum of 24 verifications per minute and three concurrent verifications limit pressure on the bot check. The edge supplies the client address.
- One transaction reserves each start before any paid call. The quota holds across restarts. A keyed digest of the address limits repeat starts for ten minutes. A digest of the single-use challenge prevents parallel replay. Only these digests, a timestamp, an active flag and a random key persist in the quota file. The service does not store audio, session descriptions or transcripts.
- [Voice supervisor](../../infrastructure/ava-demo/voice.mjs) restricts client commands to closing the call. A server connection must open before the browser receives its answer. The timer starts before setup. If supervision fails, one recovery attachment requests closure. Ambiguous creation or unconfirmed closure leaves admissions locked. Investigate with the provider before reopening. Process failure can interrupt a close request.
- Twenty starts in total and sixty seconds per start give at most 1,200 seconds of scheduled calls. This is a usage limit. Actual provider charges depend on metering and closure. The single service and quota volume also have hosting costs.

## Legacy preview hosting and recovery

The legacy cross-origin demo only worked on a host that ignored the website's `_headers`. Enforcing those headers blocks the external voice connection. Keep the strict policy and the recorded fallback. Use the same-origin AWS flow for the website.

The [website check](../../.github/workflows/website.yml) runs `python3 infrastructure/ava-demo/bundle.py > /dev/null` when either inspection source, the preview or the website changes. After integrating a newer main branch, rebuild from that revision before releasing. The generated instructions depend on the source expression layout.

### Releasing a stranded legacy reservation

Pause admissions first and keep them paused throughout recovery. Confirm with the provider that the specific call has ended or was never created. If the provider cannot confirm, leave the lock in place. In the private runtime, take a consistent SQLite backup of the mounted quota and use a read-write connection to the existing `/budget/preview.sqlite` file without allowing file creation.

```sql
BEGIN IMMEDIATE;
SELECT COUNT(*) AS used, SUM(active) AS busy FROM starts;
SELECT rowid, at FROM starts WHERE active=1;
```

Require exactly one active row and match its timestamp to the investigated reservation. Bind that row number and millisecond timestamp to the following parameters in the same session.

```sql
UPDATE starts SET active=0 WHERE rowid=:confirmed_row AND at=:confirmed_time AND active=1;
SELECT changes() AS released;
SELECT COUNT(*) AS used, SUM(active) AS busy FROM starts;
```

Commit only if exactly one row changed, the total is unchanged and no row is active. Otherwise roll back. Never remove starts, reset the cooldown, extend expiry or change the salt. Recheck the totals after commit. Resume only if the legacy trial still owns the allowance and is within its deadline. Never reopen both services.

## Operation and verification

Run `node --test infrastructure/ava-demo/demo.test.mjs` on Node 22.18 or newer. Run `node website/check.mjs`, then `node website/build.mjs --ava-demo` for the temporary build. Ordinary builds omit the live controls. Rehearse on desktop and a phone. Check permission denial, the “Hi” cue, spoken reply, End call, Escape, close while awaiting microphone access and reopening the panel without leaving the homepage or losing the practice form. A test with simulated media cannot verify a spoken response.

The preview closes admission before its UTC deadline. To pause sooner, expire the deadline and redeploy after confirming no active call. Remove the opt-in link on the next preview build. Retire the standalone function, its reference, bot widget and volume when the trial is over, with owner approval for resource deletion. Do not rotate the shared development inspection key merely to retire this trial. See the [configuration register](../architecture/configuration-register.md).

## AWS handover (#1628)

The owner approved **20 starts per South African calendar day** across the site. The allowance renews at midnight SAST (22:00 UTC) without a scheduled job or fixed trial expiry. A reservation counts even if connection fails. Opening the panel uses a browser check only. After the twentieth start, the panel explains when to try again. The example remains available. The cap bounds scheduled voice time to 1,200 seconds per day's starts, with variable provider charges.

The conditional write stores `quotaDay` as the whole number of days since the Unix epoch after adding two hours. The first successful check or reservation on a later day rolls the count forward. A call crossing midnight keeps its slot until closure. Preserve the ten-minute address cooldown, verification rate window and prior day's ticket nonces so a midnight boundary cannot bypass them. Old entries are pruned on rollover. Missing or future dates refuse admissions.

The [runtime stack](../../infrastructure/website-aws/voice/runtime.json) deploys the [supervisor](../../infrastructure/website-aws/voice/handler.mjs). Only the designated distribution may invoke its signed function URL. The homepage loads a same-origin challenge frame on demand. AWS WAF verifies the browser before the request reaches the origin. CloudFront supplies the viewer address and host. The browser sends the SHA-256 body digest for signed uploads. See [AWS signing requirements](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-lambda.html).

```mermaid
sequenceDiagram
  participant Page
  participant Edge as CloudFront and WAF
  participant Gate as Lambda
  participant Counter as DynamoDB
  participant Voice as Voice provider
  Page->>Edge: Browser check on opening
  Page->>Edge: GET /ava/available before enabling Start
  Edge-->>Page: Offer Start only when ready and discard probe ticket
  Page->>Page: Visitor presses Start and grants microphone access
  Page->>Edge: GET /ava/available
  Edge->>Gate: Signed request
  Gate->>Counter: Check active call and rate
  opt New SAST day with no active call
    Gate->>Counter: Renew daily count in the conditional write
  end
  Gate-->>Page: Short-lived ticket bound to address and host
  Page->>Page: Wait for audio and data setup or stop on cancellation
  opt Still gathering after eight seconds
    Page->>Page: Replace the local connection once with the same muted microphone
  end
  Page->>Edge: POST /ava/start once with a complete offer
  Edge->>Gate: Signed body
  Gate->>Counter: Reserve with the ticket nonce and a unique invocation ID
  opt Lost response or version conflict
    Gate->>Counter: Consistent read of the reservation
    Counter-->>Gate: Recover only the same invocation and nonce
  end
  Gate->>Voice: Start and attach supervisor
  Gate-->>Page: Stream answer and remaining time
  Gate->>Voice: Close on end or deadline
  alt Confirmed closure or definitive refusal
    Gate->>Counter: Release only the matching reservation
  else Closure unconfirmed after the grace period
    Gate->>Gate: Signal the operator and keep the slot locked
  end
```

1. Run `node --test infrastructure/website-aws/voice/admission.test.mjs infrastructure/ava-demo/demo.test.mjs`. Package with `python infrastructure/website-aws/voice/package.py <installed-ws-directory>` using the pinned mobile dependency `ws` 8.23.4. Check the package integrity against `mobile/yarn.lock` before bundling. Stage the private bundle in the stack's retained bucket before configuring the function. For an existing trial, add the current SAST day to the ledger under its version condition before updating the bundle and removing the stack expiry. Keep every other field, including the count. Never overwrite a concurrent claim. Invoke the IAM-only readiness operation to verify secret format and ledger presence. A successful check says nothing about model access.
2. Verify the challenge in a browser, the invalid offer response and the recorded sample. A missing ledger must refuse starts. Confirm the new public site is reachable. Pause old admissions, drain any call and recheck the final total. Keep the old preview paused while AWS admits calls.
3. Create the `preview` row only if absent. The [admission code](../../infrastructure/website-aws/voice/admission.mjs) expects a numeric version starting at one and a JSON payload containing the current quotaDay, final used count, enabled flag, empty active slot, fresh private random seed, empty recent map and seen list, and zero checks and reset. Set notBefore to at least ten minutes after the last old reservation and allow the previous verification window to expire. Never copy addresses or credentials into a handoff. The dialog checks availability after the browser challenge and before enabling Start. Busy or unavailable responses leave the microphone untouched. The client discards the probe ticket and requests a fresh two-minute ticket after permission. Each check counts toward the verification limit. Only a successful reservation counts as a start. Three expiring leases bound concurrent checks. Cleanup failure logs a generic warning and leaves the check lease to expire after 100 seconds. The supervisor still receives the reservation. A start writes a fresh invocation ID alongside the active ticket nonce. On a lost acknowledgement or a conditional conflict, a consistent read can recover that invocation's reservation before contacting the provider. A competing replay cannot inherit the reservation. A failed read or uncertain ownership stops startup. An uncertain provider outcome still requires operator review. Confirmed release clears both identifiers.
4. Build and verify with `node website/build.mjs --aws-interim --ava-demo` and `node infrastructure/website-aws/check.mjs --ava-demo`. Publish assets before HTML. Test microphone denial and the 60-second deadline. On rollback, pause AWS admissions with a version-checked update and publish the recorded-only site. Keep the legacy trial closed. Before rolling back to a build that requires a deadline, restore its stack parameter with admissions disabled. Never restore a stale allowance.

### AWS reservation recovery

The [supervisor](../../infrastructure/website-aws/voice/handler.mjs) records `reservedAt` in epoch milliseconds with the reservation. A call has 60 seconds from reservation, including setup. The supervisor waits up to another 16 seconds for confirmation. A definitive refusal or a confirmed close releases the matching reservation. A provider timeout or server error can leave a live call without an answer. Elapsed time and midnight alone never unlock it. A missing or invalid timestamp on an existing lock also requires investigation.

The [stack](../../infrastructure/website-aws/voice/runtime.json) needs an existing same-region standard SNS topic in `OperatorTopicArn`. Before enabling admissions, verify the topic permits this account’s CloudWatch alarm to publish, has confirmed on-call subscribers and can deliver a test alert in the isolated environment. The stack adds a log metric, a one-minute alarm and notification traffic. Check the monitoring charges at release. No new polling job or call is needed.

A failed release write or a missed confirmation emits `AvaPreviewReservationUnconfirmed` without waiting for a visitor. The alarm watches this marker and supervisor errors, including Lambda timeouts. A later check of an overdue lock also emits the marker and returns 503. An ordinary active call returns 429. A quiet minute can clear the alarm while the reservation remains locked. Keep the incident open until the record and service are verified.

1. In the website stack’s region, find the DynamoDB table in the `Budget` output. Use a private operator session to read key `id=preview` with `ConsistentRead=true`. Keep the payload, seed, nonce and identifiers out of logs and tickets. Inspect the alarm time, function errors and reservation time in SAST. If no lock exists, investigate the failure without editing the counter.
2. Record the original enabled state privately. Pause admission by updating the existing JSON string `payload` with only `enabled=false`. For **each** edit use a fresh consistent read and a conditional `UpdateItem` with `SET #p = :new, #v = #v + :one` and condition `#v = :version AND #p = :old`. Bind `#p` to `payload`, `#v` to the numeric top-level `version`, `:one` to numeric 1, and the other values to the exact old version, raw old string and revised string. Stop on a conflict or uncertain write and reread before proceeding.
3. Confirm with the provider that the specific session ended or was never created. Where a timeout left no session ID, use the dedicated project and reservation time to establish that no session can remain. If there is any doubt, keep the service paused and escalate. A timed-out browser, an alarm returning to OK or a new SAST day is insufficient.
4. Reread while paused. Only for the same confirmed reservation, match `active`, `claimId` and `reservedAt` against the investigated record, including absent legacy fields. Set `active` to null and remove only `claimId` and `reservedAt` using the conditional edit above. If the supervisor already released it, skip this edit. Never refund a start, recreate a missing item, modify the check leases or reset the day, cooldown, seed, nonce lists or verification window.
5. Verify an empty slot and unchanged allowance. Run the IAM-only readiness check. Restore the previous enabled state only when safe using the same version condition. Verify availability with the browser check and no call. At capacity, expect the daily limit until midnight SAST. Confirm alarm delivery before closing the incident.

### Browser audio diagnostics

The [voice client](../../infrastructure/ava-demo/demo.js) checks the browser and capacity before microphone access. A second check after permission provides a fresh ticket. At this point a browser can still fail to open the voice connection. Two availability responses alone cannot prove a call started or identify a particular visitor.

The client installs its listeners before setting the local description. It accepts a completed gathering state or a final null candidate. On the AWS site, it rechecks the state after eight seconds in case the event was missed. If gathering has stalled, it closes that connection and builds one new local connection using the same microphone and ticket. The original 24-second deadline after microphone permission still applies. No new verification or call request is needed for this step.

The microphone stays muted until the supervised session starts. A setup timeout, closed panel, ended microphone or malformed offer stops the attempt. The client never posts a partial offer on a timer. After submission a lost response may conceal a reservation, so there is no automatic retry. A closed panel cannot start a delayed call.

Run `node --test infrastructure/ava-demo/demo.test.mjs infrastructure/website-aws/voice/admission.test.mjs`. The [offline cases](../../infrastructure/ava-demo/browser-cases.mjs) replace the microphone, clock, connection and network. For an incident, record the visible step, browser and SAST time. Keep addresses, browser tickets, speech and connection descriptions out of reports.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-30 | 1.0 | Initial development trial and guard tests (#1630). |
