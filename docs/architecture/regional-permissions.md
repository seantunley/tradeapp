# Regional permission architecture (draft)

The existing admin and dealer/group-manager roles remain unchanged. Regional Manager is a separate read-only role, not an inherited admin. Tenancy resolves the union of assigned groups, direct dealership IDs and South African provinces in PostgreSQL for business reads. Only live dealerships qualify. Session restoration returns the count. Empty scope means zero, never all. The retained historical home dealership does not grant access. No cross-request scope cache or new service. Scope is bounded at 10,000 live dealerships (explicit failure, no silent truncation); 50 groups and 500 direct assignments per account. Directory endpoints use minimal projections, server-side filters and bounded pages. Groups use offset paging; dealership directory uses ID cursor. No bank details, identity numbers, credentials or cross-scope user information in directory responses.

Security: MFA/passkey requirement, default-deny request allowlist, no acting dealership writes, deny in owns(write=True) and locked recheck_reach. Own-account authentication/factor operations are separate from business writes. Admin assignments lock relevant groups and user rows, recheck the administrator, audit and revoke sessions atomically. Group deletion clears regional grants to prevent restoration by trash recovery. Empty assignment retains the restricted role; it does not restore write access. Group membership changes take effect on the next request; already rendered data cannot be recalled. No regional changes-feed cache or download grants. Regional applications remain admin-only because applicants do not have verified dealership ownership.

Administrators replace assignments on dedicated regional accounts through `PUT /api/admin/users/{user_id}/regional-scope`. Send the current `scope_version` (zero initially) with the group, dealership and province lists. A recent passkey or authenticator check is required. A stale version returns 409. Empty lists revoke reach. Each write audits the change and ends sessions. Group deletion also advances the version. Operational dealer accounts retain their original role.

Before deployment, verify account recovery, the permission matrix, real device navigation and query latency under concurrent load. Review any expansion of the regional allowlist for dealership scope and sensitive fields.

## Dealer management centre
Directory pages use ID cursors, 50 rows per request (max 100), server-side name/province/group/status filters and page-local user counts computed by PostgreSQL. Name searches use literal substrings, with optional trigram indexes when pg_trgm is already available. Archived users and archived dealerships have separate tabs. The group picker uses the paginated searchable hierarchy. Applications are an admin-only separate projection of pending access requests (never draft tokens or encrypted fields). Approval remains the separately reviewed workflow (#724); no automatic activation. Admins can open the established management tools and individual dealership write modals; the per-dealership drill-down limits account reads to the selected dealership while preserving lifetime submission counts for removal decisions. The global legacy tool remains available for continuity, with its existing caps. No regional user ever mounts write modals. Native and web share the directory and route regional accounts to a dedicated workspace.


## Dedicated regional workspace and provisioning
Use Dealers → Groups & hierarchy → Regional Manager assignments. After recent strong authentication, the administrator invites a dedicated account by email. The one-time link expires after 30 minutes and uses the existing password setup page. Email delivery failure leaves an account with no assigned dealerships. Password recovery can issue a new link. First sign-in requires MFA. Administrators preview the distinct live dealership count before replacing assignments. Membership can change between preview and confirmation.

The regional workspace offers a scoped team list, password change, passkey and authenticator settings and a command to end all sessions. It skips push registration. Team records exclude contact details and identity numbers. A regional session cannot open the admin cockpit or dealer write tools.

## Regional network analytics

Admins and regional managers can read `GET /api/admin/dealer-directory/analytics`. PostgreSQL resolves the live network, counts active users, compares adjacent 30, 60 or 90 day UTC submission cohorts and selects up to 20 active dealerships in one statement. The report excludes drafts, retractions and deleted records. Decisions use the latest recorded state. It never runs the outcome sweep or returns individual vehicle records. The response is private and uncached.

## Illustrated design record

See [Regional dealer management and permissions](regional-dealer-management-v1.md) for the permission model, setup steps, metrics and rollout checks.
