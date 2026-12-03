// The service worker injects this into a standalone shared-app HTML document.
// The full /app UI and personal-workspace synchronizer never enter this page.
(function () {
  'use strict';
  const script = document.currentScript;
  const pkg = script && script.dataset.pkg;
  if (!pkg) return;
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.title = 'Sandpie Dropbox sync';
  frame.setAttribute('aria-hidden', 'true');
  frame.src = '/app-sync.html?pkg=' + encodeURIComponent(pkg);
  (document.head || document.documentElement).appendChild(frame);
  window.addEventListener('message', event => {
    const d = event.data;
    if (event.origin !== location.origin || event.source !== frame.contentWindow || !d || d.type !== 'sandpie-package-ready') return;
    const url = new URL(location.href);
    if (url.searchParams.get('__sp_pkg_boot') === pkg) {
      url.searchParams.delete('__sp_pkg_boot');
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
    if (d.ok) return;
    const show = () => {
      const error = document.createElement('div');
      error.setAttribute('role', 'status');
      error.style.cssText = 'position:fixed;left:12px;right:12px;bottom:12px;z-index:2147483647;padding:12px 16px;background:#672727;color:#fff;font:14px system-ui';
      error.textContent = 'Dropbox synchronization unavailable: ' + d.error;
      document.body.appendChild(error);
    };
    if (document.body) show(); else document.addEventListener('DOMContentLoaded', show, { once: true });
  });
})();
