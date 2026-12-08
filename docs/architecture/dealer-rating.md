# Dealer rating

Dealerships are scored on what the platform records about their deals, not on opinions. The score is internal
until the team decides otherwise.

## Phases

1. **Data layer** (this document; `backend/core/dealer_rating.py`). Collections, scoring rules, scoring job.
   No routes, no screens, nothing records events yet.
2. **Outcome capture and operations queue.** "Take this cover", close-out by both parties, the three
   peer-rating buttons, disputes ruled on in the admin cockpit. The scoring job is scheduled here.
3. **Shadow mode.** Scores computed nightly, visible to admins only. Weights and boundaries are tuned.
4. **Admin actions.** Flags, holds and pauses, applied by operations.
5. **Dealer-facing.** A dealer sees their own tier first; tiers on covers and submissions follow.

## Why outcomes have to be captured first

Today a cover is placed (`cover_offers`), the owner sees it with the agent's phone number, and the deal
finishes off the platform. Nothing records which cover the owner took or whether it was honoured. Phase 2
closes that gap; until then the only signals in the data are cover reductions (`cover_offers.history`),
declines (`cover_declines`) and timestamps.

## Collections

| Collection | One row per | Unique on |
| --- | --- | --- |
| `cover_outcomes` | cover the owner takes | `id`, `cover_offer_id` |
| `dealer_rating_events` | scored fact about a dealership | `id`, `event_key` |
| `dealer_scores` | dealership (latest snapshot) | `id`, `dealership_id` |
| `dealer_rating_rulings` | outcome (its current ruling) | `outcome_id` |

`cover_outcomes` holds both parties' answers (`giver_outcome`, `getter_outcome`), the agreed `outcome`
(`honoured`, `renegotiated`, `withdrawn_by_giver`, `withdrawn_by_getter`, `disputed`) and, where operations
ruled, `fault` (`giver`, `getter`, `none`). The dealerships and users on each side are copied onto the row
(`giver_dealership_id`, `giver_user_id`, `getter_dealership_id`, `getter_user_id`).

`dealer_rating_events` is append-only. Each row has a `side` (`give` for the cover agent, `get` for the
owner), a `component`, and a `value` from 0 (bad) to 1 (good). `event_key` names the fact, for example
`outcome:<id>:r0:give:honour`, so recording it twice stores it once. A wrong event is voided (`voided`,
`voided_reason`, `voided_by`), never edited or deleted: every score can be traced to its deals, and an
upheld appeal is reversible. The scoring job checks each value again when it reads it (a number from 0 to
1, not NaN or infinity), so one bad row can't spoil every score.

A changed ruling is a new `revision` of the outcome (`r1`, `r2`, ...), with keys of its own. Every
outcome's credits take one path (`record_outcome_events` for the first ruling, `replace_outcome_events` for a
later one; `record_event` refuses an outcome's events), under a lock per outcome and in one transaction.
`dealer_rating_rulings` holds each outcome's current revision and a digest of what it decided, even when the
ruling gives no credit at all (a no-fault dispute). So:

- an older revision than the one held is refused, so a late retry can't undo a newer ruling;
- the same revision again with the same facts changes nothing (a retry keeps an appeal's void), and with other
  facts is refused (a change is a new revision);
- a newer revision voids every earlier revision's events and records its own, so a scoring run sees the old
  credits or the new ones, never both; it needs a reason.

`dealer_scores` is rebuilt from the events by `recompute_scores`. Changing a weight or boundary means
running it again, not migrating data. Each run has a `run_id` (by default the day; ids must sort in time
order). A run takes a lock and writes in one transaction, so two at once queue rather than overwrite each
other. Each snapshot keeps a small `run` record: the run's id, the tier state it started from and the one it
produced. A retry of the same run starts again from the same state, so it never counts twice towards a
downgrade; a run older than one already written writes nothing. The job reads one 365-day window of events
(indexed on `at`) and only the `run` record of each snapshot.

**Retention** (owner, 8 December 2026, #575): all data is kept. Rating events, outcomes and rulings are
never deleted by age; scoring reads only the 365-day window, through the index on `at`, both ends
bounded, so the table's growth doesn't slow the scoring job.

## Scoring

| Side | Component | Weight | Measures |
| --- | --- | --- | --- |
| give | `honour` | 45% | taken covers paid at the covered price |
| give | `realism` | 25% | covers near the reference price, or high and honoured |
| give | `ease` | 20% | peer answers after a completed deal |
| give | `responsiveness` | 10% | response time, requests left to expire |
| get | `accuracy` | 50% | deals with no upheld condition dispute |
| get | `follow_through` | 50% | taken covers where the owner delivered the car |

- **Recency.** Events count 1.0 for 90 days, 0.6 to 180 days, 0.3 to 365 days, then drop out.
- **Smoothing.** `rate = (10 × network average + weighted successes) ÷ (10 + weighted events)`, so a
  dealership with few deals sits near the average.
- **Score.** 100 × the weighted sum of a side's component rates.
- **Tiers.** A ≥ 85, B ≥ 70, C ≥ 55, otherwise `under_review`; `new` until five completed deals. An upgrade
  applies at once; a downgrade after two consecutive runs below the boundary.

All of these are constants at the top of `core/dealer_rating.py` and are starting values.

## Not in the data layer

Recording events from real activity, the scheduled job, admin screens, and anything a dealer can see. A
dealership's score is personal information under POPIA (the Act covers juristic persons): the privacy
policy and dealer agreement must describe the scoring before phase 5.
