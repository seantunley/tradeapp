# TradeAPP

A vehicle-valuation platform for South African dealerships. Dealers submit vehicles, TradeAPP prices them,
managerial dealers place blind cover offers, and the platform tracks deals, VIN reports, billing and rewards.
One codebase serves iOS, Android and the web.

## Repository layout

```
backend/            FastAPI API (Python 3.11) on PostgreSQL
  server.py         configuration, database client, app, middleware, router registration, start-up
  routes/           the endpoints, one module per area (submissions, billing, cover, admin, ...)
  core/             shared building blocks (auth, storage, notifications, deals, start-up migrations)
  services/         vendor clients and larger domain helpers
  pdf_valuation/    the valuation PDF, one module per section; pdf_documents/ holds the other PDFs
  docstore/         PostgreSQL storage behind the document-style data API the code uses
  tests_docstore/   backend tests (in-process, against a throwaway PostgreSQL schema)
mobile/             Expo Router app (React Native + React Native Web)
scripts/dev.mjs     local runner (embedded Postgres + API + web app)
docs/               privacy policy source
API_REFERENCE.md    endpoint reference
```

## Stack

| Layer | Technology |
| --- | --- |
| API | FastAPI, PostgreSQL (asyncpg) |
| App | Expo Router, React Native, React Native Web |
| Auth | JWT |
| AI | OpenAI (text), Google Gemini (licence-disc reading) |
| Email | Postmark (or a mail server), through the notification layer |
| Push | Firebase Cloud Messaging, Apple Push Notification service |
| Files | PostgreSQL for now (development); Cloudflare R2 planned (SEC-04) |
| Vehicle data | Kredo, CarTrust, OutVIN, BimmerVIN, MBTools |

## Running locally

Prerequisites: Node 22+, [uv](https://docs.astral.sh/uv/), Yarn 1 (via `npx yarn@1.22.22`).

```bash
npm install                                   # local Postgres runner
cd backend && uv venv .venv --python 3.11 && uv pip install --python .venv -r requirements-dev.txt && cd ..
cd mobile && npx yarn@1.22.22 install && cd ..
cp backend/.env.example backend/.env          # then fill in the values (never commit .env)
npm run dev                                   # Postgres + API (localhost:8001) + web app (localhost:3000)
```

Other commands: `npm run db` (Postgres only), `npm run import-data` (load a JSON export), `npm run test:backend`,
`npm run build:web`, `npm start` (production layout: one server for API and web app).

Backend tests live in `backend/tests_docstore`: they run the real app in-process against a throwaway PostgreSQL
schema (no running server, test accounts or vendor calls) and run in CI on every pull request.

Test accounts come from the data you import; credentials are never stored in this repository. The seeding and
media-kit scripts read them from `TRADEAPP_TEST_ADMIN_PASSWORD`, `TRADEAPP_TEST_DAVE_PASSWORD` and
`TRADEAPP_TEST_DEALER_PASSWORD`. `backend/scripts/seed_test_dealers.py` makes test dealers in a local database only: it
refuses a hosted one, and refuses to run without its two passwords or with `APP_ENV=production`.

## Data conventions

- **Ownership.** `dealership_id` is the owning dealership. Every access check, report and billing total
  uses it. On submissions and drafts, `dealer_id` is the user who created the record: older rows only have
  `dealer_id`, so read the submitter as `submitted_by_user_id or dealer_id`. Per-person records (rewards,
  push tokens, password resets) use `user_id`. Cover offers use `agent_user_id` and `agent_dealership_id`.
- **Timestamps.** UTC ISO 8601 strings from `now_utc()` (`2026-11-30T09:15:00.123456+00:00`). They compare
  correctly as text. Pure dates (`payment_date`, `period_start`, `last_service_date`) are `YYYY-MM-DD`.
  Some imported rows end in `Z`; this only affects ordering within the same second.
- **Money.** Billing stores integer cents (`*_cents`); other features store rands (`*_zar`). Convert with
  `zar_to_cents()`. Don't mix the two in one calculation.
- **Passwords.** Only `password_hash` (bcrypt). The legacy `password_hashed` copy is merged and removed at
  start-up.

## Versioning and releases

- One version number (SemVer) for the API, web, iOS and Android. It lives in `backend/app_version.py`,
  `mobile/app.json`, `mobile/package.json` and `package.json`, and is updated automatically.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org): `feat:` (new feature,
  minor bump), `fix:` (patch), `sec:` (security fix), `feat!:` (breaking, major), `chore:` / `docs:` / `ci:`.
- On every merge to `main`, release-please keeps a release pull request up to date with the next version and
  `CHANGELOG.md`. Merging it tags `vX.Y.Z`, which triggers the production release.
- Store build numbers are managed by EAS. JavaScript-only fixes ship as over-the-air updates
  (runtime version policy: fingerprint); native changes need a new store build.
- `GET /api/` reports the running version and commit. `GET /api/app-config` tells installed apps the minimum
  supported version; raise `MIN_APP_VERSION` on the server to require older builds to update.

## Contributing

Work on a short-lived branch (`feat/…`, `fix/…`, `sec/…`, `chore/…`) and open a pull request into `main`.
`main` is protected: a review and passing checks (backend, mobile, secrets) are required. See `SECURITY.md`
for reporting vulnerabilities.
