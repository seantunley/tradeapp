#!/bin/sh
# Whether a pull request needs the web export (#1171). Usage: web-export-needed.sh BASE HEAD
# Prints "false" only on a proven empty diff under mobile/ (a file moved out of mobile/ counts as a change there).
# Anything else prints "true": a change under mobile/, a missing commit, or a comparison that can't run.
if [ -n "$1" ] && [ -n "$2" ] && git diff --quiet "$1...$2" -- mobile/ 2>/dev/null; then echo false; else echo true; fi
