"""The gate can only invoke check. No Docker, credentials or database are needed for these tests."""
import os
import sys
import unittest
from unittest.mock import patch

import check_candidate


class ReleaseCheckTest(unittest.TestCase):
    def test_only_restricted_development_check(self):
        url = "postgresql://fixture@tradeapp-aws-dev-app.sample.af-south-1.rds.amazonaws.com:5432/tradeapp?sslmode=verify-full"
        env = dict(APP_STAGE="development", APP_ENV="production", DB_NAME="tradeapp", DB_SCHEMA_MODE="runtime",
                   APP_PUBLIC_URL="https://dev.tradeapp.co.za", TRADEAPP_SCALE_NAMESPACE="aws-cpt-dev",
                   AUDIT_APP_ROLE="fixture", AUDIT_GUARD_REQUIRED="true", GIT_COMMIT="a"*40, DATABASE_URL=url)
        with patch.dict(os.environ, env, clear=True), patch.object(os, "execv") as run:
            check_candidate.main()
            run.assert_called_once_with(sys.executable, [sys.executable, "-m", "scripts.database_roles", "check"])
            run.reset_mock()
            for bad in (dict(APP_STAGE="production"), dict(AUDIT_GUARD_REQUIRED="false"), dict(GIT_COMMIT="main"),
                        dict(AUDIT_APP_ROLE="owner"), dict(DB_SCHEMA_MODE="manage"), dict(DB_NAME="other"),
                        dict(APP_PUBLIC_URL="https://example.invalid"), dict(TRADEAPP_SCALE_NAMESPACE="original"),
                        dict(DATABASE_URL=url.replace("dev-app", "dev-ops")), dict(DATABASE_URL=url + "&host=elsewhere"),
                        dict(DATABASE_URL=url.replace("verify-full", "require")), dict(DATABASE_URL="postgresql://[")):
                with self.subTest(bad=bad), patch.dict(os.environ, bad), self.assertRaises(SystemExit):
                    check_candidate.main()
            run.assert_not_called()
