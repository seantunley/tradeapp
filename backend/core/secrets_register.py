"""The secrets register (#1163): every secret, credential and outside account this deployment depends on, with what
it is for, where its value lives and how to change it. NEVER the value: this module, its table row and its screen
hold descriptions only. The values stay in the host's variables, the sealed cockpit settings and the owner's
password manager.

It is a catalogue in the code, so it costs no database read and a pull request that adds a secret has to add its
entry: tests_docstore/test_secrets_register.py fails CI when a setting in .env.example, a sealed cockpit credential, a
workflow secret or a Worker secret binding is not classified here (owner, 15 Dec 2026: "It must be proactive as stuff
gets built").

What an admin adds on the cockpit screen (routes/admin_secrets.py) is kept apart, in one small `operations_settings`
row: an owner, the date the value last changed, where the backup copy is kept, notes, and outside accounts the code
does not know about. Text that looks like a key, a token or a connection string is refused (`looks_secret`).

Adding a secret: give it an entry below (or add its settings to the entry they belong to). A setting that is not a
secret goes in NOT_SECRET; one whose name merely looks like a secret also needs a line in LOOKS_SECRET_BUT_IS_NOT.
"""
from __future__ import annotations

import ast
import re
from typing import Optional

# Where a value can live. The cockpit shows the label.
PLACES = {
    "railway": "Railway variable",
    "billing_job": "Private billing backup job on Railway",
    "kit_job": "Private configuration recovery writer on Railway",
    "ava_demo": "Standalone Ava preview function on Railway",
    "cockpit": "Installed in the cockpit (sealed in the database)",
    "cloudflare": "Cloudflare Worker secret",
    "at_relay": "Isolated AutoTrader development relay on Railway",
    "market_link": "AWS development market link (restricted runtime mount)",
    "aws_secrets": "AWS Secrets Manager",
    "github": "GitHub Actions secret",
    "account": "The provider's own account (its sign-in)",
    "issued": "Issued by TradeApp (only a hash is stored)",
    "tests": "Test machine only, never a hosted server",
}

GROUPS = (
    ("core", "Sign-in and encryption keys"),
    ("data", "Database and file storage"),
    ("edge", "Front door and bot protection"),
    ("messages", "Email, SMS and push"),
    ("suppliers", "Vehicle data suppliers"),
    ("ai", "AI providers"),
    ("billing", "Billing"),
    ("operations", "Operations and monitoring"),
    ("build", "Code, builds and releases"),
    ("accounts", "Account sign-ins"),
    ("testing", "Testing only"),
)

_NEW_KEY = "Create a new one in the provider's account, replace the Railway variable, redeploy, check the feature works, then revoke the old one."


def _entry(id: str, group: str, name: str, purpose: str, lives: tuple, rotate: str, *, variables: tuple = (),
           also: tuple = (), sealed: tuple = (), github: tuple = (), worker: tuple = (), provider: str = "",
           confirmed: bool = True, unconfirmed: str = "") -> dict:
    """`variables` carry a secret value; `also` are the non-secret settings that go with it (an account name, an id)."""
    return {"id": id, "group": group, "name": name, "purpose": purpose, "lives": lives, "rotate": rotate,
            "variables": variables, "also": also, "sealed": sealed, "github": github, "worker": worker,
            "provider": provider, "confirmed": confirmed, "unconfirmed": unconfirmed}


def _account(id: str, name: str, purpose: str, *, confirmed: bool = True, unconfirmed: str = "",
             rotate: str = "") -> dict:
    return _entry(id, "accounts", name, purpose, ("account",),
                  rotate or "Change the password in the account itself and keep two-factor sign-in on. Record the "
                            "recovery codes with the password, in the password manager.",
                  provider=name, confirmed=confirmed, unconfirmed=unconfirmed)


