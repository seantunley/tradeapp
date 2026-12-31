# TradeAPP: guidelines for anyone changing this code

These are the owner's standing rules. They apply to people and to AI agents alike. Where a rule has a date or an issue, that is where it was decided. When a rule here and an older note disagree, this file wins; when something is not covered, ask the owner rather than guess.

## Design principle: fast, efficient and cost-effective, in balance

Set by the owner on 8 December 2026. It applies to every design, feature, fix and review.

Speed is the first goal, but it must never eat the profit. Every byte read from Neon, every byte sent from Railway, and every call to a paid supplier (TransUnion, Kredo, CarTrust, the AI models, later R2) is a cost. Choose the design that is fast for the user **and** cheap to run. When the two pull apart, say so and pick the balance on purpose.

**Data**
- Read only the fields you need. Use projections that trim inside Postgres (`docstore._read_col`); `{"_id": 0}` alone reads the whole row.
- Keep large items (photos, PDFs, supplier reports) out of records that are read often. Put them in their own store and serve them on their own.
- Never poll a full record. Poll a small status read, and stop when it is done.

**Paid calls**
- Call a paid supplier at most once per need. Claim the call atomically, so two requests can't both pay.
- Cache the answer, including a definitive "no result".
- Never call a paid supplier on its own when a page opens, refocuses or retries.

**Transfer**
- Send binary, not base64 inside JSON. Size images on the device before upload.
- Compress responses.
- Let browsers cache what can't change: content-hash URLs, `immutable`.

**Compute**
- Do heavy work once, off the request path. The API runs one worker.
- Run background jobs at their intended rate, and let the database sleep when nothing needs it.

**Scale** (owner, 23 December 2026)
- Everything must work with thousands of records and hundreds of dealers.
- Give every read a limit or a page. Let Postgres filter, count and sort. Never read one row at a time, and never cut a list or a count short without saying so.
- When one change concerns everyone online, spread the reloads it causes.
- Measure at that size, with many dealers at once: `backend/scripts/bench_routes.py --cars 10000 --dealerships 300`. Every pull request says how its cost grows.

**Prove it**
- Every pull request states its speed and cost trade-off.
- Anything on a hot path measures bytes and time before and after.
- Put this principle in every agent brief and every review.

