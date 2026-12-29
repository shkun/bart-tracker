// Has the browser keep the map's files, so that the map opens without a signal (sw.js), and moves on to a new version.
// Only on the public site, whose page carries its version.
(function () {
  if (!document.documentElement.dataset.version || !('serviceWorker' in navigator)) return;
  const worker = navigator.serviceWorker;
  let had = !!worker.controller, newer = false, checked = Date.now();
  worker.register('sw.js').catch(e => console.warn('The map can\'t be kept on this device:', e.message || e));
  worker.addEventListener('controllerchange', () => { newer = had; had = true; }); // the first one isn't an update
  // An app on the Home Screen can stay open for days, so look for a new version when it comes back into view.
  // It is on the device already, so opening it takes a moment. Don't take a message away from someone who came to read it.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (newer && document.getElementById('notice').hidden) return location.reload();
    if (Date.now() - checked < 3600e3) return;
    checked = Date.now();
    worker.getRegistration().then(r => r && r.update()).catch(() => { /* no signal */ });
  });
})();
