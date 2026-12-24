# TradeApp — Regional dealer management & permissions

**Engineering design record · v1.1 · 13 December 2026**

These draft changes span four stacked pull requests. The diagrams show the original design studies. The contracts and workflow below reflect the revised implementation.

## 1. Design intent and scope

An additive read-only role and directory module preserving existing operational dealer, group-manager and admin rights. Regional Managers see their authorised live dealership network, minimal team information and aggregate performance. Administrators also see pending applications and established management tools.

| PR | Implementation |
|---|---|
| [#742](https://github.com/seantunley/tradeapp/pull/742) | Permission foundation: dynamic scope, MFA policy, default-deny allowlist, transactional assignments, projected directory |
| [#745](https://github.com/seantunley/tradeapp/pull/745) | Dealer Management Centre: applications, active, archived, hierarchy, search, filters and paging |
| [#748](https://github.com/seantunley/tradeapp/pull/748) | Dedicated accounts, assignment UI, standalone regional workspace, scoped team view |
| [#751](https://github.com/seantunley/tradeapp/pull/751) | Bounded 30/60/90-day network performance and comparisons |

Applicant approval, rejection and verification are deferred to issue [#724](https://github.com/seantunley/tradeapp/issues/724). Raw regional submission/report detail is not enabled. Illustrations use fictitious data; they are code-grounded wireframes, not live screenshots.

## 2. System topology and data flow

![Logical deployment and data flow](regional-dealer-management-assets/01-system.svg)

The existing hosting stack is unchanged. Browser/PWA uses the web bundle; native and PWA API calls use the API path. The client controls presentation and debounced search, not authority. FastAPI authenticates requests and resolves tenancy; Neon PostgreSQL/docstore is authoritative for assignments, group memberships, dealership states, user session generation and submissions. Existing edge routing, origin protection, rate limiting and TLS follow the [hosted development baseline](hosted-development-2026-12-04.md). Railway Amsterdam and Neon Frankfurt are recorded there; current provider dashboard settings have not been independently verified. No new service, credential or infrastructure change is introduced.

## 3. Permission model

![Role hierarchy without inheritance](regional-dealer-management-assets/02-hierarchy.svg)

Administrative reach and operating authority are independent. Regional Managers do not inherit admin or dealer write rights. Each assignment is limited to one dealer group. Operational accounts retain their role when granted additional read-only reporting.

| Capability | Admin | Regional Manager | Group Manager | Dealer |
|---|---|---|---|---|
| Directory | All | Scoped live | Assigned reporting only | Assigned reporting only |
| Business writes | Existing | Denied | Chosen dealership, existing rules | Own, existing rules |
| Hierarchy changes | Yes | No | No | No |
| Pending applications | Yes | No | No | No |
| Network performance module | All live | Scoped live | No | No |
| Raw submissions/reports | Existing | Not enabled | Existing | Existing |

The new directory endpoints accept admin or regional roles. Existing legacy permissions and admin vehicle-submission behaviour remain unchanged. Scope `None` is unrestricted for admin only; an empty regional set means zero dealerships. Historical home dealership IDs are not regional grants.

## 4. Authentication, authorisation and revocation

![Request authorisation flow](regional-dealer-management-assets/03-request.svg)

1. Validate signature, expiry, account state, session generation and password binding.
2. Enforce the existing privileged sign-in policy (MFA/passkey; test-mode policy requires review).
3. Resolve live assignments for the requested operation. Startup returns the dealership count. Directory reads use scoped IDs and reports resolve scope inside their SQL statement. Acting headers cannot confer write access.
4. Enforce exact method/path allowlist; reviewed directory, hierarchy, team and analytics reads and own-account security operations only.
5. Intersect filters with scope and project minimal fields; private/no-store response.

Business writes have additional protection through `owns(write=True)` and locked `recheck_reach()`. Regional users do not obtain download grants or a cached changes-feed audience. Password/MFA/passkey management is distinct from business writes. Public and independently authenticated routes retain their own checks. Assignment changes revoke sessions atomically. Group membership and dealership status are recomputed on the next authenticated request; in-flight reads and data already rendered cannot be recalled.

## 5. Persistence and assignment lifecycle

[Current reporting flow and access editor](regional-permissions.md). The original global province design has been retired.

| Field (users collection) | Meaning / limit |
|---|---|
| role | `regional_manager` |
| reporting_group_id | One current group, independent of operational group membership |
| reporting_mode | none, group, province or direct |
| managed_dealership_ids | Up to 200 direct dealership IDs, validated live on assignment |
| managed_provinces | Up to nine existing South African provinces |
| scope_version | Incremented when replacing grants or removing a deleted group. A stale edit returns HTTP 409. |
| session_gen / sessions_valid_from | Existing session revocation controls |

Intersect live group members with the selected provinces and named exceptions. Entire group includes every live member. Direct includes only named members. An absent group or off mode grants nothing. The service ceiling is 10,000 live IDs.

Assignment transaction: lock selected groups in stable order, lock administrator and target user rows in sorted order, recheck admin and target role/state, validate group and dealership IDs, replace scope and revoke sessions, record the governance event within the transaction. Group deletion removes regional grants so a trash restore does not silently restore reach.

Administrators can assign a dedicated regional account or a dealer based in the same group. Existing dealer accounts retain their operational role. A new account starts with zero scope, and clearing scope retains the restricted role.

## 6. API contracts

All routes below are prefixed by `/api`.

| Method / path | Access and result |
|---|---|
| GET /admin/access-network | Admin only. Search group and branch names or select unassigned regional users. |
| GET /admin/people | Admin only. Select a group or independent dealership, filter by branch, search and sort a page of users. |
| PUT /admin/regional-managers/{user_id}/status | Admin with recent strong authentication. Suspend or restore an account. |
| GET /admin/dealer-directory | Admin/regional: cursor page of dealership name, province, status, user counts and group badges |
| GET /admin/dealer-directory/hierarchy | Admin/regional: offset page of groups, dealership IDs intersected with regional scope |
| GET /admin/dealer-directory/team | Admin/regional: required dealership_id, name, job title and status; out-of-scope = 404 |
| GET /admin/dealer-directory/analytics | Admin/regional: aggregates, days = 30/60/90 |
| GET /admin/dealer-directory/cars | Regional managers only: a page of an assigned dealership's cars for 30, 60 or 90 days, by outcome (#1054) |
| GET /admin/dealer-directory/car-photos | Regional managers only: the small photos of 12 cars at most, in assigned dealerships (#1444) |
| GET /admin/dealer-directory/car | Regional managers only: one car of an assigned dealership, view only, with its covers; recorded in the audit trail (#1054) |
| GET /admin/dealer-directory/applications | Admin only: new/pending/under_review application contact projection; no drafts or encrypted fields |
| GET /admin/regional-managers | Admin only: paginated regional accounts and assignments |
| POST /admin/regional-managers | Admin + recent step-up: create a dedicated group office account with reporting off |
| POST /admin/regional-managers/preview | Admin. Count distinct live dealerships in the proposed assignment. |
| PUT /admin/users/{user_id}/regional-scope | Admin with recent strong authentication. Require the current scope_version, replace grants and end sessions. |
| POST /auth/regional-sign-out | Regional Manager. End all own sessions. |

Default page 50, max 100; `next_after` for directory, applications and team; `next_offset` for hierarchy and managers. Dealership search treats user input as literal text and ignores case; filters include province/group/status. Application search includes applicant name/email. Regional team output excludes email, phone, ID, banking and photos. Directory excludes banking fields. Auth capabilities are UI hints only.

403 disallowed action/role/acting scope; 404 out-of-scope team; 401 revoked session; 503 explicit service limit. Never fall back to unrestricted access. See [API reference](../../API_REFERENCE.md).

## 7. Admin Dealer Management Centre

![Illustrative admin directory](regional-dealer-management-assets/05-admin.svg)

| Area | Behaviour |
|---|---|
| Applications | Pending access requests; contact and province. Verification/activation remain separate (#724). |
| Active | Current dealerships including suspended-status filter; open selected dealership management. |
| Archived | Separate views for archived dealerships and dealerships with archived users. User removal checks submission history across dealerships. |
| Dealer groups | Find a group and filter the dealership directory. |

Today (#1081, 15 Dec 2026) admins reach all of this from Cockpit > Accounts instead: the dealer network tree, Applications, New dealership, Dealer groups and Performance are on one page, and each person has one page with every action. The directory above remains the regional managers' read-only view until their own workspace replaces it (#1048).

## 8. Regional workspace and account assignment

The current [Accounts view](../../mobile/src/features/admin-users/AdminUsersScreen.tsx) groups people by their home dealership or group office. On short displays the admin menu scrolls independently of the bottom account controls.

Regional users have a standalone read-only [workspace](../../mobile/src/redesign/regional/RegionalWorkspace.tsx) in the dealer design on mobile/web, including app deep links: Overview, Security and Sign out (#972). The admin cockpit and dealer tabs/write modals never mount. Applications, archived tab, invites, edits, toggles and management tools are absent. Team drill-down is separately projected. Push registration is skipped for the role. Account security includes password changes, authenticator and passkey settings and sign-out across sessions.

### Assign a Regional Manager

1. In Accounts, select the group. Choose Add person then Invite regional manager for a separate office login. For a dealership user, open their row, choose Change under Regional reporting and continue to step 3.
2. Enter a unique work email and name and complete the strong authentication prompt. The new account has zero scope. Its one-time password setup link expires after 30 minutes.
3. Choose By province, Specific dealerships or Entire group. Only members of this group qualify. Preview the live dealership count and confirm the assignments. If the version changed, reload and review the new grants before retrying.
4. The manager sets a password and completes MFA. Check the visible network and account controls.
5. Select Off and confirm to remove reporting and end sessions. This preserves the account and any operational dealer rights.

## 9. Network performance

![Illustrative performance dashboard](regional-dealer-management-assets/07-analytics.svg)

Adjacent UTC valuation periods of 30, 60 or 90 days. Live authorised dealerships only; current state rather than historical point-in-time reconstruction.

| Metric | Implemented definition |
|---|---|
| Submissions | Created in cohort, excluding draft/retracted/deleted |
| With a trade value | price has a value |
| Deals done / no deal | Recorded deal.done true / false |
| No outcome recorded | Includes unanswered valuations even when marked as expired |
| Conversion | Completed deals divided by explicit decisions. Excludes automatic expiries. Null if nobody answered. |
| Network activity | Current live dealership and active dealer-user counts; inactive = no current-cohort submissions; dealerships ranked by submissions: the top 20 for administrators, every one with activity (200 at most, the size of a dealer group) for regional reporting |

Metrics do not represent a ledger of sales during a date range. One statement uses one database snapshot for counts, cohorts and rankings. No raw vehicle/report details returned, no vendor lookups, paid reports or outcome sweeps.

Regional managers can open the cars behind these numbers, view only (#1054). Dealers with reporting cannot. The access rules are in the [tenancy reference](tenancy-architecture.md).

## 10. Reliability and scalability

| Mechanism | Implementation |
|---|---|
| Scope | Recomputed per authenticated request, 10,000 live-ID ceiling, explicit failure; no cross-request cache |
| Directory/team | Default 50/max 100 page; Name and ID cursor for dealerships, ID for team. Page-local user counts and memberships |
| Hierarchy/managers | Max 100 rows; offset bounded at 100,000 |
| Analytics | Scoped PostgreSQL aggregation over both full cohorts. At most two totals and 20 dealership rows reach the API. |
| Query indexes | Existing JSONB GIN equality lookups; ID sort indexes for users/dealerships/groups/access_requests, effective valuation date and dealership with date indexes; concurrent background builds |
| Client | 300 ms search debounce; request generations reject stale directory responses; refresh/load-more |
| Infrastructure | No new service or cross-session analytics cache |

Before rollout, measure read latency and pool waits under expected concurrency, check index build completion and compare small assignments with fleet-wide reads. A 90-day comparison can cover 180 days of submissions. If that exceeds the latency budget, evaluate per-dealership daily totals with reconciliation for edits, retractions and deletions. Always resolve current access before returning totals.

## 11. Verification and rollout

Use the checks on each current branch head for release decisions.

| PostgreSQL regression test | Observed coverage |
|---|---|
| test_regional_managers.py | Union, paging, acting/role denial, masked data, read/write checks, empty scope and session revocation |
| test_dealer_directory.py | Application projection, role denial, scoped dealership/legacy reads |
| test_regional_workspace.py | Team scope, field minimisation, applications denial |
| test_regional_analytics.py | Scoped cohorts, recorded outcomes, time boundaries, empty grants, 50,001 rows, the administrator's top 20, the whole group for regional reporting and dealer denial |
| test_regional_cars.py | Cars agree with the report, allowlisted fields, photo links and their end when scope is lost, other dealerships, and every car address refused |

Before activation: independent security review of authenticated and independent-auth routes, MFA test policy, assignment locks/revocation races, no-store and sensitive projections. Verify actual browser/native routes, zero scope, scope removal, factor management, failure/retry/logout and absence of admin components. Validate group-manager/admin regressions, legacy caps, p95/p99, DB load and index completion. Merge in sequence #742 → #745 → #748 → #751, retarget stacked bases after parents merge, re-run checks and deploy compatible API/frontend. Start with a dedicated test account. No production activation until review gates pass.

## 12. Sources, decisions and ownership

- [Primary module architecture](regional-permissions.md) and [hosted development topology](hosted-development-2026-12-04.md).
- `backend/core/tenancy.py`, `backend/core/auth.py`: scope, allowlist, session policy and write guards.
- `backend/routes/regional_managers.py`: assignments, directory and analytics.
- `backend/routes/regional_cars.py`: a dealership's cars for regional managers, view only.
- `backend/routes/dealer_groups.py`, `backend/query_indexes.py`: group cleanup and query performance.
- `mobile/src/features/admin-dealers/`: RegionalManagersPanel, opened from Cockpit > Accounts (administrators), and RegionalAnalytics, the Accounts Performance tab (#1290). The old dealer management screen was removed in #1081.
- `mobile/src/redesign/regional/`: the Overview for dealers with reporting and for regional managers, and the cars for regional managers.
- `backend/tests_docstore/`: the regression files above; `API_REFERENCE.md` for API contracts.

The role uses existing provinces, live group membership and dedicated accounts. Keep application decisions separate from assignment changes. Any later access to raw submissions and reports requires review of scope and sensitive fields.
