# Ownership history service hours

Issue #1449, merged in PR #1447. This reference describes the code. It does not attest to the hours set on a server.

## Timing and data

[Calendar](../../backend/services/ownership_calendar.py) reads the `ownership-service-calendar` document in `operations_settings`. With no document, revision zero uses 08:00–17:00 Monday to Friday and 08:00–13:00 Saturday, South African time. Sunday is closed. A closed date overrides its weekly window. There is no automatic holiday feed. Store absolute times in UTC. Interpret weekday, exceptions and reporting day in SAST.

A dealer can request a report while the manual service is closed. The first vehicle report remains usable when delivered. Its ownership check requires a continuous 15 minutes and must fall strictly before closing. At 16:45 on a normal Friday it therefore moves to Saturday. Processing resumes at 08:00, with the check due between 08:15 and 08:19:59. A stable offset by submission spreads the opening queue. Neither instant promises delivery.

```mermaid
flowchart TD
  A[Vehicle report missing ownership] --> B{Full check fits}
  B -->|Yes| C[Wait 15 minutes]
  B -->|No| D[Resume next opening]
  D --> E[Wait 15 minutes plus offset]
  C --> F[Recheck report and permission]
  E --> F
  F -->|Eligible and within quota| G[One automatic reorder]
  F -->|At capacity| K[Keep claim until next eligible hour]
  K --> F
  F -->|Already received| H[Close hold]
  G --> I[Final service hours check]
  I -->|Still missing| J[Alert staff]
  I -->|Received| H
```

[The worker](../../backend/routes/cartrust_reorder.py) persists the phase, calendar revision, start, resumption, due time and deadline on the report. Phase zero represents the original order. Only open holds enter the check queue. Phase one verifies missing ownership before any automatic send. Phase two checks the accepted reorder. Both orders may deliver updates. A populated result can close the hold even outside service hours. Existing order identity, permission, evidence and spend checks still apply. Reconcile an uncertain send before taking action.

In economy mode the closed service sleeps until the earlier of opening and the shared wake. Local edits wake the worker. When the rolling hourly limit is full, the worker alerts staff and keeps the same unsent claim open. The next check runs an hour later or in the next opening window if the service has closed. It rechecks evidence, permissions and capacity before sending. A zero limit still disables automatic orders.

[Standalone VIN reports](../../backend/services/vin_ownership.py) reserve a 30-minute service interval for ownership updates and duplicate prevention. A delivered report and its PDF open immediately. A no-record answer is final. Earlier records without the new field use their order time. These orders have no automatic follow-up.

### Orders without an answer (#1499)

Our own reference (`client_guid`) is stored with an order before the supplier is called, for a car's order and for one from VIN Reports. What happens next depends on what is known.

| What is known | What happens |
| --- | --- |
| The sign-in or the connection failed, so nothing was sent | The order is released and can be placed again |
| The supplier refused it (a 4xx) | The same |
| It was sent and no answer came, or its answer couldn't be stored | It is kept with a `reconcile` mark and never sent again by the system. Staff get one finding and one email. The dealer reads "Your order isn't confirmed yet" (`ownership_unconfirmed`) and can't order that report again |
| A car's order was accepted, and no report came within 24 hours | The dealer can order it again (`can_reorder` on the status read). The first order's report, if it ever comes, is kept for staff. An order from VIN Reports keeps its 30-minute wait instead |

A report that arrives finds its order by the reference, completes it and is charged once, also while the order is unconfirmed. `can_reorder` in [cartrust_ownership.py](../../backend/services/cartrust_ownership.py) is the one rule for the 24 hours. The status read, the Trust Report's pick list and the order itself use it.

## Dealer experience and notifications

[Ownership progress](../../backend/services/cartrust_ownership.py) exposes a stage, optional reopening and next check time. The [mobile helper](../../mobile/src/utils/ownershipSchedule.ts) formats SAST and schedules a status read five seconds after opening. If the same opening remains scheduled, it retries once after 30 seconds. A dealer can reopen a saved report after the ownership update arrives.

[Delivery notifications](../../backend/services/ownership_notifications.py) target the eligible ordering user and eligible agents with open covers. VIN purchases target the ordering user. An order and recipient identify a queued push across duplicate deliveries. The push omits owner names, VIN and report content. The destination checks access again. Cover delivery also rechecks eligibility when sending. Dealers can disable `ownership_ready`. The orderer's alert names what was bought (#1479): "Finance history ready" when the car's order is for finance history alone, otherwise "Ownership history ready". The time of first receipt is recorded for both, so scheduling and holds don't change.

## Operations and recovery

[The NOC panel](../../mobile/src/features/operations/views/OwnershipView.tsx) reads [GET /api/operations/ownership](../../backend/routes/operations_ownership.py). Its administrator response contains aggregate submission counts, service state, calendar, revision and edit permissions. Scheduled work is separate from active processing. Overdue is a subset of processing during open hours. Reorders count acceptances today. Success uses settled orders in that cohort. The average measures elapsed minutes from order to first ownership receipt for today's timestamped deliveries, including closed hours. Empty samples return null.

The panel reads only cars with an open hold, an order still in progress or a completed report stamped today. The index on the car's record finds them, so other cars are not read (#1444). Every completed ownership report is still checked for today's date, about a quarter of a millisecond each on a local PostgreSQL. A report given today's stamp by hand while its status is something else is not counted.

A security operator with recent authentication sends the full calendar, current revision and reason to PATCH on the same path. When the last passkey or code is over 10 minutes old, the page asks for it on Save and then sends the change once more (#1499). Cancelling sends nothing and keeps the hours and the reason as typed. An administrator who isn't a security operator can read the hours but not change them. The service confirms permission inside the locked transaction. It stores the previous and new calendars with the reason in the audit trail. On conflict (409) reload before editing again. After commit the worker wakes to reconsider open holds. Restore earlier hours by saving them as a new revision. Do not manually reset paid attempts.

### Settling an unconfirmed order (#1499)

Two cards under the queue, and a third for reports dismissed by mistake, list what the system may not settle by itself. They are read when the screen opens, after an action and on Refresh.

- **Orders not confirmed.** Ask the supplier for the order reference shown. If there is no such order, a security operator with recent authentication releases it, with a reason. The dealer can then order again, and that order is paid for. If the order exists, leave it: its report will complete it.
- **Reports without an order.** A report whose reference we don't know is kept with its PDF, sealed. An operator attaches it to an order for the same VIN that still lacks its report, or dismisses it. Attaching completes and charges the order through the same writes as its own callback.
- **Recently dismissed reports** (#1614). The 20 newest dismissed reports, shown only when there are any. An operator with recent authentication and a reason puts one back on the list above. A report that was attached can't be put back. The list shows the same details as the one above and never the report's content.

Each action is audited. None of them orders anything.

## Verification

[Queue and permissions](../../backend/tests_docstore/test_operations_ownership.py), [automatic reorder](../../backend/tests_docstore/test_cartrust_auto_reorder.py), [VIN holds](../../backend/tests_docstore/test_vin_ownership_hours.py) and [recipient checks](../../backend/tests_docstore/test_ownership_notifications.py) cover distinct failure paths. For release verification, use a non-production clock across Saturday close, a closed Monday and Tuesday opening. Confirm one check after opening, no paid replay and early release on a late callback.

## Revision history

| Date | Change |
| --- | --- |
