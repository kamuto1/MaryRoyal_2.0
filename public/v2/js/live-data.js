/* Refresh marked read-only values while the page is visible. */
(function () {
  'use strict';
  var groups = Array.from(document.querySelectorAll('[data-live-url]'));
  if (!groups.length) return;
  var busy = false;
  var timer;
  function format(value, kind) {
    if (kind === 'currency') return 'KES ' + Number(value).toLocaleString('en-KE', {
      minimumFractionDigits: 2, maximumFractionDigits: 2
    });
    return String(value);
  }
  async function refresh() {
    if (busy || document.hidden) return;
    busy = true;
    try {
      await Promise.all(groups.map(async function (group) {
        try {
          var response = await fetch(group.dataset.liveUrl, {
            credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }
          });
          if (!response.ok || response.redirected) return;
          var data = await response.json();
          group.querySelectorAll('[data-live-field]').forEach(function (field) {
            var value = data[field.dataset.liveField];
            if (value == null) return;
            var next = format(value, field.dataset.liveFormat);
            if (field.textContent !== next) field.textContent = next;
          });
        } catch (_) { /* Keep the last displayed values until the next refresh. */ }
      }));
    } finally { busy = false; }
  }
  function resume() {
    clearInterval(timer);
    if (!document.hidden) {
      refresh();
      timer = setInterval(refresh, 60000);
    }
  }
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('pageshow', resume);
  resume();
})();
