// x86 pilot, walios half: every case plan.mjs made, run in the REAL walios kernel (headless
// Chromium) through Blink (blink.wasm, the x86-64 emulator): the package's x86-64
// root mounted at /opt/x86_64 and overlaid on / (BLINK_OVERLAYS), the case's program started as
// `blink -0 PROG ARGV0 ARGS` -- what the kernel's x86 exec hook does for an x86 ELF.
// Judged like farm e2e: exe/meta = the output the native run printed (program-name words
// dropped), lang = the import printed __ok, lib = musl's loader resolved it, data = files there.
//
//   node tests/x86/run.mjs --cases <dir with cases.json + x/> --rt <busybox.wasm busybox.links
//        rootfs.tar.gz blink.wasm> --kernel <dir> [--out res.json]
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const CASES = path.resolve(arg('cases')), RT = path.resolve(arg('rt')), KERNEL = path.resolve(arg('kernel'));
const ENGINES = ['coi'];   // SAB is the only engine; results keep the engine key
const OUT = arg('out', 'x86-results.json');
const cases = JSON.parse(fs.readFileSync(path.join(CASES, 'cases.json'), 'utf8'));
const LINKS = fs.readFileSync(path.join(RT, 'busybox.links'), 'utf8').split(/\s+/).filter((l) => l.startsWith('/'));
const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const NOSTART = /not found|No such file or directory|can't open|Can't locate|ModuleNotFoundError|ImportError|Exec format error|Permission denied|bad interpreter|cannot execute/i;

