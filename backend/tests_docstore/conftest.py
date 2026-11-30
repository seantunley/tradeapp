"""Shared test helpers."""
import os
import sys

os.environ.setdefault("APP_ENV", "test")  # tests are not production (see core.config)


def use_test_db(monkeypatch, db):
    """Point the whole app at the test database: every module that holds the app's `db` (server, core, routes,
    pdf modules) and billing's own handle. Patching module by module misses code that has moved."""
    import server
    from routes import billing
    app_db = server.db
    for mod in list(sys.modules.values()):
        if getattr(mod, "db", None) is app_db:
            monkeypatch.setattr(mod, "db", db)
    monkeypatch.setattr(billing, "_db", db)
