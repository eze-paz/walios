// The host worker of t-bench.mjs: what a walios host (an app's worker) does for its agent's shell tool. It loads walios's
// kernel/walios-backend.js, makes one `new Worker('/walios/kernel/wali-worker.js')` for a conversation, sends host-cfg, opfs-sab,
// wisp-sab, and for each command WALIOS_BACKEND.runMessage({ kind: 'tool', pkgs, ... }), answering host calls with hostChannel().
// ?engine=penguin first calls PenguinTab.patch(), so that same `new Worker` gets Penguin (the real Linux kernel); ?engine=walios
// leaves walios's own JS kernel. ?part=cmds|net|git picks the work; it posts {t:'r', ...} per timed run and {t:'done'}.
const Q = new URLSearchParams(self.location.search), ENGINE = Q.get('engine'), PART = Q.get('part'), WARM = +(Q.get('warm') || 4), CMD_TMO = +(Q.get('cmdtmo') || 60) * 1000;
self.WALIOS_CONFIG = { packageIndex: '/local-index.json', mirrors: ['local', 'dropbox'] };
importScripts('/walios/kernel/walios-backend.js'); const WB = self.WALIOS_BACKEND;
if (ENGINE === 'penguin') { importScripts('/walios/penguin/kernel/tab.js'); PenguinTab.patch(); }
const BASE = '/walios/kernel/', CFG = { t: 'host-cfg', appDir: 'app', sharedDir: 'app-shared', cacheDir: '.app-cache', privateDirs: [] };
const log = (s) => postMessage({ t: 'log', s }), now = () => performance.now();
const pkgs = WB.pkgIndex(BASE);
function ensure() {   // one conversation's kernel, its file channel and its network worker, as a host makes them
  const OW = new Worker(BASE + 'opfs-worker.js'); OW.postMessage(CFG);
  const w = new Worker(BASE + 'wali-worker.js?v=' + (WB.WORKER_V || 'x')); w.postMessage(CFG);
  const sab = new SharedArrayBuffer(32 + (1 << 20)); OW.postMessage({ t: 'sab', sab, scope: 'conv0' }); w.postMessage({ t: 'opfs-sab', sab, scope: 'conv0' });
  const ww = new Worker(BASE + 'wisp-worker.js'), wsab = new SharedArrayBuffer(32 + 65536 + 4104); ww.postMessage({ t: 'sab', sab: wsab, url: Q.get('relay') }); w.postMessage({ t: 'wisp-sab', sab: wsab });
  const hc = WB.hostChannel({ worker: w, onScreen: () => {}, pkgs });
  return { w, hc };
}
async function run(k, script, o = {}) {
  const t0 = now();
  const msg = await WB.runMessage({ kind: 'tool', base: BASE, busybox: WB.BUSYBOX, pkgs, manifest: {}, blobs: o.blobs || {}, argv: ['busybox', 'sh', '-c', script], pty: false, cols: 120, rows: 40, env: o.env });
  return new Promise((resolve) => { let out = '', err = '', done = false; const tmo = o.tmo || CMD_TMO;
    const end = (r) => { if (done) return; done = true; clearTimeout(timer); resolve({ ms: now() - t0, out, err, ...r }); };
    const timer = setTimeout(() => { k.w.postMessage({ t: 'killall' }); setTimeout(() => end({ code: 'timeout' }), 3000); err += '[timeout after ' + tmo / 1000 + ' s]'; }, tmo);
    k.w.onmessage = (ev) => { const m = ev.data;
      if (m.t === 'out') { if (m.fd === 1) out += m.s; else err += m.s; }
      else if (m.t === 'boot') k.w.postMessage({ t: 'stdin-eof' });
      else if (m.t === 'hostcall') k.hc.hostcall(m);
      else if (m.t === 'tar-mounted') k.hc.mounted(m);
      else if (m.t === 'exit') end({ code: m.code }); };
    k.w.onerror = (e) => end({ code: 'error', err: err + ' [worker error: ' + (e.message || e) + ']' });
    k.w.postMessage(msg); });
}
const sections = (text) => text.replace(/\r\n/g, '\n').split(/^#: /m).slice(1).map((s) => { const i = s.indexOf('\n'); return { name: s.slice(0, i).trim(), script: s.slice(i + 1).trim() + '\n' }; });
const report = (name, pass, r) => postMessage({ t: 'r', engine: ENGINE, name, pass, ms: Math.round(r.ms * 10) / 10, code: r.code, out: r.out.slice(0, 200) + (r.code !== 0 ? ' | ' + r.err.slice(-500) : '') });
const buf = async (u) => new Uint8Array(await (await fetch(u)).arrayBuffer());
async function main() {
  if (+Q.get('idle')) await new Promise((r) => setTimeout(r, +Q.get('idle')));   // IDLE=ms: the page sits that long before its first command (Penguin boots at patch())
  const k = ensure();
  let r = await run(k, 'true', { tmo: 90000 }); report('first-run', 0, r);   // boots the kernel (Penguin: Linux) in this tab
  r = await run(k, 'true'); report('true', 0, r);
  if (PART === 'cmds') {
    const list = sections(await (await fetch('/bench/' + (Q.get('cmdfile') || 'bench-commands.sh'))).text()), setup = list.shift(), only = new RegExp(Q.get('only') || '.');
    r = await run(k, setup.script, { blobs: { '/tmp/proj.tar': await buf('/bench/proj.tar') }, tmo: 90000 }); report('setup', 0, r);
    for (let p = 0; p <= WARM; p++) for (const c of list.filter((c) => only.test(c.name))) report(c.name, p, await run(k, c.script));
  } else if (PART === 'net') {
    r = await run(k, 'python3 -c pass', { blobs: { '/tmp/bench-net.py': await buf('/bench/bench-net.py') } }); report('py-warm', 0, r);
    for (let p = 0; p < WARM; p++) {
      r = await run(k, 'python3 /tmp/bench-net.py ' + Q.get('sizes'), { tmo: 100000 }); report('bench-net', p, r);
      for (const m of r.out.matchAll(/^B (\S+) ([\d.]+)/gm)) report(m[1], p, { ms: +m[2], code: 0, out: '', err: '' });
      r = await run(k, 'curl -s -o /dev/null -w "%{size_download}" "http://web.test/down?n=' + Q.get('big') + '"', { tmo: 100000 }); report('curl_download_' + Math.round(Q.get('big') / 1e6) + 'MB', p, r);
    }
  } else if (PART === 'git') {
    for (const c of sections(await (await fetch('/bench/bench-git.sh')).text()).filter((c) => new RegExp(Q.get('only') || '.').test(c.name))) report(c.name, 0, await run(k, c.script, { env: { REPO: Q.get('repo'), DIR: Q.get('dir') || '/root' }, tmo: CMD_TMO }));
  }
  postMessage({ t: 'done' });
}
main().catch((e) => { log('FAIL harness: ' + (e.stack || e)); postMessage({ t: 'done' }); });
