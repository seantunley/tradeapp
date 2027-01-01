# Permissions and tenancy

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Give Cover vehicle details (#1454)

Opening a vehicle in [the phone's list](../../mobile/src/redesign/give/GiveMobile.tsx) belongs to one sign-in generation, acting dealership and preference scope. Changing the scope discards the editor and cancels the detail request. The [server](../../backend/routes/cover.py) rejects stock within the caller's dealership scope and selects only an offer bound to that caller and vehicle. A list revision grants no rights across dealerships.

## Dealer repair research (#1414)

The [recon handler](../../backend/routes/recon.py) requires one active dealership for estimates and status checks. The authenticated session determines the scope even when a request contains claim identifiers. Every status query filters by dealership, pending state and expiry. Missing, expired, completed and other dealerships' claims all return the same negative response. Reviewers can exercise this boundary in [the request tests](../../backend/tests_docstore/test_read_budget.py).

## Scope resolution

### Switching dealerships during a Home load (#914)

A manager's session digest can cover several dealerships. `mobile/src/redesign/useScopedLoad.ts` pairs it with user, acting dealership and question. The screen holds one result. Publishing a partial result clears the previous refresh marker before the preview can replace it. If B replaces A and is then cancelled, A loads again even when both digests match. An aborted B completion cannot publish rows or mark them reusable. See `mobile/__tests__/reloadGate.test.tsx`.

The shared vehicle request ends when its last reader leaves and cannot join across an authentication generation or a committed write. Cover activity continues to filter offers by the authenticated agent before selecting associated cars. A dealership switch cannot turn the compact history request into another agent's history.

```mermaid
flowchart TD
  A[Authenticated account] --> B{Role and current scope}
  B -->|Admin| C[All dealerships subject to route checks]
  B -->|Dealer| D[Home dealership]
  B -->|Group manager| E[Live group dealership IDs]
  E --> F[Acting dealership or all for list]
  B -->|Cover agent| G[Separate sanitized read and offer rules]
  C --> H[Record and action check]
  D --> H
  F --> H
  G --> H
  H -->|Allowed| I[Return permitted fields or write]
  H -->|Denied| J[Refuse]
```

core.tenancy resolves admin scope None; ordinary dealer home; group manager scope from current group and live dealerships. X-Dealership-Id selects acting scope; a forged header is not authority. All-dealership view is not a general write scope. Cover agent cross-tenant reads use separate narrower rules. Regional hierarchy is pending verification, not included in current role claims.

| Test case | Expected |
| --- | --- |
| Ordinary dealer requests other tenant record | Deny unless explicitly sanctioned cover view |
| Group manager acts for unauthorized dealership | Deny |
| Group member removed or suspended | Re-evaluate scope |
| Cover agent attempts arbitrary other-dealer edit | Deny |
| Admin endpoint without admin role | Deny |
| Report/photo access | Recheck entitlement and object scope |

Sources: [tenancy](../../backend/core/tenancy.py), [dealerships](../../backend/core/dealerships.py), [auth](../../backend/core/auth.py), [groups](../../backend/routes/dealer_groups.py). Update permission matrix and negative tests whenever new roles, endpoints or scope semantics land.


### Dealerships available immediately after sign-in (#962)

A new group session resolves the live membership with `attach_group` and starts at home. The switcher receives IDs, names and provinces in home-first order. A suspended member stays out. Restore uses the already validated acting context for the selected dealership, so changing dealership updates the province without changing home membership. The displayed list never grants access on a later request.

The `start` part of the session answer (#1444) follows the same scope: desk access and the unread count are read for the acting dealership that was just validated, or for all of them in the all-dealership view. A switch of dealership changes the app's session generation, which drops the earlier answer, and each is asked for again.

### Admin queue visibility (#1385)

The inbox and its count badge are available to the administrator role. A partial count reflects a bounded snapshot within that scope. The phone uses that response directly, without requesting additional vehicles or substituting an unscoped dealer count. Dealer tiles and submission lists remain separate. The display warning grants no access to older rows.

## 2. Detailed authorization semantics
| Function | Source behavior |
| --- | --- |
| live | Evaluate active/nondeleted lifecycle |
| dealership_scope | Admin None (all); dealer home; group current live membership |
| attach_group | Resolve selected acting dealership or all view; reject invalid selection |
| in_scope | Whole group reach; used for e.g. no cover on own group |
| owns | Owner scope; group writes only selected dealer; legacy dealer_id fallback only same user |
| recheck_admin | Re-read locked user and current admin role |
| recheck_reach | Revalidate session and current dealership/group on locked rows |
| write_guard | Prepare collections then transaction, dealer advisory lock and recheck |
| require_owner | 403 on unauthorized |

Only a session starts any of this. `is_session` in `core/auth.py` tells one, or a split sign-in's access credential, from the other tokens TradeAPP signs (download links, renewal credentials, password links), which never open dealership data on their own terms. The request size check uses the same rule (#1508).

GET with side effect must explicitly specify write=True; not safe merely because method GET. X-Dealership-Id comes from api.ts; untrusted header never grants rights. All view is for read. The client names a car's own dealership on a change to that car only, and the server checks it. Opening a car no longer lends its dealership to other work: a cover on another dealer's car or an order on the VIN reports page is refused in all view until the manager chooses a dealership (#1499).

In the app, a group manager picks the acting dealership in the sidebar or, on a phone, in the strip above the screens. Both use [useChooseDealership](../../mobile/src/features/groups/useChooseDealership.ts), which takes the My Covers shortcut out of the address before the change, so a list opened for one dealership does not open again for the next. The tabs then remount and read again with the new X-Dealership-Id. This is presentation only: the server still checks every read.

An unfinished vehicle form saves only to the dealership it was opened in: the change ends its draft writer. A repeated submission is answered with the earlier car only when the acting dealership is the one that car was sent for. Otherwise it returns 409 (#1499).

```mermaid
sequenceDiagram
 participant C as Group manager
 participant A as API
 participant D as Database
 C->>A: Request with selected dealership
 A->>D: Resolve active user and group
 A->>D: Begin transaction and lock dealership scope
 A->>D: Lock dealership rows sorted by ID
 A->>D: Lock user then group as required
 alt Scope or session changed
 A-->>C: 401/403/409/429 according to failure
 else Authorized
 A->>D: Persist action and audit
 A-->>C: Result
 end
```
recheck_reach reads preliminary home then rechecks under locks; if home/role changes meanwhile 409. A suspension/revocation either precedes locked check or waits for existing transaction. Scope/permissions are stored data, not environment variables. Related settings JWT_EXPIRES_IN, ADMIN_SESSION_SECONDS, PHONE_SESSION_SECONDS, MFA_TEST_OFF, WEBAUTHN_RP_ID/ORIGINS and cookie flags in security/configuration register. Regional hierarchy not present in inspected baseline; update roles, data model, route checks, lock protocol, access matrix, group selection UI and migrations only when actual implementation merges. Required tests: test_tenancy, test_dealer_groups, test_session_binding, test_admin_staff, test_user_manager, test_sensitive_reads. Test group deletion, removed member, suspended home vs selected site, legacy ownership, demotion during write, direct URL and paid side effects.

An admin who grants or removes Manager or Give Cover access sees which access changed, after the server confirmed it (#725). The message changes no permission: the server decides on each request.


The session family is checked before any dealership scope is worked out (#714). It proves only that the sign-in is still
live and belongs to this user; it grants no dealership. Role, home dealership and group are still read for each request,
so a renewed session never carries an old scope. A change sent from a screen of an earlier sign-in is refused with 409.

### Record identity across moves (14 December 2026, #363)

The default compatibility phase keeps new writes readable by the previous release. The binding below takes effect on a version two write or an explicit upgrade. A rollback to compatible writes leaves existing record and tenant binding in place.

The identity number of a dealership user binds to the stored user id and home dealership. The bank number binds to the dealership id itself. Switching the active view or delegated access leaves the stored context unchanged. Restore preserves those ids. An import or export must keep both the original context and its authorised key custody.

For a genuine transfer, authorise the source and destination independently, authenticate with the original context under a row lock and seal under the destination in the same audited transaction. A transfer without that procedure is unsupported. A decryption error must stop the move. Routine rotation never substitutes a different tenant to make a record open.

The one move the code makes is a legacy dealer getting their first dealership (`core/dealerships._ensure_dealership_for_user`, 16 December 2026). The same conditional write that links the user re-seals any version two identity number under the new dealership (`field_crypto.rebind`), matched on the exact ciphertext it replaces, so a concurrent edit makes the link fail rather than be overwritten. Version one values are bound only to their field and stay as they are. Every identity field is matched as read, absent included, so a value added meanwhile also makes the link fail. If any value fails verification, the user is not linked and no dealership is created: the request gets a 409 and start-up skips that user, logging the user id without the value, until staff repair the record (#363 review). Since #1612 an admin can also move a person to another dealership, with the procedure above ([below](#moving-a-person-to-another-dealership-1612)). Audit, log and report exports carry no ciphertext.

### Shared office limits (14 December 2026, #361)

The dealer request budget uses the verified account ID and the dealership ID
resolved by authentication. A group manager's selection is checked against
live membership first. The all-dealership view retains the home dealership ID.
Changing dealership never resets the account budget. Users without an assigned
dealership keep an account budget. Neither a forwarded address nor a client
identity header chooses a budget key. An invalid download grant is refused
before any allowance is charged. An admitted request still requires the route's
ordinary role and object authorization.

Threat detection keeps to the same rule. A picture or PDF link counts for the person its signed grant was made
for, once the route has checked it, and no longer for the office's shared address (#1499).

The [session dependency](../../backend/core/auth.py) treats `POST /api/vehicle-page` and the other list pages in `core/read_budget.py` as reads before group resolution. The admin lists of dealerships and users no longer stop at 500 and 2,000 ([admin_dealers](../../backend/routes/admin_dealers.py)), so no dealership drops out of sight as the number grows (#1444).
An authorised manager can page across their live dealerships in All mode. Selecting one dealership limits the page to
that dealership and the same personal legacy rows as My Valuations. Other POSTs retain the write rule.

In cookie mode [the middleware](../../backend/core/session_cookie.py) selects exactly the cookie named by the browser
request before normal identity checks. The selector has no dealership authority. [api.ts](../../mobile/src/api.ts) sends
the family and acting dealership for this transport as it does for a bearer. A dealership switch changes the local
generation. Responses begun before that switch cannot commit their replacement selector or deliver old-account data
to the newly selected scope.

## 3. Authoritative access evaluation and database locking

The inspected baseline does not contain the later proposed regional manager hierarchy; do not treat a proposed role or pending PR as deployed. Core tenancy currently works on role=admin or dealer, dealership_id, dealer_group_id and request-derived scope. Cover agent is a separate blind-read/offer rule. See [core/tenancy.py](../../backend/core/tenancy.py), [core/auth.py](../../backend/core/auth.py) and [core/dealerships.py](../../backend/core/dealerships.py).

| Symbol | Input | Contract |
| --- | --- | --- |
| dealership_scope | current user | None for admin (unbounded by tenant only), frozen set of group dealership_ids, or home ID/empty set |
| visible_dealerships | current user | query selector for one acting dealership; all view uses $in; caller handles admin |
| attach_group | user, acting, writing | reads group and live dealership metadata; attaches home_dealership_id/dealership_ids/dealer_group_name/_writing; all sets view_all; invalid explicit dealership 403 |
| in_scope | user, record | whole-scope membership; independent of acting write scope |
| owns | user, record, optional write | admin true at helper layer; group write narrows to chosen dealer; all write false; legacy record falls back to dealer_id equality |
| require_owner | user, record | raises 403 when owns false |
| recheck_admin | user | locks latest user; verifies account/session and current role=admin |
| recheck_reach | user, target dealer | revalidates account, home/target and membership under row locks |
| write_guard | target dealer, user | prepare tables, transaction, advisory lock per dealership, recheck then yield for writes |

attach_group selects only live other dealerships (active not false; not archived/deleted); capped at 500 fetched rows, not unlimited hierarchical capacity. Group deletion/stale group ID falls back to ordinary dealer; invalid non-home selector refused. Read scope may span group even when list filter is one dealership, so record route must apply correct access rule, not rely on client screen filter. Admin scope None is not permission to perform dealer-only actions. GET/HEAD/OPTIONS are normally read; charging or vendor lookup on GET must explicitly use write semantics.

### Transaction lock protocol (critical concurrency contract)

```mermaid
sequenceDiagram
 participant R as Route
 participant T as Docstore transaction
 participant D as Dealership rows
 participant U as User row
 participant G as Group row
 R->>T: Prepare write collections before transaction
 R->>T: Acquire dealership-write advisory lock
 R->>U: Read current role/home projection
 R->>D: Lock target and home in sorted ID order
 R->>U: Lock current account
 R->>U: Recheck session generation and account
 opt Acting beyond home
   R->>G: Lock current group and check membership
 end
 R->>T: Write state and durable events
 R->>T: Commit or rollback
```

WRITE_COLLECTIONS = users, dealer_groups, dealerships, submissions, vin_report_orders, report_orders, cover_offers. Prepare before acquiring transactional connection. Lock key dealership-write:<id> serializes cooperating writes for a dealer. Recheck reads current role/home before row locks, then locks target and home sorted by ID, locks user, then group for external reach. If role/home changed since initial read, 409 rather than checking wrong dealership. Locked user must be live, not security-locked, not under hold (429), and session iat, sv, pwv must still match. Missing dealership is 400 unless current locked role is admin. Group all writes fail 400. Invalid chosen reach, suspended target/home or removed group membership fail 403. Session revocation 401. A write that holds relevant locks commits before a cooperating revocation; if revocation wins first, write must refuse. This is not proof arbitrary ad hoc SQL or every route follows lock ordering; inventory all writers and tests when changing rules. Per-dealer serialization can be contention at scale; do not remove lock without equivalent invariant.

### Recovery copy relationships (#277, 14 December 2026)

The offline checker resolves live media manifests to their parents and checks each stored document against its submission and any recorded dealership. A missing parent, an unknown explicit dealership or a document inconsistent with its submission fails verification. A loader can act for several dealerships, move or leave. The checker compares the loader’s home and any exported `dealership_ids` for information only. A missing loader, a legacy submission without a dealership and a loader who no longer has access are counted as `observations`. The export may omit live group scope. No identities appear in the result. A deleted parent may legitimately be absent from live tables, so the checker verifies the files in trash separately. It cannot certify authorisation. Repeat the negative access tests with synthetic users against the isolated application before accepting a recovery.

### Negative-case acceptance matrix

| Case | Expected invariant |
| --- | --- |
| Ordinary dealer sends other dealership header | Cannot expand access |
| Group manager selects live member | Acting writes use that dealer and audit attribution |
| Group all view | List read allowed within scope; writes blocked until specific dealer selected |
| Foreign/nonmember/archived dealer | Cannot use scope to read/write inaccessible record |
| Group removed mid-request | Guarded mutation rechecks; no stale authorization |
| Session revoked mid-write | Ordered lock protocol defines winning transaction |
| Admin demoted after initial auth | recheck_admin denies guarded admin write |
| Legacy record without dealership_id | Only matching dealer_id (or authorized admin) |
| Cover-agent read | Independent permission check plus sanitized field allowlist; no owner private price/disc data |
| PDF/image grant forwarded | Bound path and session/account checked; no cross-object grant reuse |

Test actual HTTP routes in addition to core helper tests. Verify both row filters and response field allowlists. Live Neon catalog shows no RLS and no physical FK constraints for application schema; application helpers are security-critical. Do not claim every endpoint covered simply because helper exists. Changes to hierarchical permissions require an updated role graph, migration/rollback plan, route inventory, lock order, cached profile invalidation and tests for mixed old/new clients.

### Route tenant filters and row-level security (16 December 2026, #365)

**Review of route filters.** `backend/routes` and `backend/services` were searched for queries that filter on `dealership_id`, and for every direct use of the session's dealership, outside `core/tenancy`. Every record read by id (car, report, deal log, covers, scan link) is followed by `owns`, `in_scope`, `_can_access_submission` or an equivalent check before anything returns, and returns 404 or 403 otherwise. List reads use `visible_dealerships` or `dealership_scope`. Writes for a dealership go through `write_guard`, which refuses the "all dealerships" view and a regional manager. The remaining direct uses of the session's dealership are attribution (audit events, order rows, request budgets, locks), not filters; for a group manager they are the acting dealership that `attach_group` checked. No cross-tenant read or write was found, so no route changed. The cross-tenant, group and revocation suites (`test_tenancy.py`, `test_mfa_races.py`, `test_dealer_groups.py`) stay the proof, run by CI on every PR.

**Runtime privileges.** Development runs `DB_SCHEMA_MODE=runtime` with the restricted runtime login. The owner job (`scripts/database_roles.py prepare`) creates tables, indexes and audit guards, and the runtime login holds only the grants it needs; Railway's pre-deploy `check` stops a build that needs more (#986, #1103). Production is to follow the same procedure; verifying its roles and grants is open under #642. Recording who can administer the Neon project and organisation, with two-factor sign-in, is an owner task kept outside the repo.

**Row-level security: evaluated, not adopted.** RLS is not used and none is claimed. It would need the tenant set in every transaction (`SET LOCAL`) on the shared pool, including the reads docstore makes outside a transaction, which costs a round trip per request. TradeAPP's scopes are not one tenant per request: a group manager reads several dealerships, a regional manager a read-only set, an admin all of them, and a covering dealer reads other dealerships' cars in the live feed by design, through a sanitised view. Policies wide enough for those cases add little over the application checks, and background jobs would need a bypass role. Revisit if a tenant-context design for the pool is chosen; claim RLS only once it is deployed and tested.

## Regional access and directory reads

[Regional permissions](regional-permissions.md) restrict the new role to an explicit set of reads and account operations. No assignment yields an empty directory. Province and direct reporting grants are intersected with current live group membership on every read. No previous dealership supplies fallback access.

### A person at a switched-off dealership (#1499)

Sign-in checks the dealership as well as the person. The cockpit's [person page](../../mobile/src/features/admin-users/PersonPage.tsx) now says the same: such a person reads Suspended with the reason, **Allow sign-in** stays off until the dealership is switched on, and the question before a restore says they can't sign in until then. No server check changed. Test: [adminUsers.test.tsx](../../mobile/__tests__/adminUsers.test.tsx).

## Dealer management centre

The admin drill-down narrows team records to one dealership. [The directory](../../backend/routes/regional_managers.py) keeps applications and archive filters for staff. Group membership lists are intersected with regional reach before returning identifiers.

When an admin changes, deletes or restores a dealer group, who its dealerships are billed with follows in the same transaction (#1499). Who may read an invoice doesn't change: a dealership's managers read those issued to their dealership, and a group's managers those issued to the group and to its current dealerships. Once a group is deleted, no dealer account can open the invoices issued to it; admins still see them under the group's name. Only a dealership being added to a group has to be active, so a switched-off member never blocks another change.

**New dealer** on the directory (#1049) appears for administrators only. [The route](../../backend/routes/admin_dealers.py) behind it, `POST /api/admin/dealerships`, and the one that adds the first user both depend on `require_admin`, so a regional manager or dealer who calls them directly is refused. The new dealership starts with no group and no users. The directory then reads it with `dealership_id`. That filter only narrows the caller's scope: it is applied together with the live network check, so an ID outside a regional reader's network returns nothing.

## Regional invitations and account settings

The user directory is restricted to administrators. A regional account remains distinct from dealer and admin accounts. Group, province and direct grants combine by union. Membership changes affect the next read. The admin preview identifies every source of access without granting additional authority.

[Manager assignment](../../mobile/src/features/admin-dealers/RegionalManagersPanel.tsx) previews the live union before confirmation. The preview grants nothing. Since #1081 it changes regional reporting only: a dealer's Manager and Give Cover permissions, sign-in, suspension and archive are changed on their [person page](../../mobile/src/features/admin-users/PersonPage.tsx) in Cockpit > Accounts, through the existing admin-only endpoints (`PATCH /api/admin/users/{id}/permissions`, `POST /api/admin/dealers/{id}/active`, `/password`, `/archive`, `/restore`, `DELETE /api/admin/users/{id}/mfa` with the admin's step-up). No tenancy rule changed: every one of these endpoints still requires an administrator and acts on the named account only. Since #1085 the permissions endpoint reads the stored flags locked in the same transaction as its write, so two admins (or two tabs) changing different flags on the same person at once both keep their change. The page reads the person through the admin-only `GET /api/admin/dealers/{id}/summary` (#1086), which returns that one dealer and no other account; it shows the person and offers its actions only while their home dealership is the one the admin opened. A dedicated regional user receives projected team names and roles only for authorised dealerships, with a 404 for other requests.

## Regional network performance

The [regional report](../../backend/core/regional.py) intersects live dealerships with the same group, direct and province grants used by the directory. Only administrators can select the full live network. Empty assignments return zero counts. The read uses one PostgreSQL snapshot and excludes individual submissions and personal details.

## Pre-membership applications (#968)

An [onboarding application](../modules/dealer-onboarding.md) belongs to no active dealer session. Selecting a trading name, region or referral code grants no dealer rights. The public draft endpoint requires the capability for every command after start. Submitted applications enter the platform-admin queue on the Applications tab of Cockpit > Accounts (a tab since #1290), marked "Full application". A signed-in dealer cannot enumerate the queue or retrieve another applicant’s details. A dealership or membership is created only by a platform admin: by hand in the dealer network, or by accepting the application (#724). Acceptance is explicit, admin-only and once per application (it takes the application's lock and needs it undecided). It creates a dealer account in one dealership only, with the Manager and Give Cover switches the admin chose, and never joins a dealer group or gives regional reach. Adding the person to an existing dealership needs the admin to pick it after a name clash, and that dealership must be live. The welcome email (#1130) goes only to the new account's own address, read again when it is sent. A decline note goes to the address on the application itself (recipient `{"application": id}`); it reaches no dealership and carries no reason.

Application documents (#728) carry no dealer rights either: the capability reaches only its own open draft, and only platform admins read a file. On acceptance the files join the chosen dealership's `verification_documents`; dealers never see them.

A reply link (#724) and a resume link (#727) carry no dealer rights. A reply link's secret reaches only the question and answer of its own application while it waits for information; a resume link only moves its own open draft. Both are made when the email goes out, kept only as hashes and end on use or decision. Only admins ask questions and read answers.

## Two-factor test switch: start time per account (#1129)

On a testing server, MFA_TEST_OFF lets the accounts in MFA_TEST_OFF_EMAILS sign in with a password only. Those sessions carry the "tst" method and count only from the time their account was last listed with the switch on. That time is kept per account (a hash of the address, never the address) in the `mfa_test_off` record of `operations_settings` and read at start-up by `load_mfa_test_since`. Adding or removing another account no longer ends anyone else's sessions: before this, any change to the list reset one shared time and signed every tester out (the owner was signed out on development on 15 Dec 2026). Turning the switch on, or listing an account again after it was removed, still starts that account from the restart, so no old session revives; turning it off still ends them all. The single time stored before this carries over when the list is unchanged. The commercial service refuses to start with the switch. Speed and cost: one small read at start-up, as before; nothing per request.

## Sharing bytes across requests (#1196)

The [display reader](../../backend/core/photo_store.py) can share identical immutable content after the requesting viewer passes the route's own dealership, grant and current-photo checks. A shared task cannot stand in for a scope check. [Cover list enrichment](../../backend/routes/cover.py) receives only cars already selected by the list's ownership and visibility rules. PostgreSQL returns standing counts by ID. The client receives no other agent's price or identity from this calculation.

### Passkey registration errors (#369)

When the browser's passkey response can't be verified, `core/passkeys.register` answers 400 "The passkey couldn't be verified. Try again." The WebAuthn library's own text stays in the `passkeys` log (type only), never in the response. Test: `tests_docstore/test_error_text_hidden.py`.

## Regional reporting in the dealer design (#972)

The regional page moved to the dealer design with no change to who may read what. Its [report](../../backend/core/regional.py) now lists every dealership with activity in the person's scope (200 at most) instead of the busiest 20; administrators still get 20. A dealer needs the `dealer_directory_read` capability to see it, and the app sends anyone else to Home; the [directory](../../backend/routes/regional_managers.py) checks every read itself. A regional manager never mounts a dealer or administrator page, whatever address is opened. The old dealer management screen was removed in #1081; its `/dealers` address opens [Cockpit > Accounts](../../mobile/src/features/admin-users/AdminUsersScreen.tsx) for administrators and sends anyone else to Home.

## A regional manager's view of the cars (#1054)

A regional manager may open the cars of the dealerships assigned to them, view only. A dealer with regional reporting still sees totals only.

| Question | Rule | Where |
| --- | --- | --- |
| Who | The `regional_manager` role only. Everyone else, administrators included, gets 403. | [`require_regional`](../../backend/routes/regional_cars.py) |
| Which cars | Cars of a dealership in `dealership_scope`, read again on every request. Any other car or dealership answers 404, the same as one that does not exist. Drafts, replaced versions and deleted records are left out, as in the regional report. | [regional_cars.py](../../backend/routes/regional_cars.py) |
| Which fields | The allowlist another dealership's covering agent gets ([`cover_view.for_cover_agent`](../../backend/core/cover_view.py)), then a second list in the route. My Offer, notes, number plate, report orders and supplier data are not on it. Covers carry the dealership's name and amount, never the agent. | `_VIEW`, `_covers` |
| Photos | Signed links to the car's main photos, never the licence disc or inspection photos. | [`is_car_photo`](../../backend/core/tenancy.py), [auth.py](../../backend/core/auth.py) |
| Changes | None. The two reads are added to `REGIONAL_REQUESTS`; every address that is not on it is refused before its route runs. | [tenancy.py](../../backend/core/tenancy.py) |

A photo link is the only download link a regional manager can use. It is tied to that one address and to the session, and the photo route checks the dealership again on every view, so the link stops working as soon as the assignment is removed. It also checks that the car is still one the regional report counts (`counted` in [regional.py](../../backend/core/regional.py)), so a link handed out earlier answers 404 once the car is replaced by a new version, deleted or back to a draft. A car closed as Loaded by mistake leaves the report and its list, but a link to it still opens (#1616). A cover's dealership is the one recorded with the offer, not where its agent is now. Opening a car writes `regional_manager.car_viewed` to the audit trail. On a computer the first car of a list opens by itself and is recorded too, because its details are shown.

## Dealer eligibility on sign-in (#1255)

`backend/routes/auth.py` checks a dealer before returning an MFA ticket. A password-only sign-in proceeds directly to the session path, which checks eligibility before issuance and again against the re-read account before returning a profile. The final dealership read supplies the startup view. A new grouped dealer session still begins at the home dealership. The performance change introduces no shared dealer or permission cache.

The emails these routes send ([#1297](https://github.com/seantunley/tradeapp/issues/1297)) go only to the account's own stored address, through the cockpit's email provider. Sending them changes no tenancy check.

## Dealership changes during password verification (#1255)

The initial home dealership determines lock order only. The locked user row must still name that dealership and role or issuance fails with 409. A suspension committed before the dealership lock is visible to the eligibility check. The final profile continues to use the checked dealership projection. This path adds no shared account or dealership cache.

## The write guard opens the audit table (#326)

`tenancy.WRITE_COLLECTIONS` includes `audit_events`, so `write_guard` opens the trail before its transaction and the named events written inside it commit with the dealer's change. The reach check and the dealership lock are unchanged.

## Outside sales in All dealerships (#991)

A group manager can view cars across the group, but each buyer directory belongs to one dealership. The desktop and phone vehicle screens pass the submission's dealership to [the status card and buyer picker](../../mobile/src/redesign/ExternalDealers.tsx). Only in All dealerships do these reads set X-Dealership-Id explicitly. Switching cars discards the previous dealership's directory results. The standalone directory and report still require a single selection.

The header selects a dealership within the manager's current reach. The server rejects an unscoped group read and checks group membership again on each request. [Integration tests](../../backend/tests_docstore/test_outside_sales.py) cover reading both endpoints, reopening the sale and losing access after removal from the group.

## Invitation and cover emails

The regional manager invitation asks the recipient to set a password within 30 minutes and configure two-factor authentication. Formatting the invitation gives no access to dealerships. Cover messages show only the supplied vehicle and amount after the existing recipient and dealership checks. The shared logo is independent of the dealer.

## Passkey offer after sign-in (#1308)

The offer adds no access and changes no dealership scope. A passkey belongs to the signed-in account only, registered under that account's fresh session; the device answer is stored per user id, so a shared device asks each account separately. See [security](security-architecture.md#passkey-offer-after-sign-in-1308).

## Acting dealerships and sign-in reads (#1302)

The session path still locks the home dealership and user before issuing a credential. It reads only the active flag from the locked dealership. The account response can reuse the already checked home details. Acting on behalf of another dealership still requires its own lookup. The administrator’s group chooser requests only current IDs and emails.

## Who stays signed in longer on a phone (#1553)

The reach of an account decides it, not only whether it needs a second factor. An account with the `dealer` role has 12
hours on a phone: ordinary dealers, dealership managers, dealer group managers and dealers with group reporting. Every
other role (admin, helpdesk and regional manager) keeps 30 minutes there, because it can see dealerships that are not its
own. The longer limit changes nothing about what the account may do: every request still checks the account, its
dealership and the sign-in, so a suspension ends a phone's session at its next request. See
[Security](security-architecture.md).

## Leaving a dealership

Deleting your own account is refused for the last active person of a dealership. Since #1499 the others are counted with their rows locked, in the transaction that deletes, so two people who leave at the same moment can't both go: the second waits, is counted as the last one and gets the same message as before.

## Granting wider access (#1459)

Making someone a manager, a cover agent or a group manager widens what they can see. An administrator now needs a passkey or authenticator code from the last 10 minutes for each of these, as regional access already did. Removing the right needs it too, because both go through the same route. What each right allows, and when a change takes effect, is unchanged.

## Dealer visibility across API instances (#1304)

A version token conveys freshness only. Re-resolve the current user, acting branch and group predicate before serving scoped cards, a Home snapshot or a protected market result. Picture batches re-evaluate exclusions for the agent and their dealership group. Verify an account removed from a group cannot recover previous images by reusing IDs or old change tokens.

## Read and display performance (#1444)

The admin dealer and staff lists apply the 200 and 500 row bounds to the ordered cursor before materialising results. Each read still uses its original tenant and role predicates. Mixed sort types use the general cursor.

The shared reader derives the home dealership ID from the current user row on each request. It retains no cross-request tenant state. Existing acting-dealer checks still apply.

## Photos read after the access check (#1459)

The whole Give Cover list chooses its cars first, with the same visibility, decline and feed rules as before, and reads photos afterwards for the first 40 rows it is about to send. The photo read takes its ids from those rows only, never from the request. Look-ups that use a field index change how PostgreSQL finds a row, not which rows match: the dealership and role conditions stay in the same statement, and Python checks each row again.

## Photos for a dealer's own list (#1459)

`GET /api/submissions/photos` takes car IDs from the request, so it applies the dealership scope itself. The scope and the IDs are one condition in one statement. Another dealership's car, a car that does not exist and a car from the caller's previous dealership all give the same answer: nothing. Administrators and regional managers are refused, because they have their own reads.

The light copy of a car holds the same dealership, dealer and status fields as the full record, in the same row, and changes in the same write. A visibility rule therefore gives the same answer on either.

## Sign-in and session restore (#1444)

Regional users may exchange a refresh proof and manage their own devices. The selected dealership confers no authority over a colleague’s sessions. Ownership is rechecked under lock before revocation.

## Dedicated helpdesk identities (#1472)

The [helpdesk access list](../../backend/core/helpdesk_access.py) permits agents and managers to use their own settings (sign-in, their devices and their notification switch, #1562) and reviewed ticket operations. [Session resolution](../../backend/core/auth.py) enforces this restriction before handing the account to any route, including older routes that accept every signed-in user. A pathless identity lookup fails closed. An acting dealership header grants no branch access. Neither support role qualifies as a dealer manager or cover agent, even if a legacy flag is present.

Support accounts have no home dealership. [Ticket checks](../../backend/core/helpdesk.py) distinguish staff queue access from dealer access by both requester ID and current dealership. Administrators manage the staff roster only when authorised as security operators. An email already attached to any account cannot be reused to add another role. [Boundary tests](../../backend/tests_docstore/test_helpdesk_staff.py) check both support roles against trading, administration, grant issuance and account deletion.

## Fewer database round trips (#1444)

[attach_group](../../backend/core/tenancy.py) reads the group and its live dealerships in one statement and still does so on every request; [test_dealer_groups.py](../../backend/tests_docstore/test_dealer_groups.py) checks that a change applies to the next one. A [regional manager's car](../../backend/routes/regional_cars.py) is checked against their scope before its covers, people or photos are read, and opening one is still recorded. The admin lists of dealers, dealerships, groups and staff keep their limits, order and fields.

## Photos for the rows on screen (#1444)

The photo reads take car IDs from the request, so each applies its own scope: the agent's own covers, in the same statement, for `GET /api/cover/given/photos`, and the assigned dealerships, checked on each car read, for `GET /api/admin/dealer-directory/car-photos`. An agent, car or dealership ID kept in a list never matches, and an ID two cars share names neither. Another agent's cover, another region's car and a car that does not exist all give the same answer: nothing. See the [scope tests](../../backend/tests_docstore/test_list_photos_later.py).

## Switching a dealership off, and a user's own switch (#1499)

A switched-off dealership already lost its sign-ins. Its cars now leave Give Cover too, until it is switched on again ([off_dealerships](../../backend/core/tenancy.py)). Open lists are told at once through the shared change signal. A cover given before that stays with the dealer who gave it.

Switching a dealership off also switches off its users, each marked `disabled_by_dealership`, and switching it on releases only the marked ones. When an admin sets a user's own switch the mark is removed ([admin_dealers](../../backend/routes/admin_dealers.py)), so a user suspended on their own account stays suspended when the dealership returns.

A cover is stored with the dealership it was given for (`agent_dealership_id`). The owner is shown that dealership, not the home dealership of a group manager. Covers saved before that field existed show the dealer's own dealership.

## After the UX check of 25 December 2026 (#1536)

`GET /api/admin/people` takes `person_id` to read one person for a page opened from its own address. It is for admins only, like the rest of that route. A regional manager's address can name a dealership and car, but the reads behind it still answer 404 outside the assigned dealerships.

## Who sees the services in the service book (#1569)

`service_record` follows the service history (owner, 25 December 2026). It is on the allowlist in [cover_view.py](../../backend/core/cover_view.py) for a covering agent and for a shared link, and in the regional managers' list of fields. The allowlist rebuilds it from its known parts, the interval, the first service and up to 200 services, each a number, so nothing else can travel with it. It is left out when the history is "No Service History". Who may open the car doesn't change.

## Moving a person to another dealership (#1612)

`POST /api/admin/dealers/{id}/move` ([admin_dealers](../../backend/routes/admin_dealers.py)) is the only way a person's home dealership changes after their account is made. It needs an administrator with a fresh sign-in check. Everything below is one transaction.

**Locks.** The person's dealer groups, the write lock of both dealerships, both dealership rows in id order, then the two account rows in id order. This is the order `recheck_reach` takes, so a write of the person's own that is under way either commits first or finds them moved and is refused. The person, their dealership and their group links are read again under the locks, and the dealership the admin's page showed must still be theirs (409).

**What changes.** They are signed out everywhere. Manager and Give Cover are switched off, because the right to see a dealership's figures belongs to that dealership; an admin switches on what is needed at the new one. A group manager or regional reporting link stays only when its group holds the new dealership. The ID number is opened under the old dealership and sealed under the new one. Saved drafts go to the trash under the old dealership, and a draft the person discards is recorded under the dealership it was discarded at. The move names the old dealership on discards from before that was recorded. A restore puts that dealership on each draft (`recording_dealership_id`), so it is listed, opened, edited and submitted only by someone acting for it: at the new dealership it stays hidden, and it is back if the person returns. A draft still being saved during the move is refused: the save checks the session again on the locked account row, after its photos are stored, and a move ends every session under that lock. Being switched off with the old dealership no longer applies; a suspension of their own does. `user.moved` records both dealerships, the links removed and which permissions they had.

**What stays behind.** Valuations, stock and VIN reports keep the dealership they were made at, and rows from before dealerships existed are given the old one. Deal outcomes, Stock and VIN reports used to match a row by its user alone, so they would have gone along. They now ask for the dealership too, as My Valuations did, and so does the answer to a repeated submit. A row without a dealership still belongs to whoever made it. The same rule reaches a group manager: their own car at a dealership they no longer act for is not in their lists. Alerts were already filtered by dealership. The weekly summary of the week of the move still counts the person's own work.

**Refused.** A switched-off, archived or deleted dealership; an archived person; an ID number whose seal fails; and a person who has ever given a cover for another dealership than the new one. A cover is found by its agent alone on every cover screen, and is unique per agent and car, so it would follow the person and could be overwritten from the new dealership. The message says what to do instead: change the email on that account, archive it and add the person again. Moving covers safely needs those reads scoped by `agent_dealership_id` and a changed unique index.

Tests: [test_person_move.py](../../backend/tests_docstore/test_person_move.py), [test_submit_repeat.py](../../backend/tests_docstore/test_submit_repeat.py) and [adminUsers.test.tsx](../../mobile/__tests__/adminUsers.test.tsx).

## Restoring a recon supplier (#1613)

A restore follows the rule of a delete: a manager of the dealership that owns the supplier, or an admin. The list of deleted suppliers uses the same dealership filter as the active list and is refused to anyone who isn't a manager. An invoice accepts a deleted workshop only from its own dealership, and only when it already names it. The shared refusal text in [auth.py](../../backend/core/auth.py) and the device release in [AuthContext.tsx](../../mobile/src/context/AuthContext.tsx) change no scope.

## An admin's own details (#1610)

`PATCH /api/auth/me` writes only the signed-in admin's own account and takes no id. A dealer, regional manager or help desk account gets 403: a TradeApp admin keeps their details. `PATCH /api/admin/staff/{user_id}` is for admins and changes only an admin's, a help desk user's or a regional manager's account: a dealer's id, or a deleted account's, gets 404.

The [regional manager routes](../../backend/routes/regional_managers.py) for a new sign-in email and for sending the invitation again are for admins, and answer 404 for any account that isn't a live regional manager's (#1611). Both take the `scope_version` the admin's page showed and refuse an older one with 409 under the account's lock, before a link is cancelled or anything is sent, so an invitation goes only to the address the admin confirmed. Neither changes the manager's group, dealerships or provinces.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-16 | #1255 | Record the outcome of dealership changes during sign-in. |
| 2026-12-16 | #1255 | Clarify dealer checks and initial dealership scope. |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Expanded implementation contracts, configuration and verification |
| 2026-12-09 | 3.0 | Expanded source-level contracts, exact configuration, failure and validation details |
| 2026-12-13 | 3.1 | Added the session family check before scope (#714). Only that paragraph was checked. |
| 2026-12-13 | 3.2 | Added the message after a change of access (#725). Only that sentence was checked. |
| 2026-12-14 | 3.2.1 | Clarified scope checks for selected browser sessions (#71, #320). Source review limited to session handling. |
| 2026-12-14 | 3.3 | Added how the app changes the acting dealership (#978). Only that paragraph was checked. |
| 2026-12-14 | 3.4 | Dealerships available immediately after sign-in (#962). Reviewed the changed contract only. |
| 2026-12-14 | 3.5 | Separated current user reach from historical submission and document integrity (#277). Only this section was checked. |
| 2026-12-14 | 3.6 | Explained the account and dealership limits for shared offices (#361). Review limited to this section. |
| 2026-12-13 | 3.7 | Regional access and directory reads (#742). |
| 2026-12-13 | 3.8 | Dealer management centre (#745). |
| 2026-12-13 | 3.9 | Regional invitations and account settings (#748). |
| 2026-12-13 | 3.10 | Regional network performance (#751). |
| 2026-12-15 | 3.11 | Cockpit > Accounts: a dealer's own permissions and sign-in moved to their person page; reporting editor changes reporting only (#1081). Only that paragraph was checked. |
| 2026-12-15 | 3.12 | Permission changes for one person no longer undo each other when two overlap (#1085). Only that sentence was checked. |
| 2026-12-15 | 3.13 | The person page reads one dealer by id instead of the dealership roster (#1086). Only that paragraph was checked. |
| 2026-12-15 | 3.14 | Full dealer applications are reviewed from Cockpit > Accounts > Applications (#968). Only the pre-membership paragraph was checked. |
| 2026-12-15 | 3.15 | Accepting an application emails the new dealer; declining emails the applicant by application reference (#1130). Only the pre-membership paragraph was checked. |
| 2026-12-15 | 3.16 | Two-factor test switch: start time per account (#1129). Only this section was reviewed. |
| 2026-12-16 | 3.17 | Sharing bytes across requests (#1196, scoped review). |
| 2026-12-16 | 3.18 | Passkey registration failure no longer returns the library's text (#369). Only this paragraph was checked. |
| 2026-12-14 | 3.19 | Who may add a dealership from the directory (#1049). Only this paragraph was checked. |
| 2026-12-14 | 3.20 | Added “Regional reporting in the dealer design (#972)”. Only this section was checked. |
| 2026-12-14 | 3.21 | Added “A regional manager's view of the cars (#1054)”. Only this section was checked. |
| 2026-12-16 | 3.22 | Photo links end with the car; covers keep their recorded dealership (#1054 review). Only this section was checked. |
| 2026-12-16 | 3.23 | A legacy dealer's first dealership re-seals their bound identity numbers (#363). Only the record identity section was checked. |
| 2026-12-16 | 3.24 | Route tenant filter review, runtime privileges and the row-level security evaluation (#365). Only that section was checked. |
| 2026-12-16 | 3.25 | A first dealership is not linked when an identity value fails verification; every identity field is matched (#363 review). Only the record identity section was checked. |
| 2026-12-16 | 3.26 | write_guard opens the audit table for named events (#326). Only this section was checked. |
| 2026-12-16 | 3.27 | Reply and resume links carry no dealer rights (#724, #727). Only that paragraph was checked. |
| 2026-12-17 | 3.28 | Reviewed vehicle-specific buyer reads and group membership checks for outside sales (#991). |
| 2026-12-17 | 3.29 | Applications and Performance became tabs of Cockpit > Accounts; who may read them is unchanged (#1290). Only the pre-membership paragraph was checked. |
| 2026-12-17 | 3.30 | Resend removed: emails sent at once go through the cockpit's email provider (#1297). Only this change was checked. |
