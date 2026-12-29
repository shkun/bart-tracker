#!/usr/bin/env bash
# For the timetable job: starts another workflow, such as pages.yml, waits for it, and fails if it fails.
set -euo pipefail
since=$(date -u +%FT%TZ)
gh workflow run "$1" --ref "$GITHUB_REF_NAME"
for try in $(seq 12); do
  sleep 5
  run=$(gh run list --workflow "$1" --event workflow_dispatch --created ">=$since" --limit 1 --json databaseId --jq '.[0].databaseId // empty')
  [ -n "$run" ] && break
done
gh run watch "$run" --exit-status --interval 20 > /dev/null
