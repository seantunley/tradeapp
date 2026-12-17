#!/bin/sh
# Which CI jobs a pull request needs. Usage: ci-changes.sh BASE HEAD (both empty outside a pull request).
# Prints backend=, app= and web= lines (true or false) for $GITHUB_OUTPUT, then the changed files.
# Fails closed: missing commits, a diff that can't run or is empty, or any doubt leaves everything true.
# --no-renames lists both sides of a move, so a file moved from code into docs/ still counts as a code change.
backend=true; app=true; web=true; files=""
if [ -n "$1" ] && [ -n "$2" ] && files=$(git diff --no-renames --name-only "$1...$2" 2>/dev/null) && [ -n "$files" ]; then
  # The backend tests are skipped when only mobile/ changed, except mobile/assets/ (the backend's PDFs read it).
  if ! printf '%s\n' "$files" | grep -qvE '^mobile/' && ! printf '%s\n' "$files" | grep -qE '^mobile/assets/'; then
    backend=false
  fi
  # The web export (#1171) is skipped only on a proven empty diff under mobile/.
  web=$(sh "$(dirname "$0")/web-export-needed.sh" "$1" "$2")
  if ! git diff --quiet "$1...$2" -- infrastructure/cloudflare/web/ .github/workflows/ci.yml 2>/dev/null; then web=true; fi
  # Nothing under docs/ is read by a test or a build. A name Git quotes (unusual characters) never matches ^docs/,
  # so it runs everything.
  if ! printf '%s\n' "$files" | grep -qvE '^docs/'; then backend=false; app=false; web=false; fi
fi
echo "backend=$backend"
echo "app=$app"
echo "web=$web"
printf '%s\n' "$files" >&2
