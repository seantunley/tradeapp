# TradeApp — Regional dealer management & permissions

**Engineering design record · v1.0 · 9 December 2026**  
**Status:** implemented in stacked draft PRs; not merged or deployed. This is the repository-native edition of the illustrated architecture report (same design snapshot, Markdown and vector illustrations rather than the original PDF layout).

## 1. Design intent and scope

An additive read-only role and directory module preserving existing operational dealer, group-manager and admin rights. Regional Managers see their authorised live dealership network, minimal team information and aggregate performance. Administrators also see pending applications and established management tools.

| PR | Implementation |
|---|---|
| [#742](../../../../pull/742) | Permission foundation: dynamic scope, MFA policy, default-deny allowlist, transactional assignments, projected directory |
| [#745](../../../../pull/745) | Dealer Management Centre: applications, active, archived, hierarchy, search, filters and paging |
| [#748](../../../../pull/748) | Dedicated accounts, assignment UI, standalone regional workspace, scoped team view |
| [#751](../../../../pull/751) | Bounded 30/60/90-day network performance and comparisons |

Applicant approval, rejection and verification are deferred to issue [#724](../../../../issues/724). Raw regional submission/report detail is not enabled. Illustrations use fictitious data; they are code-grounded wireframes, not live screenshots.

## 2. System topology and data flow

![Logical deployment and data flow](regional-dealer-management-assets/01-system.svg)

The existing hosting stack is unchanged. Browser/PWA uses the web bundle; native and PWA API calls use the API path. The client controls presentation and debounced search, not authority. FastAPI authenticates requests and resolves tenancy; Neon PostgreSQL/docstore is authoritative for assignments, group memberships, dealership states, user session generation and submissions. Existing edge routing, origin protection, rate limiting and TLS follow the [hosted development baseline](hosted-development-2026-12-04.md). Railway Amsterdam and Neon Frankfurt are recorded there; current provider dashboard settings have not been independently verified. No new service, credential or infrastructure change is introduced.

## 3. Permission model

![Role hierarchy without inheritance](regional-dealer-management-assets/02-hierarchy.svg)

Administrative reach and operating authority are independent. Regional Managers do not inherit admin or dealer write rights. Scope is a union of assignments and may overlap between managers.

| Capability | Admin | Regional Manager | Group Manager | Dealer |
|---|---|---|---|---|
| Directory | All | Scoped live | Existing legacy rules | Existing legacy rules |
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
3. Resolve current assignments into live dealership IDs. View-all is default; an out-of-scope acting header is refused, while a valid one cannot narrow authority into an operational write.
4. Enforce exact method/path allowlist; reviewed directory, hierarchy, team and analytics reads and own-account security operations only.
5. Intersect filters with scope and project minimal fields; private/no-store response.

Business writes have additional protection through `owns(write=True)` and locked `recheck_reach()`. Regional users do not obtain download grants or a cached changes-feed audience. Password/MFA/passkey management is distinct from business writes. Public and independently authenticated routes retain their own checks. Assignment changes revoke sessions atomically. Group membership and dealership status are recomputed on the next authenticated request; in-flight reads and data already rendered cannot be recalled.

## 5. Persistence and assignment lifecycle

![Data model and scope union](regional-dealer-management-assets/04-scope.svg)

| Field (users collection) | Meaning / limit |
|---|---|
| role | `regional_manager` |
| managed_group_ids | Up to 50 groups, current memberships resolved dynamically |
| managed_dealership_ids | Up to 500 direct dealership IDs, validated live on assignment |
| managed_provinces | Up to nine existing South African provinces |
| session_gen / sessions_valid_from | Existing session revocation controls |

No separate region entity or permission database. Union group members, direct assignments and matching provinces, deduplicate, exclude suspended/archived/deleted dealerships. Scope ceiling 10,000 live IDs, explicit 503 on overflow.

Assignment transaction: lock selected groups in stable order, lock administrator and target user rows in sorted order, recheck admin and target role/state, validate group and dealership IDs, replace scope and revoke sessions, record the governance event within the transaction. Group deletion removes regional grants so a trash restore does not silently restore reach.

A dedicated account starts with zero scope. The API can convert an existing active dealer, removing previous group/manager/cover permissions; the UI intentionally does not offer conversion. Clearing scope retains the restricted role.

## 6. API contracts

All routes below are prefixed by `/api`.

| Method / path | Access and result |
|---|---|
| GET /admin/dealer-directory | Admin/regional: cursor page of dealership name, province, address, status, user counts and group badges |
| GET /admin/dealer-directory/hierarchy | Admin/regional: offset page of groups, dealership IDs intersected with regional scope |
| GET /admin/dealer-directory/team | Admin/regional: required dealership_id, name/job title/status/group flag; out-of-scope = 404 |
| GET /admin/dealer-directory/analytics | Admin/regional: aggregates, days = 30/60/90 |
| GET /admin/dealer-directory/applications | Admin only: new/pending/under_review application contact projection; no drafts or encrypted fields |
| GET /admin/regional-managers | Admin only: paginated regional accounts and assignments |
| POST /admin/regional-managers | Admin + recent step-up: create dedicated account with no scope |
| PUT /admin/users/{user_id}/regional-scope | Admin only: replace full scope; empty arrays revoke reach; end sessions |

Default page 50, max 100; `next_after` for directory, applications and team; `next_offset` for hierarchy and managers. Search escapes case-insensitive dealership-name regex; filters include province/group/status. Application search includes applicant name/email. Regional team output excludes email, phone, ID, banking and photos. Directory excludes banking fields. Auth capabilities are UI hints only.

403 disallowed action/role/acting scope; 404 out-of-scope team; 401 revoked session; 503 explicit service limit. Never fall back to unrestricted access. See [API reference](../../API_REFERENCE.md).

## 7. Admin Dealer Management Centre

![Illustrative admin directory](regional-dealer-management-assets/05-admin.svg)

| Area | Behaviour |
|---|---|
| Applications | Pending access requests; contact and province. Verification/activation remain separate (#724). |
| Active | Current dealerships including suspended-status filter; open selected dealership management. |
| Archived | Archived dealerships, existing account management/restore tools where supported. |
| Groups & hierarchy | Page through groups, filter by group, open regional assignments. |

The directory avoids eagerly loading the global legacy list. Established admin tools remain available with existing caps, and individual dealership drill-down narrows legacy queries to that dealership.

## 8. Regional workspace and account assignment

![Illustrative regional directory and assignment panel](regional-dealer-management-assets/06-workspace.svg)

Regional users have a standalone read-only layout on mobile/web, including app deep links; the admin cockpit and dealer tabs/write modals never mount. Applications, archived tab, invites, edits, toggles and management tools are absent. Team drill-down is separately projected. Push registration is skipped for the role. Standalone self-service factor-management UI is not yet included, although security APIs are allowed.

### Assign a Regional Manager

1. Sign in as admin: Dealers → Groups & hierarchy → Regional Manager assignments.
2. Choose New manager; enter unique work email, name and strong temporary password. Complete recent step-up if requested. New account has zero scope.
3. Select the account and assigned provinces, groups and/or individual dealerships. Review and confirm.
4. Manager signs in and completes MFA enrolment. Verify visible dealers and absence of operational controls.
5. Clear all assignments and confirm to revoke reach and end sessions while retaining read-only role.

## 9. Network performance

![Illustrative performance dashboard](regional-dealer-management-assets/07-analytics.svg)

Adjacent UTC submission cohorts of 30, 60 or 90 days. Live authorised dealerships only; current state rather than historical point-in-time reconstruction.

| Metric | Implemented definition |
|---|---|
| Submissions | Created in cohort, excluding draft/retracted/deleted |
| Priced | Row status is priced |
| Deals done / no deal | Recorded deal.done true / false |
| Sold | deal.done and deal.sold both true |
| Conversion | Done / (done + no deal); null if no recorded decisions |
| Average turnaround | Mean valid created-to-priced minutes on priced rows; null if no samples |
| Network activity | Current live dealership and active dealer-user counts; inactive = no current-cohort submissions; top 20 by submissions |

Metrics do not represent a ledger of sales during a date range. Batches can see concurrent changes. No raw vehicle/report details returned, no vendor lookups, paid reports or outcome sweeps.

## 10. Reliability and scalability

| Mechanism | Implementation |
|---|---|
| Scope | Recomputed per authenticated request, 10,000 live-ID ceiling, explicit failure; no cross-request cache |
| Directory/team | Default 50/max 100 page; ID cursor; page-local user counts and memberships |
| Hierarchy/managers | Max 100 rows; offset bounded at 100,000 |
| Analytics | Batches of 200 IDs; 50,000 combined-cohort rows then 503; top 20 result rows |
| Query indexes | Existing JSONB GIN equality lookups; ID sort indexes for users/dealerships/groups/access_requests, existing submission created_at/priced_at indexes; concurrent background builds |
| Client | 300 ms search debounce; request generations reject stale directory responses; refresh/load-more |
| Infrastructure | No new service or cross-session analytics cache |

**Remaining scale work:** benchmark scope unions, regex searches, membership lookups, cursor reads and analytics with EXPLAIN ANALYZE and realistic concurrent workloads. Page counts may still scan all users in a large dealership. Check index build completion. If needed, introduce indexed/materialised membership with a defined revocation contract; never cache authority without safe invalidation. For higher analytics volume use incremental per-dealership aggregates with tenant-safe invalidation/reconciliation rather than raising limits blindly. The directory group filter initially loads the first 100 groups; large networks need searchable/paged selection. Test mid-range mobile, accessibility and slow connections. No capacity or latency SLA has been measured.

## 11. Verification and rollout

| PR | Reviewed head | Reported CI |
|---|---|---|
| #742 | 2bcbf7f8c71564344cc59f6afb3d21b36d7117ed | 12/12 passed |
| #745 | 04c04becbec317372feacf64f23b8864bff0792b | 12/12 passed |
| #748 | c2ac349167b0e184d307b36178f9e815c4fb1c0a | 12/12 passed |
| #751 | 6c5b27ccab90700486f238198161dcfc4e487960 | 12/12 passed |

These are the historical inspected heads, not a live CI report for later commits.

| PostgreSQL regression test | Observed coverage |
|---|---|
| test_regional_managers.py | Union, paging, acting/role denial, masked data, read/write checks, empty scope and session revocation |
| test_dealer_directory.py | Application projection, role denial, scoped dealership/legacy reads |
| test_regional_workspace.py | Team scope, field minimisation, applications denial |
| test_regional_analytics.py | Scoped cohorts, recorded outcomes, turnaround, no mutation and ordinary dealer denied |

Before activation: independent security review of authenticated and independent-auth routes, MFA test policy, assignment locks/revocation races, no-store and sensitive projections. Verify actual browser/native routes, zero scope, scope removal, factor-management UI gap, failure/retry/logout and absence of admin components. Validate group-manager/admin regressions, legacy caps, p95/p99, DB load and index completion. Merge in sequence #742 → #745 → #748 → #751, retarget stacked bases after parents merge, re-run checks and deploy compatible API/frontend. Start with a dedicated test account. No production activation until review gates pass.

## 12. Sources, decisions and ownership

- [Primary module architecture](regional-permissions.md) and [hosted development topology](hosted-development-2026-12-04.md).
- `backend/core/tenancy.py`, `backend/core/auth.py`: scope, allowlist, session policy and write guards.
- `backend/routes/regional_managers.py`: assignments, directory and analytics.
- `backend/routes/dealer_groups.py`, `backend/query_indexes.py`: group cleanup and query performance.
- `mobile/src/features/admin-dealers/`: AdminDealersScreen, RegionalManagersPanel, RegionalTeam, RegionalAnalytics.
- `backend/tests_docstore/`: four regression files above; `API_REFERENCE.md` for API contracts.

Decisions: additive isolated role; existing provinces rather than a custom region collection; UI provisions dedicated accounts; application lifecycle #724 separate; raw report/submission access requires separate scope and sensitive-field review. Evidence: four PR metadata/file lists and final stacked head source inspected on 9 December 2026, and supplied permission brief. No independent load test, executed UI screenshot or deployment verification was performed. Maintain this record with future implementation changes.
