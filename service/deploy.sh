#!/usr/bin/env bash
# Sets up and updates the live feed on Google Cloud Run. Safe to run again.
#   bash service/deploy.sh PROJECT_ID            set up, or update the code
#   bash service/deploy.sh PROJECT_ID --new-key  also replace the BART key
set -euo pipefail

PROJECT=${1:-}
[ -n "$PROJECT" ] || { echo "Usage: bash service/deploy.sh PROJECT_ID [--new-key]"; exit 1; }
SITE=${SITE:-https://shkun.github.io}
REGION=us-west1 # Oregon: the nearest region with a free allowance
NAME=bart-feed
RUN_AS=$NAME-run@$PROJECT.iam.gserviceaccount.com
BUILD_AS=$NAME-build@$PROJECT.iam.gserviceaccount.com
cd "$(dirname "$0")"
g() { gcloud --project="$PROJECT" --quiet "$@"; }
# Google can take a minute or two to notice a new account or permission.
again() { local i; for i in 1 2 3; do "$@" && return; echo "  Waiting for Google Cloud, then trying again"; sleep 30; done; "$@"; }

echo "1/4 Turning on the Google Cloud services it uses"
g services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com iam.googleapis.com

echo "2/4 Creating two limited accounts: one runs the feed, one builds it"
for who in run build; do
  g iam service-accounts describe "$NAME-$who@$PROJECT.iam.gserviceaccount.com" >/dev/null 2>&1 || g iam service-accounts create "$NAME-$who" --display-name="BART feed ($who)"
done
again g projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$BUILD_AS" --role=roles/run.builder --condition=None >/dev/null

echo "3/4 Storing the BART key in Secret Manager"
g secrets describe bart-api-key >/dev/null 2>&1 || g secrets create bart-api-key --replication-policy=automatic
if [ "${2:-}" = --new-key ] || [ -z "$(g secrets versions list bart-api-key --filter=state=ENABLED --format='value(name)')" ]; then
  read -rsp "Paste your BART API key and press Enter (it stays hidden): " KEY; echo
  KEY=$(printf %s "$KEY" | tr -d '[:space:]')
  [ -n "$KEY" ] || { echo "No key entered. Run this again when you have it."; exit 1; }
  printf %s "$KEY" | g secrets versions add bart-api-key --data-file=-
  unset KEY
fi
again g secrets add-iam-policy-binding bart-api-key --member="serviceAccount:$RUN_AS" --role=roles/secretmanager.secretAccessor >/dev/null

echo "4/4 Building and starting the feed (a few minutes the first time)"
# One copy at most: that is what keeps it to one request to BART every 20 seconds, and caps the cost.
again g run deploy "$NAME" --source=. --region="$REGION" --allow-unauthenticated \
  --service-account="$RUN_AS" --build-service-account="projects/$PROJECT/serviceAccounts/$BUILD_AS" \
  --set-secrets=BART_API_KEY=bart-api-key:latest --set-env-vars="ALLOW_ORIGIN=$SITE" \
  --min=0 --max=1 --max-instances=1 --concurrency=500 --cpu=1 --memory=256Mi --timeout=30

URL=$(g run services describe "$NAME" --region="$REGION" --format='value(status.url)')
echo
if curl -fsS --compressed --retry 3 "$URL/etd" | grep -q '"station"'; then echo "It works. Live departures are at:"; else echo "It is running, but BART's departures didn't come through. Its log has the reason. The address is:"; fi
echo "  $URL/etd"
