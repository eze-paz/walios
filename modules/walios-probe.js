// sandpie /modules/walios-probe.js — the walios monitor's speed probe (a dedicated Worker,
// i.e. one more OS thread, competing for cores exactly like a walios process does).
//
// It times a wasm loop whose body is a DEPENDENT chain of 16 integer ops (add y, xor z,
// alternating; y and z are runtime arguments so the compiler cannot fold them). Each op
// needs the previous result and takes one cycle on any modern CPU, so ops per second is
// roughly the clock this thread is getting: "effective GHz". Idle, that is the core's
// clock (turbo included); when walios threads outnumber the cores, the OS time-slices and
// the reading drops in proportion -- which per-process CPU % cannot see.
//
// IN  { t: 'probe', ms }      run ~ms of work (median of 3 runs)
// OUT { t: 'probe', ghz, ms }
'use strict';
// (func (param n y z) (result i32) (local x) loop 8x(x = (x + y) ^ z) n-- br_if end x)
function moduleBytes() {
  const body = [0x01, 0x01, 0x7f, 0x03, 0x40];                       // 1 local i32; loop
  for (let k = 0; k < 8; k++) body.push(0x20, 0x03, 0x20, 0x01, 0x6a, 0x20, 0x02, 0x73, 0x21, 0x03);
  body.push(0x20, 0x00, 0x41, 0x01, 0x6b, 0x22, 0x00, 0x0d, 0x00, 0x0b, 0x20, 0x03, 0x0b);   // n-1, tee, br_if 0, end; x; end
  const sec = (id, bytes) => [id, bytes.length, ...bytes];
  return new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...sec(1, [0x01, 0x60, 0x03, 0x7f, 0x7f, 0x7f, 0x01, 0x7f]),
    ...sec(3, [0x01, 0x00]),
    ...sec(7, [0x01, 0x04, 0x73, 0x70, 0x69, 0x6e, 0x00, 0x00]),       // export "spin"
    ...sec(10, [0x01, body.length, ...body])]);
}
const OPS = 16;
const spin = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes())).exports.spin;
let iters = 1e5, sink = 0;
function once() { const t0 = performance.now(); sink ^= spin(iters, 0x9e3779b9 | 0, sink | 1); return performance.now() - t0; }
function rate(ms) {   // ops per ms of one ~ms run; adapts iters to hit ms
  let dt = once();
  while (dt < ms / 4) { iters *= 4; dt = once(); }
  const r = iters * OPS / dt;
  iters = Math.max(1e4, Math.round(r * ms / OPS));
  return r;
}
// Warm up until the optimizing tier is in (two runs within 5%), so the first reading is not
// the baseline compiler's.
{ let last = 0; const t0 = performance.now();
  while (performance.now() - t0 < 400) { const r = rate(5); if (last && Math.abs(r - last) / last < 0.05) break; last = r; } }
self.onmessage = (e) => {
  const m = e.data || {};
  if (m.t !== 'probe') return;
  const each = Math.max(2, (m.ms || 20) / 3);
  const rs = [rate(each), rate(each), rate(each)].sort((a, b) => a - b);
  self.postMessage({ t: 'probe', ghz: rs[1] / 1e6, ms: each * 3, sink: sink & 1 });
};
self.postMessage({ t: 'ready' });