ENTRIES: tuple = (
    _entry("cars-apify", "suppliers", "Apify market worker",
           "Reads filtered Cars.co.za adverts on explicit dealer searches through the market worker.",
           ("aws_secrets", "railway"), "Issue a restricted replacement in Apify, update only the market worker, "
           "restart it, check a search and revoke the old credential.",
           variables=("APIFY_CARS_TOKEN",), also=("CARSCOZA_PROVIDER", "APIFY_CARS_DAILY_RUN_LIMIT"),
           confirmed=False, unconfirmed="AWS development secret created. Worker access requires release verification."),
    _account("acct-apify", "Apify", "Runs the Cars.co.za search and records usage charges."),
    _entry("helpdesk-issues", "operations", "Support issue integration",
           "Lets support managers send reviewed bug and feature summaries and check issue status.",
           ("railway",), "Issue a replacement limited to this repository with Issues read and write. Replace the variable, redeploy, verify an existing issue and revoke the old credential.",
           variables=("HELPDESK_GITHUB_TOKEN",)),
    # ---- Sign-in and encryption keys -------------------------------------------------------------------------------
    _entry("jwt-signing", "core", "Session signing key",
           "Signs every sign-in session. Anyone holding it could forge a session for any account.",
           ("railway",),
           "Put the new value in JWT_SECRET and move the old one to JWT_PREVIOUS_SECRETS while its sessions run out, "
           "then remove it. After a leak leave the old one out: every session ends at once and everyone signs in again.",
           variables=("JWT_SECRET", "JWT_PREVIOUS_SECRETS")),
    _entry("field-encryption", "core", "Record encryption key",
           "Encrypts ID numbers, bank account numbers, stored supplier reports, support tickets, dealer applications, "
           "external buyers' contacts, the notification keys installed in the cockpit, the cost book and files in "
           "private storage. Without it none of those can be read again.",
           ("railway",),
           "Never replace it outright. Add the new key last in the comma-separated list and redeploy, so every server "
           "can read it. Then move it to first place and redeploy (the first encrypts, all read). Run python -m "
           "core.key_rotation: it checks every database store and the files in private storage, and says what it could "
           "not check. Add --apply, with RECORD_ENCRYPTION_V2 on, to re-encrypt the database records and the files, a "
           "limited number at a time, and repeat it until the check is clean. The old key stays listed while anything "
           "in that check, a backup or an independent copy still needs it. Keep an offline copy: losing this key loses "
           "the data.",
           variables=("FIELD_ENCRYPTION_KEY",)),
    _entry("mfa-encryption", "core", "Authenticator secrets key",
           "Encrypts each person's authenticator-app secret. Without it nobody's authenticator code can be checked.",
           ("railway",),
           "Comma-separated Fernet keys: add the new one last and redeploy, then move it to first place and redeploy "
           "(the first writes, all read). Run python -m core.key_rotation --kind mfa --apply, with "
           "RECORD_ENCRYPTION_V2 on, then the same without --apply. Remove the old one when that reports nothing left "
           "on it. Losing it means every person enrols two-factor again.",
           variables=("MFA_ENCRYPTION_KEY",)),
    _entry("ai-credentials-key", "core", "AI credentials key",
           "Encrypts the AI keys and sign-ins loaded in the cockpit (the Anthropic key, the ChatGPT sign-in).",
           ("railway",),
           "Comma-separated Fernet keys: add the new one last and redeploy, then move it to first place and redeploy. "
           "Run python -m core.key_rotation --kind credentials --apply, with RECORD_ENCRYPTION_V2 on, then the same "
           "without --apply. Remove the old one when that reports nothing left on it. If it is lost, load the AI key "
           "in the cockpit again.",
           variables=("AI_TOKEN_ENCRYPTION_KEY",)),
    _entry("audit-seal", "core", "Audit trail seal key",
           "Signs the seals on the audit trail, so rewriting the trail needs this key as well as the database.",
           ("railway",),
           "Add the current value to the end of AUDIT_SEAL_KEY_PREVIOUS (comma-separated) and put the new one in "
           "AUDIT_SEAL_KEY. Never remove an earlier key: seals are not signed again, so the entries sealed with it "
           "could no longer be checked.",
           variables=("AUDIT_SEAL_KEY", "AUDIT_SEAL_KEY_PREVIOUS")),
    _entry("public-pdf-links", "core", "Public valuation link key",
           "Signs the links to public valuation PDFs. SECRET_KEY is used when PUBLIC_PDF_SECRET is not set.",
           ("railway",),
           "Replace the Railway variable and redeploy. Links issued before the change stop working.",
           variables=("PUBLIC_PDF_SECRET", "SECRET_KEY")),
    _entry("pdf-seal", "core", "Trust Report signing certificate",
           "The certificate and private key that seal every TradeApp Trust Report, and the passphrase that opens them.",
           ("railway", "account"),
           "Get the new certificate from the certificate authority, encode the .p12 file as one base64 line, replace "
           "both Railway variables and redeploy. Steps: docs/deployment/pdf-seal.md. Development uses a self-signed "
           "pair from scripts/make_pdf_seal.py.",
           variables=("PDF_SEAL_P12_BASE64", "PDF_SEAL_PASSWORD")),
    _entry("first-admin", "core", "First admin account password",
           "Creates the first admin account when the database has none. After that the account's password is whatever "
           "the admin last set in the app, not this value.",
           ("railway",),
           "Changing the variable does not change an existing admin's password: change that in the app (Profile, or "
           "Accounts > Admins). Keep the variable at 12 characters or more; the server will not start in production "
           "without it.",
           variables=("ADMIN_PASSWORD",), also=("ADMIN_EMAIL",)),
    _entry("web-push", "core", "Web push signing key",
           "Signs push notifications sent to browsers and the installed web app.",
           ("railway",),
           "Replace the Railway variable and redeploy. Browsers that subscribed under the old key stop receiving "
           "notifications until the person opens the app again.",
           variables=("WEB_PUSH_VAPID_PRIVATE_KEY",), also=("WEB_PUSH_CONTACT",)),

    # ---- Database and file storage ---------------------------------------------------------------------------------
    _entry("database", "data", "Database connection (Neon)",
           "The address and password of the restricted login the API uses to reach the Neon database.",
           ("railway", "account"),
           "Reset the role's password in Neon, put the new connection string in the Railway variable and redeploy. "
           "It must end with ?sslmode=verify-full in production.",
           variables=("DATABASE_URL",), also=("DB_NAME", "AUDIT_APP_ROLE"), provider="Neon"),
    _entry("scale-store", "data", "Shared coordination connection",
           "Authenticated private connection for shared limits, change signals and market dispatch.",
           ("railway", "account"),
           "Issue a replacement credential for the same store, update all API and worker services, check "
           "readiness and worker presence, then retire the previous credential.",
           variables=("TRADEAPP_SCALE_REDIS_URL",), also=("TRADEAPP_SCALE_NAMESPACE", "CACHE_CERT_B64"),
           confirmed=False, unconfirmed="Optional. Provisioning and active access need verification per environment."),
    _entry("database-owner", "data", "Database owner login (Neon)",
           "The schema owner's login, used only by the owner job that prepares tables and indexes before a deploy "
           "(scripts/database_roles.py prepare). It is never given to the API.",
           ("account",),
           "Reset the owner role's password in Neon. Never put it in Railway's API variables, the repository or a log. "
           "Steps: docs/architecture/deployment-and-release.md, Schema changes.",
           provider="Neon"),
    _entry("ops-database", "data", "Operations database connection",
           "Optional separate database for the operations console, so it still answers while the main one is down.",
           ("railway", "account"),
           "Reset the password where that database is hosted, replace the Railway variable and redeploy.",
           variables=("OPS_DATABASE_URL",)),
    _entry("at-link-client", "edge", "Development AutoTrader client certificate",
           "Authenticates the AWS market link to the dedicated development relay.",
           ("market_link",),
           "Issue a new client pair on AWS. Install only the public certificate on the relay and renew the link "
           "during a drained window. Verify the new pair and retire the old trust.",
           provider="AWS", confirmed=False, unconfirmed="Optional route. Verify the installed certificate and expiry."),
    _entry("at-link-server", "edge", "Development AutoTrader server certificate",
           "AT_RELAY_SERVER_PEM_B64 holds the server identity. AT_RELAY_CLIENT_CERT_B64 pins the AWS public certificate.",
           ("at_relay",),
           "Generate a new server identity separately. Update the AWS public certificate and the relay variable "
           "together, verify both directions and remove the old pair.",
           provider="Railway", confirmed=False, unconfirmed="Optional route. Verify the installed certificate and expiry."),
    _account("recovery-aws", "AWS Cape Town recovery", "Development archives, standby media and recovery tasks in af-south-1."),
    _entry("backup-neon", "operations", "Backup inventory for Neon",
           "Keys may delete branches or snapshots even when used only for inventory. Use one key per project.",
           ("railway", "account"), "Replace one project key at a time in Railway and verify inventory before revoking the old key.",
           variables=("BACKUP_NEON_DB_TOKEN", "BACKUP_NEON_OPS_TOKEN", "BACKUP_NEON_TOKEN"), provider="Neon"),
    _entry("backup-railway", "operations", "Railway backup inventory and retry",
           "Project tokens may delete volumes and backups. A second token is not a permission boundary.",
           ("railway", "account"), "Limit to development, issue replacements, verify inventory and revoke both compromised tokens.",
           variables=("BACKUP_RAILWAY_TOKEN", "BACKUP_RAILWAY_RETRY_TOKEN"), provider="Railway"),
    _entry("billing-recovery-deposit", "operations", "Billing recovery deposit",
           "The isolated billing job uses service references and a create-only archive key. The API reads receipts only.",
           ("billing_job", "account"), "Rotate the job's deposit key in AWS and Railway. Verify both restores before revoking the previous key. Retain the wrapping key for all unexpired archives.",
           provider="AWS"),
    _entry("backup-drill", "operations", "AWS development drill principal",
           "Invokes the isolated restore function and, only if separately authorised, the development copy function.",
           ("railway", "account"), "Replace the IAM key pair on Railway, verify the function policy and revoke the old pair.",
           variables=("BACKUP_DRILL_ACCESS_KEY_ID", "BACKUP_DRILL_SECRET_ACCESS_KEY"), provider="AWS"),
    _entry("backup-spend", "operations", "AWS billing metrics access",
           "Optional account-level spending read by the recovery reader in US East.", ("account",),
           "Disable the billing switch, remove the metrics grant and rotate the recovery reader in AWS and Railway.", provider="AWS"),
    _entry("recovery-reader", "operations", "Recovery state and mirror reader",
           "Reads development status, authorised mirror objects and optional frontend reports.",
           ("railway", "account"), "Replace the IAM reader key on Railway, test scope, then revoke the previous key.",
           variables=("RECOVERY_BUCKET", "RECOVERY_ACCESS_KEY_ID", "RECOVERY_SECRET_ACCESS_KEY"),
           also=("BACKUP_WEB_BUCKET",),
           provider="AWS"),
    _entry("standby-proof", "edge", "Standby readiness proof",
           "Authenticates the development standby host and revision.", ("railway", "cloudflare"),
           "Turn off read failover. Rotate on the standby and Worker together, check the signed probe, then re-enable.",
           variables=("STANDBY_PROOF_KEY",), worker=("STANDBY_PROOF_KEY",), provider="Cloudflare"),
    _entry("standby-origin", "edge", "Standby origin credential",
           "The Worker uses this separate origin credential for the standby.", ("cloudflare", "account"),
           "Disable failover and rotate with TRADEAPP_ORIGIN_SECRET on the standby only. Test before re-enabling.",
           worker=("STANDBY_ORIGIN_SECRET",), provider="Cloudflare"),
    _entry("backup-login", "data", "Development backup SQL login",
           "The tradeapp_backup login can read the two application schemas.", ("account",),
           "Rotate in Neon and the AWS copy secret together. Recheck SELECT grants and verify a fresh capture.", provider="Neon"),
    _entry("copy-secret", "data", "AWS Secrets Manager copy record",
           "The copy task uses BACKUP_DATABASE_URL and the dedicated R2 reader.", ("account",),
           "Rotate the source credentials, replace the copy record, rehearse and revoke the superseded grants.", provider="AWS"),
    _entry("verify-secret", "data", "AWS Secrets Manager verifier record",
           "Independent copy of FIELD_ENCRYPTION_KEY and its historical keys.", ("account",),
           "Add the new Railway key to the verify record before its first write. Retain every key needed by stored points "
           "and confirm restore and reconciliation before retiring an old key.", provider="AWS"),
    _entry("kit-deposit", "data", "Development kit upload credential",
           "The Railway writer uses KIT_ACCESS_ID and KIT_ACCESS_SECRET only to add sealed objects in KIT_BUCKET.",
           ("kit_job", "account"), "Replace on the private scheduled Railway writer only. Verify a new point before retiring "
           "the previous pair. Never put this credential on the application or verifier.", provider="AWS"),
    _entry("kit-key", "data", "Development kit wrapping key",
           "The Railway writer has only KIT_PUBLIC_DER. The private key remains in KMS for isolated verification.",
           ("kit_job", "account"), "Create a new key and a matching verifier before changing the writer. Preserve the prior "
           "key and verifier for older kits. Confirm both generations before retiring the old path.", provider="AWS"),
    _entry("archive-kms", "data", "Recovery archive encryption key",
           "KMS key in Cape Town for encrypted development points.", ("account",),
           "Rotate in KMS. Keep prior keys enabled until the last dependent point expires and verify historical replay.",
           provider="AWS"),
    _entry("r2-media", "data", "Private file storage keys (Cloudflare R2)",
           "Read and write access to the private bucket for car photos and stored PDFs.",
           ("railway", "account"),
           "Create a new Object Read & Write API token for that bucket only in Cloudflare R2, replace both Railway "
           "variables, redeploy, then delete the old token.",
           variables=("R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"), also=("R2_ENDPOINT", "R2_BUCKET"),
           provider="Cloudflare"),
    _entry("r2-audit", "data", "Audit evidence storage keys (Cloudflare R2)",
           "Read and write access to the separate locked bucket that keeps the daily audit fingerprints "
           "(development only for now).",
           ("railway", "account"),
           "Create a new token scoped to that bucket only, replace both Railway variables, redeploy, then delete the "
           "old token. Never reuse the photo storage token here.",
           variables=("AUDIT_R2_ACCESS_KEY_ID", "AUDIT_R2_SECRET_ACCESS_KEY"),
           also=("AUDIT_R2_ACCOUNT_ID", "AUDIT_R2_BUCKET", "AUDIT_R2_SEED_SHA256"), provider="Cloudflare"),

    # ---- Front door and bot protection -----------------------------------------------------------------------------
    _entry("origin-gate", "edge", "Cloudflare-to-Railway gate secret",
           "Proves a request reached the API through the Cloudflare Worker. The Worker and the API must hold the same "
           "value.",
           ("railway", "cloudflare"),
           "Set the new value on both Workers (the gateway and tradeapp-outside-dev, the buyer confirmation) and on Railway together; a mismatch refuses every request while "
           "TRADEAPP_ORIGIN_MODE enforces it. Steps: docs/cloudflare-origin-rollout.md.",
           variables=("TRADEAPP_ORIGIN_SECRET",), also=("TRADEAPP_ORIGIN_MODE",), worker=("TRADEAPP_ORIGIN_SECRET",),
           provider="Cloudflare"),
    _entry("recovery-origin", "edge", "Development recovery gateway credential",
           "Authenticates the isolated, source-IP restricted CloudFront recovery API route to the development API.",
           ("railway", "account"),
           "Use a separate generated value in AWS Secrets Manager and Railway development. Refresh the CloudFront "
           "origin configuration after rotation, and verify both gateways before restoring a release.",
           variables=("TRADEAPP_RECOVERY_ORIGIN_SECRET",), provider="AWS"),
    _entry("turnstile", "edge", "Bot check secret (Cloudflare Turnstile)",
           "Verifies the bot check on the public valuation, sign-in, request access and forgot password forms.",
           ("railway", "account"),
           "Rotate the secret key of the Turnstile widget in Cloudflare, replace the Railway variable and redeploy. "
           "The site key in the web build (EXPO_PUBLIC_TURNSTILE_SITE_KEY) is public and only changes with a new "
           "widget.",
           variables=("TURNSTILE_SECRET",), also=("TURNSTILE_HOSTNAMES",), provider="Cloudflare"),
    _entry("ava-aws-preview", "ai", "Ava website preview key",
           "Opens the limited website practice call from the AWS supervisor.",
           ("aws_secrets",),
           "Pause new admissions and drain any active call. Replace the dedicated preview key in Secrets Manager, "
           "check readiness with the Lambda role, then revoke the previous preview key and resume.",
           provider="OpenAI"),
    _entry("ava-demo-check", "edge", "Ava preview bot check",
           "Only the separate development voice preview uses this challenge. The dealer app has its own widget.",
           ("ava_demo", "account"),
           "Rotate the preview widget secret, update AVA_DEMO_TURNSTILE on the standalone function and redeploy it. "
           "Retire the widget with the preview. Do not change the sign-in widget.",
           provider="Cloudflare"),

    # ---- Email, SMS and push ---------------------------------------------------------------------------------------
    _entry("postmark", "messages", "Postmark server token",
           "Sends notification email (the default email provider).",
           ("cockpit", "railway"),
           "Create a new server API token in Postmark (the server's API Tokens tab), install it in Cockpit > "
           "Notifications, check the connection, then delete the old token in Postmark. The Railway variable is used "
           "only if none was ever installed in the cockpit, or an admin switched to it.",
           variables=("POSTMARK_SERVER_TOKEN",), also=("POSTMARK_MESSAGE_STREAM", "POSTMARK_REPLY_TO"),
           sealed=("notifications:postmark",), provider="Postmark"),
    _entry("smtp", "messages", "Outgoing mail server password",
           "Sends notification email through the owner's own mail server, when that is chosen instead of Postmark.",
           ("cockpit", "railway"),
           "Change the mailbox password at the mail host, install it in Cockpit > Notifications and check the "
           "connection.",
           variables=("SMTP_PASSWORD",),
           also=("SMTP_HOST", "SMTP_PORT", "SMTP_SECURITY", "SMTP_USERNAME", "SMTP_REPLY_TO", "SMTP_BOUNCE_ADDRESS"),
           sealed=("notifications:smtp",)),
    _entry("bulksms", "messages", "BulkSMS API token",
           "Sends SMS: notifications, and the scan link from Get cover.",
           ("cockpit", "railway"),
           "Create a new API token in BulkSMS, install its id and secret in Cockpit > Notifications, check the "
           "connection, then delete the old token.",
           variables=("BULKSMS_TOKEN_ID", "BULKSMS_TOKEN_SECRET"), sealed=("notifications:bulksms",),
           provider="BulkSMS"),
    _entry("outside-confirmation", "messages", "Outside purchase confirmation key",
           "Signs buyer links and temporary sessions. Rotation ends outstanding links and sessions.",
           ("railway",), _NEW_KEY, variables=("OUTSIDE_CONFIRMATION_SECRET",)),
    _entry("whatsapp", "messages", "WhatsApp Cloud API token",
           "Sends WhatsApp alerts for saved Give cover searches.",
           ("railway", "account"),
           "Generate a new system-user token in Meta Business settings, replace the Railway variable and redeploy.",
           variables=("WHATSAPP_TOKEN",), also=("WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_TEMPLATE"), provider="Meta"),
    _entry("fcm", "messages", "Android push service account (Firebase)",
           "The Firebase service-account file that lets the API send push notifications to Android phones.",
           ("railway", "account"),
           "Create a new key for the service account in the Firebase or Google Cloud console, replace the file the "
           "variable points to, redeploy, then delete the old key.",
           variables=("FCM_SERVICE_ACCOUNT_FILE",), provider="Firebase"),
    _entry("apns", "messages", "iPhone push key (Apple)",
           "The .p8 key that lets the API send push notifications to iPhones.",
           ("railway", "account"),
           "Create a new APNs key in the Apple Developer account, replace the file the variable points to and its key "
           "id, redeploy, then revoke the old key.",
           variables=("APNS_KEY_FILE",), also=("APNS_KEY_ID", "APNS_TEAM_ID", "APNS_BUNDLE_ID", "APNS_SANDBOX"),
           provider="Apple"),

    # ---- Vehicle data suppliers ------------------------------------------------------------------------------------
    _entry("kredo", "suppliers", "Kredo API key and sign-in",
           "Paid vehicle data: TransUnion trade and retail values, history reports and CarTrust ownership reports.",
           ("railway", "account"),
           "Ask Kredo for a new key or password, replace the Railway variables and redeploy. If no separate callback "
           "secret is set, the API key also signs CarTrust callbacks, so tell Kredo before changing it.",
           variables=("KREDO_API_KEY", "KREDO_PASSWORD"), also=("KREDO_USERNAME", "KREDO_BASE_URL"), provider="Kredo"),
    _entry("kredo-callback", "suppliers", "CarTrust callback signing secret",
           "Checks that an ownership report callback really came from Kredo.",
           ("railway", "account"),
           "Agree the new secret with Kredo, replace the Railway variable and redeploy at the agreed time; callbacks "
           "signed with the old one are refused afterwards.",
           variables=("KREDO_CALLBACK_SECRET",), also=("KREDO_CALLBACK_IPS",), provider="Kredo"),
    _entry("outvin", "suppliers", "OutVIN sign-in", "Factory options by VIN.", ("railway", "account"), _NEW_KEY,
           variables=("OUTVIN_PASSWORD",), also=("OUTVIN_USERNAME", "OUTVIN_API_BASE"), provider="OutVIN"),
    _entry("bimmervin", "suppliers", "Bimmervin client secret", "Factory options for BMW group cars.",
           ("railway", "account"), _NEW_KEY, variables=("BIMMERVIN_CLIENT_SECRET",),
           also=("BIMMERVIN_CLIENT_ID", "BIMMERVIN_API_BASE"), provider="Bimmervin"),
    _entry("mbtools", "suppliers", "mbtools API key", "Factory options for Mercedes-Benz cars.",
           ("railway", "account"), _NEW_KEY, variables=("MBTOOLS_API_KEY",), also=("MBTOOLS_API_BASE",),
           provider="mbtools"),

    # ---- AI providers ----------------------------------------------------------------------------------------------
    _entry("anthropic", "ai", "Anthropic API key",
           "Runs the text AI features when Claude is the chosen provider.",
           ("cockpit", "railway"),
           "Create a new key in the Anthropic console, load it in Cockpit > AI (it is checked before it is saved), "
           "then delete the old key. The Railway variable is used only when none is loaded in the cockpit.",
           variables=("ANTHROPIC_API_KEY",), sealed=("ai_settings:anthropic.api_key_enc",), provider="Anthropic"),
    _entry("openai", "ai", "OpenAI API key", "Runs the text AI features when OpenAI is the chosen provider.",
           ("railway", "account"), _NEW_KEY, variables=("OPENAI_API_KEY",), provider="OpenAI"),
    _entry("openai-inspection", "ai", "OpenAI inspection API key",
           "Development-only voice and photo inspections. The isolated Ava preview references the development "
           "credential for guided voice. Rotate both consumers together.",
           ("railway", "account"), _NEW_KEY, variables=("OPENAI_INSPECTION_API_KEY",), provider="OpenAI"),
    _entry("gemini", "ai", "Google Gemini API key",
           "Reads licence-disc photos. GOOGLE_API_KEY is accepted as another name for the same key.",
           ("railway", "account"), _NEW_KEY, variables=("GEMINI_API_KEY", "GOOGLE_API_KEY"), also=("GEMINI_MODEL",),
           provider="Google"),
    _entry("chatgpt-signin", "ai", "ChatGPT subscription sign-in",
           "An admin's own ChatGPT sign-in, connected in Cockpit > AI. Personal testing only; always refused on the "
           "commercial service.",
           ("cockpit",),
           "Disconnect it in Cockpit > AI and connect again. It is tied to the admin who connected it.",
           also=("CHATGPT_OAUTH_CLIENT_ID", "AI_CHATGPT_SUBSCRIPTION"),
           sealed=("ai_settings:chatgpt.token_enc", "ai_settings:chatgpt_login.login_token_enc"), provider="OpenAI"),

    # ---- Billing ---------------------------------------------------------------------------------------------------
    _entry("lago-api", "billing", "Lago API key",
           "Lets TradeApp record charges and read invoices in the self-hosted Lago billing service.",
           ("railway", "account"),
           "Create a new API key in Lago's developer settings, replace the Railway variable, redeploy, then delete the "
           "old key.",
           variables=("LAGO_API_KEY",), also=("LAGO_API_URL", "BILLING_ENABLED"), provider="Lago"),
    _entry("lago-webhook", "billing", "Lago webhook signing key",
           "Checks that an invoice notice really came from Lago. Without it every notice is refused.",
           ("railway", "account"),
           "Copy the HMAC key from Lago's developer settings into the Railway variable and redeploy.",
           variables=("LAGO_WEBHOOK_HMAC_KEY",), also=("BILLING_WEBHOOK_URL",), provider="Lago"),

    # ---- Operations and monitoring ---------------------------------------------------------------------------------
    _entry("cost-railway", "operations", "Railway usage reader",
           "Optional workspace usage grouped by the two selected projects.",
           ("railway", "account"), "Replace the workspace token, redeploy and revoke its predecessor.",
           variables=("COST_RAILWAY_TOKEN",),
           also=("COST_RAILWAY_WORKSPACE_ID", "COST_RAILWAY_PROJECT_ID", "COST_RAILWAY_TRIAL_ID"),
           provider="Railway"),
    _entry("cost-neon", "operations", "Neon usage reader",
           "Optional database consumption for selected projects.",
           ("railway", "account"), "Rotate the organisation API key in Neon and Railway, then redeploy.",
           variables=("COST_NEON_API_KEY",), also=("COST_NEON_ORG_ID", "COST_NEON_PROJECT_IDS"), provider="Neon"),
    _entry("cost-aws", "operations", "AWS Cost Explorer reader",
           "Optional daily tagged costs. Each request may incur a fee.",
           ("railway", "account"), "Replace the credential set together, redeploy, then revoke the old credentials.",
           variables=("COST_AWS_SECRET_ACCESS_KEY", "COST_AWS_SESSION_TOKEN"),
           also=("COST_AWS_ACCESS_KEY_ID", "COST_AWS_PROJECT_TAG", "COST_AWS_ENABLED"), provider="AWS"),
    _entry("ops-status", "operations", "On-call status token",
           "Reads the outage status page (GET /api/operations/status) while the main database is down.",
           ("railway",),
           "Generate 24 or more random characters, replace the Railway variable, redeploy, and update wherever the "
           "status is read from.",
           variables=("OPS_STATUS_TOKEN",)),
    _entry("ops-alert-webhook", "operations", "Alert receiver address and token",
           "Where operations alerts are posted, and the token that proves they came from TradeApp.",
           ("railway", "account"),
           "Change the token at the receiver, replace the Railway variable and redeploy. Treat the address as private "
           "too.",
           variables=("OPS_ALERT_WEBHOOK_TOKEN", "OPS_ALERT_WEBHOOK_URL")),
    _entry("ops-cf-analytics", "operations", "Cloudflare Worker analytics token",
           "Optional: read-only Worker figures for the operations console.",
           ("railway", "account"),
           "Create a new Analytics Read token scoped to the account in Cloudflare, replace the Railway variable, "
           "redeploy, then delete the old one. Never reuse the gate secret, the storage keys or a deployment token.",
           variables=("OPS_CF_ANALYTICS_TOKEN",), also=("OPS_CF_ACCOUNT_ID", "OPS_CF_WORKER"), provider="Cloudflare"),
    _entry("ops-cf-security", "operations", "Cloudflare security analytics token",
           "Optional: read-only security figures for the security wall.",
           ("railway", "account"),
           "Create a new analytics-read token scoped to the zone in Cloudflare, replace the Railway variable, "
           "redeploy, then delete the old one.",
           variables=("OPS_CF_SECURITY_TOKEN",), also=("OPS_CF_ZONE_ID", "OPS_CF_SECURITY_HOST"),
           provider="Cloudflare"),
    _entry("partner-api-keys", "operations", "Partner API keys",
           "Keys TradeApp issues to partners in Cockpit > Partner API. Each is shown once when it is created; only a "
           "hash is stored, so it cannot be read back here or anywhere else.",
           ("issued",),
           "Issue a new key for the partner in Cockpit > Partner API and send it to them safely; the old key stops "
           "working."),

    # ---- Code, builds and releases ---------------------------------------------------------------------------------
    _entry("cf-web-dev", "build", "Development web deployment token (Cloudflare)",
           "Publishes only the development static origin from the protected GitHub deployment environment.",
           ("github", "account"),
           "Create a Workers Scripts Write token scoped to the development Cloudflare account. Replace the "
           "CLOUDFLARE_WEB_DEV_TOKEN secret in the cloudflare-web-dev GitHub environment, validate a main "
           "deployment and revoke the old token. The account ID and widget site key are public configuration.",
           github=("CLOUDFLARE_WEB_DEV_TOKEN",), provider="Cloudflare"),
    _entry("release-token", "build", "Release pull request token (GitHub)",
           "Optional fine-grained token (contents and pull requests: write) so CI runs on the release pull request. "
           "Without it the workflow uses GitHub's own token.",
           ("github", "account"),
           "Create a new fine-grained token in GitHub, save it as the RELEASE_PLEASE_TOKEN Actions secret, then delete "
           "the old token.",
           github=("RELEASE_PLEASE_TOKEN",), provider="GitHub"),
    _entry("expo-token", "build", "Expo access token",
           "Lets a build machine run Expo and EAS commands without signing in (EXPO_TOKEN, read by mobile/package.json's "
           "expo script). Not used by the hosted servers.",
           ("account",),
           "Revoke the token under the Expo account's access tokens and create a new one where builds are run.",
           provider="Expo"),

    # ---- Account sign-ins: the services themselves. No setting in the code carries these. --------------------------
    _account("acct-railway", "Railway", "Hosts the API and holds every Railway variable in this list."),
    _account("acct-neon", "Neon", "Hosts the Postgres database, its roles and its backups."),
    _account("acct-cloudflare", "Cloudflare",
             "The Worker in front of the API, private R2 storage, the Turnstile bot check and the zone."),
    _account("acct-github", "GitHub", "The code, CI, the main branch protection and Actions secrets."),
    _account("acct-expo", "Expo (EAS)", "Builds the phone apps and keeps their build numbers and signing credentials."),
    _account("acct-apple", "Apple Developer", "The iPhone app's identity, its push key and App Store releases."),
    _account("acct-google-play", "Google Play Console", "The Android app's listing and releases.",
             confirmed=False,
             unconfirmed="mobile/eas.json submits Android builds to a store track, but no document names the account."),
    _account("acct-firebase", "Firebase", "The project behind Android push notifications."),
    _account("acct-postmark", "Postmark", "The email account behind the Postmark server token."),
    _account("acct-bulksms", "BulkSMS", "The SMS account and its credit."),
    _account("acct-meta", "Meta Business (WhatsApp)", "The WhatsApp Cloud API number, template and tokens."),
    _account("acct-kredo", "Kredo", "The supplier agreement for values, history and ownership reports.",
             rotate="Kredo issues the credentials: ask them for a change and record who the contact is in the notes."),
    _account("acct-outvin", "OutVIN", "The supplier account for factory options."),
    _account("acct-bimmervin", "Bimmervin", "The supplier account for BMW group factory options."),
    _account("acct-mbtools", "mbtools", "The supplier account for Mercedes-Benz factory options."),
    _account("acct-anthropic", "Anthropic", "The account and billing behind the Anthropic API key."),
    _account("acct-openai", "OpenAI", "The account and billing behind the OpenAI API key."),
    _account("acct-google-ai", "Google AI", "The account and billing behind the Gemini API key."),
    _account("acct-lago", "Lago (self-hosted)", "The billing service's own admin sign-in, and wherever it is hosted.",
             confirmed=False,
             unconfirmed="docs/architecture/billing.md says Lago is self-hosted but not where, or who signs in to it."),
    _account("acct-certificate-authority", "Certificate authority (document signing)",
             "Issues the certificate that seals the Trust Report in production.", confirmed=False,
             unconfirmed="docs/deployment/pdf-seal.md requires a CA-issued certificate but names no authority."),
    _account("acct-domain", "Domain registrar", "The tradeapp.co.za domain and who can move it.", confirmed=False,
             unconfirmed="No document names the registrar. Cloudflare may only host the DNS."),
    _account("acct-mailbox", "Support and sender mailboxes",
             "The mailboxes behind the support address and the from address.", confirmed=False,
             unconfirmed="The addresses are settings; where the mailboxes are hosted is not recorded in the repository."),
    _account("acct-password-manager", "Password manager",
             "Where the real values and recovery codes for everything in this list are kept, with a printed emergency "
             "sheet kept offline.", confirmed=False,
             unconfirmed="Recommended on 15 Dec 2026; record which one is used and who can open it."),

    # ---- Testing only ----------------------------------------------------------------------------------------------
    _entry("turnstile-bypass", "testing", "Bot check bypass token",
           "Lets automated tests through the bot check. It must stay empty in production: the server refuses to start "
           "with it set.",
           ("tests",), "Leave it empty on every hosted server.", variables=("TURNSTILE_TEST_BYPASS_TOKEN",)),
    _entry("test-passwords", "testing", "Live-server test account passwords",
           "Passwords of the accounts used by the older live-server tests, and of the local test dealers the seeding "
           "script makes (it refuses a hosted database). Never set on a hosted server.",
           ("tests",), "Change the accounts' passwords in the app and update the test machine.",
           variables=("TRADEAPP_TEST_ADMIN_PASSWORD", "TRADEAPP_TEST_DAVE_PASSWORD", "TRADEAPP_TEST_DEALER_PASSWORD")),
)

