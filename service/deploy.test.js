// Runs the deploy script with a stand-in for gcloud, so nothing reaches Google Cloud.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Remembers which things were created, and lists them the way gcloud does.
const GCLOUD = `#!/usr/bin/env bash
cd "$FAKE"
shift 2
echo "$*" >> log
case "$*" in
  "beta monitoring channels list"*) if [ -f channel ]; then echo bart-feed,projects/p/notificationChannels/11; fi ;;
  "beta monitoring channels create"*) touch channel ;;
  "monitoring uptime list-configs"*) echo "Something else,projects/p/uptimeCheckConfigs/9"; if [ -f check ]; then echo "BART feed,projects/p/uptimeCheckConfigs/22"; fi ;;
  "monitoring uptime create"*) touch check ;;
  "monitoring policies list"*) if [ -f policy ]; then echo "BART feed is failing,projects/p/alertPolicies/33"; fi ;;
  "monitoring policies create"*) for a; do case $a in --policy=*) echo "\${a#--policy=}" > policy ;; esac; done ;;
  "secrets versions list bart-push-key"*) if [ -f pushkey ]; then echo 1; fi ;;
  "secrets versions add bart-push-key"*) cat > pushkey ;;
  "tasks queues describe"*) [ -f queue ] ;;
  "tasks queues create"*) touch queue ;;
  "run deploy"*) for a; do case $a in --source=*) (cd "\${a#--source=}" && find . -type f | sort) > source; node -e 'require(process.argv[1] + "/reminders.js")' "\${a#--source=}" || exit 1 ;; esac; done ;;
  "secrets versions list"*) echo 1 ;;
  "run services describe"*) echo https://feed.example ;;
  "projects describe"*) echo 123456 ;;
  "billing projects describe"*) echo billingAccounts/AAA ;;
  "billing budgets create"*) [ -z "$NO_BUDGET" ] ;;
  "iam workload-identity-pools"*describe*) [ -f pool ] ;;
esac
`;
const CURL = '#!/usr/bin/env bash\necho "{\\"ok\\":true,\\"state\\":\\"BART is closed\\",\\"version\\":\\"$RUNS\\"}"\n';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.writeFileSync(path.join(dir, 'gcloud'), GCLOUD, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'curl'), CURL, { mode: 0o755 });
  return (args, input, env, script = 'deploy.sh') => {
    fs.rmSync(path.join(dir, 'log'), { force: true });
    const r = spawnSync('bash', [path.join(__dirname, script), 'p', ...args], { input, encoding: 'utf8', env: { ...process.env, WAIT: '0', ...env, FAKE: dir, PATH: dir + path.delimiter + process.env.PATH } });
    const read = f => fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : '';
    return { ...r, log: read('log'), policy: read('policy'), pushkey: read('pushkey'), source: read('source') };
  };
}

test('the first run sets up the check and an alert that also emails on recovery', t => {
  const r = setup(t)([], 'me@example.com\n');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /It works/);
  assert.match(r.log, /channels create .*email_address=me@example\.com/);
  assert.match(r.log, /uptime create .*host=feed\.example.* --path=\/health .*--period=15/);
  const policy = JSON.parse(r.policy);
  assert.deepEqual(policy.alertStrategy.notificationPrompts, ['OPENED', 'CLOSED']);
  assert.deepEqual(policy.notificationChannels, ['projects/p/notificationChannels/11']);
  assert.match(policy.conditions[0].conditionThreshold.filter, /check_id="22"/);
});

