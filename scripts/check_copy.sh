#!/usr/bin/env bash
# Fails if customer-facing text contains characters or phrases the brand rules ban.
# Usage: bash scripts/check_copy.sh
set -u
export LC_ALL=C.UTF-8
cd "$(dirname "$0")/.."
status=0
files=$( (git ls-files '*.md' '*.html' '*.tsx' '*.ts' 2>/dev/null || find . -name '*.md' -o -name '*.html') | grep -v -e '^fixtures/' -e '^./fixtures/' -e 'knowledge/' -e 'node_modules/')
# em dash, en dash, arrows, box drawing, common emoji ranges
if grep -nP '[\x{2014}\x{2013}\x{2190}-\x{21FF}\x{2500}-\x{257F}\x{2600}-\x{27BF}\x{1F300}-\x{1FAFF}]' $files; then
  echo "Banned character found (dash, arrow or emoji)."; status=1
fi
if grep -niE "seamless|cutting-edge|revolutioni|game.chang|unlock the|delve|in today's|it's not just|elevate your|supercharge" $files \
   | grep -v "scripts/check_copy.sh"; then
  echo "Hype or stock phrase found."; status=1
fi
# raw colours outside the token file
if grep -nE '#[0-9a-fA-F]{6}\b' site/*.html 2>/dev/null | grep -v 'tokens' ; then
  echo "Raw colour outside design/tokens.css."; status=1
fi
[ $status -eq 0 ] && echo "Copy checks passed."
exit $status
