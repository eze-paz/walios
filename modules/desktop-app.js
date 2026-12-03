// desktop-app.js — Settings → Desktop app.
//
// In a browser: where to get the Windows desktop app. /download/windows is a
// sandpie-server route that redirects to the current installer named in the
// auto-update feed, so the link never goes stale.
// In the desktop app: its version.
//
// CLASSIC script, loaded after desktop.js.
(function () {
  const URL_WIN = '/download/windows';
  const URL_ANDROID = '/download/android';
  const T = (s, v) => (window.SandpieLanguage && SandpieLanguage.t) ? SandpieLanguage.t(s, v) : (v ? Object.keys(v).reduce((o, k) => o.split('{' + k + '}').join(String(v[k])), s) : s);
  const DOWNLOAD_HTML = `
      <p style="font-size:0.75rem; color:var(--sp-text-dim); margin:0 0 0.5rem;">sandpie for Windows: the same app, plus a folder on your PC for each conversation and commands on your PC. It updates itself.</p>
      <button type="button" class="ghost" id="desktopAppDownload">Download for Windows</button>
      <p style="font-size:0.7rem; color:var(--sp-text-dim); margin:0.5rem 0 0;">Windows may warn that the publisher is unknown; choose "More info" → "Run anyway".</p>
      <div id="androidAppBox">
      <p style="font-size:0.75rem; color:var(--sp-text-dim); margin:1rem 0 0.5rem;">sandpie for Android: the same app, always up to date with the web version, and it keeps generating a reply while you use other apps.</p>
      <button type="button" class="ghost" id="androidAppDownload">Download for Android (APK)</button>
      <p style="font-size:0.7rem; color:var(--sp-text-dim); margin:0.5rem 0 0;">Open the downloaded file on your phone; Android may ask you to allow installs from your browser first.</p>
      </div>`;
  // Inside the Android app (mobile/, Capacitor) there is nothing to download: say which version is installed.
  const androidApp = () => { try { return (window.Capacitor && Capacitor.Plugins && Capacitor.Plugins.SandpieAndroid) || null; } catch (_) { return null; } };
  const APP_HTML = `
      <p style="font-size:0.75rem; color:var(--sp-text-dim); margin:0 0 0.6rem;">sandpie desktop <span id="desktopAppVersion"></span>. It checks for updates each time it opens.</p>`;
  function wireDownload(panel) {
    const dl = (url) => {
      const a = document.createElement('a');
      a.href = url; a.download = '';
      document.body.appendChild(a); a.click(); a.remove();
    };
    const b = panel.querySelector('#desktopAppDownload');
    if (b) b.addEventListener('click', () => dl(URL_WIN));
    const ba = panel.querySelector('#androidAppDownload');
    if (ba) ba.addEventListener('click', () => dl(URL_ANDROID));
    const app = androidApp(), box = panel.querySelector('#androidAppBox');
    if (app && box) {
      box.innerHTML = '<p style="font-size:0.75rem; color:var(--sp-text-dim); margin:1rem 0 0;">You are using sandpie for Android. It stays up to date with the web version on its own.</p>' +
        '<div id="androidBgBox" style="display:none; margin-top:0.8rem;"><div style="font-size:0.8rem; margin-bottom:0.3rem;">Running in the background</div>' +
        '<p id="androidBgMsg" style="font-size:0.72rem; color:var(--sp-text-dim); margin:0 0 0.5rem;"></p>' +
        '<button type="button" class="ghost" id="androidBgFix">Allow running in the background</button></div>';
      // One sentence with the version in it, so it translates as a whole (languages.js).
      app.info().then((i) => { if (i && i.version) box.querySelector('p').textContent = T('You are using sandpie for Android {x}. It stays up to date with the web version on its own.', { x: 'v' + i.version }); }).catch(() => {});
      // Battery exemption (app 1.1.1+): without it Android, and Xiaomi HyperOS in
      // particular, freezes sandpie mid-reply as soon as it is minimized.
      const bg = box.querySelector('#androidBgBox'), msg = box.querySelector('#androidBgMsg'), fix = box.querySelector('#androidBgFix');
      const paint = () => !app.backgroundStatus ? null : app.backgroundStatus().then((s) => {
        bg.style.display = '';
        if (s.unrestricted && !s.xiaomi) { msg.textContent = 'Allowed: replies keep generating while you use other apps.'; fix.style.display = 'none'; return; }
        msg.textContent = s.xiaomi
          ? (s.unrestricted ? 'Battery optimization is off. On Xiaomi also check Battery saver → "No restrictions" for sandpie, or HyperOS still pauses it in the background.'
                            : 'HyperOS pauses sandpie in the background. Tap below and choose "No restrictions" under Battery saver.')
          : 'Android may pause sandpie in the background to save battery. Tap below and allow it.';
        fix.style.display = '';
      }).catch(() => {});
      fix.addEventListener('click', () => { app.openBackgroundSettings().catch(() => {}); });
      document.addEventListener('visibilitychange', () => { if (!document.hidden && bg.isConnected) paint(); });
      paint();
    }
  }
  async function wireApp(panel) {
    const D = window.SandpieDesktop;
    try { await D.ready; } catch (_) {}
    const info = (D && D.info()) || {};
    panel.querySelector('#desktopAppVersion').textContent = info.version ? 'v' + info.version : '';
  }
  function init() {
    if (!window.SandpieSettings) { setTimeout(init, 500); return; }
    if (window.sandpieDesktop) SandpieSettings.register({ id: 'desktop-app', title: 'Desktop app', order: 45, render(panel) { panel.innerHTML = APP_HTML; wireApp(panel); } });
    else SandpieSettings.register({ id: 'desktop-app', title: 'Install', order: 45, render(panel) { panel.innerHTML = DOWNLOAD_HTML; wireDownload(panel); } });
  }
  init();
})();
