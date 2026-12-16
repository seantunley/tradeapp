#!/bin/sh
# Vercel's Ignored Build Step (#1171), run in mobile/. Exit 0 skips the build; exit 1 builds.
# Skips only what is known: a named branch other than main, or main with mobile/ unchanged since the last
# deployed commit. Anything unknown builds: no branch name, no previous commit, or a comparison that can't run.
case "$VERCEL_GIT_COMMIT_REF" in
  "") exit 1 ;;
  main) git diff --quiet "$VERCEL_GIT_PREVIOUS_SHA" HEAD -- . 2>/dev/null && exit 0; exit 1 ;;
  *) exit 0 ;;
esac
