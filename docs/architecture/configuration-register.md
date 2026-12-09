# Configuration register — living infrastructure and application variables

**v2.2 | 2026-12-09 | repository baseline [7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164)**

This register covers every unique variable in backend/.env.example plus observed provider names. The example file is CI checked by test_env_example.py. Example values below are not claimed to be code defaults or deployed settings; use the relevant technical reference for verified defaults. Railway OAuth returns names only. Vercel returns visible variable names and target scope. Never commit actual secret values, DSNs, recovery keys, customer data or provider bypass credentials. "Present" means a name was returned, not that its value is nonblank, correct or enabled. "Not listed" means not returned, not necessarily absent from runtime. Provider-injected names and image defaults can differ.

## Backend variable register

Location for backend settings: Railway tradeapp-dev / development / tradeapp-api, or isolated local environment. Requiredness and dependencies in example comments; confirm source for exact validation.

| Variable | Secret classification | Railway name observation | Repository example value (not live) | Description from example comments |
| --- | --- | --- | --- | --- |
| `APP_STAGE` | Review classification | Present | Blank | Database (local runs use embedded Postgres when DATABASE_URL is empty) production (default) or development/test. In production the server refuses to start with test bypasses set, and public forms are refused while Turnstile is not configured. Any other value stops start-up. production (default) or development: development marks the hosted development server, which keeps APP_ENV=production. Only testing features read it (the ChatGPT subscription); remove it for the commercial launch. |
| `APP_ENV` | Review classification | Present | production | See source and feature-specific reference. |
| `DATABASE_URL` | Yes / protect | Present | Secret / withheld | In production it must end with ?sslmode=verify-full (TLS with the server's certificate checked). |
| `DB_NAME` | Review classification | Present | tradeapp | See source and feature-specific reference. |
| `DB_POOL_SIZE` | Review classification | Present | 10 | See source and feature-specific reference. |
| `DB_STATEMENT_TIMEOUT_MS` | Review classification | Not listed | 30000 | Database limits (#105), milliseconds; 0 turns one off, empty sends nothing (set them on the database role instead) |
| `DB_LOCK_TIMEOUT_MS` | Review classification | Not listed | 10000 | See source and feature-specific reference. |
| `DB_IDLE_TX_TIMEOUT_MS` | Review classification | Not listed | 120000 | See source and feature-specific reference. |
| `DB_ACQUIRE_TIMEOUT_S` | Review classification | Not listed | 10 | Seconds a request waits for a database connection before a 503 |
| `MAX_CONCURRENT_REQUESTS` | Review classification | Not listed | 200 | API requests handled at once per server; more wait up to 5 s, then get a 503 |
| `APP_ECONOMY_MODE` | Review classification | Present | false | DEVELOPMENT ONLY. Before commercial production: set APP_ECONOMY_MODE=false, remove the interval override, and disable EXPO_PUBLIC_APP_ECONOMY_MODE in Vercel. Keep APP_ENV=production in hosted development; this flag never weakens security. |
| `JWT_SECRET` | Yes / protect | Present | Secret / withheld | Auth and secrets: long random values, unique per environment |
| `JWT_EXPIRES_IN` | Review classification | Present | 604800 | See source and feature-specific reference. |
| `JWT_PREVIOUS_SECRETS` | Yes / protect | Not listed | Secret / withheld | Rotation (SEC-05, core/jwt_keys.py): the old JWT_SECRET goes here while its tokens run out, then is removed. Leave it out after a leak: every token the old key signed ends at once. |
| `PUSH_IMAGE_URL` | Review classification | Present | Blank | Android push: the full-colour logo shown in the notification (a public https image URL, e.g. the web app's /icons/icon-192.png on a public address). Unset: no image; the status-bar icon is the app's white silhouette. |
| `MFA_TEST_OFF` | Review classification | Present | Blank | Testing only: the accounts in MFA_TEST_OFF_EMAILS (comma-separated) sign in without two-factor. Locally an empty list means every account; the hosted development server (APP_STAGE=development) needs the list; the commercial service refuses to start with it. Unset it to put two-factor back for everyone at once. |
| `MFA_TEST_OFF_EMAILS` | Review classification | Present | Blank | See source and feature-specific reference. |
| `ADMIN_SESSION_SECONDS` | Review classification | Not listed | 43200 | Admin, manager and group-manager sessions (seconds; default 12 hours) |
| `SECRET_KEY` | Yes / protect | Not listed | Secret / withheld | See source and feature-specific reference. |
| `PUBLIC_PDF_SECRET` | Yes / protect | Present | Secret / withheld | Signs public valuation PDF links. Required in production (at least 32 random characters, or SECRET_KEY); start-up refuses without it. Changing it invalidates links issued before. |
| `ADMIN_EMAIL` | Review classification | Present | Blank | See source and feature-specific reference. |
| `SUPPORT_EMAIL` | Review classification | Not listed | Blank | Where dealer access requests and Support feedback are emailed (default dave@fourbuy.co.za). |
| `ADMIN_PASSWORD` | Yes / protect | Present | Secret / withheld | At least 12 characters in production. |
| `WEBAUTHN_RP_ID` | Review classification | Present | Blank | Passkeys (WebAuthn). Required in production: the domain passkeys belong to, and the comma-separated https:// addresses the web app is opened from. Empty in development means localhost. Changing the domain makes every registered passkey stop working. |
| `WEBAUTHN_ORIGINS` | Review classification | Present | Blank | See source and feature-specific reference. |
| `MFA_ENCRYPTION_KEY` | Yes / protect | Present | Secret / withheld | Encrypts stored authenticator-app secrets (passkeys and MFA, PR #80). Required in production once #80 is merged. |
| `APP_BASE_URL` | Review classification | Present | Blank | Public URLs Required in production: password-reset links point here and nowhere else (never taken from the request). |
| `PUBLIC_BASE_URL` | Review classification | Present | Blank | See source and feature-specific reference. |
| `CORS_ALLOWED_ORIGINS` | Review classification | Present | Blank | See source and feature-specific reference. |
| `TRADEAPP_ORIGIN_SECRET` | Yes / protect | Present | Secret / withheld | Cloudflare-to-Railway gate. Staged rollout: off until every API client and callback uses the Worker. Only GET/HEAD /api/operations/live and /ready stay directly open. A separate random secret (32+ printable ASCII chars, no spaces); never EXPO_PUBLIC_*. |
| `TRADEAPP_ORIGIN_MODE` | Review classification | Present | off | See source and feature-specific reference. |
| `WEB_SESSION_COOKIE` | Review classification | Not listed | Blank | SEC-11: the web app's session in an HttpOnly cookie instead of browser storage (on, or empty for off). Needs the web app and API on one site (app. and api.tradeapp.co.za); switch on together with EXPO_PUBLIC_WEB_SESSION_COOKIE=true. |
| `MIN_APP_VERSION` | Review classification | Not listed | 0.0.0 | See source and feature-specific reference. |
| `IOS_STORE_URL` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `ANDROID_STORE_URL` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `RESEND_API_KEY` | Yes / protect | Not listed | Secret / withheld | Email (Resend) |
| `EMAIL_FROM_ADDRESS` | Review classification | Not listed | noreply@tradeapp.co.za | See source and feature-specific reference. |
| `EMAIL_FROM_NAME` | Review classification | Not listed | TradeAPP | See source and feature-specific reference. |
| `WHATSAPP_TOKEN` | Yes / protect | Not listed | Secret / withheld | WhatsApp alerts for saved Give cover searches (Meta WhatsApp Cloud API; #211). Until both are set, WhatsApp alerts are skipped and logged. WHATSAPP_TEMPLATE is an approved template taking two values: search name, car. |
| `WHATSAPP_PHONE_NUMBER_ID` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `WHATSAPP_TEMPLATE` | Review classification | Not listed | new_match | See source and feature-specific reference. |
| `BULKSMS_TOKEN_ID` | Yes / protect | Not listed | Secret / withheld | Scan link by SMS from Get cover (BulkSMS; #211). Until both are set, no SMS is sent and the link is shown on screen. |
| `BULKSMS_TOKEN_SECRET` | Yes / protect | Not listed | Secret / withheld | See source and feature-specific reference. |
| `OPENAI_API_KEY` | Yes / protect | Not listed | Secret / withheld | AI (GOOGLE_API_KEY is accepted as an alias for GEMINI_API_KEY) |
| `ANTHROPIC_API_KEY` | Yes / protect | Not listed | Secret / withheld | Claude: normally loaded in cockpit > AI (stored encrypted); this is used only when none is loaded there |
| `GEMINI_API_KEY` | Yes / protect | Not listed | Secret / withheld | See source and feature-specific reference. |
| `GOOGLE_API_KEY` | Yes / protect | Not listed | Secret / withheld | See source and feature-specific reference. |
| `GEMINI_MODEL` | Review classification | Not listed | Blank | Gemini model for licence-disc photo reading; models.gemini in the AI settings wins; blank = gemini-3.8-flash |
| `AI_TOKEN_ENCRYPTION_KEY` | Yes / protect | Present | Secret / withheld | ChatGPT subscription as the AI provider (admin cockpit > AI). The sign-in's tokens are encrypted at rest with this Fernet key (several, comma-separated, to rotate: the first encrypts); production refuses to store a sign-in without it. Generate one with python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())" Changing it makes a stored sign-in unreadable: sign in again. |
| `CHATGPT_OAUTH_CLIENT_ID` | Review classification | Not listed | Blank | Optional: the OAuth client the ChatGPT sign-in uses. Empty: OpenAI's public Codex client (as the CRM). |
| `AI_CHATGPT_SUBSCRIPTION` | Review classification | Not listed | Blank | ChatGPT subscription mode: personal testing only; it serves only the admin who connected it. Always refused on the commercial service (APP_ENV=production with APP_STAGE=production); elsewhere on unless set to off. |
| `AI_LIMIT_USER_HOUR` | Review classification | Not listed | Blank | Text-AI calls per hour (any provider), per user, per dealership and in total. Empty: 30, 120, 600. |
| `AI_LIMIT_DEALERSHIP_HOUR` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `AI_LIMIT_TOTAL_HOUR` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `FCM_SERVICE_ACCOUNT_FILE` | Yes / protect | Not listed | Secret / withheld | Push notifications |
| `APNS_KEY_FILE` | Yes / protect | Not listed | Secret / withheld | See source and feature-specific reference. |
| `APNS_KEY_ID` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `APNS_TEAM_ID` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `APNS_BUNDLE_ID` | Review classification | Not listed | za.co.tradeapp.app | See source and feature-specific reference. |
| `APNS_SANDBOX` | Review classification | Not listed | false | See source and feature-specific reference. |
| `WEB_PUSH_VAPID_PRIVATE_KEY` | Yes / protect | Present | Secret / withheld | Web push to browsers and the PWA (web_push.py): VAPID private key (raw P-256 scalar, base64url) and a contact (mailto: or https:) for the push services. Both empty = web push off. |
| `WEB_PUSH_CONTACT` | Review classification | Present | Blank | See source and feature-specific reference. |
| `KREDO_SPECS_PATH` | Review classification | Not listed | Blank | Vehicle data vendors Optional writable catalogue path (container sets /var/lib/tradeapp/vehicle_specs_kredo.json.gz). Leave empty locally to retain the bundled-file behaviour. |
| `KREDO_BASE_URL` | Review classification | Present | Blank | See source and feature-specific reference. |
| `LIVE_LISTINGS_ENABLED` | Review classification | Present | Blank | Live listings (AutoTrader, WeBuyCars, Cars.co.za read in the app): true or false. Unset means on in development and OFF in production until the client confirms reading these sites is permitted (each site then offers its link). |
| `REWARDS_ENABLED` | Review classification | Not listed | Blank | TradeAPP Rewards (points, referrals and vouchers; #440): a module switched on later. Unset or false (the default): the app shows no rewards, the rewards routes answer 404 and no points are earned; points already recorded are kept. true: everything works as before, with no new app build (the app reads it from GET /api/app-config). |
| `STORED_DOCUMENTS_ENABLED` | Review classification | Present | Blank | Stored PDFs (core/stored_documents, #383): keep every generated PDF on the car's record, versioned. Unset or false (the default): built fresh on every download and nothing stored. On in development for the owner's testing; leave off elsewhere until private storage (#148) and retention (#364) are in place. Limits: largest PDF stored (bytes, default 10 MB; larger ones are served unstored), versions kept per car, kind and audience (default 5), copies kept per car in all (default 80), bytes kept per car (default 50 MB; the newest copy is always kept) and in all (default 2 GB, or 20 GB with MEDIA_STORE=r2 and R2 configured; past it PDFs are served unstored), builds at once per server (default 4) and downloads queued for one (default 4 x builds; a queued download waits 30 s, then 503). |
| `STORED_DOCUMENTS_MAX_BYTES` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `STORED_DOCUMENTS_MAX_VERSIONS` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `STORED_DOCUMENTS_MAX_PER_CAR` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `STORED_DOCUMENTS_MAX_CAR_BYTES` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `STORED_DOCUMENTS_MAX_TOTAL_BYTES` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `STORED_DOCUMENTS_MAX_BUILDS` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `STORED_DOCUMENTS_MAX_WAITING` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `MEDIA_STORE` | Review classification | Present | Blank | Where car photos and stored PDFs are kept (#148, core/r2.py): postgres (the default) or r2, a private Cloudflare R2 bucket (no public link, no custom domain; every file is also sealed with FIELD_ENCRYPTION_KEY before upload). With the R2 settings set, files are read from both whichever is chosen, so switching either way loses nothing. r2 without the settings: start-up says so in the System Log and files stay in Postgres. Move existing files with scripts/r2_copy.py, then (once switched) scripts/r2_drop_postgres_copies.py; back with scripts/r2_back_to_postgres.py. |
| `R2_ACCESS_KEY_ID` | Yes / protect | Present | Secret / withheld | The bucket and an Object Read & Write API token for that bucket only. Secrets: set them in the host's environment, never in the repository. R2_ENDPOINT is the bucket's S3 address, exactly https://<account id>.r2.cloudflarestorage.com (EU jurisdiction: https://<account id>.eu.r2.cloudflarestorage.com); any other address is refused. |
| `R2_SECRET_ACCESS_KEY` | Yes / protect | Present | Secret / withheld | See source and feature-specific reference. |
| `R2_ENDPOINT` | Review classification | Present | Blank | See source and feature-specific reference. |
| `R2_BUCKET` | Review classification | Present | Blank | See source and feature-specific reference. |
| `PDF_SEAL_P12_BASE64` | Yes / protect | Present | Secret / withheld | The seal on the TradeAPP Trust Report (#489, core/pdf_seal.py): a certified digital signature, so any change made to a PDF after it was issued shows in every PDF reader. The signing key and certificate as one PKCS#12 (.p12/.pfx) file, base64 encoded on one line, and its passphrase. Secrets: set them in the host's environment, never in the repository. Unset: PDFs are built unsealed. Development: python scripts/make_pdf_seal.py prints a self-signed pair. Production: a document-signing certificate from a certificate authority, so readers show the seal as trusted. |
| `PDF_SEAL_PASSWORD` | Yes / protect | Present | Secret / withheld | See source and feature-specific reference. |
| `PDF_SEAL_ALLOW_UNSIGNED` | Review classification | Not listed | Blank | A hosted server with no certificate refuses to build the report (it must never issue an unsealed one by accident). true allows unsealed reports on a hosted server that is not the commercial service (APP_STAGE=development), until its certificate is installed. Ignored on the commercial service. Local development and tests need neither. |
| `MARKET_LISTINGS_STORE` | Review classification | Not listed | Blank | Keep the listings live listings read in TradeAPP's vehicle market database, and re-check cars open for cover (#345): true or false. OFF unless set to true, everywhere: keeping the sites' data needs its own permission, separate from reading them on demand. Never on while LIVE_LISTINGS_ENABLED is off. |
| `KREDO_API_KEY` | Yes / protect | Present | Secret / withheld | See source and feature-specific reference. |
| `TU_LOOKUPS_PER_HOUR` | Review classification | Not listed | 40 | Fresh (paid) TransUnion lookups per person per hour before Submit (#331); a repeat of the same car is reused free. |
| `KREDO_USERNAME` | Review classification | Present | Blank | See source and feature-specific reference. |
| `KREDO_PASSWORD` | Yes / protect | Present | Secret / withheld | See source and feature-specific reference. |
| `KREDO_CARTRUST_HMAC_HEADER` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `KREDO_CARTRUST_TIMESTAMP_HEADER` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `KREDO_CARTRUST_SKIP_HMAC` | Review classification | Present | false | See source and feature-specific reference. |
| `KREDO_CALLBACK_SECRET` | Yes / protect | Not listed | Secret / withheld | CarTrust callbacks (routes/cartrust.py). Signing key: KREDO_CALLBACK_SECRET when Kredo issues a separate one, otherwise KREDO_API_KEY. Neither set: callbacks are answered 503. |
| `KREDO_CALLBACK_IPS` | Review classification | Not listed | Blank | Kredo's callback addresses, comma-separated: others are refused (403) before the body is read. Empty: any address. |
| `KREDO_CARTRUST_LEGACY_SIGNATURES` | Review classification | Not listed | false | true: also accept Kredo's older body-only signatures, which don't sign the timestamp. Ignored in production. |
| `KREDO_CARTRUST_PDF_HOSTS` | Review classification | Not listed | Blank | Hosts the report PDF may be downloaded from, comma-separated (*.example.com = any subdomain). Set it to the host of Kredo's report bucket (the refusal log names a host that isn't allowed). Unset: any Amazon S3 host. |
| `CARTRUST_COST_ZAR` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `OUTVIN_API_BASE` | Review classification | Present | Blank | See source and feature-specific reference. |
| `OUTVIN_USERNAME` | Review classification | Present | Blank | See source and feature-specific reference. |
| `OUTVIN_PASSWORD` | Yes / protect | Present | Secret / withheld | See source and feature-specific reference. |
| `BIMMERVIN_API_BASE` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `BIMMERVIN_CLIENT_ID` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `BIMMERVIN_CLIENT_SECRET` | Yes / protect | Not listed | Secret / withheld | See source and feature-specific reference. |
| `MBTOOLS_API_BASE` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `MBTOOLS_API_KEY` | Yes / protect | Not listed | Secret / withheld | See source and feature-specific reference. |
| `PLAYWRIGHT_BROWSERS_PATH` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `TRUSTED_PROXY_HOPS` | Review classification | Present | 1 | Proxies in front of the backend that append to X-Forwarded-For (Railway: 1; 0 = no proxy, ignore the header). Rate limits, the partner IP allowlist and the audit trail use the address the nearest proxy saw. |
| `TURNSTILE_SECRET` | Yes / protect | Not listed | Secret / withheld | Anti-bot (Cloudflare Turnstile). The bypass token is for automated tests only: leave it EMPTY in production. |
| `TURNSTILE_HOSTNAMES` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `TURNSTILE_TEST_BYPASS_TOKEN` | Yes / protect | Not listed | Secret / withheld | See source and feature-specific reference. |
| `THREAT_DETECTION_MODE` | Review classification | Present | observe | Threat detection (core/threat.py). observe (default): findings are recorded, nobody is throttled, held or locked. enforce: findings also throttle, hold or lock. Switch to enforce only once the findings have been checked against real traffic; switching back to observe is the kill switch. Counters are per process: run ONE backend replica. |
| `SYSTEM_LOG_RETENTION_DAYS` | Review classification | Present | 90 | Data governance |
| `TRASH_RETENTION_DAYS` | Review classification | Present | 0 | See source and feature-specific reference. |
| `AUDIT_SEAL_KEY` | Yes / protect | Not listed | Secret / withheld | Audit trail seals (core/audit_integrity.py). AUDIT_SEAL_KEY signs each seal (HMAC), so rewriting the trail needs this secret as well as the database: 32+ random characters, kept only in the hosting platform's secrets, set before the first deploy. Without it seals are plain digests. To change the key, move the old value to AUDIT_SEAL_KEY_PREVIOUS so existing seals still verify. AUDIT_GUARD_REQUIRED=true makes start-up fail when the append-only database trigger can't be installed, instead of starting with a logged error. |
| `AUDIT_SEAL_KEY_PREVIOUS` | Yes / protect | Not listed | Secret / withheld | See source and feature-specific reference. |
| `AUDIT_GUARD_REQUIRED` | Review classification | Not listed | false | See source and feature-specific reference. |
| `AUDIT_APP_ROLE` | Review classification | Not listed | Blank | Under a separate owner role for the audit tables (#325): the app's database role, granted EXECUTE on the retention and redaction functions when the server is started once as the owner. Empty: no grant (the app owns them itself). |
| `AUDIT_WORK_HOURS` | Review classification | Not listed | 6-20 | Log scans (core/log_scans.py): the local hours admins normally work (start-end, 24-hour), the time zone they are in, and extra addresses that get the e-mail about serious findings besides every active admin (comma-separated). |
| `AUDIT_TIMEZONE` | Review classification | Not listed | Africa/Johannesburg | See source and feature-specific reference. |
| `AUDIT_ALERT_EMAILS` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `WEB_DIST_DIR` | Review classification | Not listed | Blank | Serving and release info (set by the hosting platform or the build) |
| `GIT_COMMIT` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `RAILWAY_GIT_COMMIT_SHA` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `TRADEAPP_TEST_ADMIN_PASSWORD` | Yes / protect | Not listed | Secret / withheld | Tests only (real-account passwords for the legacy live-server tests; never set in production) |
| `TRADEAPP_TEST_DAVE_PASSWORD` | Yes / protect | Not listed | Secret / withheld | See source and feature-specific reference. |
| `TRADEAPP_TEST_DEALER_PASSWORD` | Yes / protect | Not listed | Secret / withheld | See source and feature-specific reference. |
| `OPS_DATABASE_URL` | Yes / protect | Not listed | Secret / withheld | Optional independent operations database and HTTPS notification receiver |
| `OPS_ALERT_WEBHOOK_URL` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `OPS_ALERT_WEBHOOK_TOKEN` | Yes / protect | Not listed | Secret / withheld | See source and feature-specific reference. |
| `VERCEL_GIT_COMMIT_SHA` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `VERCEL_REGION` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `RAILWAY_REPLICA_REGION` | Review classification | Not listed | Blank | Region shown on the console when the API runs on Railway |
| `RAILWAY_REGION` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `APP_COMMIT_SHA` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `OPS_HEALTH_ENDPOINTS` | Review classification | Not listed | Blank | JSON mapping of approved, non-billable HTTPS health endpoints; never include credentials |
| `OPS_VERCEL_TOKEN` | Yes / protect | Not listed | Secret / withheld | Optional read-only deployment inventory |
| `OPS_VERCEL_PROJECT_ID` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `OPS_VERCEL_TEAM_ID` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `OPS_WATCHDOG_TARGET` | Review classification | Not listed | Blank | Standalone watchdog only; run outside the application host |
| `OPS_WATCHDOG_STATE` | Review classification | Not listed | Blank | Where the watchdog keeps its unsent alerts across restarts (default watchdog-state.json) |
| `OPS_DB_SIZE_LIMIT_GB` | Review classification | Not listed | Blank | Operations console detail (#96): database plan size for the capacity gauge, extra hosts whose certificates are checked (production checks the CORS origins by default) |
| `OPS_TLS_HOSTS` | Review classification | Present | Blank | See source and feature-specific reference. |
| `OPS_API_HOST` | Review classification | Present | Blank | The API's public host, so its certificate is checked hourly too (e.g. api.example.com) |
| `OPS_STATUS_TOKEN` | Yes / protect | Not listed | Secret / withheld | On-call status during an outage (GET /api/operations/status, Bearer token): read from the operations store only, so it answers while the business database is down. 24+ random characters; empty switches it off (404). |
| `APP_VERSION` | Review classification | Not listed | Blank | The build shown on each server in the console (Railway sets RAILWAY_GIT_COMMIT_SHA itself; this is the fallback). |
| `OPS_EXPECTED_INSTANCES` | Review classification | Present | Blank | How many API servers should be reporting; fewer raises a capacity incident (unset: not checked) |
| `OPS_HA_ENABLED` | Review classification | Present | Blank | Service catalogue switches (core/operations_catalogue.py): a service shows as planned until its switch is set (OPS_HA_ENABLED: 1, true, yes or on; anything else is off) |
| `OPS_BACKUP_STATUS_URL` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `OPS_EXTERNAL_MONITOR_URL` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `CLOUDFLARE_ZONE_ID` | Review classification | Not listed | Blank | See source and feature-specific reference. |
| `FIELD_ENCRYPTION_KEY` | Yes / protect | Present | Secret / withheld | Encrypts SA ID numbers and bank account numbers (SEC-03): base64 of 32 random bytes; comma-separated to rotate (the first encrypts). Required in production. Keep an offline escrow copy (SD-4): without it the values can't be read. |
| `MAX_REQUEST_BYTES` | Review classification | Not listed | 50331648 | Request and upload limits (code review #157, #162). Defaults suit the app; raise only with a reason. Largest request body accepted, in bytes (default 48 MB). |
| `MAX_IMAGE_CHARS` | Review classification | Not listed | 8388608 | Largest single photo, as base64 text (default 8 MB). |
| `PHOTO_DISPLAY_EDGE` | Review classification | Not listed | 1000 | A car photo's display copy (#546, core/photo_store): WebP, this many px on the long edge, at this quality. |
| `PHOTO_DISPLAY_QUALITY` | Review classification | Not listed | 80 | See source and feature-specific reference. |
| `PHOTOS_OFF_RECORD` | Review classification | Present | Blank | The photo store's staged cutover (#552). Unset: compatible phase, photos also kept on records (servers from before #546 see them) and no start-up move. Set to 1 once only this build runs: photos off records (the savings). To roll back: unset it, redeploy, run scripts/photos_back_on_records.py, and deploy an older build only if it exits 0. |
| `PHOTO_CACHE_MB` | Review classification | Not listed | 64 | Recently served display copies kept in the server's memory, in MB, so repeat views don't read the database. |
| `PHOTO_GRANT_HOURS` | Review classification | Not listed | 12 | A photo link's grant lasts this many hours to twice that (the period its URL stays the same, so browsers cache it). |
| `PHOTO_UPLOAD_MAX_MB` | Review classification | Not listed | 8 | Photos uploaded while the dealer works (#565): largest upload in MB, photos processed at once, and how many hours an upload no submission used is kept. |
| `PHOTO_UPLOAD_SLOTS` | Review classification | Not listed | 2 | See source and feature-specific reference. |
| `PHOTO_UPLOAD_HOURS` | Review classification | Not listed | 24 | See source and feature-specific reference. |
| `IMAGE_URL_HOSTS` | Review classification | Not listed | Blank | Extra https hosts whose image links may be stored and fetched for PDFs (comma-separated). Empty: legacy host only. |
| `KREDO_CARTRUST_MAX_AGE_SECONDS` | Review classification | Not listed | 900 | How old a signed vendor callback may be, in seconds (default 15 minutes). |
| `GEN_API_REFERENCE_CHILD` | Review classification | Not listed | Blank | Internal: set only by scripts/gen_api_reference.py for its isolated child process (#307). Never set it yourself. |

## Deployed names not in the baseline example

| Name | Railway observation | Action |
| --- | --- | --- |
| `APP_PUBLIC_URL` | Present | Verify consumer and deployment branch; do not remove just because baseline example lacks it. |
| `BILLING_SCHEDULER_INTERVAL_SECONDS` | Present | Verify consumer and deployment branch; do not remove just because baseline example lacks it. |
| `EXPO_PUBLIC_APP_URL` | Present | Verify consumer and deployment branch; do not remove just because baseline example lacks it. |
| `LAGO_API_KEY` | Present | Verify consumer and deployment branch; do not remove just because baseline example lacks it. |
| `LAGO_API_URL` | Present | Verify consumer and deployment branch; do not remove just because baseline example lacks it. |
| `LAGO_TRIAL_DEALERSHIPS` | Present | Verify consumer and deployment branch; do not remove just because baseline example lacks it. |
| `LAGO_TRIAL_ENABLED` | Present | Verify consumer and deployment branch; do not remove just because baseline example lacks it. |
| `LAGO_WEBHOOK_HMAC_KEY` | Present | Verify consumer and deployment branch; do not remove just because baseline example lacks it. |
| `PORT` | Present | Verify consumer and deployment branch; do not remove just because baseline example lacks it. |

Railway-injected metadata names are not copied here. Check drift against actual deployed commit, including billing-trial settings; do not remove without reviewing consumers and environment history.

## Frontend and edge

| Variable | Location | Visible target / status | Purpose and dependency |
| --- | --- | --- | --- |
| EXPO_PUBLIC_BACKEND_URL | Vercel | production, encrypted | API base at build time; never use as a secret; same-origin path behavior must match edge |
| EXPO_PUBLIC_APP_ECONOMY_MODE | Vercel | production, encrypted | Development monitoring/refresh policy |
| EXPO_PUBLIC_DEALER_REDESIGN | Vercel | production and preview, sensitive | Dealer UI rollout; value not read |
| EXPO_PUBLIC_WEB_SESSION_COOKIE | Vercel | not returned | Pair with WEB_SESSION_COOKIE and same-site API |
| TRADEAPP_ORIGIN_SECRET | Cloudflare Worker / Railway | Railway name present; Worker not checked | Server-to-server only; coordinate rotation |
| Vercel protection bypass | Cloudflare Worker secret binding | Not checked | Never send to browsers or log; verify edge strips inbound untrusted copy |
| Worker origin URLs / routing policy | Cloudflare | not checked | Validate /api routing, assets, errors, timeouts and caching |
| R2 credentials and bucket settings | Railway / Cloudflare | Railway names present | Private bucket and object-level least privilege; verify actual configuration |

EXPO_PUBLIC_* variables are bundled into client JS if used; encrypted/sensitive in Vercel does not make their emitted content confidential. Do not put private credentials in them. Exact Vercel build and edge settings are in [hosting record](hosting-configuration-2026-12-09.md) and [PWA](pwa-architecture.md).

## Restore and change procedure

1. Export a redacted inventory of names, scopes, source provider, environment, non-sensitive values and last verification date to the private operating record.
2. Keep secrets in provider secret stores and approved encrypted offline escrow. Record recovery owner and key version metadata, not the value. Test access independently of the hosting account.
3. For new environments set the mandatory DB, auth and TLS parameters first, then feature credentials and switch pairs; confirm production safety flags and allowed origins.
4. Rebuild frontend when its build-time variables change. Redeploy backend when runtime settings change; verify readiness, auth, synthetic flow and provider logs. Never rotate a field key without preserving decryptability of backups and objects.
5. Update example file and CI contract, this register, feature document and deployment snapshot. Record PR, actual deployed revision and redacted evidence. No live environment was modified by this document.


## Cloudflare binding and R2 endpoint evidence

Worker v12 bindings: API_RATE_LIMITER 300/60s, AUTH_RATE_LIMITER 10/60s, SENSITIVE_RATE_LIMITER 5/60s; TRADEAPP_ORIGIN_SECRET and VERCEL_PROTECTION_BYPASS secret_text. R2 copy records corroborate bucket tradeapp-dev-media on the connected account's EU endpoint https://<account-id>.eu.r2.cloudflarestorage.com; do not infer effective Railway R2_ENDPOINT or MEDIA_STORE values. No secret values exposed.

## Live provider evidence — 2026-12-09

See [Neon catalog and recovery configuration](neon-live-catalog-2026-12-09.md) and [Cloudflare Worker and R2 verification](cloudflare-live-configuration-2026-12-09.md). These dated observations supplement the code baseline; R2 migration verification records corroborate the operator-confirmed EU-jurisdiction bucket in the connected account; direct provider bucket/lifecycle inspection remains blocked by the jurisdiction-header limitation, runtime TLS/roles and actual application variable values remain unverified. No restore test or provider configuration change was performed.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 2.0 | Generated inventory from baseline example and Railway names; Vercel target names; recovery and verification instructions |
| 2026-12-09 | 2.1 | Added dated Neon/Cloudflare verification and remaining gaps |
| 2026-12-09 | 2.2 | Rechecked Cloudflare source and corroborated EU R2 destination; documented remaining permission and runtime gaps |
