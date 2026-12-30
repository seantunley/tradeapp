# Regional permission architecture (draft)

Each reporting assignment is anchored to one live group. A dedicated Regional Manager belongs to its office and has read-only access. An existing dealer must belong to a dealership in that group. The reporting identity is created only for reviewed directory and analytics reads. Operational actions still use the original dealership and operational group permissions. Both kinds of reader follow the privileged MFA policy.

```mermaid
flowchart LR
  A[Reporting reader] --> B{Assigned group and valid home?}
  B -->|No| X[Empty scope]
  B -->|Yes| C[Live group members]
  C --> D{Mode}
  D -->|Off| X
  D -->|Group| E[Read only]
  D -->|Province| F[Matching provinces plus named exceptions]
  D -->|Direct| G[Named dealerships]
  F --> E
  G --> E
```

The [query](../../backend/core/regional.py) checks current group membership and live status on each read. Legacy unbound grants have no effect. The directory uses minimal projections and bounded pages, with a service limit of 10,000 dealerships.

Security: MFA/passkey requirement, default-deny request allowlist, no acting dealership writes, deny in owns(write=True) and locked recheck_reach. Own-account authentication/factor operations are separate from business writes. Admin assignments lock relevant groups and user rows, recheck the administrator, audit and revoke sessions atomically. Group deletion clears regional grants to prevent restoration by trash recovery. Empty assignment retains the restricted role; it does not restore write access. Group membership changes take effect on the next request; already rendered data cannot be recalled. No regional changes-feed cache or download grants. Regional applications remain admin-only because applicants do not have verified dealership ownership.

Administrators replace assignments on eligible users through `PUT /api/admin/users/{user_id}/regional-scope`. Send the current `scope_version` (zero initially) with group_id, mode (none, group, province or direct), dealership_ids and provinces. The group allows up to 200 members. A recent passkey or authenticator check is required. A stale version returns 409. Mode none revokes reach. Each write audits the change and ends sessions. Group deletion also advances the version. Operational dealer accounts retain their original role.

Before deployment, verify account recovery, the permission matrix, real device navigation and query latency under concurrent load. Review any expansion of the regional allowlist for dealership scope and sensitive fields.

Only new direct grants require live dealerships. A suspended dealership can remain assigned while unrelated grants change. It grants no access until reactivated. Checking the difference avoids loading every retained dealership on each save. Regional sessions can renew while the user works and record the actor on refusals and sign-out.

## Removing dealerships from a group

The [group editor API](../../backend/routes/dealer_groups.py) counts distinct reporting accounts, including users based at the departing branch and group, province and direct readers. The count includes assigned users who are suspended or awaiting invitation. Confirmation rechecks membership, affected identities and assignment versions under the group lock. The transaction records account IDs in batches of 200 to fit the audit sanitiser. Reinstating the dealership allows dynamic group and province rules to match again. Home reporting and removed direct grants require explicit reassignment.

```mermaid
flowchart LR
  Preview --> Count[Distinct affected accounts]
  Count --> Confirm{Confirm removal?}
  Confirm -->|No| Stop[Keep membership]
  Confirm -->|Yes| Lock[Recheck under group lock]
  Lock -->|Changed| Preview
  Lock -->|Unchanged| Commit[Commit membership, reporting and audit together]
```

