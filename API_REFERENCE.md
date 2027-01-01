# TradeAPP API reference

Generated from the app's routes by `backend/scripts/gen_api_reference.py` (`cd backend && python scripts/gen_api_reference.py`); CI fails while it is out of date (`--check`). Interactive documentation: `<backend>/docs`.

451 operations. Access is the least a route's dependencies require: no session, signed in (any user), signed in with a recent step-up, signed in or a download grant (a five-minute `?access_token=` from `POST /api/auth/download-grant`, for that one path only), cover agent, admin, security operator, partner key, a sign-in ticket, or a signed webhook. It is not the whole authorisation: handlers also check the dealership, manager rights, the row's owner and feature switches, as each route's documentation says.

## access-requests

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/access-requests` | no session |  |
| POST | `/api/access-requests/draft` | no session | Start, resume, save or discard a short-lived encrypted application draft with its capability. With the capability the applicant can also have a link emailed to  |
| POST | `/api/access-requests/draft/documents` | no session | Add one supporting document to an open draft, the draft's capability in X-Draft-Token. |
| POST | `/api/access-requests/draft/documents/delete` | no session | Remove one supporting document from an open draft (capability in the body, as for every draft command). |
| POST | `/api/access-requests/reply` | no session | An applicant asked for more information (#724) reads the question (`read`) and answers once (`send`), with the secret from the emailed link. The answer and any  |
| POST | `/api/access-requests/reply/documents` | no session | Add one supporting document to the answer an applicant is writing (#724), the link's secret in X-Reply-Token. Admins see it once the answer is sent. |
| POST | `/api/access-requests/reply/documents/delete` | no session | Remove one supporting document from an answer not yet sent (the link's secret in the body). |

## admin/access-network

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/access-network` | admin | Search organisations by their own name or any branch. Fetch branches only on selection. |

## admin/ads

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/ads` | admin | List legacy bookings and beta campaign summaries. Dealer delivery is always off. |
| POST | `/api/admin/ads/tools/preview` | admin | Simulate today's rotation or record an ordered test event for this admin only. |
| GET | `/api/admin/ads/tools/reports` | admin | Return daily test aggregates, excluding viewer identities and preview tickets. |
| DELETE | `/api/admin/ads/{slot_number}` | admin | Move a campaign or legacy booking to recoverable trash. |
| GET | `/api/admin/ads/{slot_number}` | admin |  |
| PUT | `/api/admin/ads/{slot_number}` | admin | Manage campaign plans, advertiser profiles, rates and original bookings. |
| POST | `/api/admin/ads/{slot_number}/review` | admin | Reserve beta inventory only. Pricing is frozen at approval and never billed. |

## admin/ai

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/ai` | admin |  |
| PUT | `/api/admin/ai/anthropic/key` | security operator, recent step-up |  |
| POST | `/api/admin/ai/anthropic/remove` | security operator, recent step-up |  |
| POST | `/api/admin/ai/chatgpt/cancel` | security operator, recent step-up |  |
| POST | `/api/admin/ai/chatgpt/complete` | security operator |  |
| POST | `/api/admin/ai/chatgpt/disconnect` | security operator, recent step-up |  |
| POST | `/api/admin/ai/chatgpt/retry-revoke` | security operator, recent step-up |  |
| POST | `/api/admin/ai/chatgpt/start` | security operator, recent step-up |  |
| GET | `/api/admin/ai/models` | admin |  |
| PUT | `/api/admin/ai/settings` | security operator, recent step-up |  |

## admin/audit

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/audit` | admin | `errors_only`: entries the trail could not build in full (they carry `error`), so a hole can be listed (#286). Reading it is itself recorded (#283), once per se |
| GET | `/api/admin/audit/events` | admin | The named business events (#282), grouped, for the audit screen's filter. |
| GET | `/api/admin/audit/export.csv` | admin |  |
| GET | `/api/admin/audit/integrity` | admin | Is the trail append-only at the database (read from the triggers actually there), is sealing running, are seals signed with a key, and what did the last verific |
| POST | `/api/admin/audit/verify` | admin | Verify the trail against its seals now. Every seal is checked unless `limit` asks for only the newest (the result is then "incomplete"). `anchor` is a value sav |
| GET | `/api/admin/audit/{collection}/{entity_id}` | admin |  |

## admin/ava

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/ava` | admin |  |
| PATCH | `/api/admin/ava` | security operator, recent step-up |  |

## admin/covers

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/covers` | admin | Platform-wide cover-offer ledger for the admin cockpit. |

## admin/dealer-directory

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/dealer-directory` | admin or regional manager (scoped) | Read a bounded page of dealerships and counts in the caller's scope, or one of them by `dealership_id`. |
| GET | `/api/admin/dealer-directory/analytics` | admin or regional manager (scoped) | Compare two bounded submission cohorts using read-only scoped aggregates. |
| GET | `/api/admin/dealer-directory/applications` | admin | Read pending dealer applications, excluding drafts and internal data. `status` narrows to new ones or to those waiting for the applicant's answer (#724), or sho |
| GET | `/api/admin/dealer-directory/car` | signed in | One car of a dealership in the caller's scope, view only (regional managers). Opening it is recorded. |
| GET | `/api/admin/dealer-directory/car-photos` | signed in | The small photos of the cars on screen, in the caller's scope (regional managers). |
| GET | `/api/admin/dealer-directory/cars` | signed in | One page of a dealership's cars loaded in the period, newest first (regional managers). `pictures=0` (#1444): rows say `thumbnail_pending`, and the app asks for |
| GET | `/api/admin/dealer-directory/hierarchy` | admin or regional manager (scoped) | Read a bounded page of groups, with only in-scope dealership identifiers. |
| GET | `/api/admin/dealer-directory/team` | admin or regional manager (scoped) | Read the minimal team directory for one authorised dealership. |

## admin/dealer-groups

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/dealer-groups` | admin |  |
| POST | `/api/admin/dealer-groups` | admin |  |
| DELETE | `/api/admin/dealer-groups/{group_id}` | admin |  |
| PATCH | `/api/admin/dealer-groups/{group_id}` | admin |  |
| GET | `/api/admin/dealer-groups/{group_id}/reporting-impact` | admin | Preview branch removal (repeated removed parameters) or group deletion (no parameters). |

## admin/dealer-rating

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/dealer-rating` | admin | The shadow trial's scores (#584). Admins only; nothing here reaches a dealer. |