The 8 December audit (issues #548 to #559, and #360) lists where the code did not yet follow this.

## Project and hosting

- This is a clone of the live TradeAPP app, moved off Emergent onto Postgres (`backend/docstore.py` maps the Mongo-style API onto Postgres). The code must hold no Emergent references or callbacks.
- Never touch the live Emergent-hosted site.
- Owner decision, 31 December 2026 (#1628). AWS is the primary hosting target for all of TradeApp, with Railway for backup and disaster recovery. The public website runs on AWS with Cloudflare DNS. The existing app API and database still run on Railway and Neon pending the app migration. Development work is tracked in #1653. This decision alone does not authorise moving app data or traffic. Verify each service before reporting migration or recovery status.
- Replaced hosting plan (29 Nov 2026). The original choice covered Vercel for production web, Railway for the always-on FastAPI backend, Neon Postgres and private Cloudflare R2. Data does not have to stay in South Africa. The privacy policy discloses EU hosting.
- On 16 Dec 2026 (#1174), development web moved to Cloudflare Workers Static Assets via GitHub Actions with an independent S3 archive. The owner retired the development Vercel fallback that day. This decision leaves production unchanged.
- The clone ships as a new app store identity, `za.co.tradeapp.app` (iOS and Android), with EAS remote build numbers.

## Git, pull requests and merging

- Work on a feature branch and open a pull request. Never push to `main` (or any default branch) directly; that needs the owner's explicit approval for that specific push.
- **Every agent opens every new PR as a draft** (owner, 17 Dec 2026, #1315). This includes standalone changes, each PR in a stack and small-change batches. Use `gh pr create --draft`, set `draft: true` in the GitHub API or choose **Create draft pull request** on GitHub. Verify the draft status after creation.
- Keep the PR in draft until the owner explicitly asks to mark that PR ready for review. Finishing a batch, pushing review fixes, passing CI or receiving a review does not change this rule. Marking a PR ready does not grant merge clearance.
- **Draft checks** (#1310). The secrets scan still runs. The required backend, mobile and documentation checks report “Draft pull request” until the PR is marked ready. Marking it ready runs the full checks. Merging still requires green CI on the reviewed commit.
- Feature branches are pushed as part of the work (including straight after each review fix); only `main` needs the owner's approval for a push (owner, 8 Dec 2026).
- **Bank small changes into one PR** (owner, 14 Dec 2026). Don't open a PR for each tiny change. Before opening one, look for an open PR that is banking small changes and add to it; if there is none, start one.
  - Small means low risk and quick to review: wording, spacing and styling, a small bug fix, a test, documentation or a rule in this file.
  - Give each change its own commit, and list each one in the PR description, with its issue ("Closes #N") where it has one.
  - Stop adding once the external review has started, because the reviewed commit must not move; only review fixes go in after that. Later small changes start the next banked PR.
  - A change keeps its own PR when it is large, or touches sign-in, dealership access, billing, the database, dependencies or performance.
- Nothing merges without an external review (owner, 29 Nov 2026). `main` is protected by the "Protect main" ruleset (owner, 12 Dec 2026, #793): PR required, required checks (backend, mobile, secrets, documentation-governance), not strict, no force-push, no deletion, no bypass actors, merge commits and squash allowed. It has no GitHub approval rule: there is one GitHub account, which can't approve its own PRs. Approval is the external reviewer's written pass plus the owner's "clear". A required approval is added only if the reviewer gets their own account.
- Never add bypass rules, and never bypass the protection.
- Merge only a PR the external reviewer has approved in writing (their reviews arrive as comments) **and** only when the owner says so in their own words for that PR: "clear", "clear to merge", "457 464 clear".
- A pasted reviewer verdict ("Passed", "Passed, awaiting CI") is **not** clearance (7 Dec 2026). Report it and wait.
- **A reviewer's pass survives a clean merge of `main`** (owner, 18 Dec 2026, #1309). After the reviewer passes a head, these later commits don't need their re-review: a merge of `main` with no conflicts, and changes the reviewer asked for. CI must be green on the new head, and the merge note lists those commits. A merge of `main` that needed a conflict resolved, or any other change, still goes back to the reviewer.
- Never set up a background auto-merge without the owner's "clear".
- **Schema changes need the owner job first** (owner, 15 Dec 2026, #1103). A PR that adds or changes a table or an index (the `schema-migration` check lists them) merges only after the owner job (`database_roles.py prepare`, owner login) and the restricted `check` have passed in development for its head, its body's "Database migration" section says "Owner job: done in development for shape <fingerprint>", and the reviewer has confirmed it from the `check` output. The CI check is a declaration only, not proof. The merge note says so. A changed index definition gets a new name; the old index goes in a later PR, once no build in use needs it. Never disable Railway's pre-deploy check, and never put owner credentials in the API, the repo or a log. Steps: `docs/architecture/deployment-and-release.md`, Schema changes.
- Merging needs green CI on the exact reviewed head (or on the head after a clean merge of `main`, as above).
- Honour the reviewer's conditions (for example, no production auto-deploy).
- Merge stacked PRs bottom-up, with merge commits. Retarget each one to `main` and merge `main` into it so CI checks the combined code (unless the next rule applies). Don't delete branches when merging.
- Branch cleanup happens only when the owner asks (11 Dec 2026, #820). It deletes only branches whose tip commit is reachable from `main` (`git merge-base --is-ancestor <tip> origin/main`), so every commit stays in git after the branch goes. A merged PR's head that is not in `main`'s history (squash or rebase merge) is kept, or first saved as a verified git bundle in the private reports store. It never deletes `main`, a branch an open PR uses (head or base), unmerged work, or commits pushed after a merge. Keep the list of names and tip commits in the private reports store, so a deleted branch can be recreated from `main`'s history (`git push origin <tip>:refs/heads/<name>`).
- **No extra CI run for independent changes on `main`** (owner, 8 Dec 2026). A PR whose CI passed on its reviewed head may merge on that run, without merging `main` in, only when all of these hold. Otherwise merge `main` in and re-run as usual.
  - **No shared files.** Compare `git diff --name-only <passed head>...origin/main` (what `main` gained) with `git diff --name-only origin/main...<passed head>` (the PR's own files). No file may be in both. Documentation under `docs/`, which no test or build reads, doesn't count as a shared file when GitHub can merge the PR without a conflict. This is only the first screen.
  - **Clearly independent.** `main`'s new changes can't interact with the PR. Qualifying examples: documentation that doesn't run, or web-app-only changes against a backend-only PR, with no shared contract.
  - **No shared ground.** Either side touches none of these: dependency manifests or lockfiles; build, CI or container configuration; database schema, tables, indexes, migrations or table setup (in `docstore` or `core/startup.py`); authentication, tenancy or security code; or a module, API or contract the other side calls or relies on. Narrowed by the owner on 18 Dec 2026 (#1333): other `docstore` code changes (query helpers, projections, read paths) are shared ground only when the other side calls the changed functions; they don't force a rerun on their own.
  - **Anything else gets the reviewer's check.** For any other change with no shared files, the reviewer confirms in writing that the two have no dependency or contract between them. When in doubt, re-run.
  - **`main` is green on its tip.** `main`'s CI has passed at its exact current tip: finished and successful, not running or cancelled.
  - **Nothing has moved.** Immediately before merging, the PR's head is still the reviewed head that passed, and `main`'s tip is still the one checked. If either moved, decide again.
  - **The stack is unchanged.** In a stack, no lower PR has changed since that run.
  - **Say which case applied.** The merge note states that this rule was used, and lists both sets of files.

  GitHub's merge still creates the combined commit, and `main`'s CI then checks it. `main`'s CI still finishes between merges (next rule).
- When merging several PRs, wait for `main`'s CI to finish between merges. A newer push leaves the running `main` job in place. A third push can replace the pending run, so that pending commit may miss deployment. Railway skips failed or cancelled runs. The separate archive job can warn without blocking an otherwise successful deployment.
- GitHub sometimes drops `pull_request` events. Then dispatch `ci.yml` and `container.yml` on the branch (`gh workflow run ... --ref`) and view those runs by ID.
- Post code reviews on the PR (as review comments) and audit or security findings as labelled GitHub issues, not in chat (29 Nov 2026). Chat gets a short pointer with the link. Leave approval to the external reviewer.

## Issues and labels

- **One issue per job** (owner, 12 Dec 2026; relaxes the 6 Dec rule). Each job that needs fixing or building gets a labelled issue **before** its branch or PR: bugs found while working, features, activation or deployment gaps, owner decisions that need code, and agent work.
- **Issues are for work still to do** (owner, 22 Dec 2026). Raise an issue only for work that is not done and still needs doing, or for planned work. Don't open one for work already finished, for checks or reviews, or to record what was done; that goes in the PR, the work log or a comment on the issue it belongs to. Work started in the same sitting doesn't need an issue of its own when an existing issue or PR already covers it.
- A job done in several PRs keeps its one issue; don't open sub-issues for the parts. Give the issue a checklist of the parts. Each PR says "Part of #N", and the PR that finishes the job says "Closes #N". Only "Closes" links the PR and closes the issue on merge.
- Small test-only, documentation or CI fixes for work that already has an issue use that issue; they don't need one of their own.
- Review findings fixed inside the PR under review are covered by that PR's issue. A finding that is a separate job (a different bug, a follow-up for later) gets its own issue straight away.
- Every new issue gets labels at creation (5 Dec 2026), from the existing set only (`gh label list`):
  - a type: bug, enhancement, feature, documentation or testing;
  - an area where one fits: security, governance, reliability, performance, mobile, business-rule, billing, maintainability;
  - `severity: low|medium|high|critical` for bugs and risks.
- Agent briefs give the existing issue or PR number and tell the agent not to create another issue. If the work needs an issue under the rules above and has none, and it can't be created first, creating it is the agent's first step.

## Commits

- Commit as `TradeAPP Engineering <engineering@tradeapp.local>`: `git -c user.name="TradeAPP Engineering" -c user.email="engineering@tradeapp.local" commit ...`.
- Deliverables never say "prepared with Claude".
- Stage only the files you mean to commit, and check `git show --stat HEAD` afterwards.

## Shell and editing

- Never use heredocs (`<<`, `<<<`), `python -` or `python -c`, not even as a no-op (asked 1 Dec and 5 Dec 2026). On this Windows setup they mangle escapes or hang. Write the script, message or comment body to a file and run or pass that file (`-F file`).
- Prefer the editor tools to scripted edits.
- Files keep LF line endings. A script that edits files must write LF (`open(..., newline="")` or bytes). After any scripted edit, check `git diff --stat` and fix any CRLF before committing; twice a whole file showed as rewritten.
- Never read or print `backend/.env` or any secret.

## CI and testing

- CI is the full check. Don't run the full test suites or the full type check (`tsc`) locally before pushing; push and read CI's result, then fix the specific failure (1 Dec 2026).
- **Every push first passes the quick local check** (owner, 18 Dec 2026, #1322; replaces the 1 Dec "no lint locally" rule). `.githooks/pre-push` runs `scripts/prepush.sh` on what the branch changes against `main`: lint errors on changed app files, the changed app test files and the rule tests (no AI wording, no data-source names, silent catches, dependency boundary), pyflakes on changed server code, a compile of changed server tests, and the documentation check. About a minute. A failure refuses the push. Enable it once per clone with `git config core.hooksPath .githooks`. Skip only with `SKIP_PREPUSH=1` and say why in the PR.
- A test file that is new or changed in this push may also be run on its own locally (7 Dec 2026); set `PREPUSH_DATABASE_URL` to a disposable test database and the check runs changed server test files too.
- Never wait for CI before handing back (7 Dec 2026). After a review fix: push, post the per-point reply on the PR, and tell the owner at once that it is ready for re-review, with the commit. At most, start a background watch. Fix CI failures when they show up.
- Merging still needs green CI on the reviewed head.

## Review rounds

- When fixing review findings, skip browser checks and preview merges unless the fix changes what is on screen (3 Dec 2026). Rely on tests and CI. Don't restart the shared dev server for them.
- Don't chase CI failures inherited from a lower branch in a stack: note them and move on.
- Merge the stack up before starting a round, and batch a PR's re-review findings instead of reacting to each review.
- Re-review comes first; CI is dealt with after.
- Visual work (new screens) still gets the side-by-side comparison (see Design and UI).

## Secrets and the public repo

- The repo is public (owner, 28 Dec 2026; it was private from 17 Dec, with short public spells). Only the owner changes that; don't suggest it. CI and scripts that read the repo from GitHub use the job's own token (`GITHUB_TOKEN`), never an anonymous read. Anyone can read everything committed, history included.
- Secrets live only in the environment (`backend/.env` locally, Railway variables when hosted), never in git, chat, issues or PR text.
  - Exception (owner, 31 Dec 2026, #1628) for the dedicated website Ava preview key only. Store it in AWS Secrets Manager. Only the preview runtime needs the key to supervise calls. This does not authorise moving other credentials.
  - Exception (owner, 14 Dec 2026, #866) for email and SMS provider credentials only. An admin may install them in the cockpit after fresh strong authentication. Seal them with `core/field_crypto` in Neon, keep them write-only and audit changes. Railway variables remain an explicit fallback. If an installed key cannot be read, pause that provider. The encryption key stays outside the database in Railway.
- Supplier keys (including trial keys) never go in the repo or in notes.
- **Register every secret** (owner, 15 Dec 2026, #1163). A change that adds a secret, a credential or an outside account adds its entry to `backend/core/secrets_register.py` in the same pull request: what it is for, where its value lives and how to change it. CI fails on an unclassified setting, sealed key, workflow secret or Worker binding. An outside account with no setting in the code can't be detected, so the author adds it and the reviewer checks for it. The register and its cockpit screen never hold, show or accept a value.
- Vendor documentation (the local `api docs/` folder) stays out of the repo. Committed Postman collections or examples use placeholders, such as `{{api_key}}`.
- No PDF ever goes to GitHub (4 Dec 2026): `*.pdf` is in `.gitignore`, `.githooks/pre-commit` refuses staged PDFs (enable it with `git config core.hooksPath .githooks`), and CI fails on any tracked PDF.
- Client reports, technical-pack PDFs and work logs belong in the private reports store, never in this repo.
- Before every commit, check nothing sensitive is staged.

## Product rules for dealers and customers

### No AI wording (5 Dec 2026)
- Nothing a dealer or customer sees mentions AI: screens, PDFs, emails, SMS, WhatsApp, push, labels, disclaimers and error messages.
- Never say AI, ChatGPT, OpenAI, Gemini, model, prompt or "generated". Use plain words, such as "Market estimate".
- The admin cockpit (TradeAPP staff only) may use AI wording. Internal code names are fine.

### No data-source names (5 Dec 2026)
- Dealers and customers never learn where vehicle data comes from: not on screens, PDFs, report notes, labels, generated text, the privacy policy screen, or error messages. Never pass a vendor exception's text (`str(e)`) to a dealer.
- Never name OutVIN, Kredo, CarTrust, Bimmervin, mbtools, JLR OSH or any other supplier. Say what the data is ("factory options", "accident and claim history", "ownership history").
- Exceptions: TransUnion may be named (the "TransUnion trade" label is wanted), always in full, never "TU". NaTIS may be named too, on dealer screens and in tester notes (owner, 8 Dec 2026). Listing marketplaces (AutoTrader, WeBuyCars, Cars.co.za) may be named and shown with their logos to label links to their live listings (7 Dec 2026).
- Manufacturer names describing the car are fine. The admin cockpit, operations, partner-API admin and logs may name suppliers.
- Grep user-visible strings for supplier names when touching report code.

### Dealer report privacy (7 Dec 2026, #466, #467, same rule as #404)
- The dealer's ownership report (TradeAPP's PDF and the app view) **shows** owners' names and initials, ownership dates and owner status.
- It **hides** ID numbers, passport numbers, phone numbers, email and street addresses.
- It never gives a report link, in a view, a PDF or an API response.
- Admins only: the supplier's original report PDF (#390) and the CarTrust certificate (#471).
- Personal data in stored reports is encrypted at rest (as SEC-03 seals ID and bank numbers, PR #472). The `id_number` callback field is never stored.
- Supplier data reaches dealers only through an allowlisted view that keeps names, hides identifiers and contacts, and drops links. Tests walk dealer responses for these fields.

### Covers
- **Covers are not blind to the car's owner** (5 Dec 2026). The dealer who loaded the car sees each cover's agent name, phone and dealership, with Call and WhatsApp. Only other covering agents can't see each other's covers. Copy that calls covers blind must match this.
- **Any cover can be accepted** (6 Dec 2026). Every open cover gets its own "Sell to" action. "Highest" may be marked or sorted first but is never the only choice. The outcome lets the dealer pick any covering dealer, "sold elsewhere", or stock.
- **Never pre-pick the sale price** (7 Dec 2026). No one-click "sell for the best cover", no single amount in status pills. Let the dealer choose the buyer. The desktop covers panel may show the highest cover and its percentage against trade (owner, 12 Dec 2026, #884); on the dealer's own car page the needle gave way to the mileage-for-age chart (owner, 15 Dec 2026, #1101).
- On a sale to a covering dealer, the winner gets a push; other covers are marked closed with no push. Cover statuses include active, declined, accepted, closed and cancelled.

### Cover window (7 Dec 2026, #454; days chosen by the dealer 14 Dec 2026, #1063)
- The dealer chooses how many days the car stays in the live feed when loading it: buttons for 7, 14 and 21 days, or Other, 1 to 30. 14 is already picked. It is set only on Submit, or when the car is edited and sent again (`feed_days` on the car). Cars without a choice have 14.
- During those days, from loading or from re-submission after an edit: the car is in the live feed (Give cover). Dealers may give and re-price covers, including after a decline (#442). A re-submitted car starts its days again.
- After its last day: the car leaves the live feed and stays only in the loading dealership's list. No new covers, no re-pricing.
- Covers have no timer. Covers given during those days stay valid; the owner can still sell to any of them, decline one, or record no deal, a sale elsewhere, or stock.
- Recording an outcome accepts the chosen cover and closes the others.
- **Condition changes (#873, 14 Dec 2026).** Confirm a material change to condition, inspection findings or recon before cancelling all active covers. Cancel leaves the record untouched. On confirmation, log each cancellation with its reason, notify the covering dealers and restart the live feed for the car's own number of days from `cover_relisted_at`. Keep the original submission date. Changes limited to mileage, photo evidence or private detailer instructions leave covers alone.
- No "cover expires" countdowns or sweeps. The days belong to the car's place in the feed: "Open for covers until..." (owner, 18 Dec 2026, #1339; was "In the live feed until"). Cover counts read "2 covers received" and the top figure "Highest cover".
- Archive after 30 days (`ARCHIVE_AFTER_DAYS`) or at the end of the fresh feed window, whichever is later. Covers expired by the old sweep before #455 stay expired.
- This replaces the 3 Dec handoff's 14-day cover expiry, countdowns and expiry notices.

### Dealer buy-in (11 Dec 2026, PR #819)
- Dealers record My Offer on the vehicle page. Dealers no longer record a buy-in.
- The API keeps historical buy-in values and their existing lock for compatibility. The remaining dealer profit displays and PDF are being retired under #833.

### Outcome storage (3 Dec 2026, #211)
- Deal done = `done: true`, `sold: true`, `sale_price_zar` (agreed), `deal.buyer` {kind cover | outside | stock, `cover_id`}.
- No deal = `done: false` + `deal.no_deal_reason`.
- My Offer = `deal.dealer_offer_zar`. Historical buy-in = `deal.purchase_price_zar`, retained on existing deals. Dealers do not enter it when recording an outcome.

### TradeApp Trust Report (7 Dec 2026, #489, #491, PR #492)
- **The brand is spelled "TradeApp"**, as in the logo, wherever a dealer, customer or admin reads it (owner, 25 Dec 2026, #1536).
- The valuation PDF is the "TradeApp Trust Report" everywhere: the document, its filename and the app's buttons.
- The standard Trust Report and the Give Cover copy contain vehicle information and photos. The submitting dealership can also choose **Trust Report + Offer** for the customer or **Dealer File** for internal use (11 Dec 2026, #817). Both can include the recorded My Offer, which is separate from the actual buy-in. If the dealer skips the offer, its section is omitted. The cover schedule appears only in the Dealer File, which is marked internal on every page.
- Every report is digitally sealed when built (`core/pdf_seal.py`). Production needs a CA-issued document-signing certificate; development uses a self-signed one from `backend/scripts/make_pdf_seal.py`.
- It fails closed: a configured but unusable certificate stops the report; the commercial service never builds an unsealed one; a hosted non-commercial server needs a certificate or `PDF_SEAL_ALLOW_UNSIGNED=true`.
- Supplier data is printed only through the cleaner in `services/cartrust_ownership` (`_json_sections`, `cell`, `person_text`), never straight into a Paragraph. Add sentinel tests (`test_trust_report_privacy.py`) for any new path. Known side effect: engine numbers are hidden in ownership tables (#498).
- Every report has a terms and conditions page (`pdf_valuation/terms.py`). The wording is the owner's legal text; don't tidy it without asking.
- Proper sections and spacing; headers and information line up. Build every section from the shared blocks in `pdf_valuation/theme.py`, and render and look at every page before showing it.
- Show the owner the rendered PDF opened on screen; file cards in chat were not visible to them.
- TradeAPP gives no valuation of its own: the TransUnion trade value is accepted at submission.

### Billing (11 Dec 2026, #862; replaces the 3 Dec "no charges" rule)
- Billing runs on Lago, self-hosted, and is off unless `BILLING_ENABLED` and the Lago settings are set. The design is in `docs/architecture/billing.md`.
- Charges: a monthly subscription per payer (pro-rata by day), plus one item per report (owner, 23 Dec 2026, #1479). The items are ownership history, accident and claims history, service history, the spec data report (code `vin_report`), finance history, tyres and recall analysis, and the Trust Report fee (code `trust_report`, once per car). Each item can be switched on or off and has a rand price and a credit price. Every price is set by an admin, never in code.
- **Credits** (owner, 23 Dec 2026, #1479). Prepaid credits belong to the payer (`clients.payer_for`).
  - A manager requests one of the admin's bundles in Profile. That is a tax invoice: a Lago one-off invoice, with VAT and the same numbering.
  - The credits are added only when its payment is recorded, once.
  - At capture, credits pay first, in the charge's own transaction. That happens only when the item's credit price is above 0 and the balance covers all of it; otherwise the charge goes to Lago in rands.
  - No part payments. Credits never pay the subscription and never expire. A credit-paid charge is never sent to Lago.
  - Every movement is a ledger row with an idempotency key.
  - An unpaid credit invoice gets no reminders and never causes a hold.
- A dealer group or each dealership pays, set per client. Tax invoices with 15% VAT, issued on the 1st, due on the 7th; reminders on the 7th and 14th; on hold 14 days after the due date.
- Lago does the billing (usage totals, pro-rata, VAT, numbering, issuing). TradeAPP records charges, draws and seals the invoice PDF, takes payments, sends the emails and decides holds.
- A charge is recorded only for what the dealer received, once, in the same write as the delivery. Never for an admin, a failed order or a switched-off item.
- On hold: sign in, view everything, pay, record outcomes and My Offer, decline covers. No submitting, report orders, covers or downloads. Invoices, balances and credits show to managers only.
- No price or fee wording outside billing: VIN reports and report screens show no prices; there is no submission fee or agreement popup.
- Kept from the old module: rewards, partner API usage counting, the dealer's own invoice details (and its PDF button), and the dealer-write security recheck (`tenancy.write_guard`).
- Trash keeps deleted records indefinitely (`TRASH_RETENTION_DAYS` stays 0).

### Stored PDFs (6 Dec 2026, PR #384)
- Stored PDF versions are on in hosted development (`STORED_DOCUMENTS_ENABLED=true`). The code default stays off.
- Features the owner must test are switched on in development once merged; the reviewer's activation gaps are fixed in follow-ups before production. Merge clearance and activation permission are separate.
- Storing the PDFs as base64 in Neon is accepted only until private storage (#148, Cloudflare R2); that work must move `stored_documents` too. #148 is moved up the queue, to follow the 8 December speed-and-cost work, because PDFs in Neon go against the design principle (owner, 8 Dec 2026).
- Cover terms: dealers don't choose "Subject to view" or "Firm". A cover is marked "subject to view" only when the car is unseen ("Vehicle unseen" on submit), as the code does (owner, 8 Dec 2026). Keeping the latest 5 versions per car, PDF type and audience is accepted (#364).

### Other dealer-portal decisions (3 to 4 Dec 2026, #211)
- Submit wizard: the Overall condition word is stored as its own field and shown to other dealers; the condition pills are numbers for the valuation (Poor 3, Fair 6, Good 9, Excellent 10); picking Overall pre-sets the pills. Phone gets the same four steps stacked (step strip on top, no summary). Keep the paint and accident follow-ups, recon line photos, the "Vehicle unseen" toggle and "Enter manually".
- Province is picked for each car on Submit from the nine provinces, starting with the dealership's (owner, 25 Dec 2026, #1558; was the dealership's only). An admin sets the dealership's own. Body type is picked on Submit.
- Request access is stored on the server and emailed to support; admins still create accounts. Access requests are kept 180 days.
- Support shows today's support contact details and hours, kept in one place. Send feedback is emailed to support, not stored.
- FAQ answers come from today's rules, with no "What does a submission cost?".
- Password is changed in the app, current password first; then every session ends and the dealer signs in again (#250, 4 Dec; replaces the reset-link email).
- Profile (#228): the weekly summary gives ordinary dealers their own figures and managers their dealerships' totals; contact details stay admin-only (no Edit on Contact); the business address stays one stored field.
- Saved searches have Push, Email and WhatsApp alerts. WhatsApp goes through the Meta WhatsApp Cloud API; the scan link by SMS through BulkSMS. The owner supplies both accounts (Railway secrets).
- Rewards use the design's layout with the current backend rules (one voucher); Rewards is switched off on the server for now (#440, `REWARDS_ENABLED`). A submission whose reward point is spent can't be deleted (409). A fulfilled voucher code is emailed to the delivery address.
- Weekly trading summary: email and push. Dead-notice alerts go to `SUPPORT_EMAIL`.
- Recalls "Check now" is for owners only.
- The privacy policy stays as is; its update is tracked in #247.
- Hosted development has a temporary two-factor-off switch for named test accounts (#249, `MFA_TEST_OFF` + `MFA_TEST_OFF_EMAILS`).

## Design and UI

- **No centred columns.** No screen (dealer or admin) wraps its page in a centred max-width column with big equal margins on both sides, even when a mockup draws one (1 to 2 Dec 2026). Content may stop short of the right edge, left-aligned at the normal page padding (clarified 6 Dec 2026). On wide screens fill the space with layout: cards side by side, multi-column forms. Compact widths are fine for dialogs, sheets, tooltips and short helper text.
- Before shipping a screen, search its page containers for `maxWidth`, `alignSelf: "center"` and `marginHorizontal: "auto"`, and check a screenshot at 1440 px and wider.
- Exception: build a centred column only when the owner explicitly asks for one. The owner asked for the dealer portal's desktop centred column (1600 px, widened so Give cover fits four cards across), with the design background filling the window outside it (3 and 7 Dec 2026). Never introduce one unasked.
- **Match mockups visually.** Build from the mockup or prototype files, never from a written summary of them, and don't reuse old components where the design shows something different. Render the design and the app side by side at the same sizes, list every difference, and fix them before calling anything done (3 Dec 2026: a whole redesign was dropped for skipping this).
- **Car Feed adopted** (7 Dec 2026, #474). The dealer portal takes the Car Feed prototype's whole look (its design system replaces the earlier Barlow and sage redesign) and its screens (#476 design system, #477 to #485 screens).
  - Reference: `docs/design/prototype-car-feed` (DESIGN.md for the system, README for mock-versus-real and the screen-PR checklist, `tools/` for the server and checks). No on-screen "Prototype" label. Never deploy the folder.
  - Each screen PR shows prototype and app side by side at 1440x900, 390x844 and 1280x720 with every difference fixed.
  - The Car Feed is the only dealer UI (#622, 8 Dec 2026); code lives in `mobile/src/redesign/`. The `EXPO_PUBLIC_DEALER_REDESIGN` switch is gone.
  - Night is the default; Profile, Appearance offers Night and Day (8 Dec 2026, #521, #523). Car photos and the camera stay Night; the charcoal logo is used on light.
  - Market and Industry news need a data source before they ship.
- **The prototype is UX/UI only** (7 Dec 2026). Engineering stays separate. Base every term, field and flow on the code on `origin/main` (`mobile/src/redesign/*`, fetch first) and copy its wording; no guesses. Modules the server switches off stay off in the prototype (Rewards, #440).
- After every prototype round, run the Impeccable detector (`.claude/skills/impeccable/scripts/impeccable detect --json`) on every route at 1440x900 and 390x844, plus a source scan of the folder.
- Admin screens are unchanged by the dealer redesign. Light-theme or mobile layouts the prototype lacks are derived from its tokens and shown to the owner first.

## Documentation and reporting

- **Docs are verified, not assumed** (2 Dec 2026). A document is current only after a full read-through where every status claim is checked against GitHub (`gh pr view N`) and the code on `main` (`git show origin/main:<file>`): summary, counts, callouts, tables, figures and prose. Derive counts from data. Mark target designs as "target" with a "Today" view; never let a target read as built. Name open PRs "in review".
- **The technical pack** is the client's technical backup: one detailed architecture PDF per module, with diagrams. Update the pack docs that cover a module in the same piece of work that changes it, rebuild them, and add a HISTORY row. The row goes in the PR's own `docs/history/pending/<branch>.tsv`, not at the end of the doc's table, so open PRs don't conflict on it; a docs-only PR folds the pending rows in with `scripts/documentation/fold_history.py` (see `DOCUMENTATION_STANDARD.md`). A doc that has drifted from the code is a defect. A new system gets its own doc. The repo's `docs/deployment/*.md` and design docs count as documentation too.
- **Billed work log.** Fixing TradeAPP is billed work. Keep a daily log: for each item the problem, then the fix, then how it was verified, grouped as decisions, other work (W-n), fixes (F-n) and features (N-n). Comment on each fixed issue with what was wrong, what changed, and the commit or PR.
- **What's changed PDF** (7 Dec 2026). Each work day also gets a colourful, icon-led, plain-English "What's changed" PDF for testers (later the production release notes). Each change has a number, an icon or category, what changed, why it matters, steps to try it, and what to report. Only what is merged and deployed to development; unmerged work goes under "Coming next" without steps. No code, PR jargon or file names. Same wording rules as screens (no AI, no supplier names). Icons drawn as vector shapes; no narrow centred column.
- Both daily PDFs live in the private reports store (never this repo), authored "TradeAPP Engineering". Start both when the day starts, put each day's work in that day's files, and update them as each item lands (PR opened, review round pushed, testable change deployed), not at the end of the day. Include agents' work and work in progress.
- **Finish before showing** (3 Dec 2026). Complete every step of a request and verify it yourself (screenshots, local flows) before handing anything over to look at. No "steps 1 to 3 are ready, try it". Interim messages only for blocking decisions.

## Agents

- Never launch subagents, forks, workflows or multi-agent skills unless the owner explicitly approves (30 Nov and 1 Dec 2026). An approval covers only the round it was given for. "Reviews are in" is not a request for agents.
- If a task would clearly benefit from agents, say so in one line and ask.
- Every approved agent brief carries the rules that apply: the issue number (don't create another), labels, no AI or supplier names, no centred columns, push and reply without waiting for CI, review-fix speed, and the design principle.

## Local development and preview

- Every change also lands on the local preview at once: merge the PR branch into the local `preview/main` branch (never push it), apply any migration it needs, install changed packages, and restart the dev server (2 Dec 2026). Review fixes that don't change the screen are the exception.
- Start the local server with two-factor off: `MFA_TEST_OFF=1 npm run dev` from the main checkout. Local testing flags go on the start command, never into `backend/.env`.
- Local Postgres restart: stop it with `pg_ctl stop -D .data/pg`; if that fails, check whether Postgres still listens on port 5433 and stop that process. Delete `.data/pg/postmaster.pid` only when no Postgres is running.
- Local test accounts get short, memorable login names and an easy password the owner can type from memory, never random ones (3 Dec 2026). This is for the local embedded database only; hosted servers and real accounts keep strong values.

## Tooling note

- On the owner's machine, shell commands may be rewritten through RTK, a local token-saving CLI proxy (`rtk proxy <cmd>` runs a command unfiltered). It changes nothing in the repo.
