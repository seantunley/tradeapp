#!/bin/sh
# Quick local check before every push (#1322, owner 18 Dec 2026): the cheap checks CI would fail on, run only on
# what this branch changes against origin/main, so a push never goes out with a lint error or a broken rule test.
# CI stays the full check. Run by .githooks/pre-push (git config core.hooksPath .githooks); run it by hand the same way.
#   PREPUSH_DATABASE_URL  a disposable test database: changed backend test files then run too (skipped without it)
#   SKIP_PREPUSH=1        skip once (say why in the PR)
set -u
[ "${SKIP_PREPUSH:-}" = 1 ] && { echo "pre-push check skipped (SKIP_PREPUSH=1)"; exit 0; }
root=$(git rev-parse --show-toplevel) || exit 1
cd "$root" || exit 1
git fetch -q origin main 2>/dev/null || echo "pre-push: couldn't fetch origin/main; checking against the local copy"
base=$(git merge-base origin/main HEAD) || exit 1
changed=$(git diff --name-only --diff-filter=ACMR "$base" HEAD)
[ -n "$changed" ] || { echo "pre-push: nothing changed against main"; exit 0; }

# The backend's Python: this checkout's, else the main checkout's (worktrees share it).
common=$(cd "$(git rev-parse --git-common-dir)/.." && pwd)
PY=""
for d in "$root" "$common"; do
  for p in backend/.venv/Scripts/python.exe backend/.venv/bin/python; do
    [ -z "$PY" ] && [ -x "$d/$p" ] && PY="$d/$p"
  done
done
[ -n "$PY" ] || { echo "pre-push: no backend .venv found (in this checkout or the main one)"; exit 1; }

fail=0
say() { echo "pre-push: $*"; }

app=$(printf '%s\n' "$changed" | grep -E '^mobile/.*\.(ts|tsx)$' | sed 's#^mobile/##')
if [ -n "$app" ]; then
  [ -d mobile/node_modules ] || { echo "pre-push: mobile/node_modules is missing (link it to the main checkout's)"; exit 1; }
  say "lint (errors) on $(printf '%s\n' "$app" | wc -l | tr -d ' ') changed app files"
  (cd mobile && npx eslint --quiet $app) || fail=1
  # The changed test files and the rule tests that scan the whole app (wording, data sources, silent catches,
  # dependency boundary). Not every test that imports a changed file: shared files (sign-in, layout) pull in most
  # of the suite, and that is CI's job.
  apptests=$(printf '%s\n' "$app" | grep -E '^__tests__/')
  say "changed app test files and the rule tests"
  (cd mobile && npx jest --ci --silent $apptests __tests__/noAiWording.test.ts __tests__/noDataSourceNames.test.ts \
    __tests__/silentCatches.test.ts __tests__/dependencyBoundary.test.ts) || fail=1
fi

py=$(printf '%s\n' "$changed" | grep -E '^backend/.*\.py$')
if [ -n "$py" ]; then
  # pyflakes on code; test files only compile (they import shared fixtures on purpose, which pyflakes calls unused).
  code=$(printf '%s\n' "$py" | grep -v -E '/tests?_[^/]*/|/tests/')
  tests=$(printf '%s\n' "$py" | grep -E '/tests?_[^/]*/|/tests/')
  [ -n "$code" ] && { say "pyflakes on changed server files"; "$PY" -m pyflakes $code || fail=1; }
  [ -n "$tests" ] && { say "compile changed server test files"; "$PY" -m py_compile $tests || fail=1; }
  tests=$(printf '%s\n' "$py" | grep -E '^backend/tests_docstore/test_[^/]*\.py$' | sed 's#^backend/##')
  if [ -n "$tests" ]; then
    if [ -n "${PREPUSH_DATABASE_URL:-}" ]; then
      say "changed server test files"
      (cd backend && DATABASE_URL="$PREPUSH_DATABASE_URL" "$PY" -m pytest -q -p no:cacheprovider $tests) || fail=1
    else
      say "changed server test files not run: set PREPUSH_DATABASE_URL to a disposable test database"
    fi
  fi
fi

say "documentation check"
out=$(mktemp -d)
"$PY" scripts/documentation/validate.py --base "$base" --head "$(git rev-parse HEAD)" --output "$out/docs.json" \
  > "$out/docs.txt" 2>&1 || { cat "$out/docs.txt"; fail=1; }
rm -rf "$out"

if [ "$fail" != 0 ]; then
  echo "pre-push: FAILED. Fix the above, or skip once with SKIP_PREPUSH=1 git push ... (say why in the PR)." >&2
  exit 1
fi
say "all passed"
