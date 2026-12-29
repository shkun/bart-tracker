// Shows a reminder's message on the page and, where the browser allows it, as a notification.
(function () {
  function create() {
    const $ = id => document.getElementById(id);
    const permission = () => { try { return Notification.permission; } catch { return null; } };
    let from = null; // which reminder the message on the page is about
    const hide = kind => { if (!kind || kind === from) $('notice').hidden = true; };
    $('noticeClose').onclick = () => hide();
    return {
      hide,
      show(kind, { title, body }, tag) {
        from = kind;
        $('noticeTag').textContent = tag || 'BART map';
        $('noticeTitle').textContent = title; $('noticeBody').textContent = body;
        $('notice').hidden = false;
      },
      // Browsers only ask when a button was pressed. Not every browser can, and the answer may be no.
      async allow() { try { if (Notification.permission === 'default') await Notification.requestPermission(); } catch { /* the message still shows on the page */ } },
      // Through the computer's own notifications, for when another tab or app is in front.
      notify(kind, { title, body }) {
        try { if (Notification.permission === 'granted') { const n = new Notification(title, { body, icon: 'icons/icon-192.png', tag: kind }); n.onclick = () => { window.focus(); n.close(); }; } } catch { /* phones allow this only from a service worker */ }
      },
      // What the rider has to do for a message to reach them. pushed: whether the feed sends it.
      keep(pushed) {
        if (pushed) return "You'll get a notification, even with the map closed.";
        if (navigator.standalone === false) return 'Keep this page open and on the screen. To be told with the map closed, first add it to your Home Screen.';
        return permission() === 'granted' ? 'Keep this page open. On a phone, keep it on the screen.' : (permission() === 'denied' ? 'Notifications are turned off for the map. ' : '') + 'Keep this page open and on the screen.';
      },
    };
  }
  window.Messages = { create };
})();
