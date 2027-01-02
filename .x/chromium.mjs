// Chromium's launch in demos/desktop.html: from the command to a page in its window (a file that computes for a moment, then shows one colour)
import http from 'node:http'; import { spawnSync } from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright'), ROOT = process.cwd(), req = JSON.parse(fs.readFileSync('.x/req.json'));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' };
const COLORS = ['aa00ff', '00aaff', 'ff00aa', 'aaff00', 'aa00ff', '00aaff', 'ff00aa', 'aaff00', 'aa00ff'].slice(0, req.launches || 4);
const LOOP = ['cd /root; read go; deskenv', `for c in ${COLORS.join(' ')}; do`, "echo \"<body bgcolor=#$c><script>let s=0;for(let i=0;i<3e5;i++)s=(s*31+i)|0;document.title=s</script>\" > /root/t.html",
  'rm -rf /tmp/chromium; echo "__LAUNCH $c"; chromium file:///root/t.html & p=$!', 'read go; kill $p; wait $p; echo "__GONE $c"; read go; done', 'wait $S'].join('\n');
async function once(tag, wasm, env) {
  const blink = fs.readFileSync(`o/${wasm}.wasm`), sha = crypto.createHash('sha256').update(blink).digest('hex');
  let port; const srv = http.createServer((q, r) => {
    const u = decodeURIComponent(q.url.split('?')[0]), h = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'cross-origin' };
    let d = null;
    try {
      if (u.endsWith('/blink.wasm')) { d = blink; console.log('# asked for', u); }
      else if (u === '/dlc/chromium.tar.gz') { r.writeHead(200, { ...h, 'Content-Type': 'application/gzip', 'Content-Length': fs.statSync('dlc/chromium.tar.gz').size }); fs.createReadStream('dlc/chromium.tar.gz').pipe(r); return; }
      else {
        d = fs.readFileSync(path.join(ROOT, u));
        if (u === '/package-index.json') {
          const x = JSON.parse(d), to = (f, url, s) => { const e = x.files[f]; for (const k of Object.keys(e)) if (/^https?:/.test(e[k])) e[k] = url; if (s) e.sha256 = s, e.size = blink.length; };
          to('blink.wasm', `http://127.0.0.1:${port}/x/blink.wasm?v=${sha.slice(0, 8)}`, sha); to('chromium.tar.gz', `http://127.0.0.1:${port}/dlc/chromium.tar.gz`); d = JSON.stringify(x);
        } else if (u === '/demos/desktop.html') {
          const s = d.toString(), a = "    'wait $S',"; if (s.split(a).length !== 2) throw new Error('desktop.html changed');
          d = s.replace("const logEl = $('log');", "const logEl = $('log'); self.__desktopLog = () => logText;").replace(a, () => '    ' + JSON.stringify(LOOP).replaceAll('</', '<\\/') + ',').replace("env: { WALIOS_DESKTOP: '1',", () => "env: { ..." + JSON.stringify(env) + ", WALIOS_DESKTOP: '1',");
        }
      }
    } catch (e) { r.writeHead(404, h); r.end(); return; }
    r.writeHead(200, { ...h, 'Content-Type': TYPES[path.extname(u)] || 'application/octet-stream' }); r.end(d);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); port = srv.address().port;
  const dir = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || '/tmp', 'prof-'));
  const b = await chromium.launchPersistentContext(dir, { headless: true, args: ['--enable-logging=stderr', '--log-level=2'], viewport: { width: 1280, height: 800 } });
  let pg; const why = async () => { try { await pg.evaluate(() => document.getElementById('logbtn').click()); console.log((await pg.evaluate(() => document.getElementById('log').textContent)).replace(/.*no WISP bridge.*\n/g, '').slice(-2500).replace(/^/gm, '#   ')); } catch (e) { console.log('#', e.message.slice(0, 200)); } };
  try {
    pg = await b.newPage(); pg.on('crash', () => { const m = spawnSync('bash', ['-c', 'free -m | sed -n 2p; ls /tmp/cores']).stdout.toString(); console.log('# CRASHED', tag, new Date().toISOString(), m.replace(/\n/g, ' ')); }); pg.on('pageerror', (e) => console.log('# page:', e.message.slice(0, 200)));
    await pg.goto(`http://127.0.0.1:${port}/demos/desktop.html?wisp=off&noreadme`);
    await pg.waitForFunction(() => self.__desktop && !document.getElementById('intro'), null, { timeout: 180000, polling: 200 });   // (the desktop is drawn: its newline has started the loop)
    const t = []; let t0 = Date.now();
    for (let i = 0; i < COLORS.length; i++) {
      const c = COLORS[i];
      const ok = await pg.waitForFunction((c) => { const x = document.getElementById('x'), d = x.getContext('2d').getImageData(0, 0, x.width, x.height).data; let n = 0, m = 0; const r = parseInt(c.slice(0, 2), 16), g = parseInt(c.slice(2, 4), 16), b = parseInt(c.slice(4), 16);
        for (let i = 0; i < d.length; i += 4 * 101) { m++; if (Math.abs(d[i] - r) < 6 && Math.abs(d[i + 1] - g) < 6 && Math.abs(d[i + 2] - b) < 6) n++; } if (n > m / 5) return 1; const l = self.__desktopLog ? self.__desktopLog() : ''; return l.slice(l.lastIndexOf('__LAUNCH')).includes('[host] trap') ? 2 : 0; }, c, { timeout: i ? 60000 : 120000, polling: 50 }).then((h) => h.jsonValue(), () => 0);
      t.push(ok === 1 ? ((Date.now() - t0) / 1000).toFixed(2) : ok ? 'TRAP' : 'NEVER'); if (ok !== 1) { console.log('# ' + tag + ' launch ' + i); await why(); await pg.screenshot({ path: `out/${tag}-${i}-${Date.now()}.png`, timeout: 10000 }).catch(() => 0); break; }
      const nl = () => pg.evaluate(() => self.__desktopWorker.postMessage({ t: 'stdin', data: '\n' }));
      await nl(); await pg.waitForTimeout(1500); if (i + 1 < COLORS.length) { t0 = Date.now(); await nl(); }
    }
    console.log('out chromium', tag, 'first (with unpacking)', t[0], 'next', t.slice(1).join(' '));
  } catch (e) { console.log('out chromium', tag, 'FAILED', e.message.slice(0, 300)); await why(); } finally { await Promise.race([b.close(), new Promise((r) => setTimeout(r, 15000))]); spawnSync('pkill', ['-9', '-f', dir]); srv.closeAllConnections(); srv.close(); try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {} }
}
const V = req.chrome ? req.chrome.map((b) => ({ tag: b, build: b })) : [{ tag: '144', build: '144' }, ...req.variants.filter((v) => !/^bad/.test(v.tag))];
for (let k = 0; k < (req.chromium || 1); k++) for (const v of (k + Number(process.env.JOB || 0)) % 2 ? V : [...V].reverse()) if (performance.now() < 33 * 60e3) await once(v.tag, v.build, v.env || {});
process.exit(0);