test('it sets up the messages: a key of their own, a queue, and the files they need', t => {
  const run = setup(t), r = run([], 'me@example.com\n');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(require('./push.js').create(r.pushkey, 'https://map.example').publicKey.length > 80);
  assert.match(r.log, /tasks queues create bart-reminders --location=us-west1/);
  assert.match(r.log, /queues add-iam-policy-binding bart-reminders .*bart-feed-run@.*cloudtasks\.enqueuer/);
  assert.match(r.log, /run deploy .*PUSH_KEY=bart-push-key:latest .*TASKS_QUEUE=projects\/p\/locations\/us-west1\/queues\/bart-reminders/);
  assert.deepEqual(r.source.trim().split('\n'), ['./index.js', './map/getoff.js', './map/leave.js', './map/rideback.js', './map/schedule.js', './map/trains.js', './package.json', './push.js', './reminders.js', './tasks.js']);
  assert.doesNotMatch(r.log + r.stdout, /PRIVATE KEY/);
  const again = run([], '');
  assert.equal(again.pushkey, r.pushkey);
  assert.doesNotMatch(again.log, /queues create|versions add/);
});

test('running it again asks nothing and adds no second check or alert', t => {
  const run = setup(t);
  run([], 'me@example.com\n');
  const r = run([], '');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /run deploy bart-feed/);
  assert.doesNotMatch(r.log, /channels (create|update)|uptime create|policies create/);
});

test('--new-email changes where alerts go', t => {
  const run = setup(t);
  run([], 'me@example.com\n');
  const r = run(['--new-email'], 'other@example.com\n');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /channels update projects\/p\/notificationChannels\/11 .*email_address=other@example\.com/);
  assert.doesNotMatch(r.log, /channels create/);
});

test('a mistyped email address stops it before anything is deployed', t => {
  const r = setup(t)([], 'me at example\n');
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.log, /channels create|run deploy/);
});

const version = t => { const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-')); t.after(() => fs.rmSync(out, { recursive: true })); return spawnSync('bash', [path.join(__dirname, 'pack.sh'), out], { encoding: 'utf8' }).stdout.trim(); };

test('GitHub only updates the code: no keys, accounts, permissions or alerts', t => {
  const v = version(t), r = setup(t)(['--code-only'], '', { RUNS: v });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(v, /^[0-9a-f]{12}$/);
  assert.match(r.log, new RegExp(`run deploy bart-feed .*VERSION=${v} `));
  assert.deepEqual(r.log.trim().split('\n').map(l => l.split(' ').slice(0, 3).join(' ')), ['run deploy bart-feed', 'run services describe']);
  assert.doesNotMatch(r.log, /allow-unauthenticated/);
  assert.match(r.stdout, new RegExp('now runs version ' + v));
});

test('GitHub says so when the new version does not come up', t => {
  const r = setup(t)(['--code-only'], '', { RUNS: 'old' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /doesn't answer with version/);
});

test('the setup for GitHub lets in only this repository, its main branch and one workflow', t => {
  const r = setup(t)([], '\n', {}, 'setup-github.sh');
  assert.equal(r.status, 0, r.stderr);
  const provider = r.log.split('\n').find(l => /providers create-oidc/.test(l));
  assert.match(provider, /repository_id == '1514151447'/);
  assert.match(provider, /ref == 'refs\/heads\/main'/);
  assert.match(provider, /workflow_ref == 'shkun\/bart-tracker\/\.github\/workflows\/feed\.yml@refs\/heads\/main'/);
  assert.doesNotMatch(r.log, /keys create|roles\/(owner|editor|run\.admin)/);
  assert.match(r.log, /billing budgets create .*--budget-amount=5 /);
  assert.match(r.stdout, /GCP_PROJECT_ID/);
  assert.match(r.stdout, /GCP_PROJECT_NUMBER[^]*123456/);
});

test('without a budget, the setup for GitHub still finishes', t => {
  const none = setup(t)([], '0\n', {}, 'setup-github.sh');
  assert.equal(none.status, 0, none.stderr);
  assert.doesNotMatch(none.log, /budgets create/);
  const refused = setup(t)([], '7\n', { NO_BUDGET: '1' }, 'setup-github.sh');
  assert.equal(refused.status, 0, refused.stderr);
  assert.match(refused.stdout, /could not be made/i);
  assert.match(refused.stdout, /GCP_PROJECT_NUMBER/);
});
