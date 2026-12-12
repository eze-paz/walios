// floors: what each piece of a walios tab costs (plain headless chrome, OS private bytes of the tab process)
import { spawn } from 'node:child_process'; import { pathToFileURL } from 'node:url'; import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
process.env.RIG_SERVER_DIR = 'C:/w/pool-tools/srv';
const { startRig } = await import(pathToFileURL('C:/w/sp-mem/tests/walios/_rig-img.mjs').href);
const KDIR = process.argv[2], OUT = process.argv[3], BODY = fs.readFileSync(process.argv[4], 'utf8');
const sl = (ms) => new Promise((r) => setTimeout(r, ms));
const PROD = 'C:/w/bench-ri/prod'; const PH = [];
const AUTO = `<!doctype html><meta charset="utf-8"><script>
(async () => { const sl = (ms) => new Promise((r) => setTimeout(r, ms));
  const ph = async (s, w) => { await fetch('/phase/' + encodeURIComponent(s)); await sl(w === undefined ? 6000 : w); };
  const note = (s) => fetch('/phase/' + encodeURIComponent('# ' + s));
  const load = (u) => new Promise((res, rej) => { const e = document.createElement('script'); e.src = u; e.onload = res; e.onerror = rej; document.head.appendChild(e); });
  const blob = (src) => URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
  const stat = async () => { const r = await RIG.run('k', 'cat /proc/walios-mem', 60000); await note(r.out.trim().split(String.fromCharCode(10)).join(' | ')); };
  ${BODY}
  await ph('end', 0); })().catch((e) => fetch('/phase/err ' + encodeURIComponent(String(e && e.stack || e)).slice(0, 300)));</script>`;
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('phase/')) { PH.push([Date.now(), rel.slice(6)]); res.writeHead(200, h); res.end('ok'); return true; }
  if (rel === 'auto.html') { res.writeHead(200, { ...h, 'content-type': 'text/html' }); res.end(AUTO); return true; }
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7).split('?')[0]);
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel.split('?')[0]);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (f && process.env.BUSYBOX_FILE && /busybox\.wasm$/.test(f)) f = process.env.BUSYBOX_FILE;
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'last-modified': fs.statSync(f).mtime.toUTCString(), 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
const rig = await startRig({ nocoi: !!process.env.NOCOI, kernels: { K: KDIR }, route, wisp: true });
const exe = process.env.BROWSER_EXE;
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'nodt-'));
const ch = spawn(exe, ['--headless=new', `--user-data-dir=${ud}`, '--no-first-run', '--no-proxy-server', '--no-sandbox', '--disable-background-networking', '--disable-extensions', ...(process.env.JSFLAGS ? ['--js-flags=' + process.env.JSFLAGS] : []), rig.base + '/auto.html'], { stdio: 'ignore' });
const tag = path.basename(ud); const vqf = OUT + '.vq.jsonl'; try { fs.unlinkSync(vqf); } catch (_) {}
const vq = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'C:/Users/aezequiel/AppData/Local/Temp/claude/s/115876702363/scratchpad/mem/vq3.ps1', '-Tag', tag, '-EveryMs', '700', '-Out', vqf], { stdio: 'ignore', windowsHide: true });
const t0 = Date.now(); const marks = [];
try {
  for (;;) { if (Date.now() - t0 > +(process.env.CAP || 170000)) { console.log('CAP'); break; }
    const p = PH.shift(); if (!p) { await sl(100); continue; } let d = p[1]; try { d = decodeURIComponent(d); } catch (_) {}
    if (d.startsWith('# ')) { console.log('   ' + d.slice(0, 1500)); marks.push({ t: p[0], note: d }); continue; }
    marks.push({ t: p[0], ph: d }); if (d === 'end' || d.startsWith('err')) { console.log(d); break; } }
  await sl(300);
  const L = fs.existsSync(vqf) ? fs.readFileSync(vqf, 'utf8').trim().split('\n').filter(Boolean).map((x) => { try { return JSON.parse(x); } catch (_) { return null; } }).filter(Boolean) : [];
  // vq lines carry seconds since the sampler started; map by arrival order using file mtime is fragile -> use sampler s + its own start
  const st = 0;
  const phs = marks.filter((m) => m.ph);
  const NAME = { 8192: 'procMem', 32768: 'malloc', 16384: 'buffers', 4096: 'jsHeap', 64: 'staging', 0: 'small', 512: 'c512', 1024: 'c1024', 1: 'c1', 8: 'c8' };
  for (let i = 0; i < phs.length - 1; i++) { const a = phs[i].t, b = phs[i + 1].t; const xs = L.filter((x) => x.ts > a + 800 && x.ts <= b - 50 && x.v && x.v.cls);
    if (!xs.length) { console.log(phs[i].ph.padEnd(12) + ' (no sample)'); continue; } const x = xs[xs.length - 1], pk = xs.reduce((m, y) => y.v.ram > m.v.ram ? y : m);
    const fmt = (y) => 'reserved ' + String(y.v.com).padStart(4) + '  inRAM ' + String(y.v.ram).padStart(4) + '  ' + y.v.cls.map((c) => (NAME[c[0]] || 'c' + c[0]) + ' x' + c[1] + ' ' + c[2] + '/' + c[3]).join(', ');
    console.log(phs[i].ph.padEnd(12) + ' ' + xs.length + ' samples; last: ' + fmt(x)); if (pk !== x) console.log(''.padEnd(12) + ' peak: ' + fmt(pk)); }
} finally { try { vq.kill(); } catch (_) {} try { ch.kill(); } catch (_) {} await rig.close(); await sl(1200); try { fs.rmSync(ud, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch (_) {} }