## admin/dealers

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/dealers` | admin |  |
| DELETE | `/api/admin/dealers/{dealer_id}` | admin | Hard-delete a dealer. |
| GET | `/api/admin/dealers/{dealer_id}` | admin |  |
| PATCH | `/api/admin/dealers/{dealer_id}` | admin |  |
| POST | `/api/admin/dealers/{dealer_id}/active` | admin |  |
| POST | `/api/admin/dealers/{dealer_id}/archive` | admin | Soft-delete a dealer: hide from lists, block login, PRESERVE all data. Any covers they still have open close, and each car's owner is told, as when the account  |
| POST | `/api/admin/dealers/{dealer_id}/move` | admin | Move a person to another dealership (#1612). Needs a fresh second factor. Nothing of the old dealership goes with them: they are signed out everywhere, Manager  |
| POST | `/api/admin/dealers/{dealer_id}/password` | admin |  |
| POST | `/api/admin/dealers/{dealer_id}/photos` | admin | Admin uploads/updates a dealer's profile picture and/or cover photo. |
| POST | `/api/admin/dealers/{dealer_id}/restore` | admin | Restore an archived dealer back to the active list. Covers that closed with the archive stay closed: their owners were told so. One an outcome had settled follo |
| GET | `/api/admin/dealers/{dealer_id}/summary` | admin | One dealer for the Accounts person page (#1086): the fields of one row of GET /admin/dealers, read by id. |

## admin/dealerships

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/dealerships` | admin | List every dealership with its user and submission counts. |
| POST | `/api/admin/dealerships` | admin | Create a brand-new empty dealership. The admin can then attach users to it via POST /api/admin/dealerships/{id}/users. Name must be unique (case-insensitive) to |
| GET | `/api/admin/dealerships/{dealership_id}` | admin |  |
| PATCH | `/api/admin/dealerships/{dealership_id}` | admin |  |
| POST | `/api/admin/dealerships/{dealership_id}/users` | admin | Admin adds a new user to an existing dealership. Needs a fresh second factor (#1459). |
| GET | `/api/admin/dealerships/{dealership_id}/verification-documents` | admin |  |
| GET | `/api/admin/dealerships/{dealership_id}/verification-documents/{document_id}` | admin |  |
| POST | `/api/admin/dealerships/{dealership_id}/verification-documents/{document_id}/delete` | admin | An admin removes one document from a dealership's file: the record now, the file once that has committed. |

## admin/findings

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/findings` | admin | What the log scans found (#293), newest first. `status`: open (the default), acknowledged, or all. |
| POST | `/api/admin/findings/scan` | admin | Run the log scans now instead of waiting for the next pass. |
| GET | `/api/admin/findings/summary` | admin | Open findings counted by severity and by kind, and when the scan last ran: the cockpit's badge. |
| POST | `/api/admin/findings/{finding_id}/acknowledge` | admin | A finding stays open until an admin acknowledges it with a note saying what was checked or done. |

## admin/governance

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/governance/health` | admin | What has gone wrong with the trail and the logs themselves on this server since it started: audit events whose write failed (waiting, written late, lost), degra |

## admin/makes-catalogue

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/makes-catalogue` | admin | Admin-only. Returns every make + model in the seeded vehicle_specs collection along with an `enabled` flag and per-item live-submission counts (so the admin can |
| PATCH | `/api/admin/makes-catalogue` | admin | Admin-only. Switches makes and models on or off for dealers, and answers with everything hidden now. |

## admin/notifications

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/notifications/deliveries` | admin |  |
| GET | `/api/admin/notifications/deliveries/{delivery_id}` | admin |  |
| PUT | `/api/admin/notifications/providers/bulksms/credentials` | admin |  |
| PUT | `/api/admin/notifications/providers/postmark/credentials` | admin |  |
| PUT | `/api/admin/notifications/providers/smtp/credentials` | admin |  |
| POST | `/api/admin/notifications/providers/{provider}/check` | admin |  |
| DELETE | `/api/admin/notifications/providers/{provider}/credentials` | admin |  |
| POST | `/api/admin/notifications/providers/{provider}/test` | admin | One fixed message to the admin's own address or number, through this provider. A repeated request_id is the same message (a double click sends once). |
| GET | `/api/admin/notifications/settings` | admin |  |
| PATCH | `/api/admin/notifications/settings` | admin |  |
| GET | `/api/admin/notifications/templates` | admin | Every template an admin can edit, in the order of the screen's list, with its state. |
| GET | `/api/admin/notifications/templates/{event}/{channel}` | admin |  |
| DELETE | `/api/admin/notifications/templates/{event}/{channel}/draft` | admin |  |
| PUT | `/api/admin/notifications/templates/{event}/{channel}/draft` | admin | Save the wording being worked on. Nothing sent changes until it is published. |
| POST | `/api/admin/notifications/templates/{event}/{channel}/preview` | admin | The message as it would be sent, filled with sample values, and what would stop it being published. |
| POST | `/api/admin/notifications/templates/{event}/{channel}/publish` | admin | The saved draft becomes the wording every message of this event uses, from the next one sent. |
| POST | `/api/admin/notifications/templates/{event}/{channel}/restore` | admin | Copy an earlier published wording (or, with version 0, the standard wording) into the draft, to publish. |
| POST | `/api/admin/notifications/templates/{event}/{channel}/test` | admin | The wording on screen, filled with sample values, to the admin's own address or number. Counts against the same five tests an hour as the provider test. A repea |

## admin/onboarding

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/onboarding` | admin | List submitted dealer applications awaiting review; never expose unfinished drafts. |
| GET | `/api/admin/onboarding/{application_id}` | admin | Read a submitted dealer application after authorisation and record the access. |
| POST | `/api/admin/onboarding/{application_id}/accept` | admin | Accept an application: create its dealership (or use an existing one the admin picked) and the applicant's dealer account from what they entered, then mark it a |
| POST | `/api/admin/onboarding/{application_id}/decline` | admin | Decline an application with the admin's reason. Nothing is created. When notification email can go out, the applicant gets a short, polite email in the same tra |
| GET | `/api/admin/onboarding/{application_id}/documents/{document_id}` | admin | One supporting document of an application under review, for an admin only: read from private R2, opened (unsealed) here and sent as an attachment that the brows |
| POST | `/api/admin/onboarding/{application_id}/reopen` | admin | Put a declined application back with the new ones, to be decided again (#1612). A decline erases none of the applicant's details, only an open question's reply  |
| POST | `/api/admin/onboarding/{application_id}/request-info` | admin | Mark a full application "Needs information" and ask the applicant a question (#724). When notification email can go out, the applicant gets an email in the same |

## admin/partner-clients

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/partner-clients` | admin |  |
| POST | `/api/admin/partner-clients` | admin |  |
| PATCH | `/api/admin/partner-clients/{client_id}` | admin |  |
| POST | `/api/admin/partner-clients/{client_id}/revoke` | admin |  |
| POST | `/api/admin/partner-clients/{client_id}/rotate-key` | admin | A new key, shown once; the old one stops working. With `restore`, a revoked partner is switched on again by the same write that replaces its key, so the revoked |
| GET | `/api/admin/partner-clients/{client_id}/usage` | admin | Monthly usage summary for a specific partner client — feeds the admin's invoicing workflow. |

## admin/people

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/people` | admin | One admin-only directory. Return display fields for a page, never password or factor data. `person_id` reads one person, for a page opened from its own address  |

## admin/public-submissions

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/public-submissions` | admin (public valuation switched on) |  |
| DELETE | `/api/admin/public-submissions/{sub_id}` | admin (public valuation switched on) | Soft-delete a Pending or Priced public lead into the Deleted silo. |
| GET | `/api/admin/public-submissions/{sub_id}` | admin (public valuation switched on) |  |
| POST | `/api/admin/public-submissions/{sub_id}/deliver` | admin (public valuation switched on) |  |
| POST | `/api/admin/public-submissions/{sub_id}/market-values` | admin (public valuation switched on) | Fetch Kredo Trade + Retail values for a public submission. |
| POST | `/api/admin/public-submissions/{sub_id}/price` | admin (public valuation switched on) |  |
| POST | `/api/admin/public-submissions/{sub_id}/restore` | admin (public valuation switched on) | Restore a soft-deleted lead back to its previous silo (Pending or Priced). Clears the `deleted_*` markers. If the lead was priced before deletion its price + pr |

## admin/recon-research

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/recon-research` | admin |  |
| POST | `/api/admin/recon-research/{item_id}/review` | admin |  |
| POST | `/api/admin/recon-research/{item_id}/withdraw` | admin | Take back a decision (#1614): `decision` and `reviewed_at` are the one shown, so a newer one is never undone unseen. The item goes back to the queue as it was r |

## admin/regional-managers

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/regional-managers` | admin | List regional assignments (admin only). |
| POST | `/api/admin/regional-managers` | admin | Create a dedicated regional account with no dealership reach until assigned. |
| POST | `/api/admin/regional-managers/preview` | admin | Count distinct live dealerships and optionally explain access to a page of them. |
| GET | `/api/admin/regional-managers/{user_id}` | admin | Load assignment labels only for the regional account being edited. |
| PUT | `/api/admin/regional-managers/{user_id}/email` | admin | Correct a regional manager's sign-in email, end their sessions and cancel their unused password links (#1611). |
| POST | `/api/admin/regional-managers/{user_id}/invitation` | admin | Send the invitation again while the manager hasn't set a password; the earlier link stops working (#1611). |
| PUT | `/api/admin/regional-managers/{user_id}/status` | admin | Suspend or restore a dedicated regional account and revoke existing sessions. |

## admin/reports

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/reports` | admin |  |
| GET | `/api/admin/reports/{name}` | admin | One report for a period (the last 7 days unless `since` and `until` are given, as YYYY-MM-DD or ISO). |
| GET | `/api/admin/reports/{name}/export.csv` | admin |  |

## admin/reward-redemptions

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/reward-redemptions` | admin (Rewards switched on) | Admin inbox — every voucher request across all dealerships. Filter by status (pending / fulfilled / rejected) or omit for all. |
| POST | `/api/admin/reward-redemptions/{redemption_id}/fulfill` | admin (Rewards switched on) |  |
| POST | `/api/admin/reward-redemptions/{redemption_id}/reject` | admin (Rewards switched on) |  |

## admin/rewards

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/admin/rewards/grant` | admin (Rewards switched on) | Admin credit / debit of a dealer's reward balance. Positive `points` adds a bonus, negative removes. Everything is written to the ledger with the admin's identi |
| GET | `/api/admin/rewards/leaderboard` | admin (Rewards switched on) | Rewards leaderboard. |
| GET | `/api/admin/rewards/users` | admin (Rewards switched on) | List all dealer users with their current reward balance. Powers the admin "grant bonus points" picker. |

## admin/secrets-register

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/secrets-register` | admin |  |
| POST | `/api/admin/secrets-register/custom` | admin |  |
| DELETE | `/api/admin/secrets-register/custom/{entry_id}` | admin |  |
| PUT | `/api/admin/secrets-register/custom/{entry_id}` | admin |  |
| PUT | `/api/admin/secrets-register/entries/{entry_id}` | admin |  |

## admin/staff

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/staff` | admin |  |
| POST | `/api/admin/staff` | admin |  |
| PATCH | `/api/admin/staff/{user_id}` | admin |  |

## admin/stats

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/stats/deal-outcomes-by-dealer` | admin | Per-dealership deal-outcomes roll-up for the Admin Cockpit home. |
| GET | `/api/admin/stats/home-mtd` | admin | Month-to-date roll-up for the Admin Cockpit Home screen. |

## admin/submissions

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/submissions` | admin | Page through the admin queue. Bucket and state counts cover every submission (#1444). `state` (#1126) filters by the car's real state (queue_state) beside `buck |
| GET | `/api/admin/submissions/counts` | admin | How many cars are in each part of the admin queue, and the TransUnion guide lookups use now (#1593). |
| GET | `/api/admin/submissions/photos` | admin | The small photos of the cars on screen, for queue rows sent without them (#1459). |
| DELETE | `/api/admin/submissions/{sub_id}` | admin |  |
| POST | `/api/admin/submissions/{sub_id}/bimmer-spec` | admin | Fetch BMW / MINI / Rolls-Royce / ALPINA factory spec via the Bimmervin API for the submission's VIN. |
| GET | `/api/admin/submissions/{sub_id}/market-estimates` | admin | Admin only: the car's earlier market estimates, newest first (the last 10 replaced; the current one is on the car itself). Nothing a dealer sees lists them. |
| GET | `/api/admin/submissions/{sub_id}/records` | admin | What was made and spent for a car, for the admin car page's Documents tab and TransUnion lookups (#1126): the stored Trust Report copies, billing charges, share |
| GET | `/api/admin/submissions/{sub_id}/vin-history` | admin | Return previous submissions that share this submission's VIN. |

## admin/system-logs

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/system-logs` | admin |  |
| GET | `/api/admin/system-logs/export.csv` | admin |  |

## admin/trash

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/admin/trash` | admin |  |
| GET | `/api/admin/trash/{trash_id}` | admin |  |
| POST | `/api/admin/trash/{trash_id}/purge` | admin | Delete for good. Needs a fresh second factor (#1459): nothing can bring the record back. |
| POST | `/api/admin/trash/{trash_id}/restore` | admin |  |

## admin/users

| Method | Path | Access | Summary |
|---|---|---|---|
| PUT | `/api/admin/users/{user_id}/dealer-group` | admin | Make a dealer user a group manager (or stop them being one). Takes effect on their next request. |
| DELETE | `/api/admin/users/{user_id}/mfa` | admin (checked in the handler) | For someone who lost their phone or passkeys: removes all their passkeys and their authenticator app, and ends their sessions, sign-in tickets and challenges, together. Needs a recent step-up (428). |
| PATCH | `/api/admin/users/{user_id}/permissions` | admin | Set a dealer's permissions separately (DEAL-12): {"is_manager": bool, "is_cover_agent": bool}. |
| PATCH | `/api/admin/users/{user_id}/pricing-agent` | admin | Legacy single toggle: grants or removes BOTH manager and cover-agent permissions. |
| PUT | `/api/admin/users/{user_id}/regional-scope` | admin | Assign or replace regional scope; an empty assignment revokes all reach without granting dealer writes. |
| PUT | `/api/admin/users/{user_id}/security-operator` | admin |  |

## admin/vehicle-specs

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/admin/vehicle-specs/reseed` | admin | Explicit, admin-only reseed of the `vehicle_specs` collection from the bundled Kredo flat-file. |
| GET | `/api/admin/vehicle-specs/status` | admin | Whether the loaded catalogue is the one last loaded completely (shared by every server; #37 RR-20). While it is not, picking a vehicle from the catalogue is ref |
| POST | `/api/admin/vehicle-specs/upload-flatfile` | admin | Preview a fresh TransUnion / Kredo flat-file (CSV or XLSX) from the admin cockpit: convert and check it, without changing the catalogue, and return what replaci |
| POST | `/api/admin/vehicle-specs/upload-flatfile/confirm` | admin | Replace the catalogue with exactly the rows of a preview (upload-flatfile), by the admin who made it, within 30 minutes. When the preview had warnings, `acknowl |

## ads

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/ads/active` | signed in | Compatibility endpoint. Advertising is off for every client, including older Home tiles. |
| GET | `/api/ads/images/{image_hash}` | signed in, or a download grant for this path | Admin preview only. Recheck the signed-in admin or path grant and current image reference before a 304. |

## alerts

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/alerts` | signed in | The caller's alerts about the dealerships they reach now, newest first, 30 at a time, and the unread count. `next` is the cursor for the following page (`before |
| POST | `/api/alerts/read` | signed in | Mark the given alerts read (at most 100), or every unread one; only the caller's own. Returns the unread count. |
| GET | `/api/alerts/unread` | signed in | One count, for the badge: read when the app opens, comes back to the front, or receives a push. |

## app-config

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/app-config` | no session | Public. Lets installed apps check whether they are still supported. |

## auth

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/auth/access` | signed in | Non-sliding access exchange. Neither a reload nor a poll is evidence of user activity. |
| POST | `/api/auth/change-password` | signed in | Change your password: the current password first (limited like sign-in), then the password rules. Every session ends, this one too: sign in again with the new p |
| GET | `/api/auth/devices` | signed in | One entry per live sign-in. Renewals and tabs sharing it stay together. |
| DELETE | `/api/auth/devices/{device_id}` | signed in, recent step-up | Revoke just one other live sign-in. Require fresh authentication under the owner lock. |
| POST | `/api/auth/download-grant` | signed in | A five-minute link token for one document path, for opening it outside the app (in-app browser, file download). It ends with the session that asked for it. The  |
| POST | `/api/auth/forgot-password` | no session | Kick off a password-reset flow. Always returns the same generic payload so callers can't enumerate which emails are registered. |
| POST | `/api/auth/login` | no session |  |
| POST | `/api/auth/logout` | no session | Signing out. The web app's session cookie (SEC-11) is expired on the way out (core.session_cookie); an app holding a bearer token simply forgets it. No session  |
| DELETE | `/api/auth/me` | signed in | Self-service soft-delete of the caller's own user account. |
| GET | `/api/auth/me` | signed in | Restore the session. With startup=1, omit dealer pictures unused by the dealer screens. |
| PATCH | `/api/auth/me` | signed in | An admin changes their own name and mobile number (#1610); the cockpit's test SMS goes to that number. Everyone else's details are kept by a TradeApp admin, so  |
| GET | `/api/auth/mfa` | signed in | Your factors: authenticator app, recovery codes left, passkeys, and whether your account needs one. |
| POST | `/api/auth/mfa/enrol/confirm` | sign-in ticket | With the enrolment ticket: confirms the first authenticator app (rate limited per account), ends older sessions, returns a session and recovery codes. |
| POST | `/api/auth/mfa/enrol/start` | sign-in ticket | An admin or manager with no second factor, straight after their password: set up an authenticator app. Rate limited per account. |
| DELETE | `/api/auth/mfa/totp` | signed in, recent step-up | Removes the authenticator app (not an admin's or manager's last factor). Needs a recent step-up (428); ends every other session and returns this device's new `token`. |
| POST | `/api/auth/mfa/totp/confirm` | signed in, recent step-up | Sets up or replaces the app, from the session that started the set-up, after a recent step-up; every other session ends and this device gets a new `token`. Needs a recent step-up (428); a set-up from another session, older than 10 minutes, or from before the sessions were ended is refused (409). Rate limited per account. |
| POST | `/api/auth/mfa/totp/setup` | signed in, recent step-up | A new pending authenticator secret. Needs a recent step-up (428). |
| POST | `/api/auth/mfa/verify` | sign-in ticket | Step two for an admin or manager: a code from their authenticator app, or a recovery code. Codes are limited like passwords, on their own key per account (5 in 15 minutes; 20 per address across all keys). |
| POST | `/api/auth/passkey/options` | no session | A passkey sign-in challenge. Limited per address (5 unfinished in 15 minutes); each verify uses one. |
| POST | `/api/auth/passkey/verify` | no session |  |
| GET | `/api/auth/passkeys` | signed in |  |
| POST | `/api/auth/passkeys/register/options` | signed in, recent step-up | Starts adding a passkey. Needs a recent step-up (428). |
| POST | `/api/auth/passkeys/register/verify` | signed in |  |
| DELETE | `/api/auth/passkeys/{passkey_id}` | signed in, recent step-up | Ends every session of the account; this device gets a new one (`token`). Needs a recent step-up (428). |
| POST | `/api/auth/regional-sign-out` | signed in | End all sessions for the signed-in regional manager. |
| POST | `/api/auth/register` | no session | Public self-registration is closed: always refused (403). |
| POST | `/api/auth/renew` | signed in | A new token for this session, for someone who is still working (owner, 9 Dec 2026: a busy person must never be signed out; an idle one is). It continues the ses |
| POST | `/api/auth/reset-password` | no session | Consume a reset token and set the new password. Enforces: • a per-address attempt limit (login_guard), before any work • JWT signature + type + expiry, and the  |
| GET | `/api/auth/session` | signed in | When this session ends (it slides: the app renews it while the person is working). |
| POST | `/api/auth/step-up` | signed in | Confirm it's you before changing sign-in factors: a code if you have an authenticator app, otherwise your password. Passkey-only accounts sign in with the passkey again instead. Returns a renewed token. |

## backups

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/backups/check` | admin | Recheck the reader and vault or one fixed backup source without advancing the collector heartbeat. |
| POST | `/api/backups/controls` | security operator, recent step-up | Acknowledge a finding, change thresholds or submit a confirmed development action. |
| POST | `/api/backups/export` | admin | Record a filtered export and return its CSV content. |
| GET | `/api/backups/logs` | admin | A descending page of dedicated backup journal entries. |
| GET | `/api/backups/overview` | admin | Stored protection readings, incident evidence and the latest 30 days of job history. |
| GET | `/api/backups/pulse` | admin | Small heartbeat and revision for visible consoles, with when each source was last read. |

## changes

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/changes` | no session |  |

## client-errors

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/client-errors` | no session |  |

## cover

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/cover/deadlines` | cover agent | Give cover's Cover deadlines, a page at a time (#1444): every cover the caller gave, the first to close first. The server finds and counts them. The desk's own  |
| GET | `/api/cover/declined-submissions` | cover agent | Pricing-agent-only. Returns the full vehicle payload for every submission this agent has previously swiped-to-decline. Used to power the "Declined" silo on the  |
| GET | `/api/cover/given/photos` | cover agent | The small photos of cars this agent gave a cover on, for the rows of their cover history on screen (#1444). |
| GET | `/api/cover/mine` | cover agent | List this pricing agent's covers that still stand (#461), newest first: open (`active`, or a legacy cover with no status) on a car whose deal is still open (cor |
| PUT | `/api/cover/preferences` | cover agent | Replace my picks. Empty means skipped or reset. Never accept a target user or dealership. |
| PATCH | `/api/cover/preferences/make` | cover agent | A feed action changes just one make. Never overwrite other choices with a stale client snapshot. |
| GET | `/api/cover/preferences/makes` | cover agent | Dealer-visible makes for setup, without the models or other vehicle picker fields. |
| GET | `/api/cover/received-batch` | signed in | Compact received offers for up to twelve cars on the dealer's Home worklist. |
| DELETE | `/api/cover/saved-cars/{sub_id}` | cover agent |  |
| PUT | `/api/cover/saved-cars/{sub_id}` | cover agent |  |
| GET | `/api/cover/saved-searches` | cover agent |  |
| POST | `/api/cover/saved-searches` | cover agent |  |
| DELETE | `/api/cover/saved-searches/{sid}` | cover agent |  |
| PATCH | `/api/cover/saved-searches/{sid}` | cover agent |  |
| GET | `/api/cover/submissions` | cover agent | List cars taking cover. `worklist=1` adds each car's view status for this account and acting dealership. With `worklist=1`, `personal=1` returns my picks and ra |
| GET | `/api/cover/submissions/{sub_id}` | cover agent |  |
| GET | `/api/cover/submissions/{sub_id}/cover-certificate.pdf` | signed in | Private certificate; the legacy URL is equally gated and never returns an original report. |
| DELETE | `/api/cover/submissions/{sub_id}/decline` | cover agent | Undo a decline (used by the client-side "Undo" toast after a swipe). Safe no-op if the decline was never persisted. |
| POST | `/api/cover/submissions/{sub_id}/decline` | cover agent | Pricing agent swipes-to-decline a submission → it no longer appears in their `available to cover` list. This is a personal filter — the submission remains fully |
| GET | `/api/cover/submissions/{sub_id}/history-arriving` | cover agent | Is the car's vehicle history still arriving (#838)? The small read an open Give cover page repeats while its Trust Report is held, instead of the whole detail.  |
| GET | `/api/cover/submissions/{sub_id}/trust-report.pdf` | signed in | Private certificate; the legacy URL is equally gated and never returns an original report. |
| GET | `/api/cover/thumbnails` | cover agent | Only live or standing cards still available to this agent. Sanitize as for inline lists. |
| PUT | `/api/cover/views/{sub_id}` | cover agent | Record an opened Give cover detail for this user and acting dealership. |

## dealer

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/dealer/home-analytics` | signed in | Dealer-only Home summary. The client cannot choose a dealership or supply a list of vehicle IDs. |
| GET | `/api/dealer/recent-submissions-ticker` | signed in | Cross-dealer recent-submissions feed for the dealer-home ticker. Other dealerships' entries are anonymous (no name, dealership or id): the feed shows market act |

## drafts

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/drafts` | signed in | The dealer's drafts, newest first, without their photos, disc or recon lines (#590): the lists show a label and a date, and opening a draft reads it whole. Trim |
| POST | `/api/drafts` | signed in | Save a whole draft, as apps from before checkpoints do. See _save. |
| POST | `/api/drafts/checkpoint` | signed in | A separate route so a server predating checkpoints can never store photo markers as data. The Idempotency-Key header numbers the save (core/save_runs), so one w |
| DELETE | `/api/drafts/{draft_id}` | signed in | Discard a draft. With `revision`, only as the app last knew it, or as its own saves with lost answers left it (core/save_runs, #1499). `created`: `draft_id` is  |
| GET | `/api/drafts/{draft_id}` | signed in | One draft, its data exactly as saved: photos (and the disc) rebuilt from the store, for the dealer who drafted it only. Every app reads it as before. |

## external-dealers

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/external-dealers` | signed in |  |
| POST | `/api/external-dealers` | signed in |  |
| PUT | `/api/external-dealers/{contact_id}` | signed in |  |

## helpdesk

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/helpdesk/agents` | signed in |  |
| POST | `/api/helpdesk/public` | no session |  |
| GET | `/api/helpdesk/staff` | admin |  |
| POST | `/api/helpdesk/staff` | admin |  |
| PUT | `/api/helpdesk/staff/{user_id}` | admin |  |
| GET | `/api/helpdesk/tickets` | signed in |  |
| POST | `/api/helpdesk/tickets` | signed in |  |
| GET | `/api/helpdesk/tickets/{tid}` | signed in |  |
| POST | `/api/helpdesk/tickets/{tid}` | signed in |  |
| GET | `/api/helpdesk/tickets/{tid}/attachments/{eid}` | signed in |  |
| POST | `/api/helpdesk/tickets/{tid}/issue` | signed in |  |
| POST | `/api/helpdesk/tickets/{tid}/link` | signed in |  |
| POST | `/api/helpdesk/tickets/{tid}/preview` | signed in |  |
| POST | `/api/helpdesk/tickets/{tid}/sync` | signed in |  |
| POST | `/api/helpdesk/tickets/{tid}/unlink` | signed in |  |
| GET | `/api/helpdesk/updates` | signed in |  |

## history

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/history` | signed in | Full submission history including archived records. |

## inspection

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/inspection/conditions` | signed in |  |
| GET | `/api/inspection/features` | signed in |  |
| PUT | `/api/inspection/learning` | signed in |  |
| POST | `/api/inspection/learning/suggestions` | signed in | One indexed, bounded read for all eligible observations. No list of private terms on the wire. |
| POST | `/api/inspection/photo/{slot}` | signed in |  |
| GET | `/api/inspection/preferences` | signed in | Read the active dealer's own development inspection preferences. |
| PATCH | `/api/inspection/preferences` | signed in | Change only the signed-in dealer's own Ava preferences in development. |
| POST | `/api/inspection/recordings` | signed in | Stage one completed recording for the signed-in dealer, in their selected dealership. |
| GET | `/api/inspection/recordings/{recording_id}` | signed in | The uploader only, including when the recording has been checkpointed in their private draft. |
| POST | `/api/inspection/voice` | signed in |  |
| POST | `/api/inspection/voice/ready` | signed in |  |
| POST | `/api/inspection/voice/video` | signed in |  |

## kredo

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/kredo/cartrust/callback` | signed webhook (HMAC, checked in the handler) | Webhook receiver for Kredo CarTrust PDF completions. |
| POST | `/api/kredo/cartrust/order` | signed in | Order a CarTrust PDF report for a submission. |
| GET | `/api/kredo/cartrust/pdf/{submission_id}` | signed in, or a download grant for this path | Stream the CarTrust PDF back to authorised callers. ``?certificate=1`` (admins only, #471): the certificate Kredo sends beside the report. |
| GET | `/api/kredo/cartrust/status/{submission_id}` | signed in | Poll the current CarTrust order status for a submission. |
| POST | `/api/kredo/tu-values` | signed in | A pre-submit lookup (#331) runs one at a time per person, dealership and car, so two identical requests (two tabs, a double tap) can't both pay: the second find |
| POST | `/api/kredo/vin-history` | signed in | Fetch (or return cached) Kredo VIN history. |

## live-listings

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/live-listings` | signed in | `year` (to `year_to`): the derivative's production years. `fuel` and `transmission` as the vehicle records them; they are normalised (Petrol, Diesel, Hybrid, El |
| GET | `/api/live-listings/details` | signed in | What the AutoTrader adverts at these links say about the car: previous owners, service history, last updated, the seller's note, and a warning when the note say |
| GET | `/api/live-listings/preferences` | signed in | The signed-in person's own choice for the listings (#1604). |
| PUT | `/api/live-listings/preferences` | signed in |  |

## my-dealership

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/my-dealership` | signed in | Return the currently-signed-in user's dealership record so the Profile screen can pre-fill the Company Invoice Details form. |
| PATCH | `/api/my-dealership` | signed in | Dealer self-serves updates to their own dealership's invoice details (banking, contact, website, notes). |
| GET | `/api/my-dealership/invoice-details.pdf` | signed in, or a download grant for this path | Generate a clean, UN-BRANDED PDF summarising the dealership's invoice-issuing details so the dealer can attach it to correspondence with suppliers / customers. |

## notifications

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/notifications/preferences` | signed in | The caller's notification choices. `preferences` has every catalogue key (its main switch: push, or email for an email-only item); `email` has the separate emai |
| PUT | `/api/notifications/preferences` | signed in | Change the caller's notification preferences: only the keys sent, each set on its own (review of #228), so two saves at once can't undo each other and stored ke |

## operations

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/operations/alerts/replay-failed` | security operator, recent step-up | Queue up to `limit` alerts that were given up on again (after the webhook is fixed), oldest first. Operator only, with a reason; recorded with who and why in th |
| GET | `/api/operations/billing/wall` | admin | One admin-only snapshot. The off state never opens the ledger or starts a billing job. |
| POST | `/api/operations/client-performance` | signed in | Accept bounded sampled client performance measurements without raw URLs or identifying fields. |
| GET | `/api/operations/database` | admin | Connections against the server limit, what is running and waiting, cache hit, deadlocks, the largest tables, replication, and size against the plan limit (OPS_D |
| POST | `/api/operations/diagnostics/{area}` | admin | Run a fixed, bounded check. Never accept a URL, command, query, or customer identifier. |
| GET | `/api/operations/edge` | admin | Read aggregate Worker measurements for the configured account and script only. |
| GET | `/api/operations/encryption` | admin | What is encrypted, checked from here: the database connection's TLS, keys present (never their values), and certificate expiry for the public hosts. At-rest enc |
| GET | `/api/operations/endpoints` | admin | Every API route seen in the window: rate, 4xx, 5xx, error rate, p50/p95/p99, last server error. With `key`, that route's per-minute series for the drill-down. |
| GET | `/api/operations/flows` | admin | Data flows: clients -> API (all routes) -> database, and API -> each outside provider it called. |
| GET | `/api/operations/history` | admin | Stored minutes for the last `hours` (up to 7 days), in at most ~360 buckets (core/operations_store.history). |
| GET | `/api/operations/incidents` | admin |  |
| POST | `/api/operations/incidents/acknowledge` | admin | An operations operator (an admin granted `security_operator`, the one operator model) says someone is on it, with a note; recorded with who and when, and shown  |
| POST | `/api/operations/incidents/assign` | security operator, recent step-up | Hand an open incident to an operator (yourself included). Shown in the incident's history; the latest assignment is its owner. The operator it goes to must be a |
| POST | `/api/operations/incidents/close-retired` | security operator, recent step-up | Retire the server that raised this incident (it has stopped reporting): closes everything it raised. |
| POST | `/api/operations/incidents/retire-stopped` | security operator, recent step-up | Retire the stopped servers the operator lists, closing all they raised (with the reason). |
| GET | `/api/operations/incidents/{incident_id}/actions` | admin |  |
| GET | `/api/operations/live` | no session |  |
| GET | `/api/operations/operator-actions/{action_id}` | admin | Whether an operator action (a replay, a retirement) committed, and its result: after a timeout, the answer instead of a guess. 404: it never happened, so trying |
| GET | `/api/operations/ownership` | admin |  |
| PATCH | `/api/operations/ownership` | security operator, recent step-up |  |
| POST | `/api/operations/ownership/orders/release` | security operator, recent step-up | The supplier has no such order: it failed, so the dealer may order again. Only an unconfirmed one. It keeps its reference, so a report that arrives for it after |
| POST | `/api/operations/ownership/reports/{report_id}/attach` | security operator, recent step-up | Put a kept report on the order it belongs to: only an order for the report's own VIN that still lacks its report. The order completes and is charged as by its o |
| POST | `/api/operations/ownership/reports/{report_id}/dismiss` | security operator, recent step-up | A kept report that belongs to no order here: taken off the list. Its record stays. |
| POST | `/api/operations/ownership/reports/{report_id}/put-back` | security operator, recent step-up | A report dismissed by mistake (#1614): on the list again, to attach or dismiss. Never one that was attached. |
| GET | `/api/operations/ownership/unresolved` | admin | The unconfirmed orders and the unmatched reports, each report with the orders for its VIN it may be put on, and the newest dismissed reports, which can be put b |
| GET | `/api/operations/panels` | admin | Red, amber or green for each panel this administrator may open. A panel that can't be read says so. |
| POST | `/api/operations/panels/test-alert` | admin | A test push and email to the caller only, at most once a minute. |
| POST | `/api/operations/queries/{pid}/stop` | security operator, recent step-up | cancel: stop the statement; its transaction rolls back and the connection stays. terminate: end the connection (for a session stuck idle in a transaction, or on |
| GET | `/api/operations/ready` | no session |  |
| GET | `/api/operations/remediation` | admin |  |
| GET | `/api/operations/running-costs` | admin |  |
| PUT | `/api/operations/running-costs` | security operator, recent step-up |  |
| GET | `/api/operations/scan-metrics` | admin | Success = any read (live, photo, upload, ocr); manual and cancelled are not. The median counts reads only. |
| GET | `/api/operations/security` | admin | Counts are exact. `events` is one page, newest first, ordered by (at, id) so findings with the same time are neither skipped nor repeated: pass `next_cursor` ba |
| POST | `/api/operations/security/addresses/{ip}/block` | admin | Refuse requests from an address that is not signed in, for 1 to 24 hours (#96). Signed-in people are never refused by address (lock the account instead). Privat |
| POST | `/api/operations/security/addresses/{ip}/release` | admin |  |
| POST | `/api/operations/security/approvals` | admin | A second operator's approval for one operator to take one action on one admin account, valid 10 minutes, used once, and bound to this session of the approver's  |
| POST | `/api/operations/security/events/{event_id}/close` | admin |  |
| POST | `/api/operations/security/users/{user_id}/{action}` | admin | lock: block the account until unlocked. unlock: clear a lock and any hold. release: clear a hold. sign-out: end every session now (the user signs in again, with |
| GET | `/api/operations/security/wall` | admin | A masked 15-minute wall or one frozen 24-hour replay. No live user directory or request bodies. |
| GET | `/api/operations/snapshot` | admin |  |
| GET | `/api/operations/status` | no session |  |
| POST | `/api/operations/switches/{name}` | security operator, recent step-up | Pull (engage) or release a kill switch. Pulling one already pulled, or releasing one not pulled, is refused (409) so two operators can't both believe they did i |
| GET | `/api/operations/thresholds` | admin |  |
| PATCH | `/api/operations/thresholds` | security operator, recent step-up | Changes only the measures named; null puts one back to its default. |
| GET | `/api/operations/thresholds/history` | admin | Read only the last ten threshold events, on explicit operator request. |
| GET | `/api/operations/topology` | admin | Every declared service (core.operations_catalogue) with its live or planned status, the edges between them, and the measured traffic on the API's outbound flows |

## outside-guest

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/outside-guest/` | no session |  |
| GET | `/api/outside-guest/fonts/antonio-latin.woff2` | no session |  |
| GET | `/api/outside-guest/fonts/schibsted-grotesk-latin.woff2` | no session |  |
| POST | `/api/outside-guest/{step}` | no session |  |

## outside-sales

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/outside-sales` | signed in | Outside transactions by sale month, or one buyer's lifetime history in this dealership. |

## partner

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/partner/v1/health` | no session |  |
| GET | `/api/partner/v1/usage/current-month` | partner key |  |
| GET | `/api/partner/v1/vin-lookup/{vin}` | partner key | Return factory-options data for the given VIN. |

## partner-api

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/partner-api/docs.pdf` | no session | Public — anyone with the URL can download the integration guide. |

## photo-uploads

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/photo-uploads` | signed in | One vehicle photo, uploaded as soon as the dealer takes or picks it (#565): the image bytes as the request body (not base64 in JSON). Processed once, off the ev |

## public

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/public/license-disk/decode` | no session (public valuation switched on) | Public shim around the private license-disc decoder. |
| POST | `/api/public/valuation` | no session (public valuation switched on) |  |
| GET | `/api/public/valuation/{reference}/pdf` | no session (public valuation switched on) | Tokenised, expiring PDF download used inside WhatsApp messages. |

## push

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/push/events/{event_id}` | signed in | The details behind a notification, for its recipient only: a notification delivered late, or to a phone now signed in as someone else, shows nothing (#37 RR-7). |
| POST | `/api/push/release` | no session | Logout from a device, without needing a session (which may have expired while the phone was offline): the device proves it is the one registered with the secret |
| GET | `/api/push/web-key` | no session | The VAPID public key a browser subscribes with (#178); null when web push is switched off. |

## recon

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/recon/actuals/{submission_id}` | signed in |  |
| DELETE | `/api/recon/actuals/{submission_id}/{index}` | signed in |  |
| PUT | `/api/recon/actuals/{submission_id}/{index}` | signed in |  |
| POST | `/api/recon/estimate` | signed in |  |
| PUT | `/api/recon/network` | signed in |  |
| POST | `/api/recon/photo` | signed in |  |
| GET | `/api/recon/rates` | signed in |  |
| POST | `/api/recon/rates` | signed in |  |
| DELETE | `/api/recon/rates/{rate_id}` | signed in |  |
| PUT | `/api/recon/rates/{rate_id}` | signed in |  |
| POST | `/api/recon/research` | signed in |  |
| POST | `/api/recon/status` | signed in | Only report whether this dealership still has a live claim in this set. |
| GET | `/api/recon/summary` | signed in |  |

## register-push

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/register-push` | signed in |  |

## rewards

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/rewards/me` | signed in (Rewards switched on) | Dealer's own rewards summary: balance, next threshold, ledger and redemption history. |
| POST | `/api/rewards/redeem` | signed in (Rewards switched on) | Dealer requests a voucher: status pending until an admin fulfils it (or rejects it, refunding the points). The request and its points debit are one transaction, |

## root

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/` | no session |  |
| GET | `/robots.txt` | no session |  |

## scan-events

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/scan-events` | signed in |  |

## scan-links

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/scan-links` | signed in |  |
| GET | `/api/scan-links/{link_id}` | signed in | For polling: the status only. The disc is handed out by take, once. |
| POST | `/api/scan-links/{link_id}/disc` | signed in |  |
| POST | `/api/scan-links/{link_id}/take` | signed in | The disc, to exactly one request: scanned -> consumed in one atomic update that clears it in the row. Also names the dealership the link is for, so the Submit i |

## share

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/share` | no session | The shared car's valuation details: public, read only, checked against the link and the live feed each time. |
| GET | `/api/share/photos/{digest}` | no session | One of the shared car's photos (the six a covering dealer sees, never the disc), while the link is live. |
| GET | `/api/share/status` | no session | Whether a link still works, and until when: the small read the open page repeats, never the whole car. |

## stats

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/stats/covers-30d` | signed in | Sum of TradeAPP Cover Prices given to dealers in the last 30 days. |
| GET | `/api/stats/deal-outcomes` | signed in | Roll-up of deal-tracking outcomes across the caller's visible submissions. Powers the Home-screen "Deal Outcomes" reporting tile. |
| GET | `/api/stats/deal-outcomes/list` | signed in | Full deal-outcomes report — the list of dealership submissions (last 90 days) that have a TradeAPP offer recorded, grouped by outcome bucket. Powers the "Deal O |
| POST | `/api/stats/deal-outcomes/page` | signed in | A page of one bucket of the report above, for the dealers' screen (#1444): the same cars, rows and figures, found and sorted by the server. `snapshot` skips the |

## stock

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/stock` | signed in | Return every stock item owned by the caller (or all, for admin). |
| GET | `/api/stock/export.csv` | signed in |  |
| PATCH | `/api/stock/{sid}` | signed in | Generic partial update — used by the inline target-price editor and the "edit details" modal.  Only managerial users on the owning dealership (and admins) can e |
| POST | `/api/stock/{sid}/mark-sold` | signed in | Record a sale and drop the vehicle from the stock list. |

## submissions

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/submissions` | signed in |  |
| GET | `/api/submissions/my` | signed in | The dealership's own current cars. `pictures=0` (#1444): rows say `thumbnail_pending`, and the app asks for the photos on screen (/submissions/photos). |
| GET | `/api/submissions/photos` | signed in | The small photos of a dealership's own cars on screen, for list rows sent without them (#1459). |
| POST | `/api/submissions/{sid}/transfer-to-stock` | signed in | Create a new stock item from a fully-valued submission. |
| POST | `/api/submissions/{sid}/untransfer-from-stock` | signed in | Reverse a transfer — deletes the stock item and unlocks the submission's My Offer price.  Sold items cannot be un-transferred. |
| GET | `/api/submissions/{sub_id}` | signed in |  |
| POST | `/api/submissions/{sub_id}/ad-blurb` | signed in |  |
| GET | `/api/submissions/{sub_id}/condition` | signed in | Load the current edit snapshot without fetching vehicle media or asking a supplier. |
| PATCH | `/api/submissions/{sub_id}/condition` | signed in | Save condition changes and their named audit entry in one transaction. |
| POST | `/api/submissions/{sub_id}/condition` | signed in | The recon, service history and condition of a car loaded "Vehicle unseen", now that its deal is done and the dealership has it (#1533). The same record is compl |
| GET | `/api/submissions/{sub_id}/covers` | signed in | List covers on a submission. Owners and admins can request activity=1 for submission-wide offer times. Visible to (a) the submission owner's dealership, (b) adm |
| POST | `/api/submissions/{sub_id}/covers` | cover agent | Place OR update a binding cover offer. |
| POST | `/api/submissions/{sub_id}/covers/{cover_id}/decline` | signed in | The car's owner declines one cover (owner, 7 December 2026, #442). Only the owning dealership (an admin can't decline for it, as an admin can't order its report |
| PATCH | `/api/submissions/{sub_id}/deal` | signed in | Deal-tracking updates. Accepts (any subset of):   { "dealer_offer_zar": int,       # dealer's own pre-purchase offer     "done": bool/null,             # Stage  |
| GET | `/api/submissions/{sub_id}/deal-log` | signed in |  |
| GET | `/api/submissions/{sub_id}/external-covers` | signed in |  |
| POST | `/api/submissions/{sub_id}/external-covers` | signed in |  |
| POST | `/api/submissions/{sub_id}/external-covers/{cover_id}` | signed in |  |
| PATCH | `/api/submissions/{sub_id}/identity` | signed in |  |
| PATCH | `/api/submissions/{sub_id}/license-disk` | signed in | Attach a licence-disc scan to an existing submission without creating a new billable valuation. |
| POST | `/api/submissions/{sub_id}/market-analysis` | signed in | On demand only (the dealer's Analyse or Refresh; nothing runs it on page open). A paid call: an estimate made in the last 10 minutes from the same fields is ret |
| GET | `/api/submissions/{sub_id}/market-values` | signed in | Only the car's market values, for the "Fetching" card's poll (#551): a few hundred bytes instead of the whole record every 3 s. get_submission's access check an |
| POST | `/api/submissions/{sub_id}/market-values/refresh` | signed in | Trigger a Kredo Vehicle Values fetch — but ONLY when we don't already hold a successful snapshot. |
| GET | `/api/submissions/{sub_id}/media` | signed in | A car page's photos (#513): the display copies of its photos and disc photo (core/photo_store), and the submitter's pictures (shown to every viewer, SD-7), with |
| GET | `/api/submissions/{sub_id}/outside-confirmation` | signed in |  |
| POST | `/api/submissions/{sub_id}/outside-confirmation` | signed in |  |
| GET | `/api/submissions/{sub_id}/panel-photos` | signed in | Private links to inspection photos, keyed by body panel, for the submitting dealership and admins. |
| GET | `/api/submissions/{sub_id}/people/{user_id}/photos/{digest}` | signed in, or a download grant for this path | A person's picture shown with a car (#585): its submitter's profile picture and cover photo (to every viewer of the car, SD-7), or the profile picture of a deal |
| GET | `/api/submissions/{sub_id}/photos/{digest}` | signed in, or a download grant for this path | One display copy (#546), for an <img> with a photo grant (/media signs the link). The same access check as the record, on every request; a cover agent from anot |
| GET | `/api/submissions/{sub_id}/reconditioning.pdf` | signed in, or a download grant for this path | Dealer-facing "Reconditioning Requirement Sheet" PDF. |
| POST | `/api/submissions/{sub_id}/reconditioning/{index}/supplier` | signed in | Attach (or detach) a supplier to a specific reconditioning line item on `sub_id`. Body: `{ "supplier_id": "..." }` to attach, or `{ "supplier_id": null }` to cl |
| GET | `/api/submissions/{sub_id}/recordings/{recording_id}` | signed in | Recheck the saved vehicle on every play, including archived vehicles in History. |
| GET | `/api/submissions/{sub_id}/reports` | signed in |  |
| POST | `/api/submissions/{sub_id}/reports` | signed in | Dealer orders a chargeable VIN report against a priced submission. |
| GET | `/api/submissions/{sub_id}/reports/{report_type}.pdf` | signed in, or a download grant for this path | Render a single VIN report as its own PDF (Lightstone / CarVertical styled). Useful when the dealer wants to keep a copy of the individual report — especially t |
| POST | `/api/submissions/{sub_id}/resubmit` | signed in |  |
| POST | `/api/submissions/{sub_id}/share` | signed in | A link to this car's valuation details, for the dealership that loaded it, while it is in the live feed. |
| GET | `/api/submissions/{sub_id}/trust-report/sections` | signed in | The Trust Report's reports for the car's own dealership: each one included, arriving, available or unavailable (with the reason). A status read: it never orders |
| POST | `/api/submissions/{sub_id}/trust-report/sections` | signed in | Order the picked reports for the car's Trust Report (#1479). A report the car already has is reused: no supplier call, charged once if it isn't in this Trust Re |
| POST | `/api/submissions/{sub_id}/tyre-estimate` | signed in | GPT-5.2 estimates the cost of replacing all four tyres in South Africa for this specific vehicle + rim size combo. Admin-triggered from the detail view; result  |
| GET | `/api/submissions/{sub_id}/valuation-dealer-file.pdf` | signed in, or a download grant for this path | The owning dealership's internal copy with all covers. Use include_offer=false to omit the purchase offer, include_covers=false to omit the TradeApp covers and  |
| GET | `/api/submissions/{sub_id}/valuation-with-offer.pdf` | signed in, or a download grant for this path | The owning dealership's customer copy with its saved purchase offer. leave_out: as valuation.pdf. |
| GET | `/api/submissions/{sub_id}/valuation.pdf` | signed in, or a download grant for this path | The owning dealership's Trust Report, including archived snapshots. Use leave_out to omit a report the car has: the PDF names it as left out. |
| POST | `/api/submissions/{sub_id}/vehicle-insights` | signed in | GPT-5.2 pulls together publicly-known recalls, common failure modes, and things a dealer would want to check on this specific make / model / year before buying  |

## suppliers

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/suppliers` | signed in | Return every active (non-soft-deleted) supplier for the caller's dealership, or with `deleted=true` the deleted ones, for a manager to restore. Available to any |
| POST | `/api/suppliers` | signed in |  |
| DELETE | `/api/suppliers/{sid}` | signed in | Soft-delete: sets `deleted_at`. Existing snapshots on submission reconditioning items keep the supplier's captured name / contact so the PDF still renders — but |
| PUT | `/api/suppliers/{sid}` | signed in |  |
| POST | `/api/suppliers/{sid}/restore` | signed in | Undo a delete: the supplier is back in the list and the dropdowns, as it was. |

## support

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/support/feedback` | signed in |  |

## trading-desk

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/trading-desk/access` | signed in |  |
| GET | `/api/trading-desk/deadlines` | signed in | The caller's covers at this dealership: those standing, or `all`. `pictures=0` as on Receiving, from /cover/given/photos. |
| POST | `/api/trading-desk/deadlines` | signed in | Cover deadlines a page at a time, as POST /cover/deadlines, for the covers given at this dealership (#1444). |
| GET | `/api/trading-desk/giving` | signed in | Cars waiting for the caller's cover and those they covered. `pictures=0` as on Receiving, from /cover/thumbnails. |
| GET | `/api/trading-desk/receiving` | signed in | The dealership's cars taking covers, latest activity first. `pictures=0` (#1444): rows say `thumbnail_pending`, and the app asks for the photos on screen (/subm |

## unregister-push

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/unregister-push` | signed in | Called on logout: stop sending this account's notifications to this device. Only removes the token if it is registered to the caller, so nobody can unsubscribe  |

## vehicle-page

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/vehicle-page` | signed in | Read a filtered page of My Valuations or History. Search terms belong in the body only. |

## vehicles

| Method | Path | Access | Summary |
|---|---|---|---|
| POST | `/api/vehicles/license-disk/decode` | signed in | The scanner's decode. A photo's decode is also measured (#261): a scan_events row with origin "server", the outcome, the barcode pass that read it, the time to  |
| GET | `/api/vehicles/options` | signed in | Progressive filter over the seeded Disk Drive-shaped vehicle spec DB. |
| POST | `/api/vehicles/vin-check` | signed in | What the VIN says differently from the car picked (#1044, core/vin_match): empty when it fits or can't tell. Reads the catalogue and the caller's own TransUnion |

## vin-reports

| Method | Path | Access | Summary |
|---|---|---|---|
| GET | `/api/vin-reports/available` | signed in |  |
| GET | `/api/vin-reports/makes` | signed in | Return a de-duplicated list of makes the platform knows about. |
| GET | `/api/vin-reports/mine` | signed in | List the caller's own VIN report orders (newest first). |
| POST | `/api/vin-reports/order` | signed in | Order a VIN-linked report. Failed vendor calls are stored as `status=failed`. |
| GET | `/api/vin-reports/request/{request_id}` | signed in | The caller's order for one press of Order (its request_id), made for it or answering it; 404 when the caller has none for it (yet), the same for another user's  |
| GET | `/api/vin-reports/{order_id}` | signed in |  |
| GET | `/api/vin-reports/{order_id}/pdf` | signed in, or a download grant for this path |  |
