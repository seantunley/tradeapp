# Security NOC and incident replay

## Development hosting on 31 December 2026

The current request path is the Cloudflare zone and Tunnel followed by the private Cape Town gateway. Security events and signed audit checks remain available. The API reads Cloudflare zone analytics for the single proxied development hostname. The Worker feed is retired here. The AI & automation panel counts selected crawler names. No samples means a successful empty read. Needs setup means the configuration is incomplete. An unavailable reading means a provider read failed. A visit to an unregistered backup path triggers decoy protection. Use the documented readiness endpoint for automated probes. Only named development users can use the existing MFA exception. Production startup rejects that mode.

[Current architecture, verification and recovery](aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Earlier reference and implementation details

## Identity and scope

TradeAPP Engineering owns `security-noc`. This reference covers the implementation for #1053 based on Operations revision `7c6264140d502bb76d249a89599bac5ae19ed80b` in #1052. It merged in #1059. The dated development note above records current coverage. Confirm the host and provider permissions separately for any other environment. The existing Security console retains investigation and enforcement.

## Architecture

An administrator selects **Security NOC** in the Operations header. Closing the wall returns to the previous tab. **Protect → Security** still opens the investigation tools. When the server disables Security, both entry points disappear. The normal Operations snapshot and detail readers pause while the wall is open. The host authenticates each read. The locally bundled renderer receives a projection of that read and can request a refresh, view change or acknowledgement. It cannot choose an API URL or change Cloudflare settings.

```mermaid
flowchart TD
    A["Administrator"] --> B["Authenticated host"]
    B --> C["Security wall API"]
    C --> D["Read existing audit, detector and finding tables"]
    C --> E{"Zone configured?"}
    E -->|Yes| F["Read three hostname-scoped datasets"]
    E -->|No| G["Mark zone evidence missing"]
    G --> N{"Live development wall with no zone settings and test script?"}
    N -->|Yes| W["Read Worker minutes and screening counters separately"]
    W --> H
    N -->|No| H
    D --> H["Mask, limit and label evidence"]
    F --> H
    H --> I["Host removes finding identifiers"]
    I --> J["Live wall"]
    I --> K["Read-only replay"]
    J -->|Eligible finding| L["Existing audited handover"]
```

## Implementation

- [Operations entry](../../mobile/src/features/operations/OperationsScreen.tsx) mounts the [authenticated host](../../mobile/src/features/operations/securityWall/SecurityHost.tsx). Changing modes remounts the reader. The [polling hook](../../mobile/src/features/operations/noc/useInsight.ts) keys replies by signed-in user and path, aborts on cleanup and accepts a one-shot interval.
- The [surface](../../mobile/src/features/operations/securityWall/SecuritySurface.tsx) renders the [wall](../../mobile/src/features/operations/securityWall/SecurityBoard.tsx), [panels](../../mobile/src/features/operations/securityWall/panels.tsx) and [replay](../../mobile/src/features/operations/securityWall/Replay.tsx). No simulated events ship in the application.
- [Projection and correlation](../../mobile/src/features/operations/securityWall/model.ts) retain the latest five marks on each of up to six account rows. Review opens the available sequence. Three or more password failures in the preceding 15 minutes followed by a successful sign-in on the same alias are highlighted only with complete audit coverage. A login, unlock or password change resets the sequence. This is a review cue and creates no enforcement rule.

## Data model

[The reader](../../backend/core/security_wall.py) projects existing PostgreSQL JSON documents using read-only transactions. No schema version, new table, retention change, write loop or separate Operations database is required.

| Stream | Window field | Live cap | Replay cap | Evidence |
| --- | --- | ---: | ---: | --- |
| `audit_events` | ISO `at` | 400 | 2,000 | Auth outcomes, selected changes, 401/403 and successful document responses |
| `security_events` | Extended JSON `at.$date` | 100 | 600 | Allowlisted signals, action category and closure |
| `audit_findings` | ISO `first_seen` | 40 | 120 | Security rules, severity and acknowledgement |

Queries order newest first, read one extra row to signal truncation and return a time-sorted projection. A closure or acknowledgement is added separately at its recorded time. A finding that opened before the window may be absent even if it closed within it. Use the full findings register for outstanding work. Independent source transactions do not provide a globally atomic history.

## API and events

[GET /api/operations/security/wall](../../backend/routes/security_ops.py) requires an administrator. Default duration is 900 seconds. `?replay=true` fixes a single 86,400-second window. Responses use `Cache-Control: private, no-store`. Integer UTC epoch bounds are start-inclusive and end-exclusive. Event times may include fractional seconds. Local time labels are SAST (UTC+02). The response contains bounds, replay flag, source statuses, records and optional edge samples. Only live reads include current process posture.

| Source state | Meaning |
| --- | --- |
| available | Local query completed within its cap |
| limited | Older, malformed or excess records may be missing |
| unavailable | Query failed or access was denied |
| not_configured / invalid_configuration | No usable optional connection |
| sampled / empty | Provider observations available / no returned observations |

The timeline shows the full recording with a 24-hour or one-hour scale. The log, related events and outcomes stop at the selected time. A provider minute is replayed at its end. The arrow keys step between distinct times. P advances through recorded times, skipping quiet gaps. A case and an account have different scopes. Neither proves that all activity belongs to a single session.

### Audit integrity (#1144)

An incomplete local verification displays **Incomplete** even with independent storage off. Open Trail health to investigate. The attempt and upload lists belong to the live wall only. The regular governance health response omits both lists.

Open **Audit integrity** in the live footer. The [panel](../../mobile/src/features/operations/securityWall/AuditPanel.tsx) uses only `current.audit` from the existing admin response. It shows the last check, R2 read or publication outcome, last verified upload, signed seal count, database guard, last confirmed match and next scheduled attempt. All times use SAST. The scheduler can change the next attempt on restart.

```mermaid
flowchart TD
 A[Scheduled verification] --> B[Compare signed history and confirm lock]
 B --> C[Record outcome and confirmed uploads]
 C --> D[Live admin wall]
 D --> E[Audit integrity panel]
```

**Investigating a failed reading (#1663).** Preserve the original finding and record the last check time in SAST. Compare the newest seal known at the start of the check with that database snapshot. Review the guard, signatures, checkpoint and independent evidence. Concurrent sealing can finish while the snapshot is being read. Always investigate a discrepancy, even if a later check succeeds. A separate diagnostic process cannot update the running API’s last verification. Local only means that this server has no independent comparison configured. Never replace an existing trust root to clear a warning.

The [verifier](../../backend/core/audit_integrity.py) retains six comparison attempts per process. Five verified upload timestamps and seal numbers are reconstructed from the existing object listing after a confirmed comparison. An unchanged comparison never refreshes the upload timestamp. An uncertain publication leaves the previous verified upload visible. A mismatch requires preserving both histories. Review the critical finding before intervening.

Remaining days are an estimate from the latest confirmed object's modification time against the development 90-day target. The object identity cannot inspect policy duration. Only the lock probe demonstrates protection at check time. A failed, paused, stale, pending or local-only reading cannot show a green match. There is no independent upload history in incident replay. No additional storage, database or polling call runs when the panel opens.

### Investigating an alert (#1145)

The footer opens a [separate reading per control](../../mobile/src/features/operations/securityWall/investigation.ts). The evidence snapshot is timestamped when opened. Close and reopen it to review a fresh pass. The wall shows the MFA exception scope and, for a complete pass today, the SAST time and number of new findings across categories. **Setup needed** means the website analytics connection is missing settings. **Unavailable** means no reading could be obtained.

| Control | Evidence and scope |
| --- | --- |
| App protection | Mode and recorded detector actions during the visible window. Active restrictions still require the Security console. |
| MFA exception | Test scope count, rejection, sign-in and lock events. An address on the list does not prove that a bypass was used. |
| Last scan | Last and next scheduler times, pending windows, new findings, failed, incomplete and capped rules. The scan covers all categories. |
| Notice failures | Attempts since restart, outstanding notices, missing recipients and deliveries still pending. |
| App sources | Event counts and coverage by source, including closure and acknowledgement records. |
| Cloudflare | Zone configuration, dataset status and sample window. During development, the test Worker can supply separately labelled traffic and screening records. |

After-hours alerts show the daily total for the account, first and last times, work window, sampled areas and methods when available. The scanner excludes session renewals, sign-ins and sign-outs under #1149. It watches admins, helpdesk accounts and regional managers (#1499). Older findings can have fewer fields. A renewal count is shown only for a legacy batch that explicitly recorded one.

**Open findings** follows the rule and opening second in the pinned drawer, even after the live window moves on. Match the operator and check the original paths in the protected register. Clearing the rule restores the open status filter. Acknowledgement still requires a matching live reading. An invalid optional time leaves the alert visible. An unreadable revision time withholds the identity, evidence and acknowledgement action. Replay omits details from later revisions.

The live projection reads selected evidence fields in the existing capped query. Path samples map to a closed list of areas. No new status endpoint or external request is made. Untrusted rule names, addresses, raw target identifiers and message text stay off the shared screen.

## Configuration

The [configuration register](../architecture/configuration-register.md) defines the three optional Railway API variables. Leave them absent for application-only operation.

1. **#1055** verifies an active zone and a TradeAPP hostname that actually passes through it. Check benign requests in the dashboard. Direct origin URLs and a shared `workers.dev` address do not contribute to a separate custom zone. Get explicit approval before routing or DNS changes.
2. **#1056** verifies the zone plan and query limits, provisions an analytics-read token restricted to the intended resources, and sets `OPS_CF_ZONE_ID`, `OPS_CF_SECURITY_HOST` and `OPS_CF_SECURITY_TOKEN` together in the intended API environment. The host is a single hostname without scheme, port or path. Keep credentials outside the repository, app and ticket. Check the [Cloudflare token instructions](https://developers.cloudflare.com/analytics/graphql-api/getting-started/authentication/api-token-auth/) and [dataset limits](https://developers.cloudflare.com/analytics/graphql-api/limits/). No DNS or firewall edit grant is needed.
3. **#1057** compares the result with the dashboard for the same hostname and completed UTC minutes. Confirm freshness, partial data and optional alert delivery separately. No live change is part of #1053.

## Development Worker monitoring (#1155)

[The reader](../../backend/core/security_worker.py) runs only on an administrator’s live view when `APP_STAGE=development`, the selected script is `tradeapp-test` and **all** zone settings are empty. It keeps `edge.status` at `not_configured`. Production, replay, partial configuration and a failed zone query never fall back to this dataset. The [release checklist](../architecture/deployment-and-release.md) covers the production switch.

The optional `worker` object carries a 15-minute UTC window, a traffic summary, up to 30 one-minute traffic and execution error samples and up to 120 decision buckets (15 minutes and eight fixed categories). Each source can independently be available, unavailable, unconfigured or empty. [The wall](../../mobile/src/features/operations/securityWall/WorkerPanels.tsx) compares the two consecutive 15-minute windows and preserves gaps. [The guide](../../mobile/src/features/operations/securityWall/worker.ts) flags a doubling from at least 20 previous requests as a prompt to compare sign-ins and deployment times. This is a local display rule. It sends no alert and changes no restriction.

- Open **Worker requests** to check peak time, sample size and the previous period. CPU time excludes time waiting for the app. Compare API errors separately in Operations.
- Open **Rate limited** for Worker refusals by general API, authentication and sensitive account operations. A Worker execution can succeed even when it returns 429. The screening details separate 503 responses caused by missing proxy credentials, missing visitor addresses and a failed limiter check. The first two require a separate gateway release beyond v14. A passed decision includes requests forwarded to WEB_DEV even when the service call fails. Those requests can leave a gap on earlier deployments. Early request screening is a separate category. The estimated counts use the provider’s sampling weights.
- Open the minute table to compare timing. A missing sample leaves a gap. A mismatch, sampling or incomplete source keeps coverage partial. Zero seen describes the sample alone. The two feeds can arrive at different times. No screen identifies an individual from these aggregates.
- Replay still contains application evidence and any configured zone evidence. No development Worker samples enter replay, the audit trail or the incident acknowledgement workflow.

One GraphQL request and one Analytics Engine query run concurrently with the application read. Each API process shares a single result for 60 seconds per configuration, including errors. Each response is checked against 64 KiB. Both reads have a 2.5-second limit and the overall Worker wait is capped at three seconds. No extra database query, separate polling loop, log export or permanent background task is required.

## Investigating a signal (#1154)

The drawer pins the 15-minute reading while an operator is reviewing it. A new snapshot is announced. If a later pass changed the selected finding, reopen it before acknowledging. Compare the recorded response with active restrictions in Security. A recorded block is historical. An account and a shared address are separate scopes. Account history counts later audit activity after the underlying event or window end when available. A limited feed can omit activity. Source-only totals never identify a specific account.

The [response guide](../../mobile/src/features/operations/securityWall/response.ts) pairs each type of event with an investigation, a conditional response and a check for recovery. For example, compare an unexpected permission grant with approval and check subsequent access. For missing audit events, preserve both histories. A later valid signature cannot account for missing events. The original consoles retain all changes to access or scanning. Opening a guide performs no remediation.

The live host opens the existing Security tab or a fixed Audit and logs destination. A related finding can supply the scan rule and opening second, never an account or finding ID. Multiple results may share a batch. Replay uses a unique match on feed, time, event type and available case or account and source codes. A longer window can reveal preceding failures for the same sign-in. Ambiguous, expired or rotated codes leave replay unfiltered with a warning. The original finding time remains distinct from any updated evidence.

The bounded queries also project permitted request areas and methods, refusal status, hourly resource class and limit, lost or retried audit counts, omitted detections and original event times when known. The read limit has its own mode. No new request is issued by opening a detail. Navigating to a separate console retains that console’s normal access checks and reads.

## Security and privacy

The API emits process-keyed HMAC aliases. It discards raw account IDs, emails, IP addresses, URLs, agents, provider payloads, titles, notes and request bodies. The live API includes the existing finding ID only for an eligible open security finding and a security operator. The host strips it before rendering. A restart or a different process can change aliases. A requested alias missing from replay is flagged. Avoid posting wall screenshots containing activity patterns outside the authorised audience.

The host requires a fresh, unpaused and successful reading, complete finding coverage, a unique eligible case and a trimmed 3–500 character note. Acknowledgement uses [POST /api/admin/findings/{finding_id}/acknowledge](../../backend/routes/governance.py). The existing endpoint enforces administrator access and atomically checks open status. The wall's narrower operator presentation does not change the endpoint's general admin permission. Rejections are safe to recheck in the register. Existing step-up and approval controls for locking accounts, revoking sessions and releasing holds remain in the original console. A second operator's approval ends with the sign-in it was given in (#1499). No acknowledgement is offered in replay.

## Performance and scale

The audit range and sort use the same bytewise `string_key("at")` expression as [the existing time index](../../backend/query_indexes.py). Descending time with nulls last allows a backwards scan. Equal times retain descending ID order. The regression test loads 12,000 synthetic events, builds the registered index and checks that both interval bounds appear in the index condition for each window.

On disposable PostgreSQL 18.7 with two million synthetic audit rows, three warm runs per query gave these median SQL times. The results matched before and after the change. These are local measurements, not end-to-end service targets.

| Window | Full scan | Existing time index | Shared blocks touched before → after |
| --- | ---: | ---: | ---: |
| 15 minutes | 81.51 ms | 0.11 ms | 27,916 → 8 |
| 24 hours | 92.59 ms | 6.23 ms | 27,916 → 289 |

The threat timestamp uses a whole-second prefix inside an Extended JSON date. Until #1465 no index matched it, so each 15-minute refresh read all 90 days of events. `DATE_SECOND` in [query_indexes.py](../../backend/query_indexes.py) now holds that expression once, for the query and for its index `security_events__at_second`. On 60,000 synthetic events in PostgreSQL 16, with the median of nine warm runs:

| Window | Rows | Without the index | With the index | Shared blocks before → after |
| --- | ---: | ---: | ---: | ---: |
| 15 minutes | 8 | 10.48 ms | 0.03 ms | 4,294 → 5 |
| 24 hours | 601 | 9.94 ms | 0.93 ms | 4,294 → 52 |

The index took 2.4 MB for those 60,000 events and adds one entry to each recorded threat. These are local measurements. The table gets this one index only, not the helper indexes that searches through the document store need. A missing index makes the wall slower and changes no result. The owner job builds it (see [schema changes](../architecture/deployment-and-release.md)).

Live polling waits 60 seconds after the prior request completes. Hidden or paused views suspend reads and manual mode refreshes on demand. The replay fetches once, then filters and seeks locally. Per-source PostgreSQL statement timeout is 1,250 ms with an overall 4.5-second local budget. Row buffers are capped. High-volume scans can still time out. Inspect query costs under #1057 before adding indexes.

[Zone analytics](../../backend/core/security_edge.py) makes up to three concurrent requests to a fixed endpoint over HTTPS, with a four-second overall deadline. The per-process cache separates live and replay, expires after 60 seconds and uses a configuration fingerprint. No credentials are sent to the client. Each dataset is capped at 1,000 returned rows. A busy 24-hour series can be limited. Extra replicas each have their own cache. No timer contacts the provider while the wall is closed.

## Reliability and failure

A failed feed leaves other readings visible. A failed live refresh marks the last reading stale and disables handover. A reading older than two minutes, or five minutes on manual monitoring, also blocks handover. If a source is missing, check its scope before interpreting an empty chart. The provider window ends on the last whole minute and can lag the application window.

## Monitoring and operations

- [Firewall events](https://developers.cloudflare.com/analytics/graphql-api/tutorials/querying-firewall-events/) supply block and challenge actions and HTTP DDoS source markers. A DDoS observation can also be a block. Never sum those categories or treat observations as distinct attacks.
- [HTTP analytics](https://developers.cloudflare.com/ai-crawl-control/reference/graphql-api/) supplies client requests and a separate user-agent hint for GPTBot, ClaudeBot, PerplexityBot and OAI-SearchBot. A user agent can be forged. A 403 or 429 alone cannot identify the responsible policy. No verified bot identity or complete AI detection coverage is claimed.
- Compare failed sign-ins with normal dealership behaviour. Investigate access after a suspicious login. Confirm operator action with the audit trail. Acknowledgement alone cannot establish containment.
- The scan timestamp, verification result, notice failure count, app mode and MFA exception flag describe the responding process. Verify actual delivery in the communications console when configured. An empty failure counter is insufficient.

## Deployment and recovery

Land #1052 first, refresh this change against main, then release the API before the corresponding clients. The development Worker view is optional. Validate full hostname analytics before production. To roll back the connection remove the three optional security variables, redeploy the API and revoke its dedicated token. Keep the Worker monitoring credentials intact. To roll back the screen, revert clients before the route. No migration or restoration of a replay store is needed.

## Testing

[API tests](../../backend/tests_docstore/test_security_wall.py) cover real isolated PostgreSQL documents, dealer denial, masking, caps, outcome boundaries, partial reads and a stubbed host-scoped provider. [App tests](../../mobile/__tests__/securityWall.test.tsx) cover sequence thresholds, completed minutes, handover eligibility, one-shot playback and manual operation. Confirm stale, unconfigured, paused and narrow layouts with synthetic samples. A successful export does not verify a real device or provider entitlement.

## Known limitations and decisions

This view supports triage. It cannot reconstruct records lost before ingestion, resolve cross-process aliases or replace a full forensic export. HTTP evidence is limited to one configured hostname. Separate host coverage, alert transport, plan decisions and activation belong to #1055–#1057.

## Reading incidents before Cloudflare responds (#1204)

Open a live incident as soon as the application records appear. Checking means the first Cloudflare reading is pending. On refresh, the charts, totals and events keep the previous Cloudflare or Worker sample with its own timestamps while local incidents update. Delayed still reflects the age of that sample. If the provider request fails, the wall removes the old sample and shows Unavailable. Inspect application evidence independently and refresh to check the provider again. Manual mode starts no recurring polling.

```mermaid
flowchart TD
  A[Open security wall] --> B{Replay}
  B -->|Yes| R[Single frozen snapshot]
  B -->|No| L[Local incidents and audit state]
  L --> S[Show local records immediately]
  S --> P{Provider reading requested}
  P -->|Already included| F[Keep complete response]
  P -->|First read| C[Show Checking]
  P -->|Refresh| K[Keep previous provider sample and times]
  C --> E[Read analytics once]
  K --> E
  E -->|Success| G[Update provider information only]
  E -->|Provider unavailable| U[Keep local time and mark gap]
  E -->|Access denied| X[Clear reading]
```

The [host](../../mobile/src/features/operations/securityWall/SecurityHost.tsx) accepts a complete response from an older API without issuing another request. Test a delayed analytics response while changing to replay. The late result must not change the replay.

## Blocking an address and the enforcement switch (#96)

Under Blocked addresses, **Block an address** refuses signed-out requests from one public address for 1, 4 or 24 hours, with a reason, for a security operator with a recent strong sign-in. Private, loopback and reserved addresses, and the operator's own, are refused. The block holds on every server and through a restart, and lapses by itself; **Release** ends it early everywhere (#1499). When the last passkey or code is over 10 minutes old, the form asks for it in place and then sends the action once. The wall's mode shows observe while the threat enforcement kill switch is pulled on Operations, Controls.

## Live diagnostics (#1286)

The desktop wall offers **Check now** while live and unpaused. It inspects audit triggers and effective protection of the evidence tables, then reads the latest rule coverage, delivery failures and notice routing. The response contains aggregate results and guidance. Trigger bodies, rule errors, finding identifiers and recipient addresses stay on the server. An unavailable check cannot clear an incident.

**Audit integrity** opens the protected audit view. **Findings** opens the review queue with its established permissions. Recheck after remediation. This action does not rerun detection rules, close a finding, release an address or alter audit protections. Replay remains historical. See the [diagnostic contract](../architecture/api-architecture.md).

## Separate findings from monitoring failures (#1289)

The [wall evidence](../../mobile/src/features/operations/securityWall/evidence.ts) separates audit risk, possible threats, rule coverage and notification problems. Scan windows and notices owed link directly to the existing evidence views. A missing comparison is unknown. Preserve both histories for an actual mismatch. A password spray finding alone does not prove account compromise. Review related sign-ins and the affected accounts before containment.

The timeline distinguishes the first signal, latest scan pass and last confirmed independent audit comparison. Opening details reads the existing snapshot. The manual result reflects the serving instance. Check recipient eligibility and delivery separately and confirm the next pass clears outstanding work. Existing audit and finding permissions govern response actions. Replay remains historical and cannot run live checks.

## Read and display performance (#1444)

Day labels reuse one UTC formatter after applying the SAST offset. The restricted-user list now limits its ID-ordered database read to the display cap. Full counts remain independent of the visible page.

## IPv6 visitors in the readings (#1459)

Signed-out activity from one IPv6 /64 network counts as one visitor, in the activity watch and in the Worker's rate limits (after its next release by hand). Expect fewer separate addresses and more **Rate limited** readings from a visitor who changes addresses. The wall still shows aliases, never an address.

## Replay navigation (#1444)

Replay uses time-ordered indexes for cases, accounts, overlapping events and event kinds. At each seek, only records up to that timestamp contribute to the summary. The visible history is bounded to the latest 80 qualifying entries.

## Loading and response times (#1444)

[Replay](../../mobile/src/features/operations/securityWall/Replay.tsx) retains unchanged chart elements and rows as the selection moves. Priority selection scans inputs without reversing copies. The wall still receives the same source events, ordering and acknowledgement state. Compare keyboard steps separately from network retrieval and browser painting.

## Snapshot freshness (#1444)

The [security wall](../../mobile/src/features/operations/securityWall/SecuritySurface.tsx) updates stale status at the automatic or manual freshness deadline and checks again when a background tab returns. Incident evidence, replay and acknowledgement keep their existing inputs. Validate both a suspended tab and a newly received reading.

## Reading the findings (#1444)

The security overview reads one page of findings, the period's counts and each finding's e-mail in one statement ([route](../../backend/routes/security_ops.py)). The index on the time a finding was recorded gives both the period and the order, so a longer period costs only its own findings. The locked and held accounts are counted and listed in a second statement, in one pass over the accounts. The order, page size and next page marker are unchanged.

## Verification recovery and monitoring (#1470)

Sign-in assistance tracks the public helpdesk access form independently of password reset and dealer applications. The [support handler](../../backend/routes/helpdesk.py) records unavailable when required verification has no server secret. The [wall](../../mobile/src/features/operations/securityWall/VerificationPanel.tsx) counts anonymous retries separately from server refusals. It receives no email, ticket details or challenge response.

Select Turnstile on the live desktop wall. Amber indicates recorded browser failures or server refusals. Red indicates a server verification outage, including a provider internal error or a missing or invalid secret on a required check. Server logs include only recognised error codes for failed challenges. The browser timer pauses when the form is replaced by a second factor or request confirmation. Zero activity is distinct from a missing reading. A failure count represents attempts, so several failures may belong to one visitor. The last failure time helps correlate reports with service incidents.

Browser rows separate script loads, challenge errors, timeouts, automatic retries, manual retries, exhausted retries and successful recovery. Server rows separate passes, missing or invalid responses, provider rejection, action or hostname mismatch and service unavailability. Public valuation has a server integration only in this repository. The browser reports are untrusted and can be lost offline or under rate limits.

The window covers at most fifteen minutes since the responding API process started. It is neither a cross-replica total nor historical evidence for the 24-hour replay. Use the same local refresh as the other controls. Do not treat an absent signal as proof a dealer did not encounter a problem.

## Open findings stay on the wall (#1465)

The wall lists events from the last 15 minutes, so a critical finding used to leave the screen after 15 minutes even if nobody had looked at it. The live response now carries `current.still_open`: how many critical and high security findings are open, and when the oldest was first seen. It carries no title, account, address or finding ID, and replay leaves it out.

- **Serious open** in the performance strip shows the count and opens **Findings**.
- With no newer priority event, the headline and the **Priority incident** card name the count and the oldest date. Critical findings are red. High findings alone are amber.
- Acknowledging a finding takes it off the count at the next refresh. Medium and low findings are not counted.
- A dash means the count could not be read. It never means that nothing is open.

The count is one more read on the connection the wall already holds, with the same 1,250 ms limit. On a local PostgreSQL with synthetic data the local part went from 23 to 25 ms. A failure of this read leaves the other sources as they were.

## Colour and alerts on the NOC overview (#1468)

The [NOC overview](noc-status.md) counts open critical and high findings with one read, `security_wall.open_findings`. An open critical finding or a failed check of the audit trail is red and sends a push. High findings and a failing scan are amber. So is an audit trail with no verdict, either because no check has run since the last restart or because the check could not finish. A failure that was told stays open until a check passes. There is no extra email, because the scan already emails each serious finding.

`/operations?panel=security` opens this panel directly. The close button now says **Back** and returns to where the panel was opened from.

## After the UX check of 25 December 2026 (#1536)

The board's labels spell the brand "TradeApp". The board fills the window, and the cockpit frame steps aside while it is open.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-14 | 1.0 | Initial implementation and activation checks for #1053. In review. |
| 2026-12-14 | 1.1 | Matched the audit time index, checked live and replay plans, and recorded the separate threat cost check (#1053, #1057). |
| 2026-12-15 | 1.2 | Updated the Security NOC shortcut and return path (#1082). |
| 2026-12-15 | 1.3 | Added audit comparison evidence, retention limits and scheduler readings (#1144). |
| 2026-12-15 | 1.4 | Added control-specific evidence and after-hours investigation (#1145). |
| 2026-12-15 | 1.5 | Added operator steps, scoped evidence and unique replay matching (#1154). |
| 2026-12-15 | 1.6 | #1155. Documented the test Worker view, sampling limits and production exclusion. |
| 2026-12-16 | 1.7 | Reading incidents before Cloudflare responds (#1204, scoped review). |
| 2026-12-16 | 1.8 | Blocking an address by hand and the enforcement switch (#96). |
| 2026-12-17 | 1.9 | Separated threat signals, audit integrity, scan coverage and notification failures in the investigation flow (#1289, [PR #1291](https://github.com/seantunley/tradeapp/pull/1291)). |
