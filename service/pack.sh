#!/usr/bin/env bash
# Puts everything the feed needs in the empty folder OUT, and prints its version, worked out from those files.
#   bash service/pack.sh OUT
# /health says which version is running, so comparing the two tells whether the feed is up to date.
set -euo pipefail
OUT=${1:?Usage: bash service/pack.sh OUT}
cd "$(dirname "$0")"
mkdir -p "$OUT/map"
cp package.json index.js reminders.js push.js tasks.js "$OUT"
# Only this folder goes to Google Cloud, so put the map's files that the reminders use in it.
cp ../public/{schedule,trains,rideback,leave,getoff}.js "$OUT/map"
cd "$OUT"
for f in package.json index.js reminders.js push.js tasks.js map/{schedule,trains,rideback,leave,getoff}.js; do
  echo "$f"; cat "$f"
done | openssl dgst -sha256 | awk '{ print substr($NF, 1, 12) }'