# A sealed field the code writes inside its provider's object, so the source names only the bare field. Each belongs
# to ONE sealed credential above and may be named only in the files that handle that credential: the same field name
# in another file is another provider's key, and needs its own entry (tests_docstore/test_secrets_register.py).
SEALED_BARE_FIELDS = {
    "api_key_enc": ("ai_settings:anthropic.api_key_enc",
                    ("routes/admin_ai.py", "services/ai_settings.py", "services/anthropic_client.py")),
    "token_enc": ("ai_settings:chatgpt.token_enc",
                  ("routes/admin_ai.py", "services/chatgpt_auth.py", "services/chatgpt_tokens.py")),
    "login_token_enc": ("ai_settings:chatgpt_login.login_token_enc", ("services/chatgpt_auth.py",)),
}
_SEALED_FIELD = re.compile(r"""["']((?:[a-z0-9_]+\.)*[a-z0-9_]*(?:key|token|password|secret)[a-z0-9_]*_enc)["']""")


def _nested_sealed(text: str) -> set:
    """Sealed fields written in a literal `{"provider": {"field_enc": ...}}`, as "provider.field_enc". There the
    provider is known, so the pair is checked, not the file it is written in."""
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return set()
    found = set()
    for node in ast.walk(tree):
        if not isinstance(node, ast.Dict):
            continue
        for key, value in zip(node.keys, node.values):
            if not (isinstance(key, ast.Constant) and isinstance(key.value, str) and isinstance(value, ast.Dict)):
                continue
            for inner in value.keys:
                if isinstance(inner, ast.Constant) and isinstance(inner.value, str) \
                        and _SEALED_FIELD.fullmatch(repr(inner.value)) and "." not in inner.value:
                    found.add(f"{key.value}.{inner.value}")
    return found


