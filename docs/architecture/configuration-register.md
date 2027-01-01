# Configuration register — living infrastructure and application variables

## Development hosting on 31 December 2026

The 51 original setting names are reconciled in the current deployment reference. Hosted development enforces TLS, audit guards, per-user MFA exceptions, private media and a separate test Lago organisation. Application secrets never belong in frontend variables, logs or documentation. Provider analytics and independent audit anchoring require separate scopes.

[Current architecture, verification and recovery](../modules/aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Optional AutoTrader development route (#1672)

[Route installation and rollback](../modules/aws-development.md#autotrader-development-route) apply only to the AWS market link and the isolated Railway service. Neither setting belongs in the API, database, application worker or a shared Railway environment.

| Where | Value | Handling |
| --- | --- | --- |
| Railway service | `AT_RELAY_SERVER_PEM_B64` | Secret. Base64 of the dedicated server certificate and private key. Inject only at runtime. |
| Railway service | `AT_RELAY_CLIENT_CERT_B64` | Public client certificate encoded as base64. Protect write access to this trust anchor. |
| AWS market link | `/run/at/client.pem` | Secret. Certificate with the private key generated on AWS. Mount read-only for the link user. |
| AWS market link | `/run/at/server.crt` | Public relay certificate. Check the fingerprint independently before trusting a replacement. |

The Railway proxy address is deployment input to the renderer. The original AWS configuration remains the default. Never place either private key in a startup command, image, CI output, repository or incident log.

## Earlier reference and implementation details

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**v2.2 | 2026-12-09 | repository baseline [7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164)**

This register records the historical repository example variables only. Values and comments are source examples, not deployed settings. Actual variable presence and provider scopes belong in private operator evidence. Never publish credentials, endpoints or recovery material.

## Temporary voice demo (#1630)

The [Ava preview](../modules/ava-voice-demo.md) runs in a separate development function. Configure [these four settings](../../infrastructure/ava-demo/.env.example) on that function only. The dealer API does not read them and its `backend/.env.example` excludes them. It references the development inspection key and uses its own `AVA_DEMO_TURNSTILE` secret. The public `AVA_DEMO_SITE_KEY`, UTC deadline `AVA_DEMO_UNTIL` and `AVA_DEMO_RETURN` configure this function only. The return address supplies the exact homepage origin allowed to request the browser check and start a voice call. The widget also needs that hostname. The mounted counter store must survive releases. Retire the preview widget and reference independently of dealer access.

## AWS website voice preview (#1628)

The [AWS runtime](../../infrastructure/website-aws/voice/runtime.json) sets `ALLOWANCE` to the dedicated DynamoDB table and `PREVIEW_HOST` to the website distribution host. On AWS the allowance renews at midnight SAST, with 20 starts per calendar day. Only the retired standalone service uses `AVA_DEMO_UNTIL`. The owner approved AWS Secrets Manager only for the dedicated website preview key on 31 December 2026. The Lambda role reads its current version. Other credentials remain subject to the repository rules. Store a single plain key. Follow the [secrets register](../../backend/core/secrets_register.py) for rotation. The browser receives neither a permanent key nor a reusable provider token. The [handover procedure](../modules/ava-voice-demo.md#aws-handover-1628) describes activation and rollback.

The website voice stack also requires `OperatorTopicArn`, an existing standard SNS topic in the stack region with confirmed on-call subscriptions. This is a CloudFormation parameter for the alarm action. Keep it out of browser assets and Lambda variables. See [AWS reservation recovery](../modules/ava-voice-demo.md#aws-reservation-recovery) for the notification test and response procedure.

## Recon availability (#1414)

The device preference starts off for each user and dealership. Local pricing works without a provider key. The API only reads the existing private `OPENAI_INSPECTION_API_KEY` for recon lookups and photo hints when `APP_STAGE` is `development`. Restart API instances after changing their environment. Live settings remain unverified. Withdrawing a review decision (#1614) needs no setting and works without the key. See [recon estimates](../modules/recon-estimates.md).

## Backend variable register

Location: backend runtime environment or isolated local environment; confirm source validation and private deployment configuration.

| Variable | Secret classification | Deployment status | Repository example value (not live) | Description from example comments |
| --- | --- | --- | --- | --- |
| `APP_STAGE` | Review classification | Private | Blank | Database (local runs use embedded Postgres when DATABASE_URL is empty) production (default) or development/test. In production the server refuses to start with test bypasses set, and public forms are refused while Turnstile is not configured. Any other value stops start-up. production (default) or development: development marks the hosted development server, which keeps APP_ENV=production. Only testing features read it (the ChatGPT subscription); remove it for the commercial launch. |
| `APP_ENV` | Review classification | Private | production | See source and feature-specific reference. |
| `APP_PUBLIC_URL` | Public origin | Cape Town development | Blank | Use `https://dev.tradeapp.co.za` without credentials, query or path. Development controls also require `APP_STAGE=development` and `TRADEAPP_SCALE_NAMESPACE=aws-cpt-dev`. Keep these separate from production. |
| `DATABASE_URL` | Yes / protect | Private | Secret / withheld | In production it must end with ?sslmode=verify-full (TLS with the server's certificate checked). |
| `DB_NAME` | Review classification | Private | tradeapp | See source and feature-specific reference. |
| `DB_POOL_SIZE` | Review classification | Private | 10 | See source and feature-specific reference. |
| `DB_STATEMENT_TIMEOUT_MS` | Review classification | Private | 30000 | Database limits (#105), milliseconds; 0 turns one off, empty sends nothing (set them on the database role instead) |
| `DB_LOCK_TIMEOUT_MS` | Review classification | Private | 10000 | See source and feature-specific reference. |
| `DB_IDLE_TX_TIMEOUT_MS` | Review classification | Private | 120000 | See source and feature-specific reference. |
| `DB_ACQUIRE_TIMEOUT_S` | Review classification | Private | 10 | Seconds a request waits for a database connection before a 503 |
| `MAX_CONCURRENT_REQUESTS` | Review classification | Private | 200 | API requests handled at once per server; more wait up to 5 s, then get a 503. A quarter of them may be market requests, and half of that quarter may wait for a search in the shared queue (#1565) |
| `APP_ECONOMY_MODE` | Review classification | Private | false | DEVELOPMENT ONLY. Before commercial production: set APP_ECONOMY_MODE=false, remove the interval override, and disable EXPO_PUBLIC_APP_ECONOMY_MODE in the web build. Keep APP_ENV=production in hosted development; this flag never weakens security. |
| `JWT_SECRET` | Yes / protect | Private | Secret / withheld | Auth and secrets: long random values, unique per environment |
| `JWT_EXPIRES_IN` | Review classification | Private | 604800 | See source and feature-specific reference. |
| `JWT_PREVIOUS_SECRETS` | Yes / protect | Private | Secret / withheld | Rotation (SEC-05, core/jwt_keys.py): the old JWT_SECRET goes here while its tokens run out, then is removed. Leave it out after a leak: every token the old key signed ends at once. |
| `PUSH_IMAGE_URL` | Review classification | Private | Blank | Android push: the full-colour logo shown in the notification (a public https image URL, e.g. the web app's /icons/icon-192.png on a public address). Unset: no image; the status-bar icon is the app's white silhouette. |
| `MFA_TEST_OFF` | Review classification | Private | Blank | Testing only: the accounts in MFA_TEST_OFF_EMAILS (comma-separated) sign in without two-factor. Locally an empty list means every account; the hosted development server (APP_STAGE=development) needs the list; the commercial service refuses to start with it. Unset it to put two-factor back for everyone at once. |
| `MFA_TEST_OFF_EMAILS` | Review classification | Private | Blank | See source and feature-specific reference. |
| `SESSION_IDLE_SECONDS` | Review classification | Private | 3600 | How long a dealer's session may sit idle, in whole seconds of at least 120. Blank takes the default. |
| `ADMIN_SESSION_SECONDS` | Review classification | Private | 1800 | The same for an admin, manager or group manager. It used to be a fixed 12 hours; an old 43200 now means 12 hours idle, so remove it. |
| `PHONE_SESSION_SECONDS` | Review classification | Private | 43200 | The same on a phone, for a dealer, dealership manager or dealer group manager (#1553). TradeAPP's own staff keep `ADMIN_SESSION_SECONDS` there. Blank takes the default. |
| `SESSION_WARN_SECONDS` | Review classification | Private | 300 | How long before the end the app asks whether to stay signed in: at least 30, never more than half the shortest window. |
| `SECRET_KEY` | Yes / protect | Private | Secret / withheld | See source and feature-specific reference. |
| `PUBLIC_PDF_SECRET` | Yes / protect | Private | Secret / withheld | Signs public valuation PDF links. Required in production (at least 32 random characters, or SECRET_KEY); start-up refuses without it. Changing it invalidates links issued before. |
| `ADMIN_EMAIL` | Review classification | Private | Blank | See source and feature-specific reference. |
| `SUPPORT_EMAIL` | Review classification | Private | Blank | Where dealer access requests and Support feedback are emailed (default dave@fourbuy.co.za). |
| `ADMIN_PASSWORD` | Yes / protect | Private | Secret / withheld | At least 12 characters in production. |
| `WEBAUTHN_RP_ID` | Review classification | Private | Blank | Passkeys (WebAuthn). Required in production: the domain passkeys belong to, and the comma-separated https:// addresses the web app is opened from. Empty in development means localhost. Changing the domain makes every registered passkey stop working. |
| `WEBAUTHN_ORIGINS` | Review classification | Private | Blank | See source and feature-specific reference. |
| `MFA_ENCRYPTION_KEY` | Yes / protect | Private | Secret / withheld | Required in production. Comma-separated Fernet keys for enrolled and pending authenticator secrets. Put the writer first. All listed keys can read. |
| `RECORD_ENCRYPTION_V2` | Optional / coordinate | Private | `off` | Missing, blank or `off` keeps new identity, bank and authenticator writes compatible with older readers. Explicitly set `on` only after all readers can open the new format. A return to `off` preserves upgraded values. |
| `APP_BASE_URL` | Review classification | Private | Blank | Public URLs Required in production: password-reset links point here and nowhere else (never taken from the request). |
| `PUBLIC_BASE_URL` | Review classification | Private | Blank | See source and feature-specific reference. |
| `CORS_ALLOWED_ORIGINS` | Review classification | Private | Blank | See source and feature-specific reference. |
| `TRADEAPP_ORIGIN_SECRET` | Yes / protect | Private | Secret / withheld | Cloudflare-to-Railway gate. Staged rollout: off until every API client and callback uses the Worker. Only GET/HEAD /api/operations/live and /ready stay directly open. A separate random secret (32+ printable ASCII chars, no spaces); never EXPO_PUBLIC_*. The gateway and the buyer-confirmation Worker (`tradeapp-outside-dev`, #991) both hold it, so a rotation updates both. |
| `TRADEAPP_ORIGIN_MODE` | Review classification | Private | off | See source and feature-specific reference. |
| `WEB_SESSION_COOKIE` | Review classification | Private | Blank | Enables per-credential HttpOnly web sessions for marked requests. Requires same-site HTTPS, the exact allowed app origin and forwarding of both session headers and every Set-Cookie response. Enable the API first. |
| `EXPO_PUBLIC_WEB_SESSION_COOKIE` | Web build | Public | Blank | Only literal true selects cookies. A disabled API replies 409 to the cookie build. Use the [pairing and rollback checks](../deployment/web-session-cookie.md) before changing the build. |
| `MIN_APP_VERSION` | Review classification | Private | 0.0.0 | See source and feature-specific reference. |
| `IOS_STORE_URL` | Review classification | Private | Blank | See source and feature-specific reference. |
| `ANDROID_STORE_URL` | Review classification | Private | Blank | See source and feature-specific reference. |
| `EMAIL_FROM_ADDRESS` | Review classification | Private | noreply@tradeapp.co.za | See source and feature-specific reference. |
| `EMAIL_FROM_NAME` | Review classification | Private | TradeAPP | See source and feature-specific reference. |
| `WHATSAPP_TOKEN` | Yes / protect | Private | Secret / withheld | WhatsApp alerts for saved Give cover searches (Meta WhatsApp Cloud API; #211). Until both are set, WhatsApp alerts are skipped and logged. WHATSAPP_TEMPLATE is an approved template taking two values: search name, car. |
| `WHATSAPP_PHONE_NUMBER_ID` | Review classification | Private | Blank | See source and feature-specific reference. |
| `WHATSAPP_TEMPLATE` | Review classification | Private | new_match | See source and feature-specific reference. |
| `BULKSMS_TOKEN_ID` | Yes / protect | Private | Secret / withheld | BulkSMS token, used only when none is installed in Cockpit > Notifications. SMS must also be switched on there. |
| `BULKSMS_TOKEN_SECRET` | Yes / protect | Private | Secret / withheld | See source and feature-specific reference. |
| `OPENAI_API_KEY` | Yes / protect | Private | Secret / withheld | AI (GOOGLE_API_KEY is accepted as an alias for GEMINI_API_KEY) |
| `ANTHROPIC_API_KEY` | Yes / protect | Private | Secret / withheld | Claude: normally loaded in cockpit > AI (stored encrypted); this is used only when none is loaded there |
| `GEMINI_API_KEY` | Yes / protect | Private | Secret / withheld | See source and feature-specific reference. |
| `GOOGLE_API_KEY` | Yes / protect | Private | Secret / withheld | See source and feature-specific reference. |
| `GEMINI_MODEL` | Review classification | Private | Blank | Gemini model for licence-disc photo reading; models.gemini in the AI settings wins; blank = gemini-3.8-flash |
| `AI_TOKEN_ENCRYPTION_KEY` | Yes / protect | Private | Secret / withheld | ChatGPT subscription as the AI provider (admin cockpit > AI). The sign-in's tokens are encrypted at rest with this Fernet key (several, comma-separated, to rotate: the first encrypts); production refuses to store a sign-in without it. Generate one with python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())" Changing it makes a stored sign-in unreadable: sign in again. |
| `CHATGPT_OAUTH_CLIENT_ID` | Review classification | Private | Blank | Optional: the OAuth client the ChatGPT sign-in uses. Empty: OpenAI's public Codex client (as the CRM). |
| `AI_CHATGPT_SUBSCRIPTION` | Review classification | Private | Blank | ChatGPT subscription mode: personal testing only; it serves only the admin who connected it. Always refused on the commercial service (APP_ENV=production with APP_STAGE=production); elsewhere on unless set to off. |
| `AI_LIMIT_USER_HOUR` | Review classification | Private | Blank | Text-AI calls per hour (any provider), per user, per dealership and in total. Empty: 30, 120, 600. |
| `AI_LIMIT_DEALERSHIP_HOUR` | Review classification | Private | Blank | See source and feature-specific reference. |
| `AI_LIMIT_TOTAL_HOUR` | Review classification | Private | Blank | See source and feature-specific reference. |
| `FCM_SERVICE_ACCOUNT_FILE` | Yes / protect | Private | Secret / withheld | Push notifications |
| `APNS_KEY_FILE` | Yes / protect | Private | Secret / withheld | See source and feature-specific reference. |
| `APNS_KEY_ID` | Review classification | Private | Blank | See source and feature-specific reference. |
| `APNS_TEAM_ID` | Review classification | Private | Blank | See source and feature-specific reference. |
| `APNS_BUNDLE_ID` | Review classification | Private | za.co.tradeapp.app | See source and feature-specific reference. |
| `APNS_SANDBOX` | Review classification | Private | false | See source and feature-specific reference. |
| `WEB_PUSH_VAPID_PRIVATE_KEY` | Yes / protect | Private | Secret / withheld | Web push to browsers and the PWA (web_push.py): VAPID private key (raw P-256 scalar, base64url) and a contact (mailto: or https:) for the push services. Both empty = web push off. |
| `WEB_PUSH_CONTACT` | Review classification | Private | Blank | See source and feature-specific reference. |
| `KREDO_SPECS_PATH` | Review classification | Private | Blank | Vehicle data vendors Optional writable catalogue path (container sets /var/lib/tradeapp/vehicle_specs_kredo.json.gz). Leave empty locally to retain the bundled-file behaviour. |
| `KREDO_BASE_URL` | Review classification | Private | Blank | See source and feature-specific reference. |
| `CARSCOZA_PROVIDER` | Non-secret | API, scheduler and worker | apify on AWS development, site elsewhere | Keep consistent across processes. |
| `APIFY_CARS_TOKEN` | Secret | Worker only | Blank | Restricted credential for starting the selected actor and reading its dataset. |
| `APIFY_CARS_DAILY_RUN_LIMIT` | Non-secret | Worker only | 10 on AWS development, 0 elsewhere | AWS development clamps positive limits to 10. Other deployments accept up to 99999. All workers in the environment share one SAST daily limit. Zero prevents Apify starts. |
| `LIVE_LISTINGS_ENABLED` | Review classification | Private | Blank | Live listings (AutoTrader, WeBuyCars, Cars.co.za read in the app): true or false. Unset means on in development and OFF in production until the client confirms reading these sites is permitted (each site then offers its link). |
| `REWARDS_ENABLED` | Review classification | Private | Blank | TradeAPP Rewards (points, referrals and vouchers; #440): a module switched on later. Unset or false (the default): the app shows no rewards, the rewards routes answer 404 and no points are earned; points already recorded are kept. true: everything works as before, with no new app build (the app reads it from GET /api/app-config). |
| `PUBLIC_VALUATION_ENABLED` | Review classification | Private | Blank | The public valuation module (#1459): the anonymous valuation form, its admin leads and its PDF links. No screen uses it. Unset or false (the default): every route of the module answers 404; stored leads are kept. See [public valuation](public-valuation-architecture.md). |
| `STORED_DOCUMENTS_ENABLED` | Review classification | Private | Blank | Stored PDFs (core/stored_documents, #383): keep every generated PDF on the car's record, versioned. Unset or false (the default): built fresh on every download and nothing stored. On in development for the owner's testing; leave off elsewhere until private storage (#148) and retention (#364) are in place. Limits: largest PDF stored (bytes, default 10 MB; larger ones are served unstored), versions kept per car, kind and audience (default 5), copies kept per car in all (default 80), bytes kept per car (default 50 MB; the newest copy is always kept) and in all (default 2 GB, or 20 GB with MEDIA_STORE=r2 and R2 configured; past it PDFs are served unstored), builds at once per server (default 4) and downloads queued for one (default 4 x builds; a queued download waits 30 s, then 503). |
| `STORED_DOCUMENTS_MAX_BYTES` | Review classification | Private | Blank | See source and feature-specific reference. |
| `STORED_DOCUMENTS_MAX_VERSIONS` | Review classification | Private | Blank | See source and feature-specific reference. |
| `STORED_DOCUMENTS_MAX_PER_CAR` | Review classification | Private | Blank | See source and feature-specific reference. |
| `STORED_DOCUMENTS_MAX_CAR_BYTES` | Review classification | Private | Blank | See source and feature-specific reference. |
| `STORED_DOCUMENTS_MAX_TOTAL_BYTES` | Review classification | Private | Blank | See source and feature-specific reference. |
| `STORED_DOCUMENTS_MAX_BUILDS` | Review classification | Private | Blank | See source and feature-specific reference. |
| `STORED_DOCUMENTS_MAX_WAITING` | Review classification | Private | Blank | See source and feature-specific reference. |
| `MEDIA_STORE` | Review classification | Private | Blank | Where car photos and stored PDFs are kept (#148, core/r2.py): postgres (the default) or r2, a private Cloudflare R2 bucket (no public link, no custom domain; every file is also sealed with FIELD_ENCRYPTION_KEY before upload). With the R2 settings set, files are read from both whichever is chosen, so switching either way loses nothing. r2 without the settings: start-up says so in the System Log and files stay in Postgres. Move existing files with scripts/r2_copy.py, then (once switched) scripts/r2_drop_postgres_copies.py; back with scripts/r2_back_to_postgres.py. |
| `R2_ACCESS_KEY_ID` | Yes / protect | Private | Secret / withheld | The bucket and an Object Read & Write API token for that bucket only. Secrets: set them in the host's environment, never in the repository. R2_ENDPOINT is the bucket's S3 address, exactly https://<account id>.r2.cloudflarestorage.com (EU jurisdiction: https://<account id>.eu.r2.cloudflarestorage.com); any other address is refused. |
| `R2_SECRET_ACCESS_KEY` | Yes / protect | Private | Secret / withheld | See source and feature-specific reference. |
| `R2_ENDPOINT` | Review classification | Private | Blank | See source and feature-specific reference. |
| `R2_BUCKET` | Review classification | Private | Blank | See source and feature-specific reference. |
| `PDF_SEAL_P12_BASE64` | Yes / protect | Private | Secret / withheld | The seal on the TradeAPP Trust Report (#489, core/pdf_seal.py): a certified digital signature, so any change made to a PDF after it was issued shows in every PDF reader. The signing key and certificate as one PKCS#12 (.p12/.pfx) file, base64 encoded on one line, and its passphrase. Secrets: set them in the host's environment, never in the repository. Unset: PDFs are built unsealed. Development: python scripts/make_pdf_seal.py prints a self-signed pair. Production: a document-signing certificate from a certificate authority, so readers show the seal as trusted. |
| `PDF_SEAL_PASSWORD` | Yes / protect | Private | Secret / withheld | See source and feature-specific reference. |
| `PDF_SEAL_ALLOW_UNSIGNED` | Review classification | Private | Blank | A hosted server with no certificate refuses to build the report (it must never issue an unsealed one by accident). true allows unsealed reports on a hosted server that is not the commercial service (APP_STAGE=development), until its certificate is installed. Ignored on the commercial service. Local development and tests need neither. |
| `MARKET_LISTINGS_STORE` | Review classification | Private | Blank | Keep the listings live listings read in TradeAPP's vehicle market database, and re-check cars open for cover (#345): true or false. OFF unless set to true, everywhere: keeping the sites' data needs its own permission, separate from reading them on demand. Never on while LIVE_LISTINGS_ENABLED is off. |
| `KREDO_API_KEY` | Yes / protect | Private | Secret / withheld | See source and feature-specific reference. |
| `TU_LOOKUPS_PER_HOUR` | Review classification | Private | 40 | Limits fresh paid TransUnion lookups per person per hour (#331, #941). The same user in the same dealership can reuse an identical request for 24 hours without spending another lookup. This includes a definite unmatched vehicle or a recognised vehicle with no guide price. An answer without a price, a code or a clear reason is reused for 10 minutes. An answer from an older guide than the one in use is never reused (#1593). Supplier errors remain retryable. An answer that holds only TransUnion's estimated figures is one lookup like any other; using them has no setting and costs no second lookup (#1013). Asking again by the car's M&M code, after the VIN found no car (#1120) or another variant than the one picked (#1591), is a second lookup and counts against this limit. A failed lookup now records whether it asked by the code (#1182); that changes only the admin's lookup history, not the limit or when a lookup may be retried. Why the code was used is kept with the answer; keeping it asks nothing more (#1596). |
| `TU_NEXT_GUIDE_FROM_DAY` | Review classification | Private | 20 | The day of the month from which TransUnion lookups look for next month's guide (#1593). Until it is found, at most one lookup every 4 hours tries it first, which costs one extra paid lookup when it isn't out yet. Above 31 never looks: the calendar month's guide is used. |
| `KREDO_USERNAME` | Review classification | Private | Blank | See source and feature-specific reference. |
| `KREDO_PASSWORD` | Yes / protect | Private | Secret / withheld | See source and feature-specific reference. |
| `KREDO_CARTRUST_HMAC_HEADER` | Review classification | Private | Blank | See source and feature-specific reference. |
| `KREDO_CARTRUST_TIMESTAMP_HEADER` | Review classification | Private | Blank | See source and feature-specific reference. |
| `KREDO_CARTRUST_SKIP_HMAC` | Review classification | Private | false | See source and feature-specific reference. |
| `KREDO_CALLBACK_SECRET` | Yes / protect | Private | Secret / withheld | CarTrust callbacks (routes/cartrust.py). Signing key: KREDO_CALLBACK_SECRET when Kredo issues a separate one, otherwise KREDO_API_KEY. Neither set: callbacks are answered 503. |
| `KREDO_CALLBACK_IPS` | Review classification | Private | Blank | Kredo's callback addresses, comma-separated: others are refused (403) before the body is read. Empty: any address. |
| `KREDO_CARTRUST_LEGACY_SIGNATURES` | Review classification | Private | false | true: also accept Kredo's older body-only signatures, which don't sign the timestamp. Ignored in production. |
| `KREDO_CARTRUST_PDF_HOSTS` | Review classification | Private | Blank | Hosts the report PDF may be downloaded from, comma-separated (*.example.com = any subdomain). Set it to the host of Kredo's report bucket (the refusal log names a host that isn't allowed). Unset: any Amazon S3 host. |
| `CARTRUST_COST_ZAR` | Review classification | Private | Blank | See source and feature-specific reference. |
| `OUTVIN_API_BASE` | Review classification | Private | Blank | See source and feature-specific reference. |
| `OUTVIN_USERNAME` | Review classification | Private | Blank | See source and feature-specific reference. |
| `OUTVIN_PASSWORD` | Yes / protect | Private | Secret / withheld | See source and feature-specific reference. |
| `BIMMERVIN_API_BASE` | Review classification | Private | Blank | See source and feature-specific reference. |
| `BIMMERVIN_CLIENT_ID` | Review classification | Private | Blank | See source and feature-specific reference. |
| `BIMMERVIN_CLIENT_SECRET` | Yes / protect | Private | Secret / withheld | See source and feature-specific reference. |
| `MBTOOLS_API_BASE` | Review classification | Private | Blank | See source and feature-specific reference. |
| `MBTOOLS_API_KEY` | Yes / protect | Private | Secret / withheld | See source and feature-specific reference. |
| `PLAYWRIGHT_BROWSERS_PATH` | Review classification | Private | Blank | See source and feature-specific reference. |
| `TRUSTED_PROXY_HOPS` | Review classification | Private | 1 | Proxies in front of the backend that append to X-Forwarded-For (Railway: 1; 0 = no proxy, ignore the header). Rate limits, the partner IP allowlist and the audit trail use the address the nearest proxy saw. |
| `TURNSTILE_SECRET` | Yes / protect | Private | Secret / withheld | Anti-bot (Cloudflare Turnstile). The bypass token is for automated tests only: leave it EMPTY in production. |
| `TURNSTILE_HOSTNAMES` | Review classification | Private | Blank | See source and feature-specific reference. |
| `TURNSTILE_TEST_BYPASS_TOKEN` | Yes / protect | Private | Secret / withheld | See source and feature-specific reference. |
| `THREAT_DETECTION_MODE` | Review classification | Private | observe | Threat detection (core/threat.py). observe (default): findings are recorded, nobody is throttled, held or locked. enforce: findings also throttle, hold or lock. Switch to enforce only once the findings have been checked against real traffic; switching back to observe is the kill switch. Counters are per process unless shared limits are on (#1304): without them, run ONE backend replica. An address blocked by hand, a release and an unlock hold on every server either way (#1499). |
| `SYSTEM_LOG_RETENTION_DAYS` | Review classification | Private | 90 | Data governance |
| `TRASH_RETENTION_DAYS` | Review classification | Private | 0 | See source and feature-specific reference. |
| `AUDIT_SEAL_KEY` | Yes / protect | Private | Secret / withheld | Generate at least 32 random bytes in the hosting secret store. Encode as hex or base64. Keep the previous key during rotation so the entire trail can be verified. |
| `AUDIT_SEAL_KEY_PREVIOUS` | Yes / protect | Private | Secret / withheld | Every earlier audit seal key, comma-separated (#1499). To change the key, add the current value here, then set the new one. Never remove a key from the list: seals are not signed again, so each key is needed to check the part of the trail it sealed. A key must not contain a comma. |
| `AUDIT_R2_ACCOUNT_ID` | Yes / protect | Private | Blank | Development account for the fixed EU object endpoint. Configure all five audit settings together. |
| `AUDIT_R2_BUCKET` | Yes / protect | Private | Blank | Dedicated private evidence bucket with full retention coverage. |
| `AUDIT_R2_ACCESS_KEY_ID` | Yes / protect | Private | Secret / withheld | Dedicated identity scoped to object read/write on that bucket only. |
| `AUDIT_R2_SECRET_ACCESS_KEY` | Yes / protect | Private | Secret / withheld | Paired object secret held only by the development API. |
| `AUDIT_R2_SEED_SHA256` | Yes / protect | Private | Blank | Lowercase SHA-256 of the independently approved [seed bytes](audit-and-logging.md#daily-fingerprints-in-development-641). |
| `AUDIT_GUARD_REQUIRED` | Review classification | Private | false | See source and feature-specific reference. |
| `DB_SCHEMA_MODE` | No | Private | manage | Set runtime only after the [owner migration and restricted login check](database-architecture.md#separating-schema-ownership-from-runtime-access). Unknown modes stop startup. |
| `AUDIT_APP_ROLE` | No | Private | Blank | Separate direct login for the schema job and restricted service. The owner grants execution of maintenance and checkpoint functions. |
| `AUDIT_WORK_HOURS` | Review classification | Private | 6-20 | Log scans (core/log_scans.py): the local hours admins normally work (start-end, 24-hour), the time zone they are in, and extra addresses that get the e-mail about serious findings besides every active admin (comma-separated). |
| `AUDIT_TIMEZONE` | Review classification | Private | Africa/Johannesburg | See source and feature-specific reference. |
| `AUDIT_ALERT_EMAILS` | Review classification | Private | Blank | See source and feature-specific reference. |
| `WEB_DIST_DIR` | Review classification | Private | Blank | Serving and release info (set by the hosting platform or the build) |
| `GIT_COMMIT` | Review classification | Private | Blank | See source and feature-specific reference. |
| `RAILWAY_GIT_COMMIT_SHA` | Review classification | Private | Blank | See source and feature-specific reference. |
| `RAILWAY_ENVIRONMENT_NAME` | No | Private | Platform supplied | Railway sets this automatically. Leave it unset locally. Hosted audit storage requires the environment named `development` and `APP_STAGE=development`. |
| `TRADEAPP_TEST_ADMIN_PASSWORD` | Yes / protect | Private | Secret / withheld | Tests only (real-account passwords for the legacy live-server tests; never set in production) |
| `TRADEAPP_TEST_DAVE_PASSWORD` | Yes / protect | Private | Secret / withheld | Local test accounts only. `scripts/seed_test_dealers.py` stops when this or the next one is missing (#1499). |
| `TRADEAPP_TEST_DEALER_PASSWORD` | Yes / protect | Private | Secret / withheld | As above. The script also stops when the database address isn't local or `APP_ENV` is production. |
| `OPS_DATABASE_URL` | Yes / protect | Private | Secret / withheld | Optional independent operations database and HTTPS notification receiver |
| `OPS_ALERT_WEBHOOK_URL` | Review classification | Private | Blank | Optional receiver for technical alerts. While it is blank, alert events older than two days are removed, so setting it later doesn't send the whole history (#1499). |
| `OPS_ALERT_WEBHOOK_TOKEN` | Yes / protect | Private | Secret / withheld | See source and feature-specific reference. |
| `RAILWAY_REPLICA_REGION` | Review classification | Private | Blank | Region shown on the console when the API runs on Railway |
| `RAILWAY_REGION` | Review classification | Private | Blank | See source and feature-specific reference. |
| `APP_COMMIT_SHA` | Review classification | Private | Blank | See source and feature-specific reference. |
| `OPS_HEALTH_ENDPOINTS` | Review classification | Private | Blank | JSON mapping of approved, non-billable HTTPS health endpoints; never include credentials |
| `OPS_WATCHDOG_TARGET` | Review classification | Private | Blank | Standalone watchdog only; run outside the application host |
| `OPS_WATCHDOG_STATE` | Review classification | Private | Blank | Where the watchdog keeps its unsent alerts across restarts (default watchdog-state.json) |
| `OPS_DB_SIZE_LIMIT_GB` | Review classification | Private | Blank | Operations console detail (#96): database plan size for the capacity gauge, extra hosts whose certificates are checked (production checks the CORS origins by default) |
| `OPS_TLS_HOSTS` | Review classification | Private | Blank | See source and feature-specific reference. |
| `OPS_API_HOST` | Review classification | Private | Blank | The API's public host, so its certificate is checked hourly too (e.g. api.example.com) |
| `OPS_STATUS_TOKEN` | Yes / protect | Private | Secret / withheld | On-call status during an outage (GET /api/operations/status, Bearer token): read from the operations store only, so it answers while the business database is down. 24+ random characters; empty switches it off (404). |
| `APP_VERSION` | Review classification | Private | Blank | The build shown on each server in the console (Railway sets RAILWAY_GIT_COMMIT_SHA itself; this is the fallback). |
| `OPS_EXPECTED_INSTANCES` | Review classification | Private | Blank | How many API servers should be reporting; fewer raises a capacity incident (unset: not checked) |
| `ONBOARDING_EMAIL_VERIFICATION` | No | Private | Blank | Dealer applications (#727): true makes an applicant confirm their email address with an emailed code before a full application can be sent. Needs notification email working. Unset or false (the default, owner 16 Dec 2026): off. |
| `OPS_HA_ENABLED` | Review classification | Private | Blank | Service catalogue switches (core/operations_catalogue.py): a service shows as planned until its switch is set (OPS_HA_ENABLED: 1, true, yes or on; anything else is off) |
| `OPS_BACKUP_STATUS_URL` | Review classification | Private | Blank | See source and feature-specific reference. |
| `OPS_EXTERNAL_MONITOR_URL` | Review classification | Private | Blank | See source and feature-specific reference. |
| `CLOUDFLARE_ZONE_ID` | Review classification | Private | Blank | See source and feature-specific reference. |
| `FIELD_ENCRYPTION_KEY` | Yes / protect | Private | Secret / withheld | Encrypts SA ID numbers and bank account numbers (SEC-03): base64 of 32 random bytes; comma-separated to rotate (the first encrypts). To retire an earlier key, move the records and the stored files off it first with the [key command](deployment-and-release.md#protected-data-rollout-and-rollback-14-december-2026-362) (#1499). Required in production. Keep an offline escrow copy (SD-4): without it the values can't be read. |
| `MAX_REQUEST_BYTES` | Review classification | Private | 50331648 | Request and upload limits (code review #157, #162). Defaults suit the app; raise only with a reason. Largest request body accepted, in bytes (default 48 MB), and only on the endpoints that take photos and files. The rest take 1 MB, or 64 KB without a session (#1508). |
| `MAX_IMAGE_CHARS` | Review classification | Private | 8388608 | Largest single photo, as base64 text (default 8 MB). |
| `PHOTO_DISPLAY_EDGE` | Review classification | Private | 1000 | A car photo's display copy (#546, core/photo_store): WebP, this many px on the long edge, at this quality. |
| `PHOTO_DISPLAY_QUALITY` | Review classification | Private | 80 | See source and feature-specific reference. |
| `PHOTOS_OFF_RECORD` | Review classification | Private | Blank | The photo store's staged cutover (#552). Unset: compatible phase, photos also kept on records (servers from before #546 see them) and no start-up move. Set to 1 once only this build runs: photos off records (the savings). To roll back: unset it, redeploy, run scripts/photos_back_on_records.py, and deploy an older build only if it exits 0. |
| `PHOTO_CACHE_MB` | Review classification | Private | 64 | Recently served display copies kept in the server's memory, in MB, so repeat views don't read the database. |
| `PHOTO_GRANT_HOURS` | Review classification | Private | 12 | A photo link's grant lasts this many hours to twice that (the period its URL stays the same, so browsers cache it). |
| `PHOTO_UPLOAD_MAX_MB` | Review classification | Private | 8 | Photos uploaded while the dealer works (#565): largest upload in MB, photos processed at once, and how many hours an upload no submission used is kept. |
| `PHOTO_UPLOAD_SLOTS` | Review classification | Private | 2 | See source and feature-specific reference. |
| `PHOTO_UPLOAD_HOURS` | Review classification | Private | 24 | See source and feature-specific reference. |
| `IMAGE_URL_HOSTS` | Review classification | Private | Blank | Https hosts whose image links may be stored and fetched for PDFs (comma-separated). Empty (the default): no link is accepted or fetched; the old Cloudinary host was removed (#148). |
| `KREDO_CARTRUST_MAX_AGE_SECONDS` | Review classification | Private | 900 | How old a signed vendor callback may be, in seconds (default 15 minutes). |
| `GEN_API_REFERENCE_CHILD` | Review classification | Private | Blank | Internal: set only by scripts/gen_api_reference.py for its isolated child process (#307). Never set it yourself. |

## Key separation checks (14 December 2026, #362)

At service start and before a database verification pass, `core/keyrings.py` checks production signing, origin, PDF link, field, authenticator and optional credential keys together. Current and previous versions must be distinct. The check recognises common base64 and hex representations and the application's local derivations. It cannot establish how someone generated a key. Generate each independently. Resolve errors using the secret manager without pasting values into logs or tickets. See [release procedure](deployment-and-release.md).

### Authenticated work limits (14 December 2026, #361)

Two non-secret backend settings are read at import. Restart the worker to apply them.
`REQUEST_BUDGETS_MODE` accepts `observe` (default), `off` or `enforce`.
`REQUEST_BUDGETS_PER_MINUTE` defaults to blank. When supplied, its JSON object
must have exactly `all`, `pdf`, `export`, `ocr` and `lookup`, each mapped to
two positive integers in account and dealership order. The dealership limit must
be at least the account limit. Missing limits in enforce mode, malformed inputs
or unknown modes stop startup. No numerical defaults are enforced.

The [edge preflight](../../infrastructure/cloudflare/README.md) accepts a projected
array in `TRADEAPP_LIMITER_PREFLIGHT` in the release test environment only. That
input is separate from runtime Worker bindings and contains no secret material.

### Market diagnostics and retrieval settings (#982)

The existing `LIVE_LISTINGS_ENABLED` gate still decides whether retrieval can run, for all three sites alike (#1607). No additional environment variable enables a site. A security operator can request `market_timings=1` on the endpoint performance report for per-process stage metrics. This optional query triggers no external request, persistence or logging of search text.

## Frontend and edge

**Web route splitting (#1385, source checked 20 December 2026).** The Expo Router plugin in [app.json](../../mobile/app.json) sets `asyncRoutes.web` to `production`. This public build setting applies only to production web exports. Native and development builds retain the router defaults. There is no runtime environment variable, secret or API configuration for this switch. To revert it, remove the web override, keep `sitemap` disabled, rebuild the complete web export and redeploy it. Check the exported scripts on a cold visit to `/login`.

Give cover setup (#1159) uses the [Expo Audio plugin](../../mobile/app.json) with `recordAudioAndroid`, `enableBackgroundRecording` and `enableBackgroundPlayback` disabled. Existing camera permissions are separate. The [picker](../../mobile/src/redesign/give/PreferenceSetup.tsx) stores the device mute choice under `giveCover.bubbles.muted` in local storage. It adds no server setting, remote sound URL or credential.

Use the source configuration and [PWA](pwa-architecture.md) for build-time versus runtime variables. Public client variables must not hold secrets. The exact deployed inventory is private.

### Web export measurement (#989)

The web build command runs the export followed by `node scripts/measure-web-build.mjs dist --summary`. No new variable, credential, external service or end-user request is needed for measurement. The summary links to the build revision when one is available and lists totals without per-file names. Compression figures are estimates.

### Public media cache header (#1109)

The [Cloudflare publisher](../../infrastructure/cloudflare/web/publish.mjs) gives versioned MP4, VTT and JPG paths under `/media/` a one-year immutable cache when their names include the first eight hex characters of the file's SHA-256. The PWA tests check those names. Other media keeps the cache headers returned by Cloudflare Static Assets. The Worker sets no immutable rule for unmatched media. The existing same-origin media policy applies.

## Restore and change procedure

1. Export a redacted inventory of names, scopes, source provider, environment, non-sensitive values and last verification date to the private operating record.
2. Keep secrets in provider secret stores and approved encrypted offline escrow. Record recovery owner and key version metadata, not the value. Test access independently of the hosting account.
3. For new environments set the mandatory DB, auth and TLS parameters first, then feature credentials and switch pairs; confirm production safety flags and allowed origins.
4. Rebuild frontend when its build-time variables change. Redeploy backend when runtime settings change; verify readiness, auth, synthetic flow and provider logs. Never rotate a field key without preserving decryptability of backups and objects.
5. Update example file and CI contract, this register, feature document and deployment snapshot. Record PR, actual deployed revision and redacted evidence. No live environment was modified by this document.


## Provider evidence

Detailed binding, endpoint and deployment inventories are private. See the [public-safe edge summary](cloudflare-live-configuration-2026-12-09.md).

## Home analytics limits (#941, #1017)

[Home analytics](../../backend/services/home_analytics.py) has no new environment settings.
The service limits one dealer comparison to 20,000 candidate valuations and 25,000 placements
on direct reads. Shared rollups allow 50,000 placements. Both paths limit revision candidates
to 25,000. The separate owner preview accepts 20,000 scoped candidates and uses the
ordinary bounded list if that limit is exceeded. These are code limits. The platform make
ranking has a 50,000 request limit and a 120 second process cache.
Dealer figures never enter that cache. The existing feed duration determines which vehicles
can have price changes today. The existing list read budget applies to this endpoint.

The Give Cover tile's count comes with Home's Waiting read and is not cached in the API process.
It has no environment setting (#1493).

The Deals done window is fixed at 30 SAST calendar days in the service and
[dashboard model](../../mobile/src/redesign/home/dashboardModel.ts). It runs independently of
the cover feed duration. Earlier deals share the candidate limit above. If the service returns
a partial summary, Home flags the counts when loaded outcomes are available. A preview
with only open vehicles cannot supply a fallback deal count.

## Condition change feed and notification settings (#873)

A confirmed cancellation restarts the cover window with the car's own `feed_days`, or `COVER_FEED_DAYS` (14 days) when it has none.
The archive deadline cannot cut this window short. The existing `APP_BASE_URL` supplies
the Give cover link in email. The push uses an in-app path. No additional deployment setting
or supplier credential is required.

## Media compatibility settings (#609)

The [submission reader](../../backend/routes/submissions.py) offers recon links only to a client opting in. Both `PHOTOS_OFF_RECORD` and the recorded stage-two sweep version must allow references. `PHOTO_GRANT_HOURS` continues to set the signing period, with a default of 12 hours. The [Worker change](../../infrastructure/cloudflare/worker.mjs) uses the existing bindings and adds no configuration or deployment action.

## Notification settings (#866, stage 1)

| Variable | Secret classification | Deployment status | Repository example value (not live) | Description |
| --- | --- | --- | --- | --- |
| `NOTIFICATIONS_ENABLED` | No | Private | false | Gates every producer of the notification layer. The cockpit test message is allowed while it is off. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY`, `SMTP_USERNAME` | No | Private | Blank | The owner's outgoing mail server, used only as a complete set, when no cockpit settings were ever installed or an admin switched to them. Port 587 with `starttls` or 465 with `tls`. |
| `SMTP_PASSWORD` | Yes / protect | Private | Secret / withheld | Its password. Normally installed in the cockpit instead (sealed in the database). |
| `SMTP_REPLY_TO`, `SMTP_BOUNCE_ADDRESS` | No | Private | Blank | Optional. The bounce address must be on the from address's domain. |
| `POSTMARK_SERVER_TOKEN` | Yes / protect | Private | Secret / withheld | Postmark server API token, the default email provider (#1127). Used only when Postmark was never installed in the cockpit, or an admin switched to the Railway settings. Normally installed in the cockpit instead (sealed in the database). |
| `POSTMARK_MESSAGE_STREAM`, `POSTMARK_REPLY_TO` | No | Private | Blank | Optional. The stream defaults to `outbound`. |

`EMAIL_FROM_ADDRESS` and `EMAIL_FROM_NAME` complete the SMTP set and the Postmark set. `BULKSMS_TOKEN_ID` and `BULKSMS_TOKEN_SECRET` serve the notification layer's SMS the same way, the scan link's included (#1610). Emails sent at once use the same provider settings (#1297).

## Recon photo uploads (#1029)

The same settings cover photos on reconditioning lines. `PHOTO_UPLOAD_HOURS` is how long a dealer has to submit after adding one. `PHOTO_UPLOAD_SLOTS` limits how many the server processes at once, and each recon photo now takes a turn there when it is added. With `PHOTOS_OFF_RECORD` unset, or before the second cutover stage is recorded, the record keeps the uploaded photo itself on its line. No setting was added.

## Operations Worker analytics (#1043)

The server reads these settings for administrator Worker metrics and, in development, the [Security NOC](../modules/security-noc.md). All default to empty. Configure all three together on the intended backend. No client build setting, zone migration or write access is needed.

| Backend name | Accepted value | Handling |
|---|---|---|
| `OPS_CF_ACCOUNT_ID` | Account identifier, 32 hexadecimal characters | Fixed server-side scope for the GraphQL query. |
| `OPS_CF_WORKER` | Exact script name, 1–128 letters, digits, hyphens or underscores | Use the script serving that environment. No request parameter can override it. |
| `OPS_CF_ANALYTICS_TOKEN` | Dedicated read-only analytics credential scoped to that account | Keep in backend secrets. Never reuse the Worker origin secret, R2 keys or a deployment token. |

Leaving a field blank produces `not_configured` without an outbound request. Invalid scope produces `invalid_configuration`. A timeout, permission failure or malformed response produces `unavailable`. No rows produce `no_data`. Remove the credential and restart to disconnect. The existing zone health probe and the Worker analytics query are independent.

## The car's own province (#1558)

No setting is added. The nine provinces are a fixed list in the code, in [models/registration.py](../../backend/models/registration.py) for the server and [addressLines.ts](../../mobile/src/features/dealers/addressLines.ts) for the app.

## Days in the live feed (#1063)

`COVER_FEED_DAYS` (14) is the default and `MAX_FEED_DAYS` the longest choice. The longest equals `ARCHIVE_AFTER_DAYS` (30). Both are constants in [core/config.py](../../backend/core/config.py), not environment variables. No deployment setting changes.

## Test Worker counters (#1155)

`TRADEAPP_DEV_SIGNALS` is an Analytics Engine binding on the development Worker only. It writes fixed decision categories to `tradeapp_test_decisions_v1`. The API reuses the read-only Worker account analytics credential above. Check GraphQL and Analytics Engine access independently. Do not grant deploy privileges. There is no new Railway secret.

The fallback requires `APP_STAGE=development`, `OPS_CF_WORKER=tradeapp-test` and all three zone settings absent. Production defaults to the hostname feed. Omit the development binding and test script from production. Follow the [production checklist](deployment-and-release.md).

## Optional Cloudflare security analytics (#1053)

These settings belong only on the Railway API. All three must be present for the server to query the provider. Keep the separate Worker performance connection unchanged. No application user can override the chosen zone or host.

| Variable | Scope | Activation check |
| --- | --- | --- |
| `OPS_CF_ZONE_ID` | Zone identifier, 32 hexadecimal characters | Confirm the zone owns the selected hostname under #1055. |
| `OPS_CF_SECURITY_HOST` | Exact proxied hostname | Omit scheme, port, wildcard and path. Compare a known request in the dashboard. |
| `OPS_CF_SECURITY_TOKEN` | Dedicated analytics-read secret | Scope to the intended resource, confirm permitted datasets under #1056 and never expose it in public build variables. |

Remove the three settings and revoke only this token to disconnect. The hostname, zone and provider credentials have not been inspected for this change.

See the [Security NOC implementation and activation guide](../modules/security-noc.md). Hosted verification remains open under #1057.

## Title holders beside owners (#1087)

No new setting. `OWNERSHIP_DERIVATION_VERSION` (a code constant in `services/cartrust_ownership.py`) moved to 5, so the start-up worker derives each stored ownership report again, once, from its stored PDF. `MAX_OWNERS` (rows kept from one PDF) is 100, for owners and title holders together.

## Secrets register (#1163)

Today, on this branch: a catalogue of every secret, credential and outside account the deployment depends on lives in
[core/secrets_register.py](../../backend/core/secrets_register.py), and the admin cockpit shows it under System,
Secrets register ([admin-secrets](../../mobile/src/features/admin-secrets/SecretsRegisterScreen.tsx)). It records what
each one is for, where its value lives (a Railway variable, a key installed in the cockpit, a Cloudflare Worker
secret, a GitHub Actions secret, or the provider's own account) and how to change it. It never holds a value. The
values stay in the hosting provider's variables, the sealed cockpit settings and the owner's password manager.

```mermaid
flowchart LR
  Code[Catalogue in the code] --> View[Admin API view]
  Row[One settings row: owner, date, where the copy is kept, notes, added accounts] --> View
  Env[Is each setting set on this server: yes or no] --> View
  Installed[Install dates of cockpit keys] --> View
  View --> Screen[Cockpit: Secrets register]
  Screen -->|text checked, value-like text refused| Row
```

| Part | Where | Behaviour |
| --- | --- | --- |
| Catalogue | `ENTRIES` in the module | 70 entries at this change, backfilled from `.env.example`, the sealed cockpit credentials, the workflow and Worker secrets and these documents. Six outside accounts the repository does not fully name are marked "To confirm". |
| Not secret | `NOT_SECRET` | Every other setting in `.env.example`. The two lists are an exact partition of that file. |
| Admin details | `operations_settings` row `secrets_register` | Owner, the day the value last changed, where the backup copy is kept, notes, and accounts an admin added. Unrecorded details stay blank. No new table or index. |
| API | [routes/admin_secrets.py](../../backend/routes/admin_secrets.py) | `GET /api/admin/secrets-register` and four writes, admin only, revision compared (409), audited in the same transaction. No step-up: nothing here is a credential. |
| Refusal | `looks_secret` | Text shaped like a key, a token, a connection string with a password, or "password: ..." is answered 422. Best effort: it cannot recognise every password, and the screen says never to type one. |

**Kept current: what CI checks and what the reviewer checks.** A pull request that introduces a secret, a credential
or an outside account registers it in the same pull request.

| Checked automatically by [test_secrets_register.py](../../backend/tests_docstore/test_secrets_register.py) | Checked by the reviewer |
| --- | --- |
| Every setting in `.env.example` is in exactly one entry or in `NOT_SECRET`. | A new outside account that has no setting in the code (a registrar, a store account, a supplier portal) has an entry. Nothing in the source can reveal it. |
| A setting named like a secret is registered as one, or has its reason in `LOOKS_SECRET_BUT_IS_NOT`. | The entry's purpose, where the value lives and the rotation notes are true for the change. |
| Every notification provider's sealed key has an entry. | A credential kept somewhere the checks do not read (a new host, a build machine) is registered. |
| Every sealed credential field (`..._enc` named like a key, token, password or secret) is registered by its full path, such as `anthropic.api_key_enc`. A literal nested write, such as `{"anthropic": {"api_key_enc": ...}}`, is read from the Python syntax tree and checked as provider and field together, in whichever file it is, so a new provider saved through a route that already saves another one fails. A bare reference whose provider can't be read from the source is mapped to one credential and to the files that handle it (`SEALED_BARE_FIELDS`). | |
| Every workflow secret and Worker binding is registered. | |

**Speed and cost.** The catalogue costs no database read. Opening the screen reads three small settings rows once
(the two that also hold sealed keys through a projection of their install dates only). Nothing is polled and no
supplier is called.

**What the server discloses about a value:** whether a setting is set on this server, and when a cockpit key was
installed. Never the value, its length or any part of it. No environment was inspected or changed for this
document; whether each hosted variable is set shows on the screen of that environment.

## Development web deployment (#1174)

The development-only publisher is [web-release.yml](../../.github/workflows/web-release.yml); [ci.yml](../../.github/workflows/ci.yml) builds what it publishes. The settings below describe required setup, not evidence that GitHub already holds the values. Store the public variables at **repository** scope, so the unprivileged build can read them. Set the enable flag last.

| Name | Source | Behavior |
| --- | --- | --- |
| `EXPO_PUBLIC_BACKEND_URL` | GitHub variable | Defaults to the existing tradeapp-test Worker address. The deploy gate requires the approved address and checks that the bundle includes it. Update the CSP and gate together if the address moves. |
| `EXPO_PUBLIC_TURNSTILE_SITE_KEY` | GitHub variable | Public site key of the development widget registered for the gateway. Required for retention. Never use the verification secret. |
| `AWS_DEV_TURNSTILE_SITE_KEY` | GitHub variable | Public site identifier for the Cape Town web export. Keep the private verification key at the development API. |
| `RAILWAY_DR_PUBLICATION_ENABLED` | GitHub variable | Off unless explicitly activated for a manual recovery build and publication. |
| `EXPO_PUBLIC_APP_ECONOMY_MODE` | GitHub variable | Development uses on-demand monitoring. A change requires a fresh export. |
| `CLOUDFLARE_ACCOUNT_ID` | GitHub variable | Account containing the development web origin. |
| `CLOUDFLARE_WEB_DEV_TOKEN` | GitHub environment secret | Restrict the cloudflare-web-dev environment to main. Use Workers Scripts Write for this account only. Rotation is tracked in the [register](../../backend/core/secrets_register.py). No runtime or PR receives this value. |
| `CLOUDFLARE_WEB_DEV_ENABLED` | GitHub variable | Absent or anything other than true disables retention and automatic deployment. |
| `WEB_DEV` | Development gateway service binding | Bound to `tradeapp-web-dev` on development gateway v14 on 16 December 2026. Keep the binding in place during rollback. |

Keep the gateway's existing origin credentials and limiter bindings. Do not reuse a monitoring token for deployment. See [release and recovery](deployment-and-release.md#cloudflare-development-web-origin-1174).

## Development frontend recovery (#1176)

The [frontend archive](../modules/web-recovery.md) uses the Actions repository switch `WEB_RECOVERY_ENABLED` and environment variables `WEB_ARCHIVE_BUCKET`, `WEB_ARCHIVE_ROLE`, `WEB_RECOVERY_ROLE`, `WEB_HOST`, `WEB_SITE_BUCKET` and `WEB_KVS_ARN`. These identify resources for short-lived AWS sessions. The separate Backup NOC change introduces its own optional backend bucket name when that reader lands. Its report policy grants no access to builds.

## Recovery configuration (#1158)

The Railway API reads RECOVERY_BUCKET and a separate secret pair, RECOVERY_ACCESS_KEY_ID and RECOVERY_SECRET_ACCESS_KEY. MEDIA_READ_FAILOVER defaults off. TRADEAPP_SERVER_ROLE defaults to primary. Only the read-standby uses STANDBY_PROOF_KEY and Railway's RAILWAY_PUBLIC_DOMAIN with RAILWAY_GIT_COMMIT_SHA. The Worker additionally takes READ_FAILOVER, STANDBY_HOST, STANDBY_REVISION and the confidential STANDBY_ORIGIN_SECRET. Store the proof and origin secrets independently. The copy and verification task variables belong to separate secret records. None of these example names attests to a live deployment.

The proposed format 2 stack in #1162 adds a third scheduled task. The non-secret CloudFormation string `Reclaim` defaults to `report`. The template applies it to the collector role tag and the collector's `RECLAIM` variable. Only the exact value `apply` permits conditional deletion of unreachable content. No application setting can enable it. The collector receives neither source nor field credentials. `ScheduleState` defaults to `DISABLED` for all three tasks. Review stack changes and a restore drill before changing either control.

See [development recovery](../modules/development-recovery.md) and [backup deduplication](../modules/backup-deduplication.md) for configuration, verification and rollback.

## Backup NOC environment · #1168

The collector requires both development stage and the explicit BACKUP_NOC switch. Source mappings select two Neon branches, two Railway volume instances and the frontend archive bucket. The S3 request filter, optional AWS billing permission, recovery-kit receipt and two external action permissions have separate setup. The [server example](../../backend/.env.example) lists all switches and leaves them off. See the module table for exact server variables. No hosted values are asserted.

[Backup NOC implementation and activation](../modules/backup-noc.md) covers this change against the #1164 base. This is source evidence for the development PR only.

## Backup NOC release receipts (#1176)

Set `BACKUP_WEB_BUCKET` to the separate Cape Town web archive name on the development collector only. This is a non-secret identifier. The existing recovery reader needs prefix-limited listing and read permission for three fixed reports. Missing configuration appears as a coverage gap.

The recovery reader entry in the secrets register lists `BACKUP_WEB_BUCKET` as a non-secret companion identifier. Rotating its credentials does not require changing the bucket name.

## Private development configuration kit (#1197)

Only the separate, scheduled Railway writer holds KIT_ACCESS_ID and KIT_ACCESS_SECRET.
The Railway filter includes the private writer and billing job. Neither job's credentials are checked against the API environment.
They permit conditional creation of sealed kit objects. The job also takes KIT_BUCKET and the
base64 public wrapping key KIT_PUBLIC_DER. No signing material belongs in this register.
The [allowlist](../../infrastructure/recovery/kit/capture.mjs) references application settings.
The independent Lambda reads its own KIT_KEY identifier, KIT_BUCKET and RECOVERY_BUCKET.
The private key remains with KMS. Rotate the writer key on the isolated service, confirm a new
sealed point and a successful restore, then retire its predecessor. See the
[recovery procedure](../modules/development-recovery.md) for verifier key changes.

## Development web release inputs (#1201, #1202)

The [publisher](../../infrastructure/cloudflare/web/publish.mjs) uses the existing development Worker token for a read of the last published module before requesting the next asset session. It records a bounded list of public script and stylesheet fingerprints in a source comment. It adds no new secret or runtime binding. A missing or unreadable index produces a warning and a current-only release.

## Optional Cars.co.za worker settings (#1677)

Share the provider selection across processes. Only the shared market worker receives the credential and daily budget. Source selection does not override the global Market switch, user access checks or worker lease. Keep the token in the private worker secret store and rotate it through Apify. Never set it on the API, client, build or public website. The [register](../../backend/core/secrets_register.py) records the account and rotation procedure. The owner authorised ten starts per SAST day in Cape Town development, at most USD 2 of actor charges. Set the existing cost owner identifier on the worker to record answered and failed starts.

Release the matching worker and API together, with the dedicated credential injected privately. When the optional provider is selected, a missing credential, invalid budget or unavailable shared counter prevents an outbound run. A cached answer can still be served under the existing freshness policy.

## Market read switches (#1203)

The card projection requires no new setting. LIVE_LISTINGS_ENABLED still controls external searches. MARKET_LISTINGS_STORE only permits remembering a search when the existing eligibility and ownership checks also succeed. A card can overlap this write with its read. The route waits for both before returning. Turning storage off removes that branch entirely.

#1114 adds one setting, `KREDO_AUTO_REORDER_PER_HOUR` (default 20, listed in `backend/.env.example`). It is the most automatic ownership re-orders the platform places in a rolling hour. The count is kept in the database (one `operations_settings` row, `kredo-auto-reorder-quota`, changed under a lock in the same transaction that moves the re-order to dispatching, so the slot is reserved only when a paid send actually goes, and the off switch is read again then), so it holds across restarts and replicas. 0, or a value that isn't a number, switches the re-order off. Changing it in Railway restarts the server but needs no code deploy. When the limit is reached, the rest are released without a re-order and staff get one alert an hour. `NOT_INCLUDED_WAIT` (a code constant beside `HISTORY_WAIT` in `services/cartrust_ownership.py`) is 15 minutes. It is how long a delivered ownership report whose document has no ownership section is held from its delivery before the re-order, and again from the re-order. A wait that would reach closing starts again after reopening. Standalone VIN reports use `HISTORY_WAIT` (30 minutes). Both waits are owner decisions (#838, #1114), so they are constants, not settings.

### expo-router sitemap off (#415)

`mobile/app.json` loads the `expo-router` plugin with `{ "sitemap": false }`. Without it expo-router adds a `/_sitemap` route that lists every route of the app, admin pages included, and the hosted web app served it to anyone. Unknown addresses show the branded `mobile/app/+not-found.tsx` page instead of Expo's default.

## Development recovery gateway settings (#1176)

`TRADEAPP_RECOVERY_ORIGIN_SECRET` is optional and requires `APP_STAGE=development` and `TRADEAPP_ORIGIN_MODE=enforce`. Hosted development keeps `APP_ENV=production` for its safety checks. Configure a separate value in Railway and in the AWS Secrets Manager entry selected by the isolated site stack's `RecoveryApiSecretName` parameter. `RecoveryTesterIps` names permitted tester egress addresses. None of these settings are shipped in a browser bundle. The [recovery runbook](../modules/web-recovery.md#independent-development-api-for-the-drill) describes prerequisites and rotation.

## Kill switches and Railway ids (#96)

An operator's kill switch on the Operations console overrides two settings towards safe, until released: `LIVE_LISTINGS_ENABLED` (listing reads stop) and `THREAT_DETECTION_MODE` (findings are recorded only). The switch state is one `operations_settings` row, not a setting, and releasing it hands control back to the setting. `RAILWAY_PROJECT_ID`, `RAILWAY_SERVICE_ID` and `RAILWAY_ENVIRONMENT_ID` are set by Railway. They are ids, not credentials. The console uses them only to link to the service on Railway for restarts, rollbacks and scaling. Leave them unset elsewhere.

## Settings the app learns from the server (#924)

`BILLING_ENABLED` with the Lago settings (billing `config.enabled`) is now also reported to the app as `features.billing` in `GET /api/app-config`. No new setting.

## Vercel removed (#1265)

Removed settings: `VERCEL_GIT_COMMIT_SHA`, `VERCEL_REGION`, `OPS_VERCEL_TOKEN`, `OPS_VERCEL_PROJECT_ID`, `OPS_VERCEL_TEAM_ID`, `COST_VERCEL_TOKEN` (Railway) and the Worker's `VERCEL_PROTECTION_BYPASS` binding. The code no longer reads any of them; delete them from Railway, and remove the binding with the next gateway release.

## Performance switches and response options (#1302)

CLIENT_PERF_ENABLED controls admission at the API. EXPO_PUBLIC_CLIENT_PERF_ENABLED is a web build input. Both require the string true for end-to-end sampling. New event names use the existing limits. The market card year and Operations client_timings choices are request parameters. Timing headers require a gateway release and use no separate credential, cache binding or feature switch.

## Shared capacity settings (#1304)

Single API defaults are one owner, embedded notifications and local limits. Apply matching settings across processes. The [capacity guide](../modules/capacity.md) describes sequencing and rollback.

| Setting | Contract |
| --- | --- |
| `TRADEAPP_SCALE_REDIS_URL`, `TRADEAPP_SCALE_NAMESPACE` | Secret authenticated TLS endpoint outside loopback. Namespace starts with a lowercase letter or digit, followed by lowercase letters, digits or hyphens, up to 48 characters total. Use a different namespace per environment. |
| `CACHE_CERT_B64` | Optional base64-encoded PEM trust certificate for a private Redis TLS endpoint. Use the same certificate on the API and both workers. Leave empty for standard public trust. Never supply a private key. See [capacity](../modules/capacity.md#redis-certificate-rollout-1320). |
| `TRADEAPP_API_PROCESSES`, `TRADEAPP_WORKER_PROCESSES` | Peak concurrent process counts including overlap. Defaults 1 and 0. Include each enabled external worker. |
| `DB_POOL_SIZE`, `TRADEAPP_DB_RESERVE`, `TRADEAPP_DB_BUDGET` | Default 10 per process and 5 reserved. Total budget is mandatory above one process. Startup rejects a planned total above the allocation. |
| `TRADEAPP_SCHEDULES` | Explicit `owner` on exactly one API and `replica` on others for multi-process service. Set on worker deployments too when declaring multiple APIs. |
| `MARKET_QUEUE_ENABLED` | Default 0. Use 1 across API and market workers with shared coordination. Required for multiple APIs with live sources enabled. Existing source permissions and store switches still apply. |
| `TRADEAPP_NOTIFY_MODE` | Default `embedded`. Use `external` for a dedicated sender, mandatory with multiple APIs. |
| `TEST_SCALE_REDIS_URL`, `TEST_MARKET_HOP_MS` | Test-only isolated service and synthetic hop delay. The CI delay defaults to 5 ms. |

## Local market read setting (#1306)

`MARKET_LOCAL_READS` is a non-secret boolean switch, default `0`. Set `1` only with shared market dispatch and a prepared database. Active reads also require approved listing reads and storage. A disabled source or storage permission prevents local lookups. The process counts and connection envelope from #1304 remain in force.

## Scope of comparison work (#1317)

Each market search can reuse the comparison of two trim labels for its own result set. The temporary table of comparisons lives only for that call and is bounded by the number of adverts in the response. The same logic applies with local reads enabled or disabled. There is no new setting or shared storage. Existing permissions, provider budgets, expiry and the 300 ms indexed-read check remain in force.

## Model-number trims (#1399)

Market searches now treat a matching three-digit model number ("E 220d", "320i") as the same trim when neither side states another trim word. This is a rule in code only: no setting turns it on or off, and `LIVE_LISTINGS_ENABLED` and `MARKET_LISTINGS_STORE` behave as before. No extra site request is made; the same adverts are graded, more of them as exact.

## Market thumbnail rollout (#1331)

Update the API and market worker together. No switch, migration or cache flush is needed. Older results lack thumbnail links until a successful refresh replaces them. Redis results expire after 30 minutes and saved comparisons stop serving after six hours. Reopen a freshly fetched detailed comparison to verify the image. Rolling back either reader or writer can restore the placeholder.

## Report rendering capacity (#1444)

[Vehicle tiles](../../backend/pdf_valuation/vehicle.py) use at most two concurrent tasks per report, capped by the existing report pool size from STORED_DOCUMENTS_MAX_BUILDS. The existing pending limit still applies. A single worker processes one tile at a time. No new setting is required.

## Image hosts and the web host's https header (#1459)

`IMAGE_URL_HOSTS` now also decides which stored licence disc links the ownership order may fetch. It is empty by default, so no link is fetched. There is no new setting.

Checking the VIN in saved licence disc text before an ownership order is always on and has no setting (#1493).

The [web policy](../../infrastructure/cloudflare/web/policy.json) sends `Strict-Transport-Security: max-age=31536000` on every answer from the static web Worker. Browsers that have seen it use https for that host for a year. It names this host only. `includeSubDomains` and `preload` would speak for every other host under the domain, so adding either is a separate decision. To withdraw it, publish `max-age=0` and keep https working until browsers have seen that. The API sends its own header from `backend/server.py`.

## The spread of live updates has no setting (#1444)

[`CROWD_WAIT_S` and `CROWD_MAX_S`](../../backend/routes/changes.py) are fixed in code: 0.1 seconds for each open stream and 20 seconds at most. Keep the most well under the 35 seconds after which the app gives up on a silent stream.

## The light copy has no setting (#1459)

No setting turns the light copy of a car on or off. Code uses it when the column is there and matches its definition. `DB_SCHEMA_MODE` decides what happens otherwise: `manage` adds the column at first use, and `runtime` refuses to start until the owner job has. The wait for the table lock is fixed in code at five seconds.

## Ownership service hours (#1449)

The `ownership-service-calendar` setting in `operations_settings` defaults to Monday through Friday 08:00–17:00 and Saturday 08:00–13:00 SAST. Sunday starts closed. Operators can close individual dates and set each weekly window to closed or at least 30 minutes. Keep at least one weekly window open. Changes are revisioned and audited. See the [service calendar and checks](../modules/ownership-hours.md).

## Repeated saves and submissions have no setting (#1499)

Recognising a repeated save or submission is always on. So is the daily close of cars without an outcome ([deals.py](../../backend/core/deals.py)): its interval, 24 hours, is fixed in code. The draft's `save_mark`, the application's `draft_save_mark` and the car's `idempotency_details` are fields inside the stored record, so there is no table, column, index or variable to prepare. An app that sends no save number, and records from before these fields, work as before.

The time limits in the app are fixed in code: eight seconds to release a device at sign-out, three for one registered by an older app, and 10, 20, 40, then 60 seconds between tries when the server can't be reached at start.

## Node version for native builds (#1453)

The app declares Node `>=22.12.0 <23` in [its package file](../../mobile/package.json), and the development, preview and production EAS profiles pin Node 22.22.1 in [the build settings](../../mobile/eas.json). Native builds need it because `plist` 5 and `parse5` 8 are ES modules that older Node 22 releases can't load through `require`. Raise the pin together with the CI Node version.

## Trust Report picked reports (#1479)

No new setting, secret or switch. A new valuation is stored with `trust_report_sections: []` ([submission builder](../../backend/services/submission_builder.py)), and a car without the field is treated as from before the change ([trust_sections](../../backend/core/trust_sections.py)). The two new charge items follow the billing module's switches and admin prices. Until they exist there, nothing is recorded for them.

## Support issue integration (#1472)

HELPDESK_GITHUB_TOKEN is optional and server-only. Grant Issues read and write solely for seantunley/tradeapp. A manager can submit a reviewed summary, preview an issue, correct its link or read its status. Removing a ticket link does not change the GitHub issue. Without the variable remote actions are unavailable and ticket handling continues. Replace it in the service secret store, deploy, check a known issue and then revoke the former credential. No value belongs in the client or support history. See the [helpdesk reference](../modules/helpdesk.md).

## Limits for interrupted orders and long searches (#1499)

No new setting, secret or switch. These limits are constants in the code:

| Constant | Value | Where |
| --- | --- | --- |
| `REORDER_AFTER` | 24 hours: an accepted ownership order without its report can be placed again | [cartrust_ownership.py](../../backend/services/cartrust_ownership.py) |
| `CALL_OVER` | 5 minutes for an ownership order: its call to the supplier has ended by then | the same file |
| `CALL_OVER` | 10 minutes for a factory options or service history order, and for any VIN Reports order except ownership: the next request takes it over | [report_catalog.py](../../backend/core/report_catalog.py) |
| `MAX_YEARS` | 15 production years in one live listings search | [live_listings.py](../../backend/services/live_listings.py) |
| `NEARBY_BELOW`, `YEARS_BEFORE`, `YEARS_AFTER` | Fewer than 25 adverts for the car's own year: 2 years before to 1 after are read too | [live_listings.py](../../backend/services/live_listings.py) |
| `RATINGS`, `DEFAULT_RATING` | AutoTrader dealer rating a person may choose: 0 (every seller), 3 or 4 stars or more; 3 until they choose | [live_listings.py](../../backend/services/live_listings.py) |

The makes that may order factory options are constants too, with no setting: `OUTVIN_SUPPORTED_MAKES` in [outvin_client.py](../../backend/services/outvin_client.py), `supported_makes` in the report catalogue and `OUTVIN_MAKES` in the app. Volkswagen, Audi, Skoda and Seat left them on 29 December 2026 (#1601).

The Porsche VIN decode takes the model year from the years its model was built. A 997 or 987 with year code B or C is a 2011 or 2012 car.

## Own year first in live listings (#1483)

No new setting. `LIVE_LISTINGS_ENABLED` still decides whether the sites are read. `MARKET_LISTINGS_STORE` and `MARKET_LOCAL_READS` cover Cars.co.za like the other two sites (owner, 29 December 2026, #1607). The AutoTrader filter starts at dealers rated 3 stars or more, and each person can change their own in Profile (owner, 29 December 2026, #1604). Searching the car's own year first uses one site read. A second read happens when that year has fewer than 25 adverts or no exact one, and a third only when those years have no exact advert either. The existing search budgets count every read.

## Each site's own names (#1582)

No new setting. The site names are lists in the code, not configuration: see [each site's own names](integrations-architecture.md#each-sites-own-names-and-wording-1582). `FEATURE_VERSION` is 3, so kept results are read again once after the release.

## Advert details (#1529)

No new setting. `LIVE_LISTINGS_ENABLED`, `MARKET_QUEUE_ENABLED` and the live listings kill switch decide whether and where adverts are read. The limits are constants:

| Constant | Value | Where |
| --- | --- | --- |
| `ADVERT_PER_HOUR` | 300 of the 600 requests an hour: past it, no advert page is read | [live_listings_net.py](../../backend/services/live_listings_net.py) |
| `USER_ADVERTS`, `DEALERSHIP_ADVERTS` | 100 and 200 fresh advert pages per 10 minutes | the same file |
| `MAX_ADVERTS`, `KEEP_S`, `MAX_IN_FLIGHT`, `WAIT_S` | 10 adverts in one request, kept 24 hours, at most 100 being read; a request waits up to 2 seconds for its first advert | [advert_details.py](../../backend/services/advert_details.py) |

### Market worker diagnostics (#1667)

The standalone market worker enables outbound diagnostics at startup. There is no separate logging switch or credential. With `MARKET_QUEUE_ENABLED=1`, the worker still requires shared coordination. If the network logger and root logger have no stream handler, the worker adds a warning-level handler to the network logger with `ConsoleRedaction`. An existing stream handler is reused. Check the worker container's log destination and retention when investigating a pause.

### Transport rules in the workers (#1503)

The https-only rule and the TLS 1.2 minimum are fixed in the gateway and buyer worker source. They add no setting, binding or secret.

## Fewer database round trips (#1444)

This work adds no setting. The connection pool keeps statements of any length prepared; that is fixed in [docstore](../../backend/docstore/__init__.py) and is not configurable. Home's [figures](../../backend/services/home_analytics.py) use at most two of the `DB_POOL_SIZE` connections at a time, and one when no other is free.

## Dealership names and switched-off dealerships (#1499)

No new setting, secret or switch. A new valuation takes the dealership's present name from its record ([submission builder](../../backend/services/submission_builder.py)). An admin's existing Active switch on a dealership now also decides whether its cars are in Give Cover. The saved-search scan after a car's first Trust Report runs only while `STORED_DOCUMENTS_ENABLED` is on.

## Completing a car loaded unseen (#1533)

No new setting, secret or server switch. Dealers get one more notification choice, `cover_completed`, in Profile, Preferences ([account routes](../../backend/routes/account.py)).

## After the UX check of 25 December 2026 (#1536)

The app's display name, the register's descriptions and the default labels spell the brand "TradeApp". No setting was added, renamed or given a new default, and the app identity stays `za.co.tradeapp.app`. An entry of the secrets register opens in the cockpit's one pop-up instead of a side sheet.

## Service intervals have no setting (#1569)

How often a car is serviced is a list in the app, [serviceIntervals.ts](../../mobile/src/features/submit/serviceIntervals.ts), so a changed figure needs a release. No setting, secret or outside account was added, and nothing is looked up. The limits are fixed in [submission.py](../../backend/models/submission.py): an interval of 5 000 to 50 000 km, and no services listed above 1 000 000 km.

## Where a car was loaded (#1563)

No environment setting. The permission lives in two committed files: `geolocation=(self)` in the [web policy](../../infrastructure/cloudflare/web/policy.json), and the `expo-location` entry in [app.json](../../mobile/app.json) with the sentence iOS shows. Background location and motion access are off.

## Corrections to entered details have no setting (#1613)

No setting, secret or switch is added. A factory warranty that wasn't answered is stored as not answered in both of its fields ([submission builder](../../backend/services/submission_builder.py)). `WHATSAPP_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID` now also decide whether the app offers WhatsApp for a saved search. The dealer reads that it isn't available, never a setting's name.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-16 | #1159 | Recorded playback settings and the device mute preference. |
| 2026-12-16 | 2.27.1 | Document the two frontend archive and restore roles (#1176). |
| 2026-12-14 | 2.4 | Media compatibility settings in review for #609. Scope limited to this change. |
| 2026-12-09 | 2.0 | Generated inventory from baseline example and Railway names; Vercel target names; recovery and verification instructions |
| 2026-12-09 | 2.1 | Added dated Neon/Cloudflare verification and remaining gaps |
| 2026-12-09 | 2.2 | Rechecked Cloudflare source and corroborated EU R2 destination; documented remaining permission and runtime gaps |
| 2026-12-13 | 2.3 | Added the idle session settings and the cookie mode limit (#714). Only those rows were checked. |
| 2026-12-14 | 2.4 | Added the runtime mode for #325. No provider settings are introduced for #641. Source review only. |
| 2026-12-14 | #982 | Market diagnostics and retrieval settings. Reviewed the changed contract only. |
| 2026-12-14 | 2.5 | TransUnion's estimated figures and the lookup limit (#1013). Only that row was checked. |
| 2026-12-14 | 2.3.1 | Recorded the opt-in web transport pair and mismatch behavior (#71, #320). Source review limited to session handling. |
| 2026-12-14 | 2.6 | Web export measurement (#989). Reviewed the changed contract only. |
| 2026-12-14 | 2.7 | Recorded the request budget modes, required limits and preflight input (#361). Review limited to this section. |
| 2026-12-14 | 2.8 | Added “Recon photo uploads” (#1029). Only this section was checked. |
| 2026-12-14 | 2.9 | Checked the Home deal window and existing limits (#1017). |
| 2026-12-14 | 2.10 | Condition change feed and notification settings (#873). Checked this change only. |
| 2026-12-14 | 2.11 | Recorded the notification layer's variables (#866, stage 1). Review limited to this section. |
| 2026-12-14 | 2.12 | Optional server-side Worker metrics settings (#1043). Only this change was reviewed. |
| 2026-12-14 | 2.13 | Optional Cloudflare security analytics (#1053). Review limited to this change. |
| 2026-12-14 | 2.14 | Default and longest days in the live feed (#1063). Only this change was reviewed. |
| 2026-12-15 | 2.15 | Ownership derivation version 5 and row limit for title holders (#1087). Only this change was reviewed. |
| 2026-12-15 | 2.16 | Year-long immutable cache header for content-hashed public media (#1109). Only this change was reviewed. |
| 2026-12-15 | 2.17 | Registered development evidence settings (#641). Review limited to this change. |
| 2026-12-15 | 2.18 | Documented the platform environment check for audit storage (#641). |
| 2026-12-15 | 2.19 | Secrets register: catalogue, cockpit screen and the CI check that keeps it complete (#1163). Only this section was written; the variable tables above were not re-verified. |
| 2026-12-15 | 2.20 | Secrets register: split what CI checks from what the reviewer checks; sealed fields compared by full path (review of PR 1165). Only this section was reviewed. |
| 2026-12-15 | 2.21 | Secrets register: nested sealed writes checked by provider and field together (second review of PR 1165). Only this row was checked. |
| 2026-12-16 | 2.22 | Vercel build skip: the two Vercel-supplied variables `ignoreCommand` reads (#1171). Only this section was reviewed. |
| 2026-12-16 | 2.23 | Vercel build skip: the project setting that supplies the variables; blank builds (review of PR 1172). Only this section was reviewed. |
| 2026-12-16 | 2.24 | Registered the GitHub deployment credential, controls and optional development service binding (#1174). Review limited to this section. |
| 2026-12-16 | 2.25 | Registered the development counter and verified WEB_DEV and the main-only publishing environment (#1155, #1174). |
| 2026-12-15 | 2.26 | Recovery configuration for development (#1158). |
| 2026-12-15 | 2.27 | Documented the collector gate in #1162. No provider values inspected. |
| 2026-12-15 | 2.28 | Backup NOC environment (#1168, scoped review). |
| 2026-12-15 | 2.29 | The lookup limit counts the second lookup by M&M code (#1120). Only this row was checked. |
| 2026-12-16 | 2.30 | Register the web archive bucket as a non-secret reader setting (#1176). |
| 2026-12-16 | 2.31 | A failed lookup records how it asked; the limit is unchanged (#1182). Only this row was checked. |
| 2026-12-16 | 2.32 | Updated the Secrets register path to System against the desktop navigation in PR #1195. Only that path was checked. |
| 2026-12-16 | 2.33 | Development web release inputs (#1201, #1202, scoped review). |
| 2026-12-16 | 2.33.1 | Removed the old hosting requirement from backup collection and the web build (#1174). |
| 2026-12-16 | 2.34 | Market read switches (#1203, scoped review). |
| 2026-12-16 | 2.35 | Registered the configuration kit writer and isolated verifier (#1197). |
| 2026-12-16 | 2.36 | expo-router sitemap switched off in app.json (#415). Only this paragraph was checked. |
| 2026-12-16 | 2.37 | `NOT_INCLUDED_WAIT`, 15 minutes, and `KREDO_AUTO_REORDER_PER_HOUR`, default 20, counted durably in a rolling hour (#1114, review). Only this change was reviewed. |
| 2026-12-16 | 2.38 | Kill switches over two settings and the Railway ids (#96). Only this section was checked. |
| 2026-12-16 | 2.39 | `features.billing` reported to the app (#924). Only that section was checked. |
| 2026-12-16 | 2.40 | Vercel settings removed (#1265). Only this section was checked. |
| 2026-12-17 | 2.41 | The buyer-confirmation Worker holds the gate secret too; the confirmation origin and secret are set in development (#991). Only those two entries were checked. |
| 2026-12-17 | 2.42 | Resend removed: emails sent at once go through the cockpit's email provider (#1297). Only this change was checked. |


## Moving people and correcting applications (#1612)

No setting was added. Moving a person ([tenancy](tenancy-architecture.md#moving-a-person-to-another-dealership-1612)) follows `RECORD_ENCRYPTION_V2`: an ID number in the newer format is sealed again for the new dealership, and one in the older format, which isn't bound to a dealership, stays as it is. The sign-in check uses the settings the other admin changes already use.

## Private cost dashboard · #1169

Server-only settings default to empty except `COST_AWS_ENABLED` which defaults to 0. `COST_OWNER_USER_ID` selects a single security operator. Treat `COST_NEON_API_KEY`, `COST_RAILWAY_TOKEN`, `COST_VERCEL_TOKEN`, `COST_AWS_SECRET_ACCESS_KEY` and `COST_AWS_SESSION_TOKEN` as secrets. Keep the access key ID and all project, workspace and organisation identifiers on the server. The [register](../../backend/core/secrets_register.py) describes ownership and rotation. Confirm the selected projects with the owner before enabling collection or opting into paid reads. See the [running costs reference](../modules/running-costs.md) for the data flow, controls and verification steps.

## Billing recovery job in development (#1227)

The [billing recovery workflow](../modules/backup-noc.md#independent-billing-recovery-in-development-1227) uses separate credentials from the frontend, application database and configuration archives. Keep values and account identifiers outside version control.

| Scope | Setting | Purpose and rotation |
| --- | --- | --- |
| Development API | `BACKUP_BILLING_OFFSITE` | Set to `enabled` after both receipts exist. The existing reader needs only the two additional billing status files. |
| Private billing job | `BILLING_DATABASE_URL`, `PG_SOURCE` | Reference the application's billing database URL and its private database host. Rotate at the source and refresh references. |
| Private billing job | `CACHE_SOURCE`, `CACHE_PORT`, `CACHE_PASSWORD` | Reference the private Redis service. Rotate at the source. No public database proxy is required. |
| Private billing job | `DEPOSIT_ID`, `DEPOSIT_SECRET` | Only create new encrypted billing objects. Rotate the pair together and verify both uploads before revoking the old pair. |
| Private billing job | `BILLING_PUBLIC`, `BILLING_BUCKET`, `BILLING_SCRIPT` | Base64 DER public key, fixed stack bucket and reviewed export source. Restrict edit privileges. Preserve old keys until the corresponding objects expire. |
| AWS identity stack | `RecoveryBucket`, `RecoveryJobLogGroup` | Use the corresponding development recovery stack outputs for the reader policy and boundary. Keep the web archive bucket separate. |
| AWS billing stack | `PostgresDigest`, `RedisDigest` | Required approved engine digests. Passed to the verifier as `POSTGRES_DIGEST` and `REDIS_DIGEST`. Tags are rejected. |
| AWS verifier | `BILLING_BUCKET`, `BILLING_KEY`, `REPORT_BUCKET` | Stack outputs and report destination. The project uses a service role. No static key or source database password belongs here. |

## External purchase settings (#991)

The [outside sale feature](../modules/outside-sales.md) defaults to record-only operation. The API reads OUTSIDE_CONFIRMATION_ENABLED and OUTSIDE_REGISTRATION_ENABLED as independent opt-ins. A trusted bare HTTPS OUTSIDE_CONFIRMATION_ORIGIN isolates the guest page. Provision OUTSIDE_CONFIRMATION_SECRET privately as a dedicated random signing key of at least 32 bytes. Rotation invalidates open links, application grants and sessions. The optional application needs the ordinary APP_BASE_URL. No setting here confirms provider activation. In development (17 Dec 2026) OUTSIDE_CONFIRMATION_ORIGIN is https://tradeapp-outside-dev.infrastructure-040.workers.dev, served by the [buyer-confirmation Worker](../../infrastructure/cloudflare/outside-guest/worker.mjs), and OUTSIDE_CONFIRMATION_SECRET is set; OUTSIDE_CONFIRMATION_ENABLED is not set yet.

## Optional development backup controls (#1286)

Both options default to off and apply only to the enabled development Backup NOC.

| Setting | Scope | Activation and rollback |
| --- | --- | --- |
| BACKUP_REPAIR_REQUESTS | Development API | Set to enabled to record requests for a separate owner job. Unset to stop accepting requests. Existing requests expire after ten minutes. |
| BACKUP_COPY_FUNCTION | Development API | Use the recovery stack CopyFunction output after deploying the matching worker. Grant the separate CopyInvokePolicy to the existing BACKUP_DRILL action identity. Remove that grant and unset this name to disable. |
| BACKUP_COPY_REQUEST | Development task override | The dispatcher supplies one 32-character hexadecimal token to both tasks. Leave unset for scheduled runs. |

The action principal needs no direct ECS, database, vault or key administration grants. The [offline procedure](../modules/development-recovery.md) uses separate verified connections and keeps the owner login outside the application.

## Inspection audio settings (#1450)

Recording uploads share the development inspection gate. `PHOTO_UPLOAD_HOURS` controls how long an unclaimed recording remains valid (default 24 hours). Saved draft and vehicle recordings follow their parent media lifecycle. Removing the provider secret disables new capture without revoking authorised playback of stored clips. The service uses fixed limits of 16 MiB per clip and two simultaneous recording reads or uploads per worker. No new credential is needed.

## Development inspection assistance (#1350)

The [language and wording rules](../../backend/services/inspection_languages.py) ship with the development inspection API (#1556). The [Ava settings](../../backend/services/inspection_preferences.py) default to a first-name greeting, automatic language, normal pace and brief confirmations. The account mode defaults to the previous device choice or guided. The trial uses the existing development gate and requires no new credential or migration (#1634). The client requests local phrases per voice session. Without that request the server retains the original English closing cue.

`OPENAI_INSPECTION_API_KEY` is a dedicated development Railway API-service secret registered in the secrets catalogue. The server refuses provider requests and new recording uploads outside development even if the variable exists. The admin Cockpit reports presence only. Unset the value and redeploy the development service to disable the provider beta. The local photo quality gate and ordinary inspection remain available. Existing subscription and API-provider selection are unaffected. See [Inspection assistance](../modules/inspection-assistance.md).


Hourly limits count admitted attempts in `ai_usage`. Photo and condition work allows 90 starts per user, 360 per dealership and 1,800 overall. Voice allows 6, 24 and 120 respectively. Photo and condition requests can use two of the four short-request slots. [Live admission](../../backend/services/ava_sessions.py) uses separate shared reservations across workers.

### Ava controls and limits (#1639)

The API reads these optional non-secret integer settings at module load. Restart all workers with matching values after a change. The values here are source defaults. Hosted capacity has not been measured.

| Setting | Default | Scope and clamp |
| --- | --- | --- |
| `AVA_MAX_SESSIONS` | 10 | Platform, 1–128 shared live slots |
| `AVA_MAX_SITE_SESSIONS` | 4 | Per dealership, 1 through the platform cap |
| `AVA_SESSION_SECONDS` | 600 | Session duration, 60–600 seconds |

[AVA Cockpit](../modules/ava.md) stores five platform switches in the `ava-features` settings row. All default on when absent. Disabling camera sharing can end a video-capable session at the next supervisor check. Recording Intelligence controls bookmark capture and retrieval independently of permission to play the original audio.


### Ownership verification and dealer control settings (#1370, #1381)
Legacy ownership holds retain their 30-minute ceiling. New holds use the service calendar and a stored deadline per phase (#1449). Local verification retries back off 1, 2, 4 and 8 minutes within that deadline. Existing automatic re-order quota configuration remains unchanged. The dealer control palette is defined in `mobile/src/redesign/tokens.ts` (`CONTROL`); no runtime setting or NOC palette changes are required.
