// Waiting reminders in Google Cloud Tasks. Google calls the feed back at the set time, which also wakes it up.
const API = process.env.TASKS_API || 'https://cloudtasks.googleapis.com/v2/';
const TOKEN = process.env.TOKEN_URL || 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';

// queue: projects/P/locations/L/queues/Q. address(): where the feed answers /remind.
function create(queue, address) {
  let token = null;
  async function call(method, path, body) {
    if (!token || Date.now() > token.until) {
      const r = await fetch(TOKEN, { headers: { 'Metadata-Flavor': 'Google' }, signal: AbortSignal.timeout(5e3) });
      if (!r.ok) throw new Error('No access token: ' + r.status);
      const t = await r.json();
      token = { text: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000 };
    }
    return fetch(API + path, { method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8e3), headers: { Authorization: 'Bearer ' + token.text, 'Content-Type': 'application/json' } });
  }
  const check = async (r, fine) => { if (!r.ok && r.status !== fine) throw new Error(`Cloud Tasks answered ${r.status}: ${(await r.text()).slice(0, 200)}`); return r; };
  return {
    // Whether the queue works: '' or what is wrong. A reminder that should have been looked at long ago means that Google
    // can't reach the feed; it gives up on one after a few minutes of trying.
    async trouble() {
      const q = await (await check(await call('GET', queue))).json();
      if (q.state && q.state !== 'RUNNING') return 'the queue is ' + q.state.toLowerCase();
      const { tasks = [] } = await (await check(await call('GET', queue + '/tasks?pageSize=1000'))).json();
      return tasks.some(t => Date.now() - Date.parse(t.scheduleTime) > 600e3) ? 'they are waiting too long in the queue' : '';
    },
    // 409: this step was already scheduled, by a try whose answer got lost.
    async add(name, at, body) {
      await check(await call('POST', queue + '/tasks', { task: {
        name: `${queue}/tasks/${name}`, scheduleTime: new Date(at).toISOString(), dispatchDeadline: '30s',
        httpRequest: { httpMethod: 'POST', url: address() + '/remind', headers: { 'Content-Type': 'application/json' }, body: Buffer.from(body).toString('base64') },
      } }), 409);
    },
    // The step number isn't known, so look for the reminder by the start of its name.
    async drop(id) {
      let page = '';
      do {
        const j = await (await check(await call('GET', `${queue}/tasks?pageSize=1000&pageToken=${encodeURIComponent(page)}`))).json();
        for (const t of j.tasks || []) if (t.name.split('/').pop().startsWith(id + '-')) await check(await call('DELETE', t.name), 404);
        page = j.nextPageToken || '';
      } while (page);
    },
  };
}
module.exports = { create };