## Dealer management centre
Directory pages use name and ID cursors, 50 rows per request (max 100), server-side name/province/group/status filters and page-local user counts computed by PostgreSQL. Name searches use literal substrings, with optional trigram indexes when pg_trgm is already available. Archived users and archived dealerships have separate tabs. The group picker uses the paginated searchable hierarchy. Applications are an admin-only separate projection of pending access requests (never draft tokens or encrypted fields). Approval remains the separately reviewed workflow (#724); no automatic activation. Admins can open the established management tools and individual dealership write modals; the per-dealership drill-down limits account reads to the selected dealership while preserving lifetime submission counts for removal decisions. The global legacy tool remains available for continuity, with its existing caps. No regional user ever mounts write modals. Native and web share the new directory; regional sign-in opens a dedicated workspace.


## Dedicated regional workspace and provisioning
Open Accounts, choose a dealer group, then Add person and Invite regional manager. Open a group office account's row to update it; for a dealer, open their row and choose Change under Regional reporting. After recent strong authentication, the administrator invites a dedicated account by email. The one-time link expires after 30 minutes and uses the existing password setup page. Email delivery failure leaves an account with no assigned dealerships. Send the link again, or password recovery, issues a new link. First sign-in requires MFA. Administrators preview the distinct live dealership count before replacing assignments. Membership can change between preview and confirmation.

The regional workspace offers a scoped team list, password change, passkey and authenticator settings and a command to end all sessions. It skips push registration. Former staff remain visible with their names, job titles and archived status. Team records exclude group identifiers, contact details and identity numbers. A regional session cannot open the admin cockpit or dealer write tools.

## Accounts: people by dealership

Edit details on a regional manager's page corrects their name and mobile number (#1610). Change sign-in email corrects the address they sign in with (#1611): it needs a recent passkey or code, ends their sessions and stops password links already sent to the old address. An address that another account has, an archived one included, is refused. While the manager hasn't set a password, Send the link again emails the invitation once more with a new link; the earlier link stops working. At most three links go to one address in an hour, forgotten-password links included. Reset two-factor removes the manager's passkeys and authenticator app after a lost phone.

Cockpit > [Accounts](../../mobile/src/features/admin-users/AdminUsersScreen.tsx) (#1081, 15 Dec 2026) replaces the separate Dealers and Users & permissions screens. Its first tab, Dealer network, starts with a searchable organisation list. Select a group for its office and branches, an independent dealership for its own people, or an individual branch to include active external reporting readers. With a group open, people are grouped by dealership. A selected dealership shows its on and off switch, Edit dealership details and Add person. New dealership, Dealer groups and Find a person are on the same page. Find a person searches dealer and regional accounts by name or email without requiring a group selection. It shows missing and deleted homes without offering a write to a missing dealership. The second tab, Admins and platform users, holds the platform admins with their protected security operator controls, and the signed-in admin's own password, passkeys and authenticator app. The third and fourth tabs (#1290, 17 Dec 2026) are Applications, the pending access requests, and Performance, the network's valuations and outcomes; each reads only while it is open. Unassigned regional accounts can be attached to one group office. Suspensions cancel pending invitations and revoke sessions. Restoration retains the prior assignment.

Opening a dealer opens their [person page](../../mobile/src/features/admin-users/PersonPage.tsx), the one place for everything about them: details and photos, Manager and Give Cover, password reset, two-factor reset, suspend or allow sign-in, archive, restore or remove, and a summary of regional reporting with a Change button. Permissions, a new sign-in email and both resets need the admin's own sign-in check from the last 10 minutes (#1459; the two-factor reset already did). The page reads that one person (`GET /api/admin/dealers/{id}/summary`, #1086) once when it opens and after each change, so a person in a large dealership can always be managed. The old dealer management cards are no longer reachable from the cockpit.

The [access editor](../../mobile/src/features/admin-dealers/RegionalManagersPanel.tsx) edits regional reporting only; a dealer's day-to-day permissions are on their person page, so each is changed in one place. It previews live branches and all reasons for each. Leaving the editor warns about unsaved changes. Saving compares the version, writes the change and ends sessions. Group office invitations start with reporting off. Dealer readers open Regional reporting from Profile in the dealer layout. A first reporting grant for a standard dealer explains two-factor sign-in and the 30-minute idle limit. The existing operational group manager capability remains separate.

```mermaid
flowchart LR
  A[Accounts] --> B[Admins and platform users]
  A --> C[Dealer network]
  C --> D[Group office]
  C --> E[Dealership]
  E --> P[Person page]
  P --> G[Details, sign-in, Manager and Give Cover]
  D --> F[Read-only reporting within group]
  P -->|Group member| F
  F --> H[Preview live dealerships]
  H --> I[Confirm and verify]
```

## Regional network analytics

Admins, regional managers and authorised dealer readers can read `GET /api/admin/dealer-directory/analytics`. PostgreSQL resolves the live network, counts active users, compares adjacent 30, 60 or 90 day UTC submission cohorts and selects up to 20 active dealerships in one statement. The report excludes drafts, retractions and deleted records. Decisions use the latest recorded state and exclude automatic expiries. Valuations without a dealership have no authorised network and are excluded. It never runs the outcome sweep or returns individual vehicle records. The response is private and uncached. Dealers open Performance inside Profile. Both layouts share the same period selector values, metric definitions and request cancellation. An ASGI disconnect cancels the queued or running report and releases the per-process lock. The [middleware test](../../backend/tests_docstore/test_regional_analytics.py) disconnects during an asyncpg query.

## Illustrated design record

See [Regional dealer management and permissions](regional-dealer-management-v1.md) for the permission model, setup steps, metrics and rollout checks.