def unregistered_sealed(sources: dict, entries: tuple = ()) -> list:
    """The sealed credential fields named in `sources` (path -> text) that no entry registers. A dotted path
    ("provider.api_key_enc") must be registered in full, so two providers sharing a field name are two entries. So
    must a literal nested write (`{"provider": {"api_key_enc": ...}}`), in whichever file it is. A bare field whose
    provider can't be read from the source must be mapped in SEALED_BARE_FIELDS and named only in that
    credential's files."""
    sealed = {s for e in (entries or ENTRIES) for s in e["sealed"]}
    paths = {s.split(":", 1)[1] for s in sealed}
    missing = set()
    for path, text in sources.items():
        for field in _SEALED_FIELD.findall(text):
            if "." in field:
                if field not in paths:
                    missing.add(f"{path}: {field}")
            else:
                owner, files = SEALED_BARE_FIELDS.get(field, (None, ()))
                if owner not in sealed or path.replace("\\", "/") not in files:
                    missing.add(f"{path}: {field}")
        if path.endswith(".py"):
            missing |= {f"{path}: {field}" for field in _nested_sealed(text) if field not in paths}
    return sorted(missing)


# Worker bindings (infrastructure/cloudflare/worker.mjs reads `env.<NAME>`) that are not secrets.
WORKER_NOT_SECRET = frozenset((
    "STANDBY_HOST", "STANDBY_REVISION", "READ_FAILOVER",
    "WEB_DEV",
    "TRADEAPP_DEV_SIGNALS",  # Analytics Engine dataset binding for development screening counts.
    "API_RATE_LIMITER", "AUTH_RATE_LIMITER", "SENSITIVE_RATE_LIMITER",
))

