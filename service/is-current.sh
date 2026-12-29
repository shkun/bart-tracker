#!/usr/bin/env bash
# Succeeds if the live feed runs the code in this folder.
set -euo pipefail
cd "$(dirname "$0")"
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT
WANT=$(bash pack.sh "$OUT")
FEED=$(sed -n "s/.*BART_FEED = '\(.*\)\/etd'.*/\1/p" ../public/config.js)
# /health answers 503 when BART is down, and still says the version.
HAVE=$(curl -sS --compressed --retry 3 --max-time 60 "$FEED/health" || true)
echo "This code is version $WANT. The feed says: ${HAVE:-nothing}"
[[ $HAVE == *"\"version\":\"$WANT\""* ]]
