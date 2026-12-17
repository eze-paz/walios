// The virtio network card for net-router.js. Compared with the host package's ethernetDevice it offers Linux the big-packet features
// every real virtio card has: Linux hands over up to 64 KB of TCP data at once (and takes as much), without checksums.
import { VirtioDevice, public_handle } from './virtio/device.js';
const F = { CSUM: 0n, GUEST_CSUM: 1n, MAC: 5n, GUEST_TSO4: 7n, HOST_TSO4: 11n, MRG_RXBUF: 15n }, VHDR = 12;
class Nic extends VirtioDevice {
  chains = []; pending = []; hold = null; router = null; onroom = null; frames = [0, 0];
  constructor(mac) { super({ id: 1, queues: 2, features: Object.values(F).reduce((a, b) => a | (1n << b), 0n), config: Uint8Array.from(mac) }); }
  get waiting() { return this.pending.length; }
  // A packet spread over several buffers must show up in Linux all at once: its first buffer is reported last.
  attach(ctx) { const say = ctx.publish_completion; return super.attach({ ...ctx, publish_completion: (vq, irq, c) => { if (this.hold) this.hold.push([vq, irq, c]); else say(vq, irq, c); } }, this.say = say); }
  kick(vq, queue) {
    if (vq === 0) { for (const c of queue) this.chains.push(c); this.flush(); return; }
    for (const chain of queue) { const d = [...chain], first = d[0].array; this.frames[0]++;
      this.router.input(new Uint8Array(first.buffer, VHDR)); chain.release(0); }     // the readable pieces lie one after the other in one buffer of their own
    this.router.flush();
  }
  send(b) { if (this.stopped) return; this.pending.push(b); if (this.pending.length === 1) this.flush(); }
  flush() {
    let sent = false;
    while (this.pending.length) { const b = this.pending[0]; let room = 0, n = 0; const bufs = [];
      while (room < b.length && n < this.chains.length) { const w = [...this.chains[n++]].map((x) => x.array); bufs.push(w); for (const a of w) room += a.length; }
      if (room < b.length) break;
      b[10] = n & 255; b[11] = n >> 8; let o = 0; this.hold = [];
      for (let i = 0; i < n; i++) { const from = o; for (const a of bufs[i]) { const k = Math.min(a.length, b.length - o); if (k > 0) { a.set(b.subarray(o, o + k)); o += k; } } this.chains[i].release(o - from); }
      const h = this.hold; this.hold = null; for (const x of h.reverse()) this.say(...x);
      this.chains.splice(0, n); this.pending.shift(); this.frames[1]++; sent = true; }
    if (sent) this.onroom?.();
  }
  reset() { this.chains.length = 0; }
  stop() { this.chains.length = this.pending.length = 0; this.router?.close(); }
}
export const netDevice = (mac) => { const nic = new Nic(mac); return { nic, handle: public_handle(nic, { macAddress: mac }) }; };
