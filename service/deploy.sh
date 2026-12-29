#!/usr/bin/env bash
# Sets up and updates the live feed on Google Cloud Run. Safe to run again.
#   bash service/deploy.sh PROJECT_ID              set up, or update the code
#   bash service/deploy.sh PROJECT_ID --new-key    also replace the BART key
#   bash service/deploy.sh PROJECT_ID --new-email  also change where alerts go
#   bash service/deploy.sh PROJECT_ID --code-only  only update the code, as GitHub does after a merge (feed.yml)
set -euo pipefail

PROJECT=${1:-}
[ -n "$PROJECT" ] || { echo "Usage: bash service/deploy.sh PROJECT_ID [--new-key | --new-email | --code-only]"; exit 1; }
SITE=${SITE:-https://shkun.github.io}
REGION=us-west1 # Oregon: the nearest region with a free allowance
NAME=bart-feed
RUN_AS=$NAME-run@$PROJECT.iam.gserviceaccount.com
BUILD_AS=$NAME-build@$PROJECT.iam.gserviceaccount.com
QUEUE=bart-reminders
cd "$(dirname "$0")"
g() { gcloud --project="$PROJECT" --quiet "$@"; }
# Google can take a minute or two to notice a new account or permission.
again() { local i; for i in 1 2 3; do "$@" && return; echo "  Waiting for Google Cloud, then trying again" >&2; sleep 30; done; "$@"; }
# Finds what an earlier run made: named VALUE FIELD LIST-COMMAND... prints the name of the item whose FIELD is VALUE.
named() { local value=$1 field=$2; shift 2; g "$@" --format="csv[no-heading]($field,name)" | awk -F, -v v="$value" '$1 == v { n = $2 } END { print n }'; }

# GitHub may update the code, but not the keys, accounts and alerts. Those need someone who runs the whole script.
if [ "${2:-}" != --code-only ]; then

echo "1/7 Turning on the Google Cloud services it uses"
g services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com monitoring.googleapis.com cloudtasks.googleapis.com iam.googleapis.com

echo "2/7 Creating two limited accounts: one runs the feed, one builds it"
for who in run build; do
  g iam service-accounts describe "$NAME-$who@$PROJECT.iam.gserviceaccount.com" >/dev/null 2>&1 || g iam service-accounts create "$NAME-$who" --display-name="BART feed ($who)"
done
again g projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$BUILD_AS" --role=roles/run.builder --condition=None >/dev/null

echo "3/7 Storing the BART key in Secret Manager"
g secrets describe bart-api-key >/dev/null 2>&1 || g secrets create bart-api-key --replication-policy=automatic
if [ "${2:-}" = --new-key ] || [ -z "$(g secrets versions list bart-api-key --filter=state=ENABLED --format='value(name)')" ]; then
  read -rsp "Paste your BART API key and press Enter (it stays hidden): " KEY; echo
  KEY=$(printf %s "$KEY" | tr -d '[:space:]')
  [ -n "$KEY" ] || { echo "No key entered. Run this again when you have it."; exit 1; }
  printf %s "$KEY" | g secrets versions add bart-api-key --data-file=-
  unset KEY
fi
again g secrets add-iam-policy-binding bart-api-key --member="serviceAccount:$RUN_AS" --role=roles/secretmanager.secretAccessor >/dev/null

echo "4/7 Choosing where alerts go if the feed fails"
channel() { named "$NAME" userLabels.app beta monitoring channels list; }
# The address stays in Google Cloud. Don't write it here: this repository is public.
CHANNEL=$(again channel)
if [ -z "$CHANNEL" ] || [ "${2:-}" = --new-email ]; then
  read -rp "Email address for alerts: " EMAIL
  [[ $EMAIL =~ ^[^[:space:],=@]+@[^[:space:],=@]+$ ]] || { echo "That isn't an email address. Run this again."; exit 1; }
  if [ -n "$CHANNEL" ]; then
    g beta monitoring channels update "$CHANNEL" --update-channel-labels="email_address=$EMAIL" >/dev/null
  else
    g beta monitoring channels create --type=email --display-name="BART feed alerts" --channel-labels="email_address=$EMAIL" --user-labels="app=$NAME" >/dev/null
    CHANNEL=$(channel)
    [ -n "$CHANNEL" ] || { sleep 10; CHANNEL=$(channel); }
  fi
fi

echo "5/7 Setting up messages for reminders: a key to send them with, and a queue where they wait"
g secrets describe bart-push-key >/dev/null 2>&1 || g secrets create bart-push-key --replication-policy=automatic
# Made once and kept: with another key, phones would have to sign up again.
if [ -z "$(g secrets versions list bart-push-key --filter=state=ENABLED --format='value(name)')" ]; then
  openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 2>/dev/null | g secrets versions add bart-push-key --data-file=-
fi
again g secrets add-iam-policy-binding bart-push-key --member="serviceAccount:$RUN_AS" --role=roles/secretmanager.secretAccessor >/dev/null
g tasks queues describe "$QUEUE" --location="$REGION" >/dev/null 2>&1 ||
  again g tasks queues create "$QUEUE" --location="$REGION" --max-attempts=5 --min-backoff=5s --max-backoff=30s --max-concurrent-dispatches=50
for role in enqueuer viewer taskDeleter; do
  again g tasks queues add-iam-policy-binding "$QUEUE" --location="$REGION" --member="serviceAccount:$RUN_AS" --role="roles/cloudtasks.$role" >/dev/null
done

PUBLIC=(--allow-unauthenticated)
else
PUBLIC=() # it is open to the public already, and GitHub may not change who can open it
fi

SOURCE=$(mktemp -d)
trap 'rm -rf "$SOURCE"' EXIT
VERSION=$(bash pack.sh "$SOURCE")

echo "6/7 Building and starting the feed (a few minutes the first time)"
# One copy at most: that is what keeps it to one request to BART every 20 seconds, and caps the cost.
again g run deploy "$NAME" --source="$SOURCE" --region="$REGION" ${PUBLIC[@]+"${PUBLIC[@]}"} \
  --service-account="$RUN_AS" --build-service-account="projects/$PROJECT/serviceAccounts/$BUILD_AS" \
  --set-secrets=BART_API_KEY=bart-api-key:latest,PUSH_KEY=bart-push-key:latest \
  --set-env-vars="ALLOW_ORIGIN=$SITE,TASKS_QUEUE=projects/$PROJECT/locations/$REGION/queues/$QUEUE,VERSION=$VERSION" \
  --min=0 --max=1 --max-instances=1 --concurrency=500 --cpu=1 --memory=256Mi --timeout=30

URL=$(g run services describe "$NAME" --region="$REGION" --format='value(status.url)')

if [ "${2:-}" = --code-only ]; then
  # BART being down is no reason to call this a failure, so look only at which version answers.
  for try in 1 2 3 4 5 6; do
    HEALTH=$(curl -sS --compressed "$URL/health" || true)
    case $HEALTH in *"\"version\":\"$VERSION\""*) echo "The feed now runs version $VERSION"; exit 0 ;; esac
    sleep "${WAIT:-10}"
  done
  echo "The feed doesn't answer with version $VERSION: ${HEALTH:-no answer}"
  exit 1
