'use strict';
// brand check: does fn accept v as its receiver (V8's IsJSMap & co.)
const isBrand = (fn, v) => { try { fn.call(v); return true; } catch (_) { return false; } };
// internalBinding('serdes'): v8.Serializer / v8.Deserializer -- V8's ValueSerializer wire
// format (version 15), written in JS because a JS process has no V8 C++ API to call.
//
// v8.serialize/deserialize, structured data between processes (node:test's isolation runs
// every test file in a child and reports back through this), and anything that stores
// v8-serialized blobs depend on it. The format is V8's own, byte for byte where it matters:
// a buffer serialized here deserializes in real node and the reverse.
//
// API (src/node_serdes.cc): Serializer#writeHeader, writeValue, releaseBuffer,
// transferArrayBuffer, writeUint32, writeUint64, writeDouble, writeRawBytes,
// _setTreatArrayBufferViewsAsHostObjects, and the subclass hooks _writeHostObject /
// _getDataCloneError / _getSharedArrayBufferId. Deserializer(buffer)#readHeader, readValue,
// readUint32, readUint64, readDouble, _readRawBytes, getWireFormatVersion,
// transferArrayBuffer, and the hook _readHostObject.

const VERSION = 15;
const T = {
  VERSION: 0xFF, PADDING: 0x00, VERIFY: 0x3F, HOLE: 0x2D, UNDEFINED: 0x5F, NULL: 0x30,
  TRUE: 0x54, FALSE: 0x46, INT32: 0x49, UINT32: 0x55, DOUBLE: 0x4E, BIGINT: 0x5A,
  UTF8: 0x53, ONEBYTE: 0x22, TWOBYTE: 0x63, REF: 0x5E,
  OBJ: 0x6F, OBJ_END: 0x7B, SPARSE: 0x61, SPARSE_END: 0x40, DENSE: 0x41, DENSE_END: 0x24,
  DATE: 0x44, TRUE_OBJ: 0x79, FALSE_OBJ: 0x78, NUMBER_OBJ: 0x6E, BIGINT_OBJ: 0x7A, STRING_OBJ: 0x73,
  REGEXP: 0x52, MAP: 0x3B, MAP_END: 0x3A, SET: 0x27, SET_END: 0x2C,
  AB: 0x42, RAB: 0x7E, AB_TRANSFER: 0x74, VIEW: 0x56, SAB: 0x75, HOST: 0x5C, ERROR: 0x72,
};
const VIEW_TAGS = [
  ['Int8Array', 0x62], ['Uint8Array', 0x42], ['Uint8ClampedArray', 0x43], ['Int16Array', 0x77],
  ['Uint16Array', 0x57], ['Int32Array', 0x64], ['Uint32Array', 0x44], ['Float16Array', 0x68],
  ['Float32Array', 0x66], ['Float64Array', 0x46], ['BigInt64Array', 0x71], ['BigUint64Array', 0x51],
  ['DataView', 0x3F],
];
const ERR_TAG = { EvalError: 0x45, RangeError: 0x52, ReferenceError: 0x46, SyntaxError: 0x53, TypeError: 0x54, URIError: 0x55 };
const ERR_MSG = 0x6D, ERR_STACK = 0x73, ERR_CAUSE = 0x63, ERR_END = 0x2E;
const RE_FLAGS = { g: 1, i: 2, m: 4, y: 8, u: 16, s: 32, d: 64, v: 256 };