# Settings whose name looks like a secret but which carry none. Each needs its reason.
_PLAIN_ADDRESSES = {
    "ANDROID_STORE_URL": "the public store page",
    "IOS_STORE_URL": "the public store page",
    "OUTSIDE_CONFIRMATION_ENABLED": "allow purchase confirmation requests",
    "OUTSIDE_CONFIRMATION_ORIGIN": "isolated purchase confirmation website",
    "OUTSIDE_REGISTRATION_ENABLED": "offer dealer registration after a confirmed purchase",
    "APP_BASE_URL": "the public address of the web app",
    "APP_PUBLIC_URL": "public site origin used to identify Cape Town development, without credentials",
    "PUBLIC_BASE_URL": "the public address of the web app",
    "PUSH_IMAGE_URL": "a public image",
    "OPS_BACKUP_STATUS_URL": "a status address shown on the console; it must carry no credential",
    "OPS_EXTERNAL_MONITOR_URL": "a monitor address shown on the console; it must carry no credential",
}

LOOKS_SECRET_BUT_IS_NOT = {
    **_PLAIN_ADDRESSES,
    # These sit in an entry beside the secret they go with.
    "BILLING_WEBHOOK_URL": "the public address Lago posts invoice notices to",
    "KREDO_BASE_URL": "the supplier's API address",
    "LAGO_API_URL": "the billing service's address; the code refuses one with a sign-in part",
}

