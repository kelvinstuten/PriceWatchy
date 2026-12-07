#!/bin/sh
# Builds the Chrome Web Store zip from committed code: dist/PriceWatchy-<version>.zip
#   ./build.sh          the current commit
#   ./build.sh v1.1.0   an earlier version, from its tag
set -eu
cd "$(dirname "$0")"

REF=${1:-HEAD}
FILES="manifest.json background content core icons ui"

# The zip is built from Git, so uncommitted changes would silently be left out
if [ "$REF" = HEAD ] && { ! git diff --quiet HEAD -- $FILES || [ -n "$(git ls-files --others --exclude-standard -- $FILES)" ]; }; then
  echo "Commit your changes to the extension files first:" >&2
  git status --short -- $FILES >&2
  exit 1
fi

VERSION=$(git show "$REF:manifest.json" | sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p')
[ -n "$VERSION" ] || { echo "No version found in manifest.json at $REF" >&2; exit 1; }

mkdir -p dist
OUT="dist/PriceWatchy-$VERSION.zip"
rm -f "$OUT"
git archive --format=zip -o "$OUT" "$REF" $FILES
echo "$OUT"
