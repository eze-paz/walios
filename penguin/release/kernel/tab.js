// One Linux per browser tab, for a host that makes one walios kernel worker per conversation (classic script, importScripts-able).
//   importScripts('.../penguin/kernel/tab.js');
//   PenguinTab.kernel()   -> a Worker-like object (postMessage, onmessage, addEventListener, terminate) for one conversation;
//                            every one shares the tab's single Linux (machine-worker.js), each in its own namespace.
//   PenguinTab.patch()    -> starts Linux now (patch({ boot: false }): with the first conversation) and from now on, `new Worker(url)` for a url ending in wali-worker.js gives PenguinTab.kernel() instead,
//                            so a host that creates walios kernel workers by url needs no change at all (see notes/core.md for the risks).
//   PenguinTab.boot()     -> start Linux now (else it starts with the first conversation).
// PenguinTab.base: the url of this folder (default: next to walios's kernel folder, /walios/penguin/kernel/).
(function (g) {
  if (g.PenguinTab) return;
  const RealWorker = g.Worker, live = new Set();
  let mw = null, n = 0, asks = new Map();
  const P = g.PenguinTab = { base: null, RealWorker };
  function machineWorker() {
    if (mw) return mw;
    const base = P.base || new URL('/walios/penguin/release/kernel/', g.location.href).href;
    mw = new RealWorker(new URL('machine-worker.js', base), { type: 'module' });
    const opts = P.options || g.PENGUIN_MACHINE; if (opts) mw.postMessage({ t: 'options', o: opts });   // machine options (cpus, workerPool, ...), before anything boots
    mw.onmessage = (e) => { const d = e.data || {}; if (d.t === 'machine-dead') for (const k of live) k._fail(d.why); else if ((d.t === 'mem' || d.t === 'ctl') && asks.has(d.id)) { asks.get(d.id)(d); asks.delete(d.id); } else if (d.t === 'machine-up') P.bootMs = d.ms; };
    mw.onerror = (e) => { const why = 'the Linux worker failed: ' + ((e && e.message) || 'could not load'); mw = null; for (const k of [...live]) k._fail(why); };
    return mw;
  }
  class Kernel extends EventTarget {
    constructor(url) {
      super(); this.sid = 'k' + (++n); this.onmessage = null; this.onerror = null; this.onmessageerror = null; this._over = false;
      const ch = new MessageChannel(); this._port = ch.port1;
      this._port.onmessage = (e) => {
        const d = e.data; if (d && d.t === '__error') return this._fail(d.message);
        const ev = new MessageEvent('message', { data: d }); this.dispatchEvent(ev); if (typeof this.onmessage === 'function') this.onmessage.call(this, ev);
      };
      live.add(this); machineWorker().postMessage({ t: 'open', sid: this.sid, port: ch.port2, url: url || walios() }, [ch.port2]);
    }
    postMessage(m, transfer) { if (!this._over) this._port.postMessage(m, transfer || []); }
    terminate() { if (this._over) return; this._over = true; live.delete(this); try { this._port.close(); } catch (_) {} try { mw && mw.postMessage({ t: 'end', sid: this.sid }); } catch (_) {} }
    _fail(why) {
      if (this._over) return;
      const ev = new ErrorEvent('error', { message: String(why || 'the Linux machine stopped') }); this.dispatchEvent(ev); if (typeof this.onerror === 'function') this.onerror.call(this, ev);
    }
  }
  // walios's kernel worker url: the one the host asked for, else next to this folder (/walios/penguin/kernel/ -> /walios/kernel/wali-worker.js)
  const walios = () => new URL('../../../kernel/wali-worker.js', P.base || new URL('/walios/penguin/release/kernel/', g.location.href).href).href;
  P.kernel = (url) => new Kernel(url);
  P.boot = () => machineWorker().postMessage({ t: 'boot', url: walios() });
  P.mem = (list) => new Promise((r) => { const id = ++n; asks.set(id, r); machineWorker().postMessage({ t: 'mem', id, list: !!list }); });
  P.ctl = (argv, stdin) => new Promise((r) => { const id = ++n; asks.set(id, r); machineWorker().postMessage({ t: 'ctl', id, argv, stdin }); });   // tests, diagnosis
  P.patch = (o) => {
    const match = (o && o.match) || /\/wali-worker\.js(?:[?#]|$)/;
    if (g.Worker && g.Worker.__penguin) return;
    const W = function Worker(url, opts) { if (match.test(String(url))) return P.kernel(new URL(String(url), g.location.href).href); return new RealWorker(url, opts); };
    W.prototype = RealWorker.prototype; W.__penguin = true; g.Worker = W;
    if (!o || o.boot !== false) P.boot();   // Linux boots now, not at the first command (~0.6 s); patch({ boot: false }): at the first command
  };
})(self);
