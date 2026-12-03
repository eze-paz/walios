'use strict';
// internalBinding('fs_event_wrap'): node's FSEvent handle (src/fs_event_wrap.cc) over libuv's
// Linux uv_fs_event (src/unix/linux.c), which is inotify: ONE inotify fd per loop, an
// inotify_add_watch per watched path with libuv's mask, and per event
//   - UV_CHANGE for IN_ATTRIB/IN_MODIFY, UV_RENAME for anything else (both can be set; node
//     reports 'rename' then);
//   - the file name: the event's own name (an entry of a watched directory), else the base
//     name of the watched path.
// libuv reads the fd when the loop polls it; here a platform timer reads it (nonblocking)
// while any watch is live, and each event reaches the handle through the loop, as a libuv
// callback would. Recursive watching on Linux is node's JS (internal/fs/recursive_watch), on
// top of these non-recursive handles.

const IN_MODIFY = 0x2, IN_ATTRIB = 0x4, IN_MOVED_FROM = 0x40, IN_MOVED_TO = 0x80, IN_CREATE = 0x100,
  IN_DELETE = 0x200, IN_DELETE_SELF = 0x400, IN_MOVE_SELF = 0x800;
const UV_MASK = IN_ATTRIB | IN_CREATE | IN_MODIFY | IN_DELETE | IN_DELETE_SELF | IN_MOVE_SELF | IN_MOVED_FROM | IN_MOVED_TO;
const UV_RENAME = 1, UV_CHANGE = 2;
const IN_NONBLOCK = 0x800, IN_CLOEXEC = 0x80000;
const POLL_MS = 10;

function makeFsEventWrap(realm, vfs) {
  const sys = vfs && vfs.sys, mem = vfs && vfs.mem;
  const can = !!(sys && mem && sys.inotify_init1 && sys.inotify_add_watch);
  const PT = () => globalThis.__waliosPlatformTimers || globalThis;
  const td = new TextDecoder();
  let ifd = -1, timer = null;
  const byWd = new Map();                 // wd -> Set of FSEvent handles

  const deliver = (f) => { if (realm.loop) realm.loop.complete(f); else queueMicrotask(f); };
  const schedule = () => { if (timer === null && byWd.size) timer = PT().setTimeout(pump, POLL_MS); };

  function pump() {
    timer = null;
    if (ifd < 0) return;
    for (;;) {
      let data = null;
      const buf = mem.alloc(8192);
      try {
        const n = Number(sys.read(ifd, buf, 8192));
        if (n > 0) data = mem.u8().slice(buf, buf + n);
      } finally { mem.reset(); }
      if (!data) break;
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      for (let o = 0; o + 16 <= data.length;) {
        const wd = dv.getInt32(o, true), mask = dv.getUint32(o + 4, true), len = dv.getUint32(o + 12, true);
        let name = null;
        if (len) { let e = o + 16; while (e < o + 16 + len && data[e] !== 0) e++; name = td.decode(data.subarray(o + 16, e)); }
        o += 16 + len;
        const set = byWd.get(wd);
        if (!set) continue;                   // stale: no watcher left (libuv skips it too)
        let ev = 0;
        if (mask & (IN_ATTRIB | IN_MODIFY)) ev |= UV_CHANGE;
        if (mask & ~(IN_ATTRIB | IN_MODIFY)) ev |= UV_RENAME;
        for (const h of [...set]) h._event(ev, name !== null ? name : h._base);
      }
    }
    schedule();
  }

  class FSEvent {
    constructor() {
      this.onchange = null; this._wd = -1; this._ref = true; this._held = false; this._closed = false;
      this._base = ''; this._enc = 'utf8'; this._init = false;
    }
    get initialized() { return this._init; }
    _hold() {
      const want = this._ref && this._init && !this._closed;
      if (want && !this._held) { this._held = true; if (realm.pending) realm.pending.n++; }
      else if (!want && this._held) { this._held = false; if (realm.pending) realm.pending.n--; }
    }
    _event(ev, name) {
      const type = (ev & UV_RENAME) ? 'rename' : 'change';
      let fname = name;
      if (fname !== null && fname !== undefined && this._enc !== 'utf8' && this._enc !== 'utf-8' && realm.Buffer) {
        fname = this._enc === 'buffer' ? realm.Buffer.from(fname) : realm.Buffer.from(fname).toString(this._enc);
      }
      deliver(() => { if (!this._closed && typeof this.onchange === 'function') this.onchange(0, type, fname); });
    }
    // start(path, persistent, recursive, encoding) -> 0 | uv errno
    start(path, persistent, recursive, encoding) {
      if (this._init) return 0;
      if (!can) return -38;                                   // ENOSYS: no kernel inotify here
      const p = String(path);
      if (ifd < 0) {
        const r = Number(sys.inotify_init1(IN_NONBLOCK | IN_CLOEXEC));
        if (r < 0) return r;
        ifd = r;
      }
      const pp = mem.cstr(p);
      let wd;
      try { wd = Number(sys.inotify_add_watch(ifd, pp, UV_MASK)); } finally { mem.reset(); }
      if (wd < 0) return wd;
      this._wd = wd; this._init = true;
      this._enc = encoding ? String(encoding).toLowerCase() : 'utf8';
      const q = p.replace(/\/+$/, '');
      this._base = q.slice(q.lastIndexOf('/') + 1) || q;
      let set = byWd.get(wd);
      if (!set) byWd.set(wd, set = new Set());
      set.add(this);
      if (!persistent) this._ref = false;
      this._hold();
      schedule();
      return 0;
    }
    close(cb) {
      if (this._closed) return;
      this._closed = true;
      if (this._init) {
        const set = byWd.get(this._wd);
        if (set) {
          set.delete(this);
          if (!set.size) { byWd.delete(this._wd); try { sys.inotify_rm_watch(ifd, this._wd); } catch (_) {} }
        }
      }
      if (!byWd.size && timer !== null) { PT().clearTimeout(timer); timer = null; }
      this._init = false;
      this._hold();
      if (typeof cb === 'function') deliver(cb);
      else if (typeof this.onclose === 'function') deliver(() => this.onclose());
    }
    ref() { this._ref = true; this._hold(); }
    unref() { this._ref = false; this._hold(); }
    hasRef() { return this._ref && this._init && !this._closed; }
    getAsyncId() { return this._asyncId || (this._asyncId = 7000 + Math.floor(Math.random() * 1e6)); }
    getProviderType() { return 9; }
  }
  return { FSEvent };
}

module.exports = { makeFsEventWrap };