function cmdOf(c) {
  if (c.kind === 'data') return c.probe.map((f) => `test -e ${q('/opt/x86_64/' + f)} || echo "MISSING /${f}"`).join('; ') + '; echo __checked';
  // X86_ARGV: {id: [another command line]}, for debugging one case
  const [p, ...a] = JSON.parse(process.env.X86_ARGV || '{}')[c.t] || c.argv;
  // X86_BLINK: extra blink flags when debugging (e.g. -s for an strace), X86_TAIL: show the end of the output
  // X86_REPEAT: run it that many more times and say how many failed (a failure that comes and goes)
  const rep = Number(process.env.X86_REPEAT || 0);
  const again = rep ? `n=0; i=0; while [ $i -lt ${rep} ]; do ${process.env.X86_TO ? 'timeout ' + process.env.X86_TO + ' ' : ''}blink -0 ${q(p)} ${q(p)} ${a.map(q).join(' ')} >/dev/null 2>/tmp/r </dev/null || { n=$((n+1)); head -c 90 /tmp/r | head -n 1; }; i=$((i+1)); done; echo "__failed $n of ${rep}"; ` : '';
  if (c.kind === 'exact') return 'sh /opt/x86_64/.own.sh; ' + again + `${process.env.X86_TO ? 'timeout ' + process.env.X86_TO + ' ' : ''}blink ${process.env.X86_BLINK || ''} -0 ${q(p)} ${q(p)} ${a.map(q).join(' ')} >/tmp/o 2>/tmp/e </dev/null; echo "__rc=$?"; head -c 3000 /tmp/o; echo; echo __err; head -c 1500 /tmp/e; echo; echo ...; tail -c ${process.env.X86_TAIL || 1500} /tmp/e${process.env.X86_GREP ? `; echo; echo __grep; grep -E ${q(process.env.X86_GREP)} /tmp/l | cut -c1-240 | sort | uniq -c | sort -rn | head -60` : ''}${process.env.X86_LISTOUT ? '; echo; echo __LIST; gzip -c /hot.rec | base64; echo __END' : ''}`;
  const show = process.env.X86_TAIL ? `tail -c ${process.env.X86_TAIL} /tmp/o` : 'head -c 3000 /tmp/o';
  return `${process.env.X86_TO ? "timeout " + process.env.X86_TO + " " : ""}blink ${process.env.X86_BLINK || ''} -0 ${q(p)} ${q(p)} ${a.map(q).join(' ')} >/tmp/o 2>&1 </dev/null; echo "__rc=$?"; ${show}`;
}
function judge(c, r) {
  const out = r.out || '';
  if (r.timeout) return ['timeout', norm(out.slice(-300))];
  if (/\[host\] trap|RuntimeError|unreachable|memory access out of bounds/.test(out)) return ['trap', (out.match(/\[host\] trap[^\n]*/) || [out.slice(0, 300)])[0]];
  if (c.kind === 'data') return /__checked/.test(out) && !/MISSING/.test(out) ? ['pass', ''] : ['fail', norm(out).slice(0, 250)];
  const rc = Number((/__rc=(\d+)/.exec(out) || [])[1]);
  const body = out.replace(/^[\s\S]*?__rc=\d+\n?/, '').replace(/\[host\][^\n]*\n?/g, '')
    // walios libc's debug line when a detached thread exits (stderr noise, not the program's)
    .replace(/== Detached Thread End: unmapself TBD\s*/g, '');
  // numbers out (times, pids, addresses, durations): the same binary prints the same version
  const nn = (x) => norm(x).replace(/0x[0-9a-f]+/gi, '0x#').replace(/\d+/g, '#');
  const same = () => nn(body).slice(0, 200) === nn(c.native.out).slice(0, 200);
  // real/list.mjs: the very output of the native run
  if (c.kind === 'exact') {
    const [o, err = ''] = body.split(/^__err$/m);
    return rc === 0 && norm(o) === norm(c.native.out) ? ['pass', ''] : ['fail', `rc=${rc} out: ${norm(o).slice(0, 200)} err: ${norm(err).slice(0, 1200)}  [native: ${norm(c.native.out).slice(0, 120)}]`];
  }
  const tag = c.native && c.native.broken ? ' [native rc=' + c.native.rc + ' too: ' + norm(c.native.out).slice(0, 80) + ']' : '';
  // 'same': what the native run printed, a native run that did not work either (farm e2e
  // counts printing what the host printed as a pass; kept apart here)
  if (c.kind === 'lang') return /__ok/.test(body) ? ['pass', ''] : same() ? ['same', norm(body).slice(0, 200) + tag] : ['fail', `rc=${rc} ` + norm(body).slice(0, 250) + tag];
  if (c.kind === 'lib' || c.kind === 'meta-lib') return rc === 0 && !/not found|Error relocating|Error loading/.test(body) ? ['pass', ''] : same() ? ['same', norm(body).slice(0, 200) + tag] : ['fail', `rc=${rc} ` + norm(body).slice(0, 250) + tag];
  // exe / meta: the native output, the program's own name words dropped (farm e2e's rule)
  const prog = path.posix.basename(c.bin || c.argv[0]);
  const words = (x) => nn(x).split(' ').filter((w, i) => { const b = w.replace(/[:,.'"]+$/, '').replace(/^['"]/, '');
    return i > 0 && !b.includes('/bin/') && b !== c.t && b !== prog; }).join(' ');
  const want = words(c.native.out).slice(0, 60);
  if (NOSTART.test(body) && !NOSTART.test(c.native.out)) return ['fail', `rc=${rc} ` + norm(body).slice(0, 250)];
  // the same words in another order (stdout and stderr interleave differently into one file)
  const strip = (w) => w.replace(/[:,.'"]+$/, '').replace(/^['"]/, '');
  const bag = new Set(nn(body).split(' ').map(strip));
  const inBag = want && want.split(' ').slice(0, -1).every((w) => bag.has(strip(w)));
  if (want ? words(body).includes(want) || inBag : nn(body) === nn(c.native.out)) return c.native.broken ? ['same', norm(body).slice(0, 200) + tag] : ['pass', ''];
  return ['differs', `rc=${rc} ` + norm(body).slice(0, 200) + '  [native rc=' + c.native.rc + ': ' + norm(c.native.out).slice(0, 120) + ']'];
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.gz': 'application/gzip' };
const serve = () => http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  const file = u === '/' || u === '/harness.html' ? path.join(HERE, '../farm/harness.html')
    : u.startsWith('/rt/') ? path.join(RT, u.slice(4)) : u.startsWith('/x/') ? path.join(CASES, 'x', u.slice(3)) : path.join(KERNEL, u.slice(1));
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
  const h = { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'max-age=3600' };
  Object.assign(h, { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' });
  res.writeHead(200, h); fs.createReadStream(file).pipe(res);
});
const ENV = { HOME: '/root', PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', TERM: 'dumb', LC_ALL: 'C.UTF-8', NO_COLOR: '1', BLINK_OVERLAYS: '/opt/x86_64:/' };
const runMsg = (c) => ({
  t: 'run', wasm: '/rt/busybox.wasm',
  manifest: { busybox: '/rt/busybox.wasm', sh: '/rt/busybox.wasm', hush: '/rt/busybox.wasm', blink: '/rt/blink.wasm' },
  tars: [['/rt/rootfs.tar.gz', '/'], ['/x/' + c.t + '.tar.gz', '/opt/x86_64'], ['/x/list.tar.gz', '/']],
  env: { ...ENV, ...c.env, ...JSON.parse(process.env.X86_ENV || '{}') }, cwd: '/', argv: ['busybox', 'hush', '-c', cmdOf(c)], appletLinks: LINKS, strace: !!process.env.X86_STRACE,
});

const require = createRequire(import.meta.url);
const BR = process.env.X86_BROWSER || 'chromium';   // or firefox, webkit
let chromium;
try { ({ [BR]: chromium } = require('playwright')); } catch { ({ [BR]: chromium } = require(path.join(execSync('npm root -g').toString().trim(), 'playwright'))); }
const results = {};
for (const c of cases) results[c.t] = { kind: c.kind, pkgs: c.pkgs, mb: c.mb, via: c.via, cmd: c.argv ? c.argv.join(' ').slice(0, 100) : undefined, native: c.native ? [c.native.rc, norm(c.native.out).slice(0, 120), !!c.native.broken] : undefined };
for (const eng of ENGINES) {
  const server = serve(); await new Promise((r) => server.listen(0, '127.0.0.1', r));
  let browser = null, page = null, used = 0, dir = null;
  const fresh = async () => {
    if (browser) await browser.close().catch(() => {});
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    // a profile on the disk, as people have: a private window's storage is a share of the RAM, and what
    // doesn't fit in memory goes there (mem-5gb)
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'x86-'));
    browser = await chromium.launchPersistentContext(dir, { headless: true, args: process.env.X86_PROF ? ['--remote-debugging-port=9333'] : [] }); page = await browser.newPage(); used = 0;
    await page.goto(`http://127.0.0.1:${server.address().port}/harness.html`);
    if (await page.evaluate(() => window.walEngine) !== eng) throw new Error('wrong engine');
  };
  await fresh();
  const t0 = Date.now();
  for (const c of cases) {
    const row = results[c.t];
    if (c.fail) { row[eng] = ['fail', c.fail, 0]; continue; }
    if (c.kind === 'empty') { row[eng] = ['empty', "Alpine's package has no files: it installs, nothing to run", 0]; continue; }
    if (used >= (process.env.X86_FRESH || 10)) await fresh();
    const t = Date.now();
    let r, pr; if (process.env.X86_PROF) { const P = await import('../../.x/prof.mjs'); pr = await P.start(9333); pr.rep = P.report; }
    try { r = await page.evaluate(([m, ms]) => window.walRun(m, ms), [runMsg(c), c.kind === 'lang' ? 420000 : Number(process.env.X86_MS || 300000)]); }
    catch (e) { r = { out: '[harness] ' + e.message, code: -3 }; await fresh(); }
    if (process.env.X86_LISTOUT) { const L = /__LIST\n([\s\S]*?)__END/.exec(r.out); if (L) { fs.writeFileSync(process.env.X86_LISTOUT, Buffer.from(L[1], 'base64')); r.out = r.out.replace(L[0], ''); } else console.log('T no list'); }
    used++; if (pr) pr.rep(await pr.stop(), c.t);
    for (const l of (r.out || '').split('\n')) if (/^T /.test(l)) console.log('vtime', process.env.X86_TAG || '', c.t, l);
    row[eng] = [...judge(c, r), Date.now() - t]; if (process.env.X86_RAW) console.log(r.out);
    console.log(eng, c.t.padEnd(28), c.kind.padEnd(5), row[eng][0].padEnd(8), (row[eng][2] / 1000).toFixed(1) + 's', (row[eng][1] || '').slice(0, 150));
  }
  console.log(`${eng}: ${cases.length} cases in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  await browser.close(); server.close();
}
fs.writeFileSync(OUT, JSON.stringify(results, null, 1));
