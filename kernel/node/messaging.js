'use strict';
// internalBinding('messaging'): MessagePort, MessageChannel, BroadcastChannel and
// structuredClone, the native half node's lib/internal/worker/io.js builds on.
//
// io.js re-parents MessagePort onto NodeEventTarget and installs its own close(),
// ref-tracking and event handlers; the native side supplies the port itself:
// postMessage (clone + transfer), start, close (then this[handle_onclose]() on both ends),
// drain, ref/unref/hasRef, and delivery through node's per-context emitMessage. Values travel
// as V8 wire format (serdes.js): ArrayBuffers in the transfer list are moved (the sender's is
// detached), MessagePorts are moved, SharedArrayBuffers stay SHARED (they go out of band),
// anything unclonable throws a DataCloneError.
//
// A port's peer is either in this thread (st.peer) or in another thread of the process
// (st.remote = { thread, id }): worker_threads. Then messages, port moves and closes travel
// over the thread link (realm.threadLink: node-proc-worker -> kernel -> the other thread's
// worker, by postMessage, so a SharedArrayBuffer arrives as the same memory). Every port has a
// process-wide id so the other side can address it.
//
// Liveness as in node: a port holds the loop only while ref'd, receiving and open --
// io.js unrefs every port at creation and refs it when a 'message' listener appears.