fi

echo "7/7 Setting up the check and the alert"
# Google opens /health every 15 minutes from three places. The alert opens once two or more of them have failed for
# 15 minutes, which takes two rounds, and it emails again when they pass.
check() { named "BART feed" displayName monitoring uptime list-configs; }
CHECK=$(check)
if [ -z "$CHECK" ]; then
  again g monitoring uptime create "BART feed" --resource-type=uptime-url --resource-labels="host=${URL#https://},project_id=$PROJECT" \
    --protocol=https --path=/health --validate-ssl=true --period=15 --timeout=20 --regions=usa-oregon,usa-iowa,usa-virginia >/dev/null
  CHECK=$(check)
  [ -n "$CHECK" ] || { sleep 10; CHECK=$(check); }
fi
[ -n "$CHECK" ] && [ -n "$CHANNEL" ] || { echo "The feed is running, but Google Cloud hasn't listed the new check or email address yet. Run this again in a minute."; exit 1; }
if [ -z "$(named "BART feed is failing" displayName monitoring policies list)" ]; then
  again g monitoring policies create --policy='{
    "displayName": "BART feed is failing",
    "combiner": "OR",
    "notificationChannels": ["'"$CHANNEL"'"],
    "alertStrategy": { "notificationPrompts": ["OPENED", "CLOSED"] },
    "documentation": { "mimeType": "text/markdown", "content": "The live feed is failing, so the map is probably showing the timetable, or reminders are not being sent. Open '"$URL"'/health to see why. If it does not open at all, look at the bart-feed service in Cloud Run and at billing. See also: When something breaks, in ARCHITECTURE.md." },
    "conditions": [{
      "displayName": "The health check failed twice in a row",
      "conditionThreshold": {
        "filter": "resource.type=\"uptime_url\" AND metric.type=\"monitoring.googleapis.com/uptime_check/check_passed\" AND metric.labels.check_id=\"'"${CHECK##*/}"'\"",
        "aggregations": [{ "alignmentPeriod": "1200s", "perSeriesAligner": "ALIGN_NEXT_OLDER", "crossSeriesReducer": "REDUCE_COUNT_FALSE" }],
        "comparison": "COMPARISON_GT", "thresholdValue": 1, "duration": "900s", "trigger": { "count": 1 }
      }
    }]
  }' >/dev/null
fi

echo
HEALTH=$(curl -sS --compressed --retry 3 "$URL/health" || true)
case $HEALTH in
  *'"ok":true'*) echo "It works: $HEALTH" ;;
  *) echo "It is running, but not healthy: ${HEALTH:-no answer}. Its log has the reason." ;;
esac
echo "Live departures are at:"
echo "  $URL/etd"