# Every other setting in backend/.env.example: switches, limits, names and addresses. The test keeps this list and the
# entries above an exact partition of that file, so a new setting is classified in the pull request that adds it.
NOT_SECRET = frozenset(_PLAIN_ADDRESSES) | frozenset((
    "MARKET_LOCAL_READS",
    "TRADEAPP_API_PROCESSES", "TRADEAPP_WORKER_PROCESSES", "TRADEAPP_DB_RESERVE", "TRADEAPP_DB_BUDGET",
    "TRADEAPP_SCHEDULES", "TRADEAPP_NOTIFY_MODE", "MARKET_QUEUE_ENABLED",
    "BACKUP_NOC", "BACKUP_LOG_GROUP", "BACKUP_NEON_DB_PROJECT", "BACKUP_NEON_DB_BRANCH",
    "BACKUP_NEON_OPS_PROJECT", "BACKUP_NEON_OPS_BRANCH", "BACKUP_RAILWAY_BILLING_VOLUME",
    "BACKUP_RAILWAY_REDIS_VOLUME", "BACKUP_S3_FILTER_ID", "BACKUP_AWS_BILLING", "BACKUP_SPEND_LIMIT_USD",
    "BACKUP_BILLING_OFFSITE", "BACKUP_KIT_REPORT", "BACKUP_DRILL_FUNCTION", "BACKUP_COPY_FUNCTION", "BACKUP_REPAIR_REQUESTS",
    "MEDIA_READ_FAILOVER", "TRADEAPP_SERVER_ROLE", "RAILWAY_PUBLIC_DOMAIN",
    "ADMIN_SESSION_SECONDS", "AI_LIMIT_DEALERSHIP_HOUR", "AI_LIMIT_TOTAL_HOUR", "AI_LIMIT_USER_HOUR", "APP_COMMIT_SHA",
    "APP_ECONOMY_MODE", "APP_ENV", "APP_STAGE", "APP_VERSION", "AUDIT_ALERT_EMAILS", "AUDIT_GUARD_REQUIRED",
    "AUDIT_TIMEZONE", "AUDIT_WORK_HOURS", "BILLING_ADMIN_EMAIL", "BILLING_PAYMENT_DETAILS", "BILLING_SELLER",
    "CARTRUST_COST_ZAR", "CLIENT_PERF_ENABLED", "CLOUDFLARE_ZONE_ID", "CORS_ALLOWED_ORIGINS", "DB_ACQUIRE_TIMEOUT_S",
    "DB_IDLE_TX_TIMEOUT_MS", "DB_LOCK_TIMEOUT_MS", "DB_POOL_SIZE", "DB_SCHEMA_MODE", "DB_STATEMENT_TIMEOUT_MS",
    "EMAIL_FROM_ADDRESS", "EMAIL_FROM_NAME", "GEN_API_REFERENCE_CHILD", "GIT_COMMIT", "IMAGE_URL_HOSTS",
    "JWT_EXPIRES_IN", "KREDO_AUTO_REORDER_PER_HOUR", "KREDO_CARTRUST_HMAC_HEADER", "KREDO_CARTRUST_LEGACY_SIGNATURES",
    "KREDO_CARTRUST_MAX_AGE_SECONDS", "KREDO_CARTRUST_PDF_HOSTS", "KREDO_CARTRUST_SKIP_HMAC",
    "KREDO_CARTRUST_TIMESTAMP_HEADER", "KREDO_SPECS_PATH", "LIVE_LISTINGS_ENABLED", "MARKET_LISTINGS_STORE",
    "MAX_CONCURRENT_REQUESTS", "MAX_IMAGE_CHARS", "MAX_REQUEST_BYTES", "MEDIA_STORE", "MFA_TEST_OFF",
    "COST_OWNER_USER_ID", "MFA_TEST_OFF_EMAILS", "MIN_APP_VERSION", "NOTIFICATIONS_ENABLED", "OPS_API_HOST", "OPS_DB_SIZE_LIMIT_GB",
    "ONBOARDING_EMAIL_VERIFICATION", "OPS_EXPECTED_INSTANCES", "OPS_HA_ENABLED", "OPS_HEALTH_ENDPOINTS", "OPS_TLS_HOSTS", "OPS_WATCHDOG_STATE",
    "OPS_WATCHDOG_TARGET", "PDF_SEAL_ALLOW_UNSIGNED", "PHOTOS_OFF_RECORD", "PHOTO_CACHE_MB", "PHOTO_DISPLAY_EDGE",
    "PHOTO_DISPLAY_QUALITY", "PHOTO_GRANT_HOURS", "PHOTO_UPLOAD_HOURS", "PHOTO_UPLOAD_MAX_MB", "PHOTO_UPLOAD_SLOTS",
    "PHONE_SESSION_SECONDS",
    "PLAYWRIGHT_BROWSERS_PATH", "PUBLIC_VALUATION_ENABLED", "RAILWAY_ENVIRONMENT_ID", "RAILWAY_ENVIRONMENT_NAME", "RAILWAY_GIT_COMMIT_SHA",
    "RAILWAY_PROJECT_ID", "RAILWAY_REGION", "RAILWAY_SERVICE_ID",
    "RAILWAY_REPLICA_REGION", "READ_BUDGETS_MODE", "READ_BUDGET_DETAILS", "READ_BUDGET_LISTS", "READ_BUDGET_PHOTOS",
    "READ_BUDGET_REPORTS", "RECORD_ENCRYPTION_V2", "REQUEST_BUDGETS_MODE", "REQUEST_BUDGETS_PER_MINUTE",
    "REWARDS_ENABLED", "SESSION_IDLE_SECONDS", "SESSION_WARN_SECONDS", "STORED_DOCUMENTS_ENABLED",
    "STORED_DOCUMENTS_MAX_BUILDS", "STORED_DOCUMENTS_MAX_BYTES", "STORED_DOCUMENTS_MAX_CAR_BYTES",
    "STORED_DOCUMENTS_MAX_PER_CAR", "STORED_DOCUMENTS_MAX_TOTAL_BYTES", "STORED_DOCUMENTS_MAX_VERSIONS",
    "STORED_DOCUMENTS_MAX_WAITING", "SUPPORT_EMAIL", "SYSTEM_LOG_RETENTION_DAYS", "THREAT_DETECTION_MODE",
    "TRADING_DESK_DEALERSHIPS", "TRADING_DESK_ENABLED", "TRASH_RETENTION_DAYS", "TRUSTED_PROXY_HOPS",
    "TU_LOOKUPS_PER_HOUR", "TU_NEXT_GUIDE_FROM_DAY", "WEBAUTHN_ORIGINS", "WEBAUTHN_RP_ID",
    "WEB_DIST_DIR", "WEB_SESSION_COOKIE",
))

