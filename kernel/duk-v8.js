// duk-v8.js -- the Duktape C API on the host's V8, for NetSurf in walios.
//
// NetSurf's JS bindings (content/handlers/javascript/duktape) talk to Duktape through its
// C API: a value stack per thread, duk_push_*, duk_get_prop, duk_pcall, ... Its farm build
// links build/workarounds/aports/community/netsurf/duk-v8.c instead of duktape.c, which turns every
// one of those calls into an import from the wasm module "duk". The process worker
// (wali-proc-worker.js) answers that module with the object dukV8() returns, so a page's
// scripts are compiled and run by this worker's own V8 -- JIT and all -- instead of by an
// interpreter compiled to wasm.
//
// How the pieces map:
//   duk_context      a small integer; ctxs[n] = { stack, base, thisv, heap, win }
//   value stack      a JS array; indices are relative to the current call's frame (base)
//   C function       a JS function that pushes a frame (this + args) and calls the C
//                    function through the module's __indirect_function_table
//   duk_pcall        try/catch here; the JS exception unwinds the wasm frames between
//   pointer          a DukPtr (duk_push_pointer), its own type, 'ptr:N' as a property key
//   hidden symbol    a key starting with byte 0x80-0xFF ("\xFF\xFFNETSURF_...") -> a Symbol
//   global object    a page's Window, whose properties are mirrored onto this worker's
//                    globalThis while that page runs (a worker has no second realm)
//
// Exceptions unwind wasm frames without running C epilogues, so every catch here puts the
// module's __stack_pointer back where it was when the guarded call began.
'use strict';
(function () {
  const G = globalThis;
  const DT_NONE = 0, DT_UNDEFINED = 1, DT_NULL = 2, DT_BOOLEAN = 3, DT_NUMBER = 4, DT_STRING = 5,
    DT_OBJECT = 6, DT_BUFFER = 7, DT_POINTER = 8;
  const C_EVAL = 1 << 3, C_FUNCTION = 1 << 4, C_STRICT = 1 << 5, C_SAFE = 1 << 7;
  const DP_W = 1, DP_E = 2, DP_C = 4, DP_HAVE_W = 8, DP_HAVE_E = 16, DP_HAVE_C = 32,
    DP_HAVE_VALUE = 64, DP_HAVE_GETTER = 128, DP_HAVE_SETTER = 256;
  const INT_MIN = -2147483648;
  const ERRS = [Error, Error, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError];
  const { defineProperty, getOwnPropertyDescriptor, getPrototypeOf, setPrototypeOf } = Object;
  const ownKeys = Reflect.ownKeys, indirectEval = G.eval;

  class DukPtr { constructor(p) { this.p = p; } toString() { return 'ptr:' + this.p; } }
  class DukThread { constructor(c) { this.c = c; } }
  class DukBuf { constructor(p, n) { this.p = p; this.n = n; } }

  G.dukV8 = function dukV8(getExports, getMemory, log) {
    // a script error a page caught nothing of, for the desktop log (NetSurf prints its own to stderr)
    const report = (where, e) => { if (log) try { log('[duk-v8] ' + where + ': ' + String((e && e.stack) || e).split('\n').slice(0, 4).join(' | ')); } catch (_) {} };
    const td = new TextDecoder(), te = new TextEncoder();
    let u8 = null;
    const mem = () => { const b = getMemory().buffer; if (!u8 || u8.buffer !== b) u8 = new Uint8Array(b); return u8; };
    // (a binary linked without -Wl,--export=__stack_pointer: nothing to restore, and each JS
    // exception that unwinds C frames leaks those frames' stack)
    const noSP = { value: 0 };
    const SP = () => getExports().__stack_pointer || noSP;

    // ---- strings ----------------------------------------------------------------------
    function dec(p, n) {
      p >>>= 0;
      const m = mem();
      if (n < 0) { let e = p; while (m[e]) e++; n = e - p; }
      if (n > 48) return td.decode(m.slice(p, p + n));
      let s = '';
      for (let i = 0; i < n; i++) { const c = m[p + i]; if (c >= 0x80) return td.decode(m.slice(p, p + n)); s += String.fromCharCode(c); }
      return s;
    }
    const syms = new Map();
    function hidden(p, n) {                         // raw bytes from p (n < 0: to the NUL) -> Symbol
      p >>>= 0;
      const m = mem();
      let s = ''; for (let e = p; n < 0 ? m[e] : e < p + n; e++) s += String.fromCharCode(m[e]);
      let k = syms.get(s); if (!k) syms.set(s, (k = Symbol(s.replace(/[\x80-\xff]/g, ''))));
      return k;
    }
    function key(p) {                               // a C property-name argument
      p >>>= 0;
      return mem()[p] < 0x80 ? dec(p, -1) : hidden(p, -1);
    }
    const nk = (v) => (v instanceof DukPtr ? 'ptr:' + v.p : v);   // a key from the stack
    let staged = null;
    function stage(s) { staged = te.encode(s); return staged.length; }
    function tostr(v) {
      if (typeof v === 'string') return v;
      if (v instanceof DukPtr) return 'ptr:' + v.p;
      if (v instanceof DukBuf) return '[object Buffer]';
      if (v instanceof DukThread) return '[object Thread]';
      return String(v);
    }

    // ---- contexts ---------------------------------------------------------------------
    const ctxs = [null];
    let heapN = 1;
    function newCtx(heap, win) { const c = { id: ctxs.length, stack: [], base: 0, thisv: undefined, heap, win }; ctxs.push(c); return c; }
    const C = (id) => { const c = ctxs[id]; if (!c) throw new Error('duk: no context ' + id); return c; };
    const active = [];
    const cur = (fallback) => (active.length ? ctxs[active[active.length - 1]] : fallback);

    function ai(c, idx) {                           // relative index -> absolute, or -1
      const t = c.stack.length - c.base, a = idx < 0 ? t + idx : idx;
      return a < 0 || a >= t ? -1 : c.base + a;
    }
    function at(c, idx) { const a = ai(c, idx); if (a < 0) throw new RangeError('invalid stack index ' + idx); return a; }
    const val = (c, idx) => { const a = ai(c, idx); return a < 0 ? undefined : c.stack[a]; };
    const get = (c, idx) => c.stack[at(c, idx)];
    function pop(c) { if (c.stack.length <= c.base) throw new RangeError('duk stack underflow'); return c.stack.pop(); }
    const push = (c, v) => { c.stack.push(v); return c.stack.length - 1 - c.base; };

    // ---- the page's global --------------------------------------------------------------
    // One realm per worker, so the Window a page runs against IS globalThis: its own and
    // inherited properties are copied onto globalThis while that page is the one running,
    // and whatever the page added is moved back onto its Window when another page's turn
    // comes. The worker's own properties (baseline) are never removed.
    const baseline = new Set(ownKeys(G));
    let installed = null;
    function uninstall() {
      const w = installed; installed = null;
      for (const k of ownKeys(G)) {
        if (baseline.has(k)) continue;
        const d = getOwnPropertyDescriptor(G, k);
        try { d.configurable = true; defineProperty(w, k, d); } catch (_) {}
        if (getOwnPropertyDescriptor(G, k).configurable) delete G[k];
        else if ('value' in d && d.writable) G[k] = undefined;
      }
    }
    function install(w) {
      if (installed === w) return;
      if (installed) uninstall();
      const seen = new Set();
      for (let o = w; o && o !== Object.prototype; o = getPrototypeOf(o)) {
        for (const k of ownKeys(o)) {
          if (k === 'constructor' || seen.has(k)) continue;
          seen.add(k);
          const d = getOwnPropertyDescriptor(o, k); d.configurable = true;
          try { defineProperty(G, k, d); } catch (_) {}
        }
      }
      installed = w;
    }
    function globalOf(c) { if (c.win) { install(c.win); return G; } return c.heap.global; }
    // A page must not be able to stop or talk past this process: the worker's own
    // postMessage/close were captured by wali-proc-worker.js before any page ran.
    G.postMessage = function postMessage() {};
    G.close = function close() {};

    // ---- calling C ----------------------------------------------------------------------
    // netsurf is built with --fpcast-emu: every table function takes 32 i64 and returns
    // i64. A plain build's functions take the declared i32 parameters.
    const fpLen = new Map();
    function wcall(fp, a, b) {
      const f = getExports().__indirect_function_table.get(fp);
      if (!f) throw new Error('duk: no function at table index ' + fp);
      let r;
      if (f.length > 2) {
        const args = new Array(f.length).fill(0n); args[0] = BigInt(a); if (b !== undefined) args[1] = BigInt(b);
        r = f(...args);
      } else r = b === undefined ? f(a) : f(a, b);
      return typeof r === 'bigint' ? Number(BigInt.asIntN(32, r)) : (r | 0);
    }
    const throwRc = (rc) => { throw new (ERRS[-rc] || Error)('error ' + -rc); };

    function cfunc(c0, fp, nargs) {
      return function dukCFunction(...args) {
        const c = cur(c0), len = c.stack.length, base = c.base, thisv = c.thisv;
        c.base = len; c.thisv = this;
        if (nargs < 0) for (const a of args) c.stack.push(a);
        else for (let i = 0; i < nargs; i++) c.stack.push(args[i]);
        const sp = SP().value;
        let rc, r;
        try { rc = wcall(fp, c.id); }
        catch (e) { SP().value = sp; c.stack.length = len; c.base = base; c.thisv = thisv; throw e; }
        if (rc > 0) r = c.stack.length > c.base ? c.stack[c.stack.length - 1] : undefined;
        c.stack.length = len; c.base = base; c.thisv = thisv;
        if (rc < 0) throwRc(rc);
        return r;
      };
    }

    const heapIds = new WeakMap(); let heapNext = 16;
    function typeOf(c, idx) {
      if (ai(c, idx) < 0) return DT_NONE;
      const v = get(c, idx);
      switch (typeof v) {
        case 'undefined': return DT_UNDEFINED;
        case 'boolean': return DT_BOOLEAN;
        case 'number': case 'bigint': return DT_NUMBER;
        case 'string': case 'symbol': return DT_STRING;
        default:
          if (v === null) return DT_NULL;
          if (v instanceof DukPtr) return DT_POINTER;
          if (v instanceof DukBuf) return DT_BUFFER;
          return DT_OBJECT;
      }
    }
    const clampI = (n) => (n !== n ? 0 : n <= INT_MIN ? INT_MIN : n >= 2147483647 ? 2147483647 : Math.trunc(n));
    const clampU = (n) => (n !== n || n <= 0 ? 0 : n >= 4294967295 ? 4294967295 : Math.trunc(n));

    const imp = {
      create() { const h = { id: heapN++, global: Object.create(G) }; return newCtx(h, null).id; },
      destroy(id) { const c = ctxs[id]; if (!c) return; for (const x of ctxs) if (x && x.heap === c.heap) ctxs[x.id] = undefined; },
      heapid(id) { return C(id).heap.id; },
      top(id) { const c = C(id); return c.stack.length - c.base; },
      settop(id, idx) {
        const c = C(id), t = c.stack.length - c.base, n = idx < 0 ? t + idx : idx;
        if (n < 0) throw new RangeError('invalid stack top ' + idx);
        if (n < t) c.stack.length = c.base + n; else while (c.stack.length < c.base + n) c.stack.push(undefined);
      },
      norm(id, idx) { const c = C(id), a = ai(c, idx); return a < 0 ? INT_MIN : a - c.base; },
      dup(id, idx) { const c = C(id); c.stack.push(get(c, idx)); },
      insert(id, idx) { const c = C(id), a = at(c, idx), v = pop(c); c.stack.splice(a, 0, v); },
      replace(id, idx) { const c = C(id), a = at(c, idx), v = pop(c); if (a < c.stack.length) c.stack[a] = v; },
      remove(id, idx) { const c = C(id); c.stack.splice(at(c, idx), 1); },
      popn(id, n) { const c = C(id); if (n < 0 || c.stack.length - c.base < n) throw new RangeError('duk stack underflow'); c.stack.length -= n; },
      type(id, idx) { return typeOf(C(id), idx); },

      pushprim(id, w) { C(id).stack.push(w === 0 ? undefined : w === 1 ? null : w === 3); },
      pushnum(id, v) { C(id).stack.push(v); },
      pushstr(id, p, n) { C(id).stack.push(!n ? '' : mem()[p >>> 0] >= 0x80 ? hidden(p, n) : dec(p, n)); },   // (a hidden string: the same Symbol as the C key)
      pushptr(id, p) { C(id).stack.push(new DukPtr(p >>> 0)); },
      pushobj(id, arr) { return push(C(id), arr ? [] : {}); },
      pushfn(id, fp, nargs) { const c = C(id); return push(c, cfunc(c, fp, nargs)); },
      pushthis(id) { const c = C(id); c.stack.push(c.thisv); },
      pushglobal(id) { const c = C(id); c.stack.push(globalOf(c)); },
      setglobal(id) { const c = C(id), w = pop(c); if (w === G) return; c.win = w; install(w); },
      pushthread(id) { const c = C(id), n = newCtx(c.heap, c.win); return push(c, new DukThread(n.id)); },
      reqctx(id, idx) { const v = get(C(id), idx); if (!(v instanceof DukThread)) throw new TypeError('not a thread'); return v.c; },
      pushbuf(id, p, n) { C(id).stack.push(new DukBuf(p >>> 0, n)); },
      pushbufobj(id, idx, off, n, flags) {
        const c = C(id), b = get(c, idx);
        const T = (flags & 0xf) === 5 ? Uint8ClampedArray : Uint8Array;
        c.stack.push(b instanceof DukBuf ? new T(mem().buffer, b.p + off, n) : new T(n));
      },
      pusherr(id, code, p) { return push(C(id), new (ERRS[code] || Error)(dec(p, -1))); },
      throwerr(id, code, p) { throw new (ERRS[code] || Error)(dec(p, -1)); },

      num(id, idx, mode) {
        const c = C(id), v = val(c, idx);
        switch (mode) {
          case 0: return typeof v === 'number' ? v : NaN;
          case 1: return typeof v === 'number' ? clampI(v) : 0;
          case 2: return typeof v === 'number' ? clampU(v) : 0;
          case 3: { const n = Number(get(c, idx)); c.stack[at(c, idx)] = Number.isFinite(n) ? Math.trunc(n) : (n !== n ? 0 : n); return clampI(n); }
          case 4: { const n = clampU(Number(get(c, idx))); c.stack[at(c, idx)] = n; return n; }
          case 5: { const n = Number(get(c, idx)) >>> 0; c.stack[at(c, idx)] = n; return n; }
          case 6: if (typeof v !== 'number') throw new TypeError('number required'); return v;
          default: if (typeof v !== 'number') throw new TypeError('number required'); return clampI(v);
        }
      },
      boolv(id, idx, mode, def) {
        const c = C(id), v = val(c, idx);
        switch (mode) {
          case 0: return v === true ? 1 : 0;
          case 1: { const b = !!get(c, idx); c.stack[at(c, idx)] = b; return b ? 1 : 0; }
          case 2: if (typeof v !== 'boolean') throw new TypeError('boolean required'); return v ? 1 : 0;
          default:
            if (ai(c, idx) < 0 || v === undefined) return def;
            if (typeof v !== 'boolean') throw new TypeError('boolean required');
            return v ? 1 : 0;
        }
      },
      str(id, idx, mode) {
        const c = C(id);
        if (mode === 0) { const v = val(c, idx); return typeof v === 'string' ? stage(v) : -1; }
        const a = at(c, idx), v = c.stack[a];
        if (mode === 2) { if (typeof v !== 'string') throw new TypeError('string required'); return stage(v); }
        let s;
        if (mode === 1) s = tostr(v);
        else {
          try { s = mode === 4 && v instanceof Error && v.stack ? String(v.stack) : tostr(v); }
          catch (e) { try { s = tostr(e); } catch (_) { s = 'Error'; } }
        }
        c.stack[a] = s;
        return stage(s);
      },
      stage(dst) { mem().set(staged, dst >>> 0); staged = null; },
      getptr(id, idx) { const v = val(C(id), idx); return v instanceof DukPtr ? v.p : 0; },
      heapptr(id, idx) {
        const v = val(C(id), idx);
        if (v === null || (typeof v !== 'object' && typeof v !== 'function')) return 0;
        let n = heapIds.get(v); if (!n) heapIds.set(v, (n = (heapNext += 16)));
        return n;
      },
      len(id, idx) {
        const v = val(C(id), idx);
        if (typeof v === 'string') return v.length;
        if (v instanceof DukBuf) return v.n;
        if (v !== null && (typeof v === 'object' || typeof v === 'function')) return clampU(Number(v.length));
        return 0;
      },
      prop(id, op, obj, kp, index) {
        const c = C(id), o = get(c, obj);
        const O = o !== null && (typeof o === 'object' || typeof o === 'function') ? o : Object(o);
        let k;
        if (kp === 0) {                             // key (and value) on the stack
          if (op === 1) { const v = pop(c); k = nk(pop(c)); O[k] = v; return 1; }
          k = nk(pop(c));
        } else k = kp === -1 ? index >>> 0 : key(kp);
        switch (op) {
          case 0: { const v = O[k]; c.stack.push(v); return v !== undefined ? 1 : 0; }
          case 1: O[k] = pop(c); return 1;
          case 2: return delete O[k] ? 1 : 0;
          default: return k in O ? 1 : 0;
        }
      },
      defprop(id, obj, flags) {
        const c = C(id), o = get(c, obj);
        const n = 1 + !!(flags & DP_HAVE_VALUE) + !!(flags & DP_HAVE_GETTER) + !!(flags & DP_HAVE_SETTER);
        if (c.stack.length - c.base < n) throw new RangeError('duk stack underflow');
        const v = c.stack.splice(c.stack.length - n, n), d = {};
        let i = 1;
        if (flags & DP_HAVE_VALUE) d.value = v[i++];
        if (flags & DP_HAVE_GETTER) d.get = v[i++];
        if (flags & DP_HAVE_SETTER) d.set = v[i++];
        if (flags & DP_HAVE_W) d.writable = !!(flags & DP_W);
        if (flags & DP_HAVE_E) d.enumerable = !!(flags & DP_E);
        if (flags & DP_HAVE_C) d.configurable = !!(flags & DP_C);
        defineProperty(o, nk(v[0]), d);
      },
      gstr(id, op, kp) {
        const c = C(id), g = globalOf(c), k = key(kp);
        if (op === 0) { const v = g[k]; c.stack.push(v); return v !== undefined ? 1 : 0; }
        g[k] = pop(c); return 1;
      },
      getproto(id, idx) { const c = C(id), o = get(c, idx); const p = o == null ? null : getPrototypeOf(Object(o)); c.stack.push(p === null ? undefined : p); },
      proto(id, idx) { const c = C(id), a = at(c, idx), p = pop(c); setPrototypeOf(c.stack[a], p === undefined ? null : p); },   // (Duktape: undefined = null)
      sequal(id, a, b) {
        const c = C(id); if (ai(c, a) < 0 || ai(c, b) < 0) return 0;
        const x = get(c, a), y = get(c, b);
        if (x instanceof DukPtr && y instanceof DukPtr) return x.p === y.p ? 1 : 0;
        return x === y ? 1 : 0;
      },
      concat(id, n) { const c = C(id); if (c.stack.length - c.base < n) throw new RangeError('duk stack underflow'); c.stack.push(c.stack.splice(c.stack.length - n, n).map(tostr).join('')); },
      dump(id) { const c = C(id); c.stack.push('ctx: top=' + (c.stack.length - c.base) + ', stack=[' + c.stack.slice(c.base).map((v) => (v === null ? 'null' : typeof v)).join(',') + ']'); },

      call(id, nargs, mode) {
        const c = C(id), fix = mode === 2 ? 2 : 1, a0 = c.stack.length - nargs - fix;
        if (nargs < 0 || a0 < c.base) throw new RangeError('duk: bad call arguments');
        const fn = c.stack[a0], thisv = mode === 2 ? c.stack[a0 + 1] : undefined, args = c.stack.slice(a0 + fix);
        c.stack.length = a0;
        if (c.win) install(c.win);
        active.push(id);
        const sp = SP().value;
        try { c.stack.push(Reflect.apply(fn, thisv, args)); return 0; }
        catch (e) { if (mode === 0) throw e; report('pcall', e); SP().value = sp; c.stack.length = a0; c.stack.push(e); return 1; }
        finally { active.pop(); }
      },
      safecall(id, fp, udata, nargs, nrets) {
        const c = C(id), b0 = c.stack.length - nargs;
        if (nargs < 0 || b0 < c.base) throw new RangeError('duk: bad safe_call arguments');
        // the C function sees only its nargs arguments: a frame of its own from b0
        const base = c.base, thisv = c.thisv;
        active.push(id);
        const sp = SP().value;
        try {
          c.base = b0;
          const rc = wcall(fp, id, udata);
          if (rc < 0) throwRc(rc);
          const res = rc > 0 ? c.stack.slice(c.stack.length - rc) : [];
          c.base = base; c.thisv = thisv; c.stack.length = b0;
          for (let i = 0; i < nrets; i++) c.stack.push(res[i]);
          return 0;
        } catch (e) {
          report('safe_call', e); SP().value = sp; c.base = base; c.thisv = thisv; c.stack.length = b0;
          if (nrets > 0) { c.stack.push(e); for (let i = 1; i < nrets; i++) c.stack.push(undefined); }
          return 1;
        } finally { active.pop(); }
      },
      compile(id, sp_, n, flags) {
        const c = C(id), nst = flags & 7;
        let fname = '', src;
        try {
          if (nst === 2) { fname = tostr(pop(c)); src = tostr(pop(c)); }
          else { if (nst === 1) fname = tostr(pop(c)); src = sp_ ? dec(sp_, n) : ''; }
          const url = fname ? '\n//# sourceURL=' + fname.replace(/[\s]/g, '_') : '';
          const strict = flags & C_STRICT ? '"use strict";' : '';
          let fn;
          if (flags & C_FUNCTION) {
            fn = indirectEval(strict + '(' + src + '\n)' + url);
            if (typeof fn !== 'function') throw new SyntaxError('not a function');
          } else {
            // global code: checked now (a syntax error fails the compile, as in Duktape),
            // run when called -- an indirect eval, so its var/function declarations land
            // on the global and its completion value is the call's result
            const code = strict + src + url;
            new Function(code);   // parse only
            fn = function dukEval() { return indirectEval(code); };
          }
          c.stack.push(fn);
          return 0;
        } catch (e) {
          if (!(flags & C_SAFE)) throw e;
          report('compile ' + fname, e);
          c.stack.push(e);
          return 1;
        }
      },
    };
    return imp;
  };
})();
