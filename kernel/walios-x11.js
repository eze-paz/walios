// walios-x11.js — a small X11 client that shows a walios X server on a canvas.
//
// An X server in walios (Xvfb, from the farm's xorg-server package) listens on the guest's
// loopback 127.0.0.1:6000+N. The kernel hands the page a connection to it as a MessagePort
// (wali-worker.js 'tcp-open'); this speaks the X11 wire protocol over that port:
//   - picture: the DAMAGE extension says which part of the root window changed; GetImage
//     (ZPixmap) reads just that rectangle and it is painted into the canvas. No polling.
//   - input:   the XTEST extension injects pointer motion, buttons, wheel and keys, as if
//     they came from the server's own devices (keys are mapped keysym -> keycode through
//     the server's keyboard map).
// Nothing here is walios-specific beyond the transport: { postMessage({t:'data', b}),
// onmessage <- {t:'data'|'eof'|'refused'|'open'} }.
//
// CLASSIC script. WaliosX11.attach(port, canvas, opts) -> session
//   session: { ready: Promise<{width,height,vendor}>, close(), stats, onclose }
(function (root) {
  'use strict';

  // Browser KeyboardEvent.key -> X keysym, for the keys that are not one printable character.
  const NAMED = {
    Backspace: 0xff08, Tab: 0xff09, Enter: 0xff0d, Escape: 0xff1b, Delete: 0xffff,
    Home: 0xff50, ArrowLeft: 0xff51, ArrowUp: 0xff52, ArrowRight: 0xff53, ArrowDown: 0xff54,
    PageUp: 0xff55, PageDown: 0xff56, End: 0xff57, Insert: 0xff63, CapsLock: 0xffe5,
    Shift: 0xffe1, Control: 0xffe3, Alt: 0xffe9, Meta: 0xffe7, AltGraph: 0xfe03, ContextMenu: 0xff67,
    NumLock: 0xff7f, ScrollLock: 0xff14, Pause: 0xff13, PrintScreen: 0xff61,
  };
  for (let i = 1; i <= 12; i++) NAMED['F' + i] = 0xffbe + i - 1;
  const RIGHT = { Shift: 0xffe2, Control: 0xffe4, Alt: 0xffea, Meta: 0xffe8 };
  function keysymOf(e) {
    if (e.key && [...e.key].length === 1) {
      const cp = e.key.codePointAt(0);
      return cp < 0x100 ? cp : 0x01000000 + cp;
    }
    if (e.location === 2 && RIGHT[e.key]) return RIGHT[e.key];
    return NAMED[e.key] || 0;
  }

  function attach(port, canvas, opts) {
    opts = opts || {};
    const ctx2d = canvas.getContext('2d');
    const te = new TextEncoder();
    let buf = new Uint8Array(0);         // received, not yet parsed
    let seq = 0;                         // sequence number of the last request sent
    const pending = new Map();           // seq -> { resolve, reject } for requests with replies
    const evHandlers = [];               // (u8 event) => void
    let closed = false;
    const stats = { frames: 0, bytesIn: 0, pixels: 0, damage: 0, inputs: 0, fbuf: false };
    let readyResolve, readyReject;
    const ready = new Promise((res, rej) => { readyResolve = res; readyReject = rej; });
    const session = { ready, stats, close, onclose: null, info: null };

    // ---- transport ----
    function send(bytes) { if (closed) return; const b = bytes.slice().buffer; port.postMessage({ t: 'data', b }, [b]); }
    port.onmessage = (ev) => {
      const d = ev.data || {};
      if (d.t === 'data') { const u = new Uint8Array(d.b); stats.bytesIn += u.length; feed(u); }
      else if (d.t === 'refused') shut(new Error(d.why || 'connection refused'));
      else if (d.t === 'eof') shut(new Error('the X server closed the connection'));
      else if (d.t === 'starting' && opts.onstarting) { try { opts.onstarting(); } catch (_) {} }   // the kernel is starting the server (autostart)
    };
    if (port.start) port.start();
    function shut(err) {
      if (closed) return; closed = true;
      for (const p of pending.values()) p.reject(err);
      pending.clear();
      readyReject(err);
      try { port.postMessage({ t: 'close' }); } catch (_) {}
      try { port.close(); } catch (_) {}
      detachInput();
      if (session.onclose) { try { session.onclose(err); } catch (_) {} }
    }
    function close() { shut(new Error('closed')); }

    // ---- wire format (we ask for little-endian, 'l') ----
    const pad4 = (n) => (n + 3) & ~3;
    function req(bytes, wantReply) {
      seq = (seq + 1) & 0xffff;
      const s = seq;
      send(bytes);
      if (!wantReply) return null;
      return new Promise((resolve, reject) => pending.set(s, { resolve, reject }));
    }
    function mk(len4) { const b = new Uint8Array(len4 * 4); return { b, v: new DataView(b.buffer) }; }

    let setupDone = false, setupResolve;
    const setupP = new Promise((r) => { setupResolve = r; });
    function feed(u) {
      if (buf.length) { const n = new Uint8Array(buf.length + u.length); n.set(buf); n.set(u, buf.length); buf = n; } else buf = u;
      for (;;) {
        if (!setupDone) {
          if (buf.length < 8) return;
          const extra = new DataView(buf.buffer, buf.byteOffset).getUint16(6, true);
          const total = 8 + extra * 4; if (buf.length < total) return;
          const m = buf.slice(0, total); buf = buf.subarray(total); setupDone = true; setupResolve(m); continue;
        }
        if (buf.length < 32) return;
        const dv = new DataView(buf.buffer, buf.byteOffset);
        const type = buf[0];
        const total = type === 1 ? 32 + dv.getUint32(4, true) * 4 : 32;
        if (buf.length < total) return;
        const m = buf.slice(0, total); buf = buf.subarray(total);
        const mdv = new DataView(m.buffer);
        if (type === 1 || type === 0) {
          const s = mdv.getUint16(2, true), p = pending.get(s);
          // replies arrive in request order: anything older than this one without a reply was a no-reply request
          if (p) { pending.delete(s); if (type === 1) p.resolve(m); else p.reject(new Error('X error ' + m[1] + ' (request ' + m[10] + '.' + mdv.getUint16(8, true) + ')')); }
          else if (type === 0 && opts.log) opts.log('X error ' + m[1] + ' major ' + m[10] + ' minor ' + mdv.getUint16(8, true));
        } else for (const h of evHandlers) h(m, mdv);
      }
    }

    // ---- requests ----
    function queryExtension(name) {
      const n = te.encode(name), { b, v } = mk(2 + pad4(n.length) / 4);
      b[0] = 98; v.setUint16(2, b.length / 4, true); v.setUint16(4, n.length, true); b.set(n, 8);
      return req(b, true).then((r) => ({ present: !!r[8], major: r[9], event: r[10], error: r[11] }));
    }
    function getKeyboardMapping(first, count) {
      const { b, v } = mk(2); b[0] = 101; v.setUint16(2, 2, true); b[4] = first; b[5] = count;
      return req(b, true).then((r) => { const per = r[1], dv = new DataView(r.buffer), syms = [];
        for (let i = 0; i < count * per; i++) syms.push(dv.getUint32(32 + i * 4, true));
        return { per, syms }; });
    }
    function getImage(drawable, x, y, w, h) {
      const { b, v } = mk(5); b[0] = 73; b[1] = 2; v.setUint16(2, 5, true); v.setUint32(4, drawable, true);
      v.setInt16(8, x, true); v.setInt16(10, y, true); v.setUint16(12, w, true); v.setUint16(14, h, true); v.setUint32(16, 0xffffffff, true);
      return req(b, true);
    }

    // ---- input (XTEST FakeInput) ----
    let xtest = 0, rootWin = 0, W = 0, H = 0;
    function fake(type, detail, x, y) {
      if (!xtest || closed) return;
      const { b, v } = mk(9); b[0] = xtest; b[1] = 2; v.setUint16(2, 9, true);
      b[4] = type; b[5] = detail; v.setUint32(8, 0, true); v.setUint32(12, type === 6 ? rootWin : 0, true);
      v.setInt16(24, x | 0, true); v.setInt16(26, y | 0, true);
      req(b, false); stats.inputs++;
      if (type === 6) findPointer();
    }
    const symToKey = new Map();          // keysym -> { code, shift }
    let shiftCode = 0;
    const down = new Map();              // KeyboardEvent.code -> { code, wrapped }
    let xShift = false;
    function pos(e) { const r = canvas.getBoundingClientRect(); return [Math.round((e.clientX - r.left) * W / r.width), Math.round((e.clientY - r.top) * H / r.height)]; }
    const onMove = (e) => { const [x, y] = pos(e); fake(6, 0, x, y); };
    const onDown = (e) => { e.preventDefault(); try { canvas.focus({ preventScroll: true }); } catch (_) {} const [x, y] = pos(e); fake(6, 0, x, y); fake(4, [1, 2, 3][e.button] || 1); };
    const onUp = (e) => { e.preventDefault(); const [x, y] = pos(e); fake(6, 0, x, y); fake(5, [1, 2, 3][e.button] || 1); };
    const onWheel = (e) => { e.preventDefault(); const b = e.deltaY < 0 ? 4 : e.deltaY > 0 ? 5 : e.deltaX < 0 ? 6 : 7; fake(4, b); fake(5, b); };
    const onCtx = (e) => e.preventDefault();
    const onKeyDown = (e) => {
      const sym = keysymOf(e), k = sym && symToKey.get(sym);
      if (!k) return;
      e.preventDefault();
      if (down.has(e.code) && !e.repeat) return;
      const wrap = k.shift && !xShift && shiftCode;
      if (wrap) fake(2, shiftCode);
      fake(2, k.code);
      if (sym === 0xffe1 || sym === 0xffe2) xShift = true;
      down.set(e.code, { code: k.code, wrap });
      if (wrap) { fake(3, k.code); fake(3, shiftCode); down.delete(e.code); }   // a shifted char: a complete stroke
    };
    const onKeyUp = (e) => {
      const d = down.get(e.code); if (!d) return;
      e.preventDefault(); down.delete(e.code);
      fake(3, d.code);
      if (d.code === shiftCode || (symToKey.get(0xffe2) || {}).code === d.code) xShift = false;
    };
    const onBlur = () => { for (const d of down.values()) fake(3, d.code); down.clear(); xShift = false; };
    function attachInput() {
      if (opts.input === false) return;
      canvas.tabIndex = 0;
      canvas.addEventListener('mousemove', onMove); canvas.addEventListener('mousedown', onDown);
      canvas.addEventListener('mouseup', onUp); canvas.addEventListener('wheel', onWheel, { passive: false });
      canvas.addEventListener('contextmenu', onCtx); canvas.addEventListener('keydown', onKeyDown);
      canvas.addEventListener('keyup', onKeyUp); canvas.addEventListener('blur', onBlur);
    }
    function detachInput() {
      canvas.removeEventListener('mousemove', onMove); canvas.removeEventListener('mousedown', onDown);
      canvas.removeEventListener('mouseup', onUp); canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onCtx); canvas.removeEventListener('keydown', onKeyDown);
      canvas.removeEventListener('keyup', onKeyUp); canvas.removeEventListener('blur', onBlur);
    }

    // ---- picture ----
    let fmt = null;                      // { bpp, rs, gs, bs, rm, gm, bm, msb }
    let dirty = null, frameQueued = false, inFlight = false, damageId = 0, damageMajor = 0;
    let fb = null;                       // live Xvfb -fbdir mmap (see fbPaint): read instead of GetImage
    const shiftOf = (m) => { let s = 0; while (m && !(m & 1)) { m >>>= 1; s++; } return s; };
    function addDirty(x, y, w, h) {
      if (w <= 0 || h <= 0) return;
      if (!dirty) dirty = { x0: x, y0: y, x1: x + w, y1: y + h };
      else { dirty.x0 = Math.min(dirty.x0, x); dirty.y0 = Math.min(dirty.y0, y); dirty.x1 = Math.max(dirty.x1, x + w); dirty.y1 = Math.max(dirty.y1, y + h); }
      queueFrame();
    }
    // Clears the damage reported so far: the next change is a new event.
    function repair() { if (!damageId) return; const { b, v } = mk(4); b[0] = damageMajor; b[1] = 3; v.setUint16(2, 4, true); v.setUint32(4, damageId, true); req(b, false); }
    function sync() { const { b, v } = mk(1); b[0] = 43; v.setUint16(2, 1, true); return req(b, true); }   // GetInputFocus: answered once all sent before it is done
    function queueFrame() {
      if (fb) { fbFrames(); return; }
      if (frameQueued || inFlight || closed) return;
      frameQueued = true;
      (root.requestAnimationFrame && opts.raf !== false ? root.requestAnimationFrame : (f) => setTimeout(f, 16))(frame);
    }
    async function frame() {
      frameQueued = false;
      if (!dirty || closed) return;
      const x0 = Math.max(0, dirty.x0), y0 = Math.max(0, dirty.y0), x1 = Math.min(W, dirty.x1), y1 = Math.min(H, dirty.y1);
      dirty = null;
      if (x1 <= x0 || y1 <= y0) return;
      inFlight = true;
      try {
        // Repair first, then read: damage that lands after this arrives as a new event.
        repair();
        const r = await getImage(rootWin, x0, y0, x1 - x0, y1 - y0);
        paint(r, x0, y0, x1 - x0, y1 - y0);
      } catch (e) { if (!closed && opts.log) opts.log('frame: ' + e.message); }
      inFlight = false;
      if (dirty) queueFrame();
    }
    function paint(r, x, y, w, h) {
      const data = new DataView(r.buffer, 32), bpl = r.length > 32 ? (r.length - 32) / h : 0;
      const img = ctx2d.createImageData(w, h), px = img.data;
      const { bpp, rm, gm, bm, rs, gs, bs, msb } = fmt;
      for (let j = 0; j < h; j++) {
        let o = j * bpl, d = j * w * 4;
        for (let i = 0; i < w; i++, d += 4) {
          let p;
          if (bpp === 32) { p = data.getUint32(o, !msb); o += 4; }
          else if (bpp === 16) { p = data.getUint16(o, !msb); o += 2; }
          else { p = data.getUint8(o); o += 1; }
          px[d] = (p & rm) >>> rs; px[d + 1] = (p & gm) >>> gs; px[d + 2] = (p & bm) >>> bs; px[d + 3] = 255;
        }
      }
      ctx2d.putImageData(img, x, y);
      stats.frames++; stats.pixels += w * h;
      if (opts.onframe) { try { opts.onframe({ x, y, w, h }); } catch (_) {} }
    }

    // ---- zero-copy framebuffer (walios 'fbuf-open') ----
    // On a second port the kernel hands over the SharedArrayBuffer Xvfb mmap'ed from its
    // -fbdir file (wali-worker.js fbMaps): the page reads live pixels straight out of the
    // server's memory, no GetImage round trips. The mmap starts with a big-endian XWD header
    // (Xvfb writes it: hw/vfb vfbWriteXWDFileHeader): width, height, bpp, stride and the
    // colormap size (field 19 -- field 18 is colormap_entries, which Xvfb never writes) say
    // where the pixels start. DAMAGE says which part to paint: a still screen costs nothing.
    // The server reports a change inside damage it has already reported only after a repair, so
    // the last paint of a round comes after the repair is done (sync): a change made between an
    // earlier paint and the repair would be neither painted nor reported.
    async function fbFrames() {
      if (inFlight || closed) return;
      inFlight = true;
      try {
        while (dirty && !closed) {
          const d = dirty; dirty = null;
          let repaired = false, last;
          repair(); sync().then(() => { repaired = true; }, () => { repaired = true; });
          do { last = repaired; fbPaint(d.x0, d.y0, d.x1, d.y1); if (!last || dirty) await new Promise((f) => setTimeout(f, 16)); } while (!last && !closed);
          findPointer();
        }
      } catch (e) { if (!closed && opts.log) opts.log('frame: ' + e.message); }
      inFlight = false;
    }
    // The screen's pixels in [x0,x1) x [y0,y1) as canvas RGBA words, into out.
    function fbRead(x0, y0, x1, y1, out) {
      const { u32, u8, off, stride, bpp } = fb;
      let d = 0;
      for (let y = y0; y < y1; y++) {
        if (bpp === 32) for (let x = x0, o = (off + y * stride) / 4 + x0; x < x1; x++) { const v = u32[o++]; out[d++] = 0xff000000 | ((v & 0xff) << 16) | (v & 0xff00) | ((v >>> 16) & 0xff); }
        else for (let x = x0, o = off + y * stride + x0 * 3; x < x1; x++, o += 3) out[d++] = 0xff000000 | (u8[o] << 16) | (u8[o + 1] << 8) | u8[o + 2];
      }
    }
    function fbPaint(x0, y0, x1, y1) {
      x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(W, x1); y1 = Math.min(H, y1);
      const w = x1 - x0, h = y1 - y0;
      if (!fb || closed || w <= 0 || h <= 0) return;
      const img = ctx2d.createImageData(w, h), px = new Uint32Array(img.data.buffer);
      fbRead(x0, y0, x1, y1, px);
      for (let j = 0; j < h; j++) fb.shown.set(px.subarray(j * w, j * w + w), (y0 + j) * W + x0);
      ctx2d.putImageData(img, x0, y0);
      stats.frames++; stats.pixels += w * h; stats.fbuf = true;
      if (opts.onframe) { try { opts.onframe({ x: x0, y: y0, w, h }); } catch (_) {} }
    }
    // The server draws the mouse pointer into the screen without reporting damage. So the small
    // area around it is compared with what the canvas shows; when it differs the pointer moved,
    // changed shape or was drawn again, and the server is asked where it is now.
    const NEAR = 64;                     // pixels to each side: larger than any pointer image
    const around = new Uint32Array(4 * NEAR * NEAR);
    let ptr = null, finding = false;
    function checkPointer() {
      if (!ptr) return false;
      const x0 = Math.max(0, ptr.x - NEAR), y0 = Math.max(0, ptr.y - NEAR), x1 = Math.min(W, ptr.x + NEAR), y1 = Math.min(H, ptr.y + NEAR);
      fbRead(x0, y0, x1, y1, around);
      for (let y = y0, d = 0; y < y1; y++) for (let x = x0, o = y * W + x0; x < x1; x++) if (around[d++] !== fb.shown[o++]) { fbPaint(x0, y0, x1, y1); return true; }
      return false;
    }
    async function findPointer() {
      if (!fb || finding || closed) return;
      finding = true;
      try {
        for (;;) {                       // until it is where it was when that place was last painted
          const { b, v } = mk(2); b[0] = 38; v.setUint16(2, 2, true); v.setUint32(4, rootWin, true);   // QueryPointer
          const a = new DataView((await req(b, true)).buffer), x = a.getInt16(16, true), y = a.getInt16(18, true);
          checkPointer();
          if (ptr && ptr.x === x && ptr.y === y) break;
          ptr = { x, y }; checkPointer();
        }
      } catch (_) {}
      finding = false;
    }
    function fbStart(fp) {
      if (!fp || typeof SharedArrayBuffer === 'undefined') return;
      fp.onmessage = (ev) => {
        const d = ev.data || {};
        if (d.t === 'fbuf' && d.buf && !fb) {
          try {
            const dv = new DataView(d.buf, d.base);
            const hs = dv.getUint32(0, false);
            const w = dv.getUint32(16, false), h = dv.getUint32(20, false);          // fields 4, 5
            const bpp = dv.getUint32(44, false), stride = dv.getUint32(48, false), ncolors = dv.getUint32(76, false);   // fields 11, 12, 19
            if (w !== W || h !== H || (bpp !== 32 && bpp !== 24) || hs < 100) {
              let hex = '';
              for (let f = 0; f < 25; f++) hex += f + ':' + dv.getUint32(f * 4, false).toString(16) + '/' + dv.getUint32(f * 4, true).toString(16) + ' ';
              throw new Error('unexpected screen ' + w + 'x' + h + 'x' + bpp + ' from ' + d.path + ' base ' + d.base + ': ' + hex);
            }
            fb = { u8: new Uint8Array(d.buf), u32: new Uint32Array(d.buf), off: d.base + hs + ncolors * 12, stride, w, h, bpp, shown: new Uint32Array(W * H) };
            addDirty(0, 0, W, H); findPointer();
            const t = setInterval(() => { if (closed) clearInterval(t); else if (!damageId) fbPaint(0, 0, W, H); else if (checkPointer()) findPointer(); }, opts.fbufMs || 16);
            if (session.info) session.info.fbuf = true;
            if (opts.log) opts.log('zero-copy framebuffer: ' + d.path);
            if (opts.onfbuf) { try { opts.onfbuf(true); } catch (_) {} }
          } catch (e) { if (opts.log) opts.log('fbuf: ' + e.message); }
        } else if (d.ok === false && opts.onfbuf) { try { opts.onfbuf(false, d.why); } catch (_) {} }
      };
      if (fp.start) fp.start();
    }

    // ---- connection setup ----
    (async () => {
      // byte-order 'l', protocol 11.0, no authorization (walios' Xvfb runs with -ac)
      send(new Uint8Array([0x6c, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
      const s = await setupP, dv = new DataView(s.buffer);
      if (s[0] !== 1) { const why = new TextDecoder().decode(s.subarray(8, 8 + s[1])); throw new Error('X server refused the connection: ' + why); }
      const ridBase = dv.getUint32(12, true), ridMask = dv.getUint32(16, true), vlen = dv.getUint16(24, true);
      const nformats = s[29], imgMsb = s[30] === 1, minKc = s[34], maxKc = s[35];
      const vendor = new TextDecoder().decode(s.subarray(40, 40 + vlen));
      const formats = new Map();
      let off = 40 + pad4(vlen);
      for (let i = 0; i < nformats; i++, off += 8) formats.set(s[off], s[off + 1]);   // depth -> bits per pixel
      rootWin = dv.getUint32(off, true); W = dv.getUint16(off + 20, true); H = dv.getUint16(off + 22, true);
      const rootVisual = dv.getUint32(off + 32, true), rootDepth = s[off + 38], ndepths = s[off + 39];
      let p = off + 40, vis = null;
      for (let i = 0; i < ndepths; i++) {
        const nv = dv.getUint16(p + 2, true); p += 8;
        for (let j = 0; j < nv; j++, p += 24) if (dv.getUint32(p, true) === rootVisual) vis = { rm: dv.getUint32(p + 8, true), gm: dv.getUint32(p + 12, true), bm: dv.getUint32(p + 16, true) };
      }
      if (!vis || !vis.rm) throw new Error('the root visual is not TrueColor (depth ' + rootDepth + ')');
      const bpp = formats.get(rootDepth) || 32;
      fmt = { bpp, msb: imgMsb, ...vis, rs: shiftOf(vis.rm), gs: shiftOf(vis.gm), bs: shiftOf(vis.bm) };
      let nextId = 0; const newId = () => ridBase | ((++nextId) & ridMask);
      canvas.width = W; canvas.height = H;

      const [dmg, xt] = await Promise.all([queryExtension('DAMAGE'), queryExtension('XTEST')]);
      if (xt.present) {
        xtest = xt.major;
        const { b, v } = mk(2); b[0] = xtest; b[1] = 0; v.setUint16(2, 2, true); b[4] = 2; v.setUint16(6, 2, true); await req(b, true);
        const km = await getKeyboardMapping(minKc, maxKc - minKc + 1);
        for (let kc = minKc; kc <= maxKc; kc++) for (let c = 0; c < Math.min(km.per, 2); c++) {
          const sym = km.syms[(kc - minKc) * km.per + c];
          if (sym && !symToKey.has(sym)) symToKey.set(sym, { code: kc, shift: c === 1 });
        }
        // a letter's uppercase is usually only implied (column 1 empty): Shift + its lowercase key
        for (let ch = 0x41; ch <= 0x5a; ch++) if (!symToKey.has(ch) && symToKey.has(ch + 32)) symToKey.set(ch, { code: symToKey.get(ch + 32).code, shift: true });
        shiftCode = (symToKey.get(0xffe1) || {}).code || 0;
        attachInput();
      }
      if (dmg.present) {
        damageMajor = dmg.major;
        { const { b, v } = mk(3); b[0] = damageMajor; b[1] = 0; v.setUint16(2, 3, true); v.setUint32(4, 1, true); v.setUint32(8, 1, true); await req(b, true); }
        damageId = newId();
        const { b, v } = mk(4); b[0] = damageMajor; b[1] = 1; v.setUint16(2, 4, true); v.setUint32(4, damageId, true); v.setUint32(8, rootWin, true); b[12] = 2;  // BoundingBox
        req(b, false);
        evHandlers.push((m, mdv) => {
          if ((m[0] & 0x7f) !== dmg.event) return;
          stats.damage++;
          addDirty(mdv.getInt16(16, true), mdv.getInt16(18, true), mdv.getUint16(20, true), mdv.getUint16(22, true));
        });
      } else if (opts.log) opts.log('no DAMAGE extension: refreshing the whole screen twice a second');
      addDirty(0, 0, W, H);   // the first full picture
      if (!dmg.present) { const t = setInterval(() => { if (closed || fb) clearInterval(t); else addDirty(0, 0, W, H); }, 500); }
      session.info = { width: W, height: H, vendor, release: dv.getUint32(8, true), damage: dmg.present, xtest: xt.present };
      fbStart(opts.fbufPort);
      readyResolve(session.info);
      // A kernel that goes away (idle-reaped, walios restarted) never says so on the port:
      // a cheap round trip (GetInputFocus) every few seconds notices.
      let pingAt = 0;
      const pinger = setInterval(() => {
        if (closed) { clearInterval(pinger); return; }
        if (pingAt) { if (Date.now() - pingAt > (opts.pingTimeout || 20000)) { clearInterval(pinger); shut(new Error('the X server stopped answering')); } return; }
        pingAt = Date.now();
        sync().then(() => { pingAt = 0; }, () => {});
      }, 3000);
    })().catch(shut);

    // tests: how many pixels of the canvas differ from the server's own screen, and where
    session.stale = () => { if (!fb) return null; const c = ctx2d.getImageData(0, 0, W, H).data, B = fb.bpp >> 3; let n = 0, x0 = W, y0 = H, x1 = 0, y1 = 0;
      for (let y = 0, d = 0; y < H; y++) for (let x = 0, o = fb.off + y * fb.stride; x < W; x++, o += B, d += 4) if (c[d] !== fb.u8[o + 2] || c[d + 1] !== fb.u8[o + 1] || c[d + 2] !== fb.u8[o]) { n++; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
      return { n, x0, y0, x1, y1 }; };
    session.fake = fake;            // tests: inject input without a real mouse
    session.keysym = (sym) => symToKey.get(sym);
    return session;
  }

  root.WaliosX11 = { attach, keysymOf };
})(typeof self !== 'undefined' ? self : this);
