// Asks the feed to send the "Time to leave" message to this device, so that it arrives with the map closed.
(function () {
  // base: the feed's address, up to the last slash.
  function create(base, onChange) {
    const KEY = 'pushed'; // the number of the reminder that the feed has, to cancel it with
    let id = null, job = Promise.resolve(), latest = 0;
    try { id = localStorage.getItem(KEY); } catch { /* no storage */ }
    const save = next => { id = next; try { next ? localStorage.setItem(KEY, next) : localStorage.removeItem(KEY); } catch { /* no storage */ } };
    const can = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && Notification.permission === 'granted';
    const ask = async (path, options) => { const r = await fetch(base + path, { signal: AbortSignal.timeout(12e3), cache: 'no-store', ...options }); if (!r.ok) throw new Error(path.split('/')[0] + ' answered ' + r.status); return r.json(); };

    async function subscription() {
      const { key } = await ask('push-key'), bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
      await navigator.serviceWorker.register('sw.js');
      const { pushManager } = await navigator.serviceWorker.ready;
      const old = await pushManager.getSubscription();
      if (old) {
        const has = old.options && old.options.applicationServerKey && new Uint8Array(old.options.applicationServerKey);
        if (has && has.length === bytes.length && has.every((b, i) => b === bytes[i])) return old;
        await old.unsubscribe(); // made for another feed
      }
      return pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
    }

    // The feed should have this reminder and no other, or none. One change at a time, and only the latest counts.
    function set(reminder) {
      const mine = ++latest;
      job = job.then(async () => {
        if (id) { await ask('reminders/' + id, { method: 'DELETE' }); save(null); onChange(); }
        if (mine !== latest || !reminder || !can()) return;
        const { station, to, walk, next, key, color, end, dest, lo, hi, mid } = reminder;
        const body = JSON.stringify({ sub: await subscription(), station, to, walk, next, key, color, end, dest, lo, hi, mid });
        if (mine !== latest) return;
        save((await ask('reminders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })).id);
        onChange();
      }).catch(e => console.warn('The feed can\'t send this reminder:', e.message || e));
    }
    return { set, on: () => !!id };
  }
  window.Pushes = { create };
})();
