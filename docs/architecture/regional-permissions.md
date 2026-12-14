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

Open gates: review every added endpoint, real PostgreSQL regression tests and access-matrix coverage, validate indexes and realistic dataset performance, dedicated account provisioning/reversion policy, client integration, analytics and approved applicant-review lifecycle. Do not extend the allowlist to legacy broad reads without a new scope and sensitive-field review.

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
Directory pages use name and ID cursors, 50 rows per request (max 100), server-side name/province/group/status filters and page-local user counts computed by PostgreSQL. Name searches use literal substrings, with optional trigram indexes when pg_trgm is already available. Archived users and archived dealerships have separate tabs. The group picker uses the paginated searchable hierarchy. Applications are an admin-only separate projection of pending access requests (never draft tokens or encrypted fields). Approval remains the separately reviewed workflow (#724); no automatic activation. Admins can open the established management tools and individual dealership write modals; the per-dealership drill-down limits account reads to the selected dealership while preserving lifetime submission counts for removal decisions. The global legacy tool remains available for continuity, with its existing caps. No regional user ever mounts write modals. Native and web share the new directory; regional login routing follows in the next PR.
