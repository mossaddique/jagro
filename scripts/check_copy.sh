#!/usr/bin/env bash
# Fails if customer-facing text contains characters or phrases the brand rules ban.
# Usage: bash scripts/check_copy.sh
set -u
export LC_ALL=C.UTF-8
cd "$(dirname "$0")/.."
status=0
files=$( (git ls-files '*.md' '*.html' '*.tsx' '*.ts' 2>/dev/null || find . -name '*.md' -o -name '*.html') | grep -v -e '^fixtures/' -e '^./fixtures/' -e 'knowledge/' -e 'node_modules/' -e '\.agents/skills/' -e 'graphify-out/')
# em dash, en dash, arrows, box drawing, common emoji ranges
if python3 -c '
import pathlib, re, sys
rx = re.compile(r"[\u2014\u2013\u2190-\u21FF\u2500-\u257F\u2600-\u27BF\U0001F300-\U0001FAFF]")
hit = False
for arg in sys.argv[1:]:
    p = pathlib.Path(arg)
    if not p.is_file(): continue
    for i, line in enumerate(p.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
        if rx.search(line):
            print(f"{arg}:{i}:{line}")
            hit = True
sys.exit(0 if hit else 1)
' $files; then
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
