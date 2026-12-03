// sandpie /modules/walios-display.js — "Display": the screen of an X server running in walios.
//
// Graphical Linux programs run in walios against Xvfb (the farm's xorg-server package): a
// virtual X server with its framebuffer in memory, listening on the guest's 127.0.0.1:6000+N.
// This panel connects the page to it (sandpie-worker.js 'walios-tcp-open' -> the kernel that
// has it) and shows it on a canvas with modules/walios-x11.js, which also sends the mouse and
// keyboard back. The X server starts by itself (walios-backend.js X11_AUTOSTART): on the first
// program that uses DISPLAY=:0, or when this panel opens, once xorg-server is installed:
//
//   apk add xorg-server xeyes
//   xeyes &
//
// CLASSIC script (needs Sandpie from core.js and SandpieX11 from walios-x11.js).
(function (root) {
  'use strict';
  if (typeof Sandpie === 'undefined' || !Sandpie.registerPanel) return;
  let sess = null, retry = null, el = null, display = 0, mounted = false, connecting = false;

  const worker = () => root._sandpieWorker || (typeof getSandpieWorker === 'function' ? getSandpieWorker() : null);
  function status(text, level) {
    if (!el) return;
    const s = el.querySelector('.wd-status'); s.textContent = text;
    el.querySelector('.wd-dot').style.background = level === 'ok' ? 'var(--sp-success, #3fb950)' : level === 'wait' ? 'var(--sp-warn, #d29922)' : 'var(--sp-text-dim, #8b949e)';
  }
  function hint(show) { if (el) { el.querySelector('.wd-hint').style.display = show ? '' : 'none'; fit(); } }
  const CTL = 'background:transparent; color:inherit; font:inherit; border:1px solid var(--sp-border, #30363d); border-radius:6px; padding:2px 8px;';
  // The whole screen fits in the panel without scrolling: the canvas gets the height the
  // panel body has left under the status row (and the hint, when it shows).
  function fit() {
    if (!el) return;
    const c = el.querySelector('canvas'), wd = el.querySelector('.wd'); if (!c || !wd) return;
    const used = [...wd.children].filter((x) => !x.contains(c)).reduce((n, x) => n + (x.offsetHeight ? x.offsetHeight + 10 : 0), 0);
    c.style.maxHeight = Math.max(160, el.clientHeight - used - 28) + 'px';
  }
  if (root.addEventListener) root.addEventListener('resize', () => fit());

  function connect() {
    if (!mounted || sess || connecting) return;
    const w = worker(), X = root.SandpieX11;
    if (!w || !X) { status('walios is not available in this window', 'off'); return; }
    connecting = true;
    const ch = new MessageChannel(), fch = new MessageChannel();
    const canvas = el.querySelector('canvas');
    const s = X.attach(ch.port1, canvas, { log: (m) => { try { console.debug('[walios display] ' + m); } catch (_) {} },
      // zero-copy: the kernel answers this port with Xvfb's framebuffer SharedArrayBuffer
      fbufPort: fch.port1, onfbuf: (on) => { if (on) status('Display :' + display + ' (zero-copy framebuffer)', 'ok'); },
      onstarting: () => status('Starting the X server on display :' + display + '…', 'wait') });
    w.postMessage({ type: 'walios-tcp-open', dport: 6000 + display }, [ch.port2]);
    w.postMessage({ type: 'walios-fbuf-open', dport: 6000 + display }, [fch.port2]);
    status('Connecting to display :' + display + '…', 'wait');
    s.ready.then((info) => {
      connecting = false;
      if (!mounted) { s.close(); return; }
      sess = s;
      if (s.stats.fbuf) status('Display :' + display + ' (zero-copy framebuffer)', 'ok');   // the fb reply can land before the X handshake is done
      canvas.style.display = ''; hint(false);   // (hint() re-fits)
      status('Display :' + display + ' · ' + info.width + '×' + info.height + (info.xtest ? '' : ' · view only (no XTEST)'), 'ok');
      try { canvas.focus({ preventScroll: true }); } catch (_) {}
    }, (e) => {
      connecting = false;
      if (!mounted) return;
      status('No X server on display :' + display + ' yet — ' + ((e && e.message) || e), 'off');
      hint(true);
    });
    s.onclose = (e) => {
      if (sess !== s) return;
      sess = null;
      if (!mounted) return;
      status('Display :' + display + ' closed — ' + ((e && e.message) || 'disconnected') + '. Reconnecting…', 'off');
    };
  }
  function disconnect() { const s = sess; sess = null; if (s) s.close(); }

  Sandpie.registerPanel({
    id: 'walios-display',
    title: 'Display',
    icon: 'desktop_windows',
    order: 61,
    mount(host) {
      el = host; mounted = true;
      el.innerHTML =
        '<div class="wd" style="padding:12px 14px; display:flex; flex-direction:column; gap:10px; font:13px/1.4 system-ui, sans-serif; color:var(--sp-text); box-sizing:border-box; width:100%; min-width:min(640px, 86vw);">' +
          '<div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">' +
            '<span class="wd-dot" style="width:10px; height:10px; border-radius:50%; flex:none;"></span><b class="wd-status" style="flex:1; min-width:12em;"></b>' +
            '<label style="color:var(--sp-text-dim);">Display :<input class="wd-num" type="number" min="0" max="63" value="' + display + '" style="' + CTL + ' width:3.5em; margin-left:2px;"></label>' +
            '<button class="wd-re" type="button" style="' + CTL + ' cursor:pointer;">Reconnect</button>' +
          '</div>' +
          '<div class="wd-hint" style="display:none; color:var(--sp-text-dim);">Install the X server in walios; it starts by itself when this panel is open or a program needs it:' +
            '<pre style="margin:6px 0 0; padding:8px; border:1px solid var(--sp-border); border-radius:6px; white-space:pre-wrap; user-select:all; font:12px/1.5 var(--sp-font-mono, monospace);">apk add xorg-server xeyes\nxeyes &amp;</pre></div>' +
          // max-width/max-height on a replaced element keep its aspect ratio, so the box the
          // mouse maps through (getBoundingClientRect) is exactly the drawn picture.
          '<div style="display:flex; justify-content:center; background:#000; border-radius:6px; overflow:hidden;">' +
            '<canvas class="wd-canvas" width="640" height="480" style="display:none; max-width:100%; width:auto; height:auto; outline:none; cursor:default;"></canvas></div>' +
        '</div>';
      fit();
      el.querySelector('.wd-re').onclick = () => { disconnect(); connect(); };
      el.querySelector('.wd-num').onchange = (e) => { const n = Math.max(0, Math.min(63, e.target.value | 0)); if (n !== display) { display = n; disconnect(); connect(); } };
      status('Looking for an X server…', 'wait');
      connect();
      retry = setInterval(connect, 3000);   // until one is up, and again after it goes away
    },
    unmount() {
      mounted = false;
      if (retry) { clearInterval(retry); retry = null; }
      disconnect(); el = null;
    },
  });
  // >>> display: open this panel from the chat box
  function registerCommand() {
    if (typeof SandpieCommands === 'undefined' || !SandpieCommands.register) return false;
    SandpieCommands.register({
      name: 'display', module: 'core',
      help: 'Open the walios display: the screen of an X server (Xvfb) running in walios',
      usage: '>>> display',
      run() { setTimeout(() => { try { SandpiePanels.open('walios-display'); } catch (_) {} }, 0); return 'Opened the walios display.'; },
    });
    return true;
  }
  if (!registerCommand()) { const t = setInterval(() => { if (registerCommand()) clearInterval(t); }, 500); setTimeout(() => clearInterval(t), 30000); }
  root.SandpieWaliosDisplay = { session: () => sess, connect, disconnect };
})(typeof self !== 'undefined' ? self : this);