function makeSerdes(getBuffer) {
  const te = new TextEncoder(), td = new TextDecoder();

  class Serializer {
    constructor() {
      this._buf = new Uint8Array(64); this._len = 0;
      this._ids = new Map(); this._nextId = 0;
      this._transfers = new Map();
      this._viewsAsHost = false;
    }
    _grow(n) {
      if (this._len + n <= this._buf.length) return;
      let c = this._buf.length * 2; while (c < this._len + n) c *= 2;
      const b = new Uint8Array(c); b.set(this._buf.subarray(0, this._len)); this._buf = b;
    }
    _byte(b) { this._grow(1); this._buf[this._len++] = b; }
    _bytes(u8) { this._grow(u8.length); this._buf.set(u8, this._len); this._len += u8.length; }
    _varint(n) {                                     // unsigned LEB128, up to 2^53
      n = Number(n);
      do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 0x80; this._byte(b); } while (n > 0);
    }
    _varintBig(n) { do { let b = Number(n & 0x7Fn); n >>= 7n; if (n > 0n) b |= 0x80; this._byte(b); } while (n > 0n); }
    _zigzag(i) { this._varint(i >= 0 ? i * 2 : -i * 2 - 1); }
    _double(d) { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, d, true); this._bytes(b); }

    writeHeader() { this._byte(T.VERSION); this._varint(VERSION); }
    writeUint32(v) { this._varint(v >>> 0); }
    writeUint64(hi, lo) { this._varintBig((BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0)); }
    writeDouble(d) { this._double(+d); }
    writeRawBytes(src) {
      const u8 = src instanceof Uint8Array ? src : new Uint8Array(src.buffer || src, src.byteOffset || 0, src.byteLength);
      this._bytes(u8);
    }
    releaseBuffer() {
      const out = this._buf.slice(0, this._len);
      this._buf = new Uint8Array(64); this._len = 0;
      const B = getBuffer(); return B ? B.from(out.buffer, 0, out.length) : out;
    }
    transferArrayBuffer(id, ab) { this._transfers.set(ab, id >>> 0); }
    _setTreatArrayBufferViewsAsHostObjects(v) { this._viewsAsHost = !!v; }

    _string(s) {
      let oneByte = true;
      for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0xFF) { oneByte = false; break; }
      if (oneByte) {
        this._byte(T.ONEBYTE); this._varint(s.length);
        const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
        this._bytes(b);
      } else {
        // two-byte data is 2-aligned in V8's buffer: a padding byte when the payload would not be
        const byteLen = s.length * 2;
        let hdr = 1, n = byteLen; do { hdr++; n = Math.floor(n / 128); } while (n > 0);
        if ((this._len + hdr) % 2 !== 0) this._byte(T.PADDING);
        this._byte(T.TWOBYTE); this._varint(byteLen);
        const b = new Uint8Array(byteLen);
        for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); b[2 * i] = c & 0xFF; b[2 * i + 1] = c >> 8; }
        this._bytes(b);
      }
    }
    _number(n) {
      if (Number.isInteger(n) && n >= -0x40000000 && n <= 0x3FFFFFFF && !Object.is(n, -0)) { this._byte(T.INT32); this._zigzag(n); }
      else { this._byte(T.DOUBLE); this._double(n); }
    }
    _bigint(v) {
      const neg = v < 0n; let m = neg ? -v : v;
      const digits = []; while (m > 0n) { digits.push(m & 0xFFFFFFFFFFFFFFFFn); m >>= 64n; }
      this._byte(T.BIGINT);
      this._varint((digits.length * 8) * 2 + (neg ? 1 : 0));    // bitfield: sign bit, byte length << 1
      const b = new Uint8Array(digits.length * 8), dv = new DataView(b.buffer);
      digits.forEach((d, i) => dv.setBigUint64(i * 8, d, true));
      this._bytes(b);
    }
    _key(k) {
      const n = Number(k);
      if (String(n) === k && Number.isInteger(n) && n >= 0 && n <= 0x3FFFFFFF) this._number(n); else this._string(k);
    }
    _cloneError(msg) {
      const e = typeof this._getDataCloneError === 'function' ? this._getDataCloneError(msg) : null;
      return e || Object.assign(new Error(msg), { name: 'DataCloneError' });
    }

    writeValue(v) {
      switch (typeof v) {
        case 'undefined': this._byte(T.UNDEFINED); return true;
        case 'boolean': this._byte(v ? T.TRUE : T.FALSE); return true;
        case 'number': this._number(v); return true;
        case 'bigint': this._bigint(v); return true;
        case 'string': this._string(v); return true;
        case 'symbol': throw this._cloneError(String(v) + ' could not be cloned.');
        case 'function': throw this._cloneError(String(v) + ' could not be cloned.');
      }
      if (v === null) { this._byte(T.NULL); return true; }
      if (this._ids.has(v)) { this._byte(T.REF); this._varint(this._ids.get(v)); return true; }

      if (ArrayBuffer.isView(v)) {
        if (this._viewsAsHost) { this._ids.set(v, this._nextId++); this._byte(T.HOST); this._writeHostObject(v); return true; }
        // the backing buffer, then the view onto it
        this.writeValue(v.buffer);
        this._ids.set(v, this._nextId++);
        const name = v instanceof DataView ? 'DataView' : v.constructor.name;
        const tag = (VIEW_TAGS.find(([n]) => n === name) || [, 0x42])[1];
        this._byte(T.VIEW); this._byte(tag); this._varint(v.byteOffset); this._varint(v.byteLength); this._varint(0);
        return true;
      }
      this._ids.set(v, this._nextId++);
      if (v instanceof ArrayBuffer) {
        if (this._transfers.has(v)) { this._byte(T.AB_TRANSFER); this._varint(this._transfers.get(v)); return true; }
        this._byte(T.AB); this._varint(v.byteLength); this._bytes(new Uint8Array(v)); return true;
      }
      if (typeof SharedArrayBuffer !== 'undefined' && v instanceof SharedArrayBuffer) {
        if (typeof this._getSharedArrayBufferId === 'function') { this._byte(T.SAB); this._varint(this._getSharedArrayBufferId(v)); return true; }
        throw this._cloneError('#<SharedArrayBuffer> could not be cloned.');
      }
      if (isBrand(Date.prototype.getTime, v)) { this._byte(T.DATE); this._double(Date.prototype.getTime.call(v)); return true; }
      if (v instanceof RegExp) {
        this._byte(T.REGEXP); this._string(v.source);
        let f = 0; for (const c of v.flags) f |= RE_FLAGS[c] || 0; this._varint(f); return true;
      }
      // brand checks, as V8 does (internal slots): node's SafeMap/SafeSet have a null-prototype
      // prototype chain, so they are Maps and Sets that are not `instanceof` them
      if (isBrand(Map.prototype.has, v)) {
        this._byte(T.MAP); let n = 0;
        for (const [k, val] of Map.prototype.entries.call(v)) { this.writeValue(k); this.writeValue(val); n += 2; }
        this._byte(T.MAP_END); this._varint(n); return true;
      }
      if (isBrand(Set.prototype.has, v)) {
        this._byte(T.SET); let n = 0;
        for (const k of Set.prototype.values.call(v)) { this.writeValue(k); n++; }
        this._byte(T.SET_END); this._varint(n); return true;
      }
      if (v instanceof Boolean) { this._byte(v.valueOf() ? T.TRUE_OBJ : T.FALSE_OBJ); return true; }
      if (v instanceof Number) { this._byte(T.NUMBER_OBJ); this._double(v.valueOf()); return true; }
      if (v instanceof String) { this._byte(T.STRING_OBJ); this._string(v.valueOf()); return true; }
      if (typeof BigInt === 'function' && Object.prototype.toString.call(v) === '[object BigInt]') { this._byte(T.BIGINT_OBJ); this._bigintPayload(v.valueOf()); return true; }
      if (v instanceof Error) {
        this._byte(T.ERROR);
        const proto = ERR_TAG[v.name]; if (proto) this._byte(proto);
        if (Object.prototype.hasOwnProperty.call(v, 'message')) { this._byte(ERR_MSG); this._string(String(v.message)); }
        if (typeof v.stack === 'string') { this._byte(ERR_STACK); this._string(v.stack); }
        if (Object.prototype.hasOwnProperty.call(v, 'cause')) { this._byte(ERR_CAUSE); this.writeValue(v.cause); }
        this._byte(ERR_END); return true;
      }
      if (Array.isArray(v)) {
        // holey arrays go sparse (index/value pairs), as V8 writes them
        let holey = false; for (let i = 0; i < v.length; i++) if (!(i in v)) { holey = true; break; }
        if (holey) {
          this._byte(T.SPARSE); this._varint(v.length); let n = 0;
          for (const k of Object.keys(v)) { this._key(k); this.writeValue(v[k]); n++; }
          this._byte(T.SPARSE_END); this._varint(n); this._varint(v.length); return true;
        }
        this._byte(T.DENSE); this._varint(v.length);
        for (let i = 0; i < v.length; i++) { if (i in v) this.writeValue(v[i]); else this._byte(T.HOLE); }
        let extra = 0;
        for (const k of Object.keys(v)) { if (String(k >>> 0) === k && (k >>> 0) < v.length) continue; this._key(k); this.writeValue(v[k]); extra++; }
        this._byte(T.DENSE_END); this._varint(extra); this._varint(v.length); return true;
      }
      // host objects (anything with internal slots we cannot see): the subclass decides
      const tag = Object.prototype.toString.call(v);
      if (tag !== '[object Object]' && tag !== '[object Arguments]' && typeof this._writeHostObject === 'function' && this.constructor !== Serializer) {
        this._byte(T.HOST); this._writeHostObject(v); return true;
      }
      this._byte(T.OBJ); let n = 0;
      for (const k of Object.keys(v)) { this._key(k); this.writeValue(v[k]); n++; }
      this._byte(T.OBJ_END); this._varint(n); return true;
    }
    _bigintPayload(v) { const save = this._len; this._bigint(v); this._buf.copyWithin(save, save + 1, this._len); this._len--; }
  }

  class Deserializer {
    constructor(buffer) {
      if (!ArrayBuffer.isView(buffer)) throw new TypeError('buffer must be a TypedArray or a DataView');
      this.buffer = buffer;
      this._u8 = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      this._pos = 0; this._version = 0;
      this._objs = []; this._transfers = new Map();
    }
    _byte() { if (this._pos >= this._u8.length) throw new Error('Unable to deserialize cloned data.'); return this._u8[this._pos++]; }
    _peek() { return this._u8[this._pos]; }
    _varint() { let r = 0, m = 1, b; do { b = this._byte(); r += (b & 0x7F) * m; m *= 128; } while (b & 0x80); return r; }
    _varintBig() { let r = 0n, s = 0n, b; do { b = this._byte(); r |= BigInt(b & 0x7F) << s; s += 7n; } while (b & 0x80); return r; }
    _zigzag() { const u = this._varint(); return u % 2 ? -(u + 1) / 2 : u / 2; }
    _double() { const v = new DataView(this._u8.buffer, this._u8.byteOffset + this._pos, 8).getFloat64(0, true); this._pos += 8; return v; }
    _raw(n) { const out = this._u8.slice(this._pos, this._pos + n); this._pos += n; return out; }

    readHeader() {
      if (this._peek() === T.VERSION) { this._pos++; this._version = this._varint(); }
      if (this._version > VERSION) throw new Error('Unable to deserialize cloned data due to invalid or unsupported version.');
      return true;
    }
    getWireFormatVersion() { return this._version; }
    readUint32() { return this._varint() >>> 0; }
    readUint64() { const v = this._varintBig(); return [Number(v >> 32n) >>> 0, Number(v & 0xFFFFFFFFn) >>> 0]; }
    readDouble() { return this._double(); }
    _readRawBytes(n) { const off = this._pos; this._pos += n; return off + this._u8.byteOffset - (this.buffer.byteOffset || 0); }
    transferArrayBuffer(id, ab) { this._transfers.set(id >>> 0, ab instanceof ArrayBuffer ? ab : ab.buffer); }

    _str(tag) {
      if (tag === T.ONEBYTE) { const n = this._varint(); let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(this._u8[this._pos + i]); this._pos += n; return s; }
      if (tag === T.TWOBYTE) { const n = this._varint(); let s = ''; for (let i = 0; i < n; i += 2) s += String.fromCharCode(this._u8[this._pos + i] | (this._u8[this._pos + i + 1] << 8)); this._pos += n; return s; }
      if (tag === T.UTF8) { const n = this._varint(); const s = td.decode(this._u8.subarray(this._pos, this._pos + n)); this._pos += n; return s; }
      throw new Error('Unable to deserialize cloned data.');
    }
    _readString() { let t = this._byte(); while (t === T.PADDING) t = this._byte(); return this._str(t); }
    _bigint() {
      const bits = this._varint(), neg = bits & 1, bytes = bits >> 1;
      let v = 0n; for (let i = bytes - 1; i >= 0; i--) v = (v << 8n) | BigInt(this._u8[this._pos + i]);
      this._pos += bytes; return neg ? -v : v;
    }
    _props(obj, endTag) {
      let n = 0;
      for (;;) {
        if (this._peek() === endTag) { this._pos++; return n; }
        const k = this.readValue(); obj[k] = this.readValue(); n++;
      }
    }

    readValue() {
      let t = this._byte();
      while (t === T.PADDING || t === T.VERIFY) { if (t === T.VERIFY) this._varint(); t = this._byte(); }
      const reg = (o) => { this._objs.push(o); return o; };
      switch (t) {
        case T.UNDEFINED: return undefined;
        case T.NULL: return null;
        case T.TRUE: return true;
        case T.FALSE: return false;
        case T.HOLE: return undefined;
        case T.INT32: return this._zigzag();
        case T.UINT32: return this._varint();
        case T.DOUBLE: return this._double();
        case T.BIGINT: return this._bigint();
        case T.ONEBYTE: case T.TWOBYTE: case T.UTF8: return this._str(t);
        case T.REF: { const id = this._varint(); if (id >= this._objs.length) throw new Error('Unable to deserialize cloned data.'); return this._objs[id]; }
        case T.OBJ: { const o = reg({}); this._props(o, T.OBJ_END); this._varint(); return o; }
        case T.DENSE: {
          const len = this._varint(), a = reg(new Array(len));
          for (let i = 0; i < len; i++) { if (this._peek() === T.HOLE) { this._pos++; continue; } a[i] = this.readValue(); }
          this._props(a, T.DENSE_END); this._varint(); this._varint(); return a;
        }
        case T.SPARSE: { const len = this._varint(), a = reg(new Array(len)); this._props(a, T.SPARSE_END); this._varint(); this._varint(); return a; }
        case T.DATE: return reg(new Date(this._double()));
        case T.TRUE_OBJ: return reg(Object(true));
        case T.FALSE_OBJ: return reg(Object(false));
        case T.NUMBER_OBJ: return reg(Object(this._double()));
        case T.BIGINT_OBJ: return reg(Object(this._bigint()));
        case T.STRING_OBJ: return reg(Object(this._readString()));
        case T.REGEXP: {
          const src = this._readString(), f = this._varint();
          let flags = ''; for (const [c, bit] of Object.entries(RE_FLAGS)) if (f & bit) flags += c;
          return reg(new RegExp(src, flags));
        }
        case T.MAP: { const m = reg(new Map()); while (this._peek() !== T.MAP_END) { const k = this.readValue(); m.set(k, this.readValue()); } this._pos++; this._varint(); return m; }
        case T.SET: { const s = reg(new Set()); while (this._peek() !== T.SET_END) s.add(this.readValue()); this._pos++; this._varint(); return s; }
        case T.AB: case T.RAB: {
          const n = this._varint(); if (t === T.RAB) this._varint();
          const ab = reg(this._raw(n).buffer);
          return this._maybeView(ab);
        }
        case T.AB_TRANSFER: {
          const id = this._varint(), ab = this._transfers.get(id);
          if (!ab) throw new Error('Unable to deserialize cloned data.');
          return this._maybeView(reg(ab));
        }
        case T.SAB: {
          // a SharedArrayBuffer travels out of band (the caller's _getSharedArrayBuffer hook):
          // the same memory on both sides, never a copy
          const id = this._varint();
          if (typeof this._getSharedArrayBuffer !== 'function') throw new Error('Unable to deserialize cloned data.');
          return this._maybeView(reg(this._getSharedArrayBuffer(id)));
        }
        case T.ERROR: {
          let Ctor = Error, message, stack, cause, hasCause = false;
          for (;;) {
            const k = this._byte();
            if (k === ERR_END) break;
            if (k === ERR_MSG) message = this._readString();
            else if (k === ERR_STACK) stack = this._readString();
            else if (k === ERR_CAUSE) { cause = this.readValue(); hasCause = true; }
            else { const n = Object.keys(ERR_TAG).find((x) => ERR_TAG[x] === k); if (n) Ctor = globalThis[n]; }
          }
          const e = message === undefined ? new Ctor() : new Ctor(message);
          if (stack !== undefined) e.stack = stack;
          if (hasCause) e.cause = cause;
          return reg(e);
        }
        case T.HOST: {
          if (typeof this._readHostObject !== 'function') throw new Error('Unable to deserialize cloned data.');
          const id = this._objs.length; this._objs.push(undefined);
          const o = this._readHostObject(); this._objs[id] = o; return o;
        }
        case T.VIEW: throw new Error('Unable to deserialize cloned data.');
        default: throw new Error('Unable to deserialize cloned data.');
      }
    }
    // an ArrayBuffer may be followed by a view onto it
    _maybeView(ab) {
      if (this._peek() !== T.VIEW) return ab;
      this._pos++;
      const tag = this._byte(), off = this._varint(), len = this._varint();
      if (this._version >= 14) this._varint();       // flags
      const name = (VIEW_TAGS.find(([, x]) => x === tag) || ['Uint8Array'])[0];
      const C = globalThis[name];
      const v = name === 'DataView' ? new DataView(ab, off, len) : new C(ab, off, len / (C.BYTES_PER_ELEMENT || 1));
      this._objs.push(v);
      return v;
    }
  }
  return { Serializer, Deserializer };
}

module.exports = { makeSerdes };