function makeMessaging(realm, { symbols, Serializer, Deserializer }) {
  const INTERNAL = Symbol('internal');
  const S = Symbol('state');
  const DOMExceptionCtor = globalThis.DOMException;
  // node's own DOMException (internal/per_context/domexception): `new DOMException(msg, { name,
  // cause })` as WebIDL has it now -- the platform's takes (msg, name) only, so node's
  // lazyDOMException made errors named '[object Object]' (webcrypto's DataError/OperationError).
  let nodeDOMException;
  const getDOMException = () => {
    if (nodeDOMException !== undefined) return nodeDOMException || DOMExceptionCtor;
    nodeDOMException = null;
    try {
      const src = realm.libSource && realm.libSource('internal/per_context/domexception');
      if (src && realm.primordials) {
        const exp = {};
        new Function('exports', 'primordials', 'privateSymbols', 'perIsolateSymbols', src)(exp, realm.primordials, symbols, symbols);
        nodeDOMException = exp.DOMException || null;
      }
    } catch (_) { nodeDOMException = null; }
    return nodeDOMException || DOMExceptionCtor;
  };
  let emitMessage = null;
  const getEmit = () => emitMessage || (emitMessage = realm.requireBuiltin('internal/per_context/messageport').emitMessage);
  const later = (fn) => { if (realm.loop) realm.loop.complete(fn); else queueMicrotask(fn); };
  const cloneError = (msg) => (DOMExceptionCtor ? new DOMExceptionCtor(msg, 'DataCloneError') : Object.assign(new Error(msg), { name: 'DataCloneError' }));
  const myTid = () => (realm.thread ? realm.thread.tid : 0);
  const link = () => realm.threadLink;

  // ---- process-wide port ids ------------------------------------------------------------
  const registry = new Map();       // id -> port
  const early = new Map();          // id -> [link messages that arrived before the port]
  let idSeq = 0;
  const newId = () => myTid() + ':' + (++idSeq);
  function register(p, id) {
    p[S].id = id; registry.set(id, p);
    const q = early.get(id);
    if (q) { early.delete(id); for (const [from, d] of q) onLink(from, d); }
  }
  const ensureId = (p) => { if (!p[S].id) register(p, newId()); return p[S].id; };

  // ---- cloning: V8 wire format; ports as host objects, SABs out of band --------------------
  function serialize(value, transferList, sourcePort, toThread) {
    const ports = [], abs = [], sabs = [];
    for (const t of transferList || []) {
      if (t instanceof MessagePort) {
        if (t === sourcePort) throw cloneError('Transfer list contains source port');
        if (t[S].closed) throw cloneError('MessagePort in transfer list is already detached');
        ports.push(t);
      } else if (t instanceof ArrayBuffer) {
        if (abs.includes(t)) throw cloneError('ArrayBuffer occurs in the transfer array more than once');
        abs.push(t);
      } else if (t !== undefined && t !== null) {
        throw cloneError('Value not transferable');
      }
    }
    class PortSerializer extends Serializer {
      _writeHostObject(o) {
        const i = ports.indexOf(o);
        if (i < 0) throw cloneError(o instanceof MessagePort ? 'Object that needs transfer was found in message but not listed in transferList' : '#<' + ((o && o.constructor && o.constructor.name) || 'Object') + '> could not be cloned.');
        this.writeUint32(i);
      }
      _getDataCloneError(m) { return cloneError(m); }
      _getSharedArrayBufferId(sab) { let i = sabs.indexOf(sab); if (i < 0) { sabs.push(sab); i = sabs.length - 1; } return i; }
    }
    const ser = new PortSerializer();
    abs.forEach((ab, i) => ser.transferArrayBuffer(i, ab));
    ser.writeHeader();
    ser.writeValue(value);
    const out = ser.releaseBuffer();
    const bytes = new Uint8Array(out.buffer, out.byteOffset, out.byteLength).slice();
    // transfer = move: the sender's buffers are detached, the receiver gets their contents
    const moved = abs.map((ab) => (typeof structuredClone === 'function' ? structuredClone(ab, { transfer: [ab] }) : ab.slice(0)));
    const movedPorts = toThread === null ? ports.map((p) => detachForTransfer(p)) : ports.map((p) => exportPort(p, toThread));
    return { bytes, abs: moved, sabs, ports: movedPorts };
  }
  function deserialize(msg) {
    class PortDeserializer extends Deserializer {
      _readHostObject() { return msg.ports[this.readUint32()]; }
      _getSharedArrayBuffer(i) { return msg.sabs[i]; }
    }
    const de = new PortDeserializer(msg.bytes);
    (msg.abs || []).forEach((ab, i) => de.transferArrayBuffer(i, ab));
    de.readHeader();
    return de.readValue();
  }

  // ---- the port ------------------------------------------------------------------------
  function hold(p) {
    const st = p[S], want = st.refed && st.started && !st.closed;
    if (want && !st.held) { st.held = true; if (realm.pending) realm.pending.n++; }
    else if (!want && st.held) { st.held = false; if (realm.pending) realm.pending.n--; }
  }
  function schedule(p) {
    const st = p[S];
    if (st.scheduled || !st.started || st.closed || !st.queue.length) return;
    st.scheduled = true;
    later(() => { st.scheduled = false; deliver(p, Infinity); });
  }
  function deliver(p, max) {
    const st = p[S];
    let n = 0;
    while (st.started && !st.closed && st.queue.length && n < max) {
      const msg = st.queue.shift(); n++;
      let value, type = 'message';
      try { value = deserialize(msg); } catch (e) { value = e; type = 'messageerror'; }
      getEmit().call(p, value, msg.ports, type);
    }
    schedule(p);
  }
  // a port moved within this thread: a new object, entangled with the same peer
  function detachForTransfer(p) {
    const st = p[S];
    const np = new MessagePort(INTERNAL);
    np[S].queue = st.queue; st.queue = [];
    np[S].peer = st.peer; if (st.peer) st.peer[S].peer = np;
    np[S].remote = st.remote;
    if (st.remote) { ensureId(np); link().send(st.remote.thread, { kind: 'moved', id: st.remote.id, peer: { thread: myTid(), id: np[S].id } }); }
    st.peer = null; st.remote = null; st.closed = true; st.detached = true; hold(p);
    if (st.id) registry.delete(st.id);
    return np;
  }
  // a port moved to another thread: described by id; whoever its peer is learns where it went
  function exportPort(p, dest) {
    const st = p[S], xid = newId();
    let peer = null;
    if (st.peer) {
      const Y = st.peer; ensureId(Y);
      Y[S].peer = null; Y[S].remote = { thread: dest, id: xid };
      peer = { thread: myTid(), id: Y[S].id };
    } else if (st.remote) {
      peer = st.remote;
      if (st.remote.thread !== dest) link().send(st.remote.thread, { kind: 'moved', id: st.remote.id, peer: { thread: dest, id: xid } });
    }
    // messages it received but had not delivered go with it (node moves them too)
    const queued = st.queue.filter((m) => !m.ports || !m.ports.length).map((m) => ({ bytes: m.bytes, abs: m.abs, sabs: m.sabs }));
    st.peer = null; st.remote = null; st.closed = true; st.detached = true; st.queue = []; hold(p);
    if (st.id) registry.delete(st.id);
    return { id: xid, peer, queued };
  }
  function importPort(desc) {
    const p = new MessagePort(INTERNAL);
    for (const m of desc.queued || []) p[S].queue.push({ bytes: m.bytes, abs: m.abs || [], sabs: m.sabs || [], ports: [] });
    setPeer(p, desc.peer);
    register(p, desc.id);           // after the queued ones: what arrived early is newer
    return p;
  }
  function setPeer(p, peer) {
    if (!peer) return;
    if (peer.thread === myTid()) {
      const Y = registry.get(peer.id);
      if (Y) { Y[S].remote = null; Y[S].peer = p; p[S].peer = Y; p[S].remote = null; }
    } else { p[S].remote = peer; p[S].peer = null; }
  }
  function closePort(p, fromRemote) {
    const st = p[S];
    if (st.closed) return;
    st.closed = true; hold(p);
    const peer = st.peer; st.peer = null;
    const remote = st.remote; st.remote = null;
    later(() => { const f = p[symbols.handle_onclose]; if (typeof f === 'function') f.call(p); });
    if (peer && !peer[S].closed) later(() => closePort(peer));
    if (remote && !fromRemote && link()) link().send(remote.thread, { kind: 'close', id: remote.id });
    if (st.group) { st.group.delete(p); st.group = null; }
    if (st.id) registry.delete(st.id);
  }

  // ---- the thread link: what other threads send us -----------------------------------------
  function onLink(from, d) {
    if (!d || typeof d !== 'object') return;
    if (d.kind === 'msg' || d.kind === 'moved' || d.kind === 'close') {
      const port = registry.get(d.id);
      if (!port) { if (d.kind !== 'close') { if (!early.has(d.id)) early.set(d.id, []); early.get(d.id).push([from, d]); } return; }
      if (d.kind === 'msg') {
        const ports = (d.ports || []).map(importPort);
        port[S].queue.push({ bytes: d.bytes, abs: d.abs || [], sabs: d.sabs || [], ports });
        schedule(port);
      } else if (d.kind === 'moved') setPeer(port, d.peer);
      else closePort(port, true);
      return;
    }
    if (typeof realm.onThreadControl === 'function') realm.onThreadControl(from, d);
  }

  class MessagePort {
    constructor(key) {
      if (key !== INTERNAL) throw new TypeError('Illegal constructor');
      this[S] = { id: null, queue: [], peer: null, remote: null, started: false, closed: false, refed: true, held: false, scheduled: false, group: null };
      const init = this[symbols.oninit];
      if (typeof init === 'function') init.call(this);
    }
    postMessage(value, transfer) {
      const st = this[S];
      let list = transfer;
      if (list && !Array.isArray(list) && typeof list === 'object' && 'transfer' in list) list = list.transfer;
      if (st.remote) {
        const m = serialize(value, list, this, st.remote.thread);
        if (st.closed || !st.remote) return;
        link().send(st.remote.thread, { kind: 'msg', id: st.remote.id, bytes: m.bytes, abs: m.abs, sabs: m.sabs, ports: m.ports });
        return;
      }
      const msg = serialize(value, list, this, null);
      if (st.closed) return;
      const targets = st.group ? [...st.group].filter((q) => q !== this) : (st.peer ? [st.peer] : []);
      for (const q of targets) {
        q[S].queue.push(st.group ? { bytes: msg.bytes, abs: msg.abs, sabs: msg.sabs, ports: [] } : msg);
        schedule(q);
      }
    }
    start() { const st = this[S]; if (st.closed) return; st.started = true; hold(this); schedule(this); }
    close() { closePort(this, false); }
    drain() { deliver(this, Infinity); }
    ref() { this[S].refed = true; hold(this); }
    unref() { this[S].refed = false; hold(this); }
    hasRef() { const st = this[S]; return !!(st.refed && !st.closed); }
  }

  class MessageChannel {
    constructor() {
      this.port1 = new MessagePort(INTERNAL);
      this.port2 = new MessagePort(INTERNAL);
      this.port1[S].peer = this.port2; this.port2[S].peer = this.port1;
    }
  }

  const groups = new Map();
  function broadcastChannel(name) {
    const p = new MessagePort(INTERNAL);
    let g = groups.get(name); if (!g) groups.set(name, g = new Set());
    g.add(p); p[S].group = g;
    return p;
  }

  // worker_threads' two ends of the environment channel: the parent's Worker handle port
  // ('wkr:<tid>') and the thread's getEnvMessagePort() ('env:<tid>')
  let envPort;
  const threads = {
    envPort() {
      if (!realm.thread) return undefined;
      if (envPort) return envPort;
      envPort = new MessagePort(INTERNAL);
      register(envPort, 'env:' + realm.thread.tid);
      envPort[S].remote = { thread: realm.thread.parentTid, id: 'wkr:' + realm.thread.tid };
      return envPort;
    },
    workerPort(tid) {
      const p = new MessagePort(INTERNAL);
      register(p, 'wkr:' + tid);
      p[S].remote = { thread: tid, id: 'env:' + tid };
      return p;
    },
    onLink,
  };

  return {
    MessagePort, MessageChannel, broadcastChannel,
    get DOMException() { return getDOMException(); },
    exposeLazyDOMExceptionProperty: (target) => {
      if (!Object.prototype.hasOwnProperty.call(target, 'DOMException')) {
        Object.defineProperty(target, 'DOMException', { value: getDOMException(), writable: true, configurable: true, enumerable: false });
      }
    },
    drainMessagePort: (p) => { if (p instanceof MessagePort) deliver(p, Infinity); },
    receiveMessageOnPort: (p) => {
      const st = p && p[S];
      if (!st) throw new TypeError('The "port" argument must be a MessagePort instance');
      if (!st.queue.length) return symbols.no_message_symbol;
      return deserialize(st.queue.shift());
    },
    stopMessagePort: (p) => { if (p && p[S]) { p[S].started = false; hold(p); } },
    checkMessagePort: (v) => v instanceof MessagePort,
    moveMessagePortToContext: () => { const e = new Error('moveMessagePortToContext is not supported in walios-node'); e.code = 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM'; throw e; },
    structuredClone: (value, options) => {
      const transfer = options && options.transfer;
      return deserialize(serialize(value, transfer, null, null));
    },
    setDeserializerCreateObjectFunction: () => {},
    JSTransferable: class JSTransferable {},
    [Symbol.for('walios.threads')]: threads,
  };
}

module.exports = { makeMessaging };
