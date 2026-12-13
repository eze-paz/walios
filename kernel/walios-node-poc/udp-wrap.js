'use strict';
// internalBinding('udp_wrap'): node's dgram (and DNS-over-UDP resolvers) on walios datagram
// sockets -- socket/bind/connect/sendto/recvfrom against the kernel, as libuv's uv_udp_t does.
// Loopback datagrams stay inside the kernel (its local UDP table); others go to the relay.
//
// The contract node's lib/dgram.js expects:
//   send(req, list, count, port, ip, hasCallback) | send(req, list, count, hasCallback)
//     -> bytes + 1 when sent synchronously (dgram then calls back on nextTick), or -errno
//   recvStart(): handle.onmessage(nread, handle, buf, { address, family, port }) per datagram
//   bind/bind6/connect/connect6/disconnect, getsockname/getpeername, the option setters,
//   bufferSize, ref/unref/hasRef, close(cb).

const AF_INET = 2, SOCK_DGRAM = 2, FIONBIO = 0x5421, EAGAIN = 11, EINTR = 4;

function makeUdpWrap(sys, mem, deps) {
  const pending = deps && deps.pending;
  const getBuffer = deps && deps.getBuffer;
  const call = (n, ...a) => { try { return Number(sys[n](...a)); } catch (_) { return -EAGAIN; } };
  const PT = () => (globalThis.__waliosPlatformTimers || globalThis);
  // a receive pump holds the process only while its handle is ref'd (uv_unref semantics)
  const counted = new Map();
  const later = (fn, ms, h) => {
    const c = !!pending && !(h && h._refed === false);
    if (c) pending.n++;
    const id = PT().setTimeout(() => { counted.delete(id); if (pending && pending.holders) pending.holders.delete(id); try { fn(); } finally { if (c) pending.n--; } }, ms);
    counted.set(id, c);
    if (c && pending) (pending.holders || (pending.holders = new Map())).set(id, 'udp fd=' + (h ? h.fd : '?'));
    return id;
  };
  const cancel = (t) => {
    if (!t) return;
    PT().clearTimeout(t);
    if (counted.get(t) && pending && pending.n > 0) pending.n--;
    counted.delete(t);
    if (pending && pending.holders) pending.holders.delete(t);
  };
  const v4 = (ip) => (ip === '::' || ip === '' || ip == null ? '0.0.0.0' : ip === '::1' ? '127.0.0.1' : String(ip).replace(/^::ffff:/, ''));
  const sockaddr = (ip, port) => {
    const sa = mem.alloc(16), dv = mem.dv();
    for (let i = 0; i < 16; i += 4) dv.setInt32(sa + i, 0, true);
    dv.setUint16(sa, AF_INET, true);
    dv.setUint8(sa + 2, (port >> 8) & 0xff); dv.setUint8(sa + 3, port & 0xff);
    const parts = v4(ip).split('.').map((x) => x | 0);
    for (let i = 0; i < 4; i++) dv.setUint8(sa + 4 + i, parts[i] || 0);
    return sa;
  };
  const readAddr = (sa) => {
    const dv = mem.dv();
    return { address: [0, 1, 2, 3].map((i) => dv.getUint8(sa + 4 + i)).join('.'), family: 'IPv4',
      port: (dv.getUint8(sa + 2) << 8) | dv.getUint8(sa + 3) };
  };
  let asyncIds = 3000;

  class SendWrap {}

  class UDP {
    constructor() { this.fd = -1; this._refed = true; this._recv = false; this._pump = null; this._closed = false; this.onmessage = null; this._peer = null; }
    _ensure() {
      if (this.fd >= 0) return 0;
      const fd = call('socket', AF_INET, SOCK_DGRAM, 0);
      if (fd < 0) return fd;
      this.fd = fd;
      const p = mem.alloc(4); mem.dv().setInt32(p, 1, true); call('ioctl', fd, FIONBIO, p); mem.reset();
      return 0;
    }
    open(fd) { this.fd = fd; const p = mem.alloc(4); mem.dv().setInt32(p, 1, true); call('ioctl', fd, FIONBIO, p); mem.reset(); return 0; }
    bind(ip, port) {
      const e = this._ensure(); if (e < 0) return e;
      const sa = sockaddr(ip, port | 0); const r = call('bind', this.fd, sa, 16); mem.reset();
      return r < 0 ? r : 0;
    }
    bind6(ip, port, flags) { return this.bind(ip, port, flags); }
    connect(ip, port) {
      const e = this._ensure(); if (e < 0) return e;
      const sa = sockaddr(ip, port | 0); const r = call('connect', this.fd, sa, 16); mem.reset();
      if (r < 0) return r;
      this._peer = { address: v4(ip), family: 'IPv4', port: port | 0 };
      return 0;
    }
    connect6(ip, port) { return this.connect(ip, port); }
    disconnect() { this._peer = null; return 0; }
    send(req, list, count, a3, a4, a5) {
      const withAddr = arguments.length >= 6;
      const port = withAddr ? a3 : (this._peer ? this._peer.port : 0);
      const ip = withAddr ? a4 : (this._peer ? this._peer.address : '127.0.0.1');
      const e = this._ensure(); if (e < 0) return e;
      let total = 0; for (let i = 0; i < count; i++) total += list[i].byteLength;
      const buf = mem.alloc(Math.max(1, total)); const u8 = new Uint8Array(mem.u8().buffer);
      let off = 0;
      for (let i = 0; i < count; i++) { const b = list[i]; u8.set(new Uint8Array(b.buffer, b.byteOffset, b.byteLength), buf + off); off += b.byteLength; }
      const sa = sockaddr(ip, port | 0);
      const r = call('sendto', this.fd, buf, total, 0, sa, 16);
      mem.reset();
      return r < 0 ? r : r + 1;                // synchronous finish: length + 1
    }
    send6(...a) { return this.send(...a); }
    recvStart() {
      if (this._recv || this._closed) return 0;
      const e = this._ensure(); if (e < 0) return e;
      this._recv = true;
      const tick = () => {
        this._pump = null;
        if (!this._recv || this._closed) return;
        for (let i = 0; i < 64; i++) {
          const buf = mem.alloc(65536), sa = mem.alloc(16), lp = mem.alloc(4);
          mem.dv().setInt32(lp, 16, true);
          const n = call('recvfrom', this.fd, buf, 65536, 0, sa, lp);
          if (n < 0) { mem.reset(); if (-n === EAGAIN || -n === EINTR) break; if (this.onmessage) this.onmessage(n, this); break; }
          const bytes = mem.u8().slice(buf, buf + n), rinfo = readAddr(sa);
          mem.reset();
          const B = getBuffer && getBuffer();
          if (this.onmessage) this.onmessage(n, this, B ? B.from(bytes.buffer, 0, n) : bytes, rinfo);
          if (!this._recv || this._closed) return;
        }
        this._pump = later(tick, 2, this);
      };
      this._pump = later(tick, 0, this);
      return 0;
    }
    recvStop() { this._recv = false; cancel(this._pump); this._pump = null; return 0; }
    getsockname(out) {
      if (this.fd < 0) return -22;
      const sa = mem.alloc(16), lp = mem.alloc(4); mem.dv().setInt32(lp, 16, true);
      const r = call('getsockname', this.fd, sa, lp);
      if (r >= 0) Object.assign(out, readAddr(sa));
      mem.reset();
      return r < 0 ? r : 0;
    }
    getpeername(out) {
      if (!this._peer) return -107;            // ENOTCONN
      Object.assign(out, this._peer); return 0;
    }
    setBroadcast() { return 0; } setTTL() { return 0; } setMulticastTTL() { return 0; }
    setMulticastLoopback() { return 0; } setMulticastInterface() { return 0; }
    addMembership() { return 0; } dropMembership() { return 0; }
    addSourceSpecificMembership() { return 0; } dropSourceSpecificMembership() { return 0; }
    // SO_RCVBUF/SO_SNDBUF as Linux keeps them: a set value is DOUBLED (bookkeeping overhead),
    // and that doubled value is what a later get reports; the default is 212992
    bufferSize(size, isRecv) {
      const k = isRecv ? '_rcvbuf' : '_sndbuf';
      if (size > 0) this[k] = size * 2;
      return this[k] || 212992;
    }
    getSendQueueSize() { return 0; } getSendQueueCount() { return 0; }
    ref() { this._refed = true; }
    unref() { this._refed = false; }
    hasRef() { return this._refed && !this._closed; }
    getAsyncId() { return this._asyncId || (this._asyncId = ++asyncIds); }
    getProviderType() { return 38; }           // UDPWRAP
    close(cb) {
      if (this._closed) { if (cb) queueMicrotask(cb); return; }
      this._closed = true; this.recvStop();
      if (this.fd >= 0) { call('close', this.fd); this.fd = -1; }
      if (cb) { if (pending) pending.n++; queueMicrotask(() => { if (pending) pending.n--; cb(); }); }
    }
  }

  return { UDP, SendWrap, constants: { UV_UDP_IPV6ONLY: 1, UV_UDP_REUSEADDR: 4, UV_UDP_REUSEPORT: 8 } };
}

module.exports = { makeUdpWrap };
