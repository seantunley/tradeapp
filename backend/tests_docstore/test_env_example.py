"""`.env.example` lists exactly the environment variables the backend reads (ARCH-9): no undocumented settings,
no stale ones that send someone configuring the wrong name (as TURNSTILE_SECRET_KEY did)."""
import os
import re

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
READ = re.compile(r"""os\.(?:environ\.get|getenv)\(\s*["']([A-Z0-9_]+)["']|os\.environ\[\s*["']([A-Z0-9_]+)["']\s*\]""")


def test_env_example_matches_the_code():
    used = set()
    for d, _, files in os.walk(ROOT):
        rel = os.path.relpath(d, ROOT).split(os.sep)[0]
        if rel in (".venv", "tests_docstore", "tests", "__pycache__"):
            continue
        for f in files:
            if f.endswith(".py"):
                used |= {a or b for a, b in READ.findall(open(os.path.join(d, f), encoding="utf-8", errors="ignore").read())}
    documented = set(re.findall(r"^([A-Z0-9_]+)=", open(os.path.join(ROOT, ".env.example"), encoding="utf-8").read(), re.M))
    assert sorted(used - documented) == [], "read by the code but missing from .env.example"
    assert sorted(documented - used) == [], "in .env.example but never read"
