#!/usr/bin/env bash
# Lets GitHub update the live feed after a merge, and sets up a budget alert. Run it once, after deploy.sh:
#   bash service/setup-github.sh PROJECT_ID
# Safe to run again. No key is stored on GitHub: for each run, Google checks with GitHub that it comes from this
# repository's main branch and from the workflow feed.yml, and then gives it access for an hour at most.
set -euo pipefail

PROJECT=${1:-}
[ -n "$PROJECT" ] || { echo "Usage: bash service/setup-github.sh PROJECT_ID"; exit 1; }
REPO=shkun/bart-tracker
REPO_ID=1514151447 # GitHub's number for it, which nobody else can get. From https://api.github.com/repos/shkun/bart-tracker
POOL=github PROVIDER=bart-tracker
AS=bart-feed-deploy@$PROJECT.iam.gserviceaccount.com
g() { gcloud --project="$PROJECT" --quiet "$@"; }
# Google can take a minute or two to notice a new account or permission.
again() { local i; for i in 1 2 3; do "$@" && return; echo "  Waiting for Google Cloud, then trying again" >&2; sleep 30; done; "$@"; }

echo "1/4 Turning on the Google Cloud services it uses"
g services enable iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com cloudresourcemanager.googleapis.com billingbudgets.googleapis.com
NUMBER=$(g projects describe "$PROJECT" --format='value(projectNumber)')

echo "2/4 Creating an account that can update the feed's code"
g iam service-accounts describe "$AS" >/dev/null 2>&1 || g iam service-accounts create bart-feed-deploy --display-name="BART feed (GitHub updates it)"
for role in run.sourceDeveloper serviceusage.serviceUsageConsumer; do
  again g projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$AS" --role="roles/$role" --condition=None >/dev/null
done
# It hands the work to the two accounts from deploy.sh: one builds the feed, one runs it.
for who in run build; do
  again g iam service-accounts add-iam-policy-binding "bart-feed-$who@$PROJECT.iam.gserviceaccount.com" --member="serviceAccount:$AS" --role=roles/iam.serviceAccountUser >/dev/null
done

echo "3/4 Letting GitHub use that account"
IN="--location=global --workload-identity-pool=$POOL"
g iam workload-identity-pools describe "$POOL" --location=global >/dev/null 2>&1 ||
  g iam workload-identity-pools create "$POOL" --location=global --display-name=GitHub
HOW=create-oidc
g iam workload-identity-pools providers describe "$PROVIDER" $IN >/dev/null 2>&1 && HOW=update-oidc
again g iam workload-identity-pools providers "$HOW" "$PROVIDER" $IN --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id" \
  --attribute-condition="assertion.repository_id == '$REPO_ID' && assertion.ref == 'refs/heads/main' && assertion.workflow_ref == '$REPO/.github/workflows/feed.yml@refs/heads/main'"
again g iam service-accounts add-iam-policy-binding "$AS" --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$NUMBER/locations/global/workloadIdentityPools/$POOL/attribute.repository_id/$REPO_ID" >/dev/null

echo "4/4 Setting up a budget alert"
budget() {
  local account amount
  account=$(g billing projects describe "$PROJECT" --format='value(billingAccountName)') || return
  account=${account#billingAccounts/}
  [ -n "$account" ] || return
  if [ -n "$(g billing budgets list --billing-account="$account" --format='value(displayName)' | grep -x 'BART feed')" ]; then echo "  There is one already."; return; fi
  read -rp "  Email you when this project costs more than how much a month? Enter for 5, or 0 for no alert: " amount
  amount=${amount:-5}
  [ "$amount" != 0 ] || return 0
  [[ $amount =~ ^[0-9]+$ ]] || { echo "  That isn't a whole number."; return 1; }
  g billing budgets create --billing-account="$account" --display-name="BART feed" --budget-amount="$amount" \
    --filter-projects="projects/$PROJECT" --threshold-rule=percent=0.5 --threshold-rule=percent=1.0 >/dev/null
}
budget || echo "  The budget alert could not be made. The rest is fine. You can make one at https://console.cloud.google.com/billing/budgets"

echo
echo "Almost done. Add these two at https://github.com/$REPO/settings/secrets/actions (New repository secret)."
echo "They aren't keys. They are kept there so that this public repository doesn't show them."
echo
echo "  Name:   GCP_PROJECT_ID"
echo "  Secret: $PROJECT"
echo
echo "  Name:   GCP_PROJECT_NUMBER"
echo "  Secret: $NUMBER"
echo
echo "Then open https://github.com/$REPO/actions/workflows/feed.yml and press Run workflow."