# A setting named like this carries a secret unless LOOKS_SECRET_BUT_IS_NOT says why not.
SECRET_NAME = re.compile(r"KEY|SECRET|TOKEN|PASSWORD|PASSPHRASE|CREDENTIAL|P12|PRIVATE|_URL$|_DSN$|_FILE$")

BY_ID = {e["id"]: e for e in ENTRIES}


def settings_of(entry: dict) -> tuple:
    return tuple(entry["variables"]) + tuple(entry["also"])


# ---- Refusing values ------------------------------------------------------------------------------------------------
# The register's free text (owner, where the copy is kept, notes, a custom entry's name) must never hold a value. This
# cannot recognise every password, so the screen says so plainly; it does catch what gets pasted by mistake.
_KNOWN_SHAPES = re.compile(
    r"-----BEGIN|\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{8,}|\bgh[pousr]_[A-Za-z0-9]{8,}|\bgithub_pat_|\bfbp_[A-Za-z0-9_-]{8,}"
    r"|\bAKIA[0-9A-Z]{12,}|\beyJ[A-Za-z0-9_-]{10,}\.|\bxox[abprs]-|\bre_[A-Za-z0-9]{12,}"
    r"|[a-z][a-z0-9+.-]*://[^\s/@]*:[^\s/@]+@")  # a connection string with a password in it
