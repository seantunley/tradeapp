"""Run inside the reviewed API image with the restricted Cape Town worker configuration."""
import os
import re
import sys
from urllib.parse import parse_qs, unquote, urlsplit


def valid_target(env):
    required = {
        "APP_STAGE": "development", "APP_ENV": "production", "DB_NAME": "tradeapp",
        "TRADEAPP_SCALE_NAMESPACE": "aws-cpt-dev", "AUDIT_GUARD_REQUIRED": "true",
        "DB_SCHEMA_MODE": "runtime",
    }
    if (any(env.get(k) != v for k, v in required.items())
            or env.get("APP_PUBLIC_URL", "").rstrip("/") != "https://dev.tradeapp.co.za"
            or not re.fullmatch("[a-f0-9]{40}", env.get("GIT_COMMIT", ""))):
        return False
    try:
        db = urlsplit(env.get("DATABASE_URL", ""))
        opts = parse_qs(db.query, keep_blank_values=True, strict_parsing=True)
        return (db.scheme in ("postgresql", "postgres") and db.path == "/tradeapp"
                and bool(re.fullmatch(r"tradeapp-aws-dev-app[.][a-z0-9-]+[.]af-south-1[.]rds[.]amazonaws[.]com",
                                      db.hostname or ""))
                and db.port in (None, 5432) and not db.fragment
                and bool(db.username) and unquote(db.username) == env.get("AUDIT_APP_ROLE")
                and opts == {"sslmode": ["verify-full"]})
    except ValueError:
        return False  # silent-ok: never print connection data


def main():
    if not valid_target(os.environ):
        raise SystemExit("Refusing check. Verify the Cape Town development target, revision, TLS and restricted role.")
    # No caller-provided action or flags. The candidate validates grants, audit guard, tables and indexes itself.
    os.execv(sys.executable, [sys.executable, "-m", "scripts.database_roles", "check"])


if __name__ == "__main__":
    main()
