// Cross-origin isolation shim for the static site (GitHub Pages sends no COOP/COEP headers).
// The kernel needs SharedArrayBuffer, which browsers only expose on a cross-origin-isolated
// page, so register a service worker that adds the headers and reload once. ?noisolation
// skips this. Loaded by terminal.html and desktop.html.
//
// The service worker is /walios/coi-sw.js, so its scope (/walios/) also covers ../kernel/,
// where the kernel workers live since they stopped being copied into browser/. The old
// browser/coi-sw.js covered browser/ only: the kernel worker scripts came without COEP and
// Chrome refused them (ERR_BLOCKED_BY_RESPONSE). A visitor who still has that registration
// loses it here, once the new one is active, and reloads.
(function () {
  if (!('serviceWorker' in navigator) || /[?&]noisolation\b/.test(location.search)) return;
  const sw = navigator.serviceWorker;
  const url = self.WALIOS_SW || new URL('../coi-sw.js', location.href).href;
  const activated = (r) => r.active ? Promise.resolve() : new Promise((res) => {
    const w = r.installing || r.waiting;
    w.addEventListener('statechange', () => { if (w.state === 'activated') res(); });
  });
  sw.getRegistrations().then(async (regs) => {
    const old = regs.filter((r) => /\/browser\/$/.test(r.scope));
    if (crossOriginIsolated && !old.length) return;
    const r = await sw.register(url);
    if (old.length) {
      await activated(r);
      for (const o of old) await o.unregister();
      location.reload();
      return;
    }
    // Not isolated, with a service worker already there: an older coi-sw.js. register() does not look for a new
    // one when the URL is the same, and Safari then keeps the old one (tests/checks/isolation.mjs, "returning").
    if (r.active && sw.controller) r.update().catch(() => {});
    if (sessionStorage.getItem('coi-reloaded')) return;           // one reload only
    sessionStorage.setItem('coi-reloaded', '1');
    if (r.active && !sw.controller) location.reload();
    else sw.addEventListener('controllerchange', () => location.reload(), { once: true });
  }).catch(() => {});
})();