_SAID = re.compile(r"(?i)\b(?:password|passphrase|passcode|secret|token|key|pin)\s*(?:is|=|:)\s*(\S{4,})")
_RUN = re.compile(r"\S{16,}")
_LINK = re.compile(r"https://[^\s@?#]+", re.I)  # a plain link: no sign-in part, no query that could carry a token
_SETTING = re.compile(r"[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+")  # a setting's name, such as AUDIT_R2_BUCKET


def _mixed(text: str) -> bool:
    return bool(re.search(r"[A-Za-z]", text) and re.search(r"\d", text))


def looks_secret(text: Optional[str]) -> bool:
    """Does this text look like it holds a secret value? Best effort, for what gets pasted by mistake: a known key
    shape, a connection string with a password, "password: Summer2026", or a long unbroken run that mixes letters and
    digits. Setting names, plain https links and file paths are let through. It cannot recognise every password."""
    if not text:
        return False
    if _KNOWN_SHAPES.search(text):
        return True
    if any(_mixed(m.group(1)) or re.search(r"[^\w\s.,;)]", m.group(1)) for m in _SAID.finditer(text)):
        return True
    for run in _RUN.findall(text):
        run = run.rstrip(".,;:)").lstrip("(")
        if _SETTING.fullmatch(run) or _LINK.fullmatch(run):
            continue
        if any(len(part) >= 16 and _mixed(part) for part in re.split(r"[/._:\-]", run)):
            return True  # one long word of letters and digits
        if len(run) >= 32 and "." not in run and _mixed(run) and run.lower() != run and run.upper() != run:
            return True  # a long base64-style run
    return False
