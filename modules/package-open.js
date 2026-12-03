// Runs in the short-lived bootstrap document at the real /files/ app URL.
// package-sync.js has already hydrated just the requested HTML at this point.
(function () {
  'use strict';
  const script = document.currentScript;
  if (!script) return;
  const pkg = script.dataset.pkg, returnPath = script.dataset.return, frame = document.querySelector('iframe');
  window.addEventListener('message', event => {
    if (event.origin !== location.origin || event.source !== frame.contentWindow) return;
    const d = event.data;
    if (!d || d.type !== 'sandpie-package-ready' || d.pkg !== pkg) return;
    if (!d.ok) {
      document.getElementById('status').textContent = d.error + ' Open Sandpie to connect Dropbox, then retry.';
      const link = document.createElement('a');
      link.href = '/app'; link.textContent = 'Open Sandpie';
      link.style.cssText = 'display:block;margin-top:20px;color:#8be2bd';
      document.body.appendChild(link);
      return;
    }
    const url = new URL(returnPath, location.origin);
    url.searchParams.set('__sp_pkg_boot', pkg);
    location.replace(url.pathname + url.search + url.hash);
  });
})();
