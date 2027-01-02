// The launch of Alpine's Chromium (x86-64, single process, ~30 threads) in demos/desktop.html, headless: from the command to a page drawn
// and its script's work done. Each pass: a fresh browser (the downloads stay in its cache), 144 and req.json's variants, order reversed every round.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import { createRequire } from 'node:module'; import { execSync } from 'node:child_process';
const PW = createRequire(path.resolve('tests/x86/x.js'))('playwright').chromium, q = JSON.parse(fs.readFileSync('.x/req.json')), DIR = process.env.RUNNER_TEMP + '/prof';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' };
let bad = false, list = Buffer.alloc(0), build = '', env = '';
const PAGE = `<!doctype html><meta charset=utf-8><title>t</title><style>body{margin:0;font:16px sans-serif;background:#f0f}td,th{border:1px solid #999;padding:2px 6px}.g{display:flex;flex-wrap:wrap;gap:8px}.g div{border-radius:6px;background:#eef;padding:8px;width:140px}#b{position:fixed;inset:0;background:#f0f}</style><div class=g id=g></div><table id=t></table><div id=p></div><div id=b></div>
<script>let h='';for(let i=0;i<120;i++)h+='<div>Card '+i+' lorem ipsum dolor sit amet</div>';g.innerHTML=h;h='';for(let i=0;i<200;i++)h+='<tr><td>'+i+'<td>row '+i*i+'<td>value '+(i/7).toFixed(3);t.innerHTML=h;h='';for(let i=0;i<150;i++)h+='<p>'+'The quick brown fox jumps over the lazy dog. '.repeat(6);p.innerHTML=h;
onload=()=>setTimeout(()=>{let a=[];for(let r=0;r<6;r++){a=[];for(let i=0;i<20000;i++)a.push({k:'n'+i*7%1000,v:i});a.sort((x,y)=>x.k<y.k?-1:1);a=JSON.parse(JSON.stringify(a));for(let i=0;i<40;i++){document.body.style.width=900+i+'px';document.body.offsetHeight}}b.style.background=a.length==20000?'#0ff':'#f00'},5000)</script>`;
const sq = (s) => s.replace(/`|\$\{|\\/g, '\\$&').replace(/<\/script/g, '<\\/script');
const inject = () => `exec 4<&0; ( read x <&4; deskenv; cat > /tmp/p.html <<'__P'
${PAGE}
__P
ask() { exec 3<>/dev/hostcall; printf '{"t":"call","id":7001,"op":"%s","plain":1,"args":%s}\\n' "$1" "$2" >&3; IFS= read -r reply <&3; exec 3>&-; }
ask chromium '{"stage":"get"}'; ask mount '{"url":"pkg:chromium.tar.gz","prefix":"/opt/x86_64"}'; rm -f /opt/x86_64/hot.list
echo __MOUNTED; read x <&4; ( sed -i 's/>>.tmp.chromium.log 2>&1/>\\/tmp\\/chromium.log 2>\\&1/' /usr/bin/chromium; export ${env || 'X=1'}; exec chromium --window-size=1200,760 --window-position=0,0 file:///tmp/p.html ) & read x <&4; pkill chromium; pkill blink; sleep 6; echo; grep -a '^T \\|hot' /tmp/chromium.log; ls -l /hot.rec /hot.list; echo __LIST; [ -e /hot.rec ] && gzip -c /hot.rec | base64; echo __END ) &`;
const srv = http.createServer((r, s) => { const u = decodeURIComponent(r.url.split('?')[0]); let d, p = path.resolve('.' + u);
  const h = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'cross-origin', 'cache-control': 'no-store' };
  try { if (u === '/list.tar.gz') d = list; else if (/^\/blink-/.test(u)) d = fs.readFileSync('o/' + build + '.wasm'); else d = fs.readFileSync(p);
    if (u === '/demos/desktop.html') { d = d.toString(); const rep = (a, b) => { if (d.split(a).length !== 2) throw Error('patch ' + a); d = d.replace(a, () => b); };
      rep("/[?&]noreadme\\b/.test(location.search) ? ''", "/[?&]noreadme\\b/.test(location.search) ? `" + sq(inject()) + '`');
      rep("const log = (s) => {", "self.__raw = ''; const log = (s) => { self.__raw += s;");
      rep("DEMO_TARS.map((t) => [t, '/'])", "DEMO_TARS.map((t) => [t, '/']).concat([['/list.tar.gz?t=" + Date.now() + "', '/']])"); }
    if (u === '/kernel/walios-backend.js') { d = d.toString(); const a = "blink: art('blink.wasm?v=144')"; if (!d.includes(a)) throw Error('patch blink'); d = d.replace(a, "blink: '/blink-" + build + ".wasm'"); }
  } catch (e) { if (/patch/.test(e.message)) console.log('out', e.message); s.writeHead(404, h); s.end(); return; }
  s.writeHead(200, { ...h, 'content-type': TYPES[path.extname(u)] || 'application/octet-stream' }); s.end(d); });
await new Promise((r) => srv.listen(8766, '127.0.0.1', r));
const cpu = () => { const a = fs.readFileSync('/proc/stat', 'utf8').split('\n')[0].trim().split(/\s+/).slice(1).map(Number); return (a[0] + a[1] + a[2] + a[5] + a[6]) / 100; };
const rss = () => Number(execSync("ps -eo rss,args | grep -i [h]eadless | awk '{s+=$1} END {print int(s/1024)}'").toString());
async function pass(tag, b, e, rec) {
  build = b; env = Object.entries({ ...e, ...(rec ? { BLINK_HOTREC: '/hot.rec' } : {}) }).map(([k, v]) => k + '=' + v).join(' ');
  const br = await PW.launchPersistentContext(DIR, { headless: true, viewport: { width: 1280, height: 800 } }), pg = await br.newPage();
  pg.on('pageerror', (e) => console.log('out pageerror', e.message.slice(0, 200)));
  const raw = (re, ms) => pg.waitForFunction((s) => new RegExp(s).test(self.__raw || ''), re, { timeout: ms, polling: 200 });
  const key = () => pg.evaluate(() => self.__desktopWorker.postMessage({ t: 'stdin', data: '\n' }));
  // one colour over most of a 32x20 picture of the screen
  const colour = (c, ms) => pg.waitForFunction((c) => { const k = self.__k ||= Object.assign(document.createElement('canvas'), { width: 32, height: 20 }), g = self.__g ||= k.getContext('2d', { willReadFrequently: true }); g.drawImage(document.getElementById('x'), 0, 0, 32, 20); const d = new Uint32Array(g.getImageData(0, 0, 32, 20).data.buffer); let n = 0; for (const x of d) n += (x >>> 0) === c; return n > 300; }, c, { timeout: ms, polling: 50 });
  try {
    await pg.goto('http://127.0.0.1:8766/demos/desktop.html?wisp=off&noreadme'); await raw('__MOUNTED', 240000); await pg.waitForTimeout(6000);
    const t0 = Date.now(), c0 = cpu(); await key(); await colour(0xffff00ff, 180000); const t1 = Date.now(), c1 = cpu(); await colour(0xffffff00, 180000); const t2 = Date.now(), c2 = cpu(), mb = rss();
    if (rec) { await pg.waitForTimeout(6000); } await key(); await raw('__END', 90000).catch(() => {}); const s = await pg.evaluate(() => self.__raw);
    console.log('vtime', tag, 'chromium open', ((t1 - t0) / 1e3).toFixed(2), 'cpu', (c1 - c0).toFixed(1), 'work', ((t2 - t1) / 1e3).toFixed(2), 'cpu', (c2 - c1).toFixed(1), 'total', ((t2 - t0) / 1e3).toFixed(2), 'cpu', (c2 - c0).toFixed(1), 'MB', mb, (s.match(/^T hot.*/gm) || ['']).pop());
    if (rec) { const L = /__LIST\n([\s\S]*?)__END/.exec(s); const f = L && L[1].trim() && zlib.gunzipSync(Buffer.from(L[1], 'base64')); console.log('out list', f && f.length, L && L[1].length); if (f) { fs.mkdirSync('dl/list', { recursive: true }); fs.writeFileSync('dl/list/hot.list', f); execSync('tar czf list.tar.gz -C dl/list .'); list = fs.readFileSync('list.tar.gz'); } }
  } catch (x) { bad = true; console.log('out FAIL', tag, x.message.split('\n')[0]); console.log((await pg.evaluate(() => self.__raw).catch(() => '') || '').slice(-3000).replace(/^/gm, 'out | ')); await pg.screenshot({ path: 'fail.png' }).catch(() => {}); }
  await br.close();
}
fs.mkdirSync('dl/list', { recursive: true }); fs.writeFileSync('dl/list/none', ''); execSync('tar czf list.tar.gz -C dl/list .'); list = fs.readFileSync('list.tar.gz');
for (let i = 0; i < 3; i++) { bad = false; await pass('warmup', '144', {}); if (!bad) break; } if (bad) process.exit(1); if (q.rec) await pass('rec', q.rec, {}, true);
const v = [{ tag: '144', build: '144' }, ...(q.variants || [])];
for (let i = 0; i < (q.rounds || 2); i++) for (const x of i % 2 ? [...v].reverse() : v) await pass(x.tag, x.build, x.env || {});
srv.close(); process.exit(0);
