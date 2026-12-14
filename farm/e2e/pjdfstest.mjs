// pjdfstest (the POSIX file-system conformance suite) in the REAL walios kernel, kernel only:
// farm/e2e/harness.html boots kernel/ in headless Chromium (cross-origin isolated), as the farm
// e2e does -- no sandpie app in between. Each run message is a fresh kernel that runs a chunk
// of test files; a chunk that times out or crashes the page costs the file it was in, which is
// recorded as "did not finish", and the rest go on in a new kernel.
//
//   node farm/e2e/pjdfstest.mjs --kernel kernel --rt browser --fuse <dir> [--linux <dir>]
//        [--place ram|fuse|opfs|both] [--suites "chmod rename/09 ..."] [--jobs 2] [--out pjd.json]
//
// --rt     busybox.wasm busybox.links rootfs.tar.gz
// --fuse   pjdfstest.wasm fuse-passthrough.wasm pjdfstest-tests.tar.gz (release fuse-walios-N)
// --linux  linux-ram.txt linux-fuse.txt (release pjdfstest-linux-N: the same scripts on real
//          Linux, farm/fuse-walios/linux-ref.sh). With it, a failure Linux does not also have
//          is a regression and the exit code is 1; without it, any failure is.
// ram = /tmp (the kernel's own file system); fuse = libfuse passthrough over it (/mnt/p/tmp);
// opfs = /root on the kernel's OPFS bridge (kernel/opfs-worker.js). The bridge is not
// POSIX-complete and Linux has no such place, so opfs is reported, never gated: compare two
// runs with each other (pjdfstest-opfs-ab.yml: main's bridge vs a branch's).
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const KERNEL = path.resolve(arg('kernel', 'kernel')), RT = path.resolve(arg('rt', 'browser')), FUSE = path.resolve(arg('fuse', ''));
const LINUX = arg('linux') ? path.resolve(arg('linux')) : null;
const PLACES = (p => p === 'both' ? ['ram', 'fuse'] : [p])(arg('place', 'ram'));
const JOBS = +arg('jobs', '2'), OUT = arg('out', 'pjd.json');
const CHUNK = +arg('chunk', '12');            // test files per kernel
const FILE_SECS = +arg('file-secs', '900');    // one test file (rename/10 on FUSE: ~2,100 checks)
const CHUNK_MS = +arg('chunk-secs', String(FILE_SECS + 1200)) * 1000;
for (const f of ['pjdfstest.wasm', 'fuse-passthrough.wasm', 'pjdfstest-tests.tar.gz']) if (!fs.existsSync(path.join(FUSE, f))) { console.error(`--fuse ${FUSE}: no ${f}`); process.exit(2); }

// the test files, from the tarball (names only)
function tarNames(gz) {
  const b = zlib.gunzipSync(gz), names = [];
  for (let o = 0; o + 512 <= b.length;) {
    const name = b.toString('latin1', o, o + 100).replace(/\0.*$/s, ''); if (!name) break;
    const pre = b.toString('latin1', o + 345, o + 500).replace(/\0.*$/s, '');
    const size = parseInt(b.toString('latin1', o + 124, o + 136).replace(/\0.*$/s, '').trim() || '0', 8);
    names.push((pre ? pre + '/' : '') + name); o += 512 + Math.ceil(size / 512) * 512;
  }
  return names;
}
const ALL = tarNames(fs.readFileSync(path.join(FUSE, 'pjdfstest-tests.tar.gz')))
  .map((n) => n.replace(/^\.?\/?pjdfstest\//, '')).filter((n) => /^[a-z_]+\/\d+\.t$/.test(n)).sort();
const want = (arg('suites', '') || '').split(/\s+/).filter(Boolean);
const FILES = ALL.filter((f) => !want.length || want.some((w) => f === w + '.t' || f.startsWith(w + '/')));
if (!FILES.length) { console.error('no test files'); process.exit(2); }

const LINKS = fs.existsSync(path.join(RT, 'busybox.links')) ? fs.readFileSync(path.join(RT, 'busybox.links'), 'utf8').split(/\s+/).filter((l) => l.startsWith('/')) : [];

// ---- server: harness at /, runtimes at /rt/, pjdfstest at /f/, the kernel otherwise ----
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  const file = u === '/' || u === '/harness.html' ? path.join(HERE, 'harness.html')
    : u.startsWith('/rt/') ? path.join(RT, u.slice(4)) : u.startsWith('/f/') ? path.join(FUSE, u.slice(3)) : path.join(KERNEL, u.slice(1));
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'max-age=3600',
    'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' });
  fs.createReadStream(file).pipe(res);
});

// One chunk: the files in order, each "F <file> <ok> <notok> <secs> <rc> <plan>" and its failing
// lines "N <file> <line>" (pjdfstest's names -> N, its long hex names -> H, so lines stay short).
const WAITMNT = `i=0; while ! grep -q " /mnt/p fuse" /proc/mounts; do i=$((i+1)); [ $i -gt 100 ] && break; sleep 0.1; done`;
const script = (files, place) => `
grep -q '^nobody:' /etc/passwd || echo 'nobody:x:65534:65534:nobody:/nonexistent:/sbin/nologin' >> /etc/passwd
grep -q '^nogroup:' /etc/group 2>/dev/null || echo 'nogroup:x:65534:' >> /etc/group
[ -x /pjdfstest/pjdfstest ] || { printf '#!/bin/sh\\nexec pjdfstest "$@"\\n' > /pjdfstest/pjdfstest; chmod +x /pjdfstest/pjdfstest; }
grep -q 'openssl md5' /pjdfstest/misc.sh && sed -i "s/openssl md5 | awk '{print \\$NF}'/md5sum | awk '{print \\$1}'/" /pjdfstest/misc.sh
${place === 'fuse' ? `mnt() { ls /mnt/p/tmp >/dev/null 2>&1 && return 0
  umount /mnt/p 2>/dev/null; mkdir -p /mnt/p
  fuse-passthrough -f -s -o default_permissions,allow_other /mnt/p >>/tmp/pjpt.log 2>&1 &
  ${WAITMNT}; return 1; }
mnt
W=/mnt/p/tmp/pjw` : place === 'opfs' ? 'mnt() { return 0; }; W=/root/pjw' : 'mnt() { return 0; }; W=/tmp/pjw'}
for f in ${files.join(' ')}; do
  mnt || echo "D $f"
  rm -rf /tmp/pjw; mkdir -p /tmp/pjw; case "$W" in /root/*) rm -rf $W; mkdir -p $W;; esac; cd $W || { echo "F $f 0 -1 0 1"; echo "N $f cannot cd to $W"; cd /; continue; }
  s=$(date +%s); timeout ${FILE_SECS} sh /pjdfstest/$f > /tmp/pj.out 2>&1 </dev/null; rc=$?; cd /
  echo "F $f $(grep -c '^ok' /tmp/pj.out) $(grep -c '^not ok' /tmp/pj.out) $(( $(date +%s) - s )) $rc $(head -1 /tmp/pj.out)"
  grep '^not ok' /tmp/pj.out | sed -E 's/pjdfstest_[0-9a-f]{32}/N/g; s/[0-9a-f]{40,}/H/g; s,(H/)+H?,H,g; s|^|N '"$f"' |'
done
echo CHUNKEND
`;
const runMsg = (files, place) => ({
  t: 'run', wasm: '/rt/busybox.wasm',
  manifest: { busybox: '/rt/busybox.wasm', sh: '/rt/busybox.wasm', hush: '/rt/busybox.wasm',
    pjdfstest: '/f/pjdfstest.wasm', 'fuse-passthrough': '/f/fuse-passthrough.wasm' },
  tars: [['/rt/rootfs.tar.gz', '/'], ['/f/pjdfstest-tests.tar.gz', '/']],
  env: { HOME: '/root', PATH: '/bin:/usr/bin:/usr/sbin:/sbin', TERM: 'dumb', LC_ALL: 'C.UTF-8' },
  cwd: '/', argv: ['busybox', 'sh', '-c', script(files, place)], appletLinks: LINKS,
  ...(place === 'opfs' ? { opfs: '/root' } : {}),
});

function parse(out, res) {
  for (const l of out.split('\n')) {
    let m = /^F (\S+) (\d+) (-?\d+) (\d+) (\d+) ?(.*)$/.exec(l);
    if (m) {
      const x = res[m[1]] = { ok: +m[2], nok: +m[3], secs: +m[4], rc: +m[5], plan: m[6], fails: [], todo: 0 };
      // stopped before its plan ("1..N") ran out: the missing checks count as failures
      const pn = /^1\.\.(\d+)/.exec(m[6]), got = x.ok + Math.max(0, x.nok);
      if (pn && got < +pn[1]) { x.nok = +pn[1] - x.ok; x.fails.push(`only ${got} of ${pn[1]} checks ran (exit ${x.rc})`); }
      continue;
    }
    if (/^D \S+$/.test(l)) { const prev = Object.keys(res).pop(); if (prev) res[prev].fails.push('the FUSE daemon died during this file'); continue; }
    m = /^N (\S+) (.*)$/.exec(l);
    if (m && res[m[1]]) { const x = res[m[1]]; if (/^not ok \d+ # TODO/.test(m[2])) { x.todo++; x.nok--; } else x.fails.push(m[2]); }
  }
}

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require(path.join(execSync('npm root -g').toString().trim(), 'playwright'))); }
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const URL0 = `http://127.0.0.1:${server.address().port}/harness.html`;
const browser = await chromium.launch({ headless: true, ...(process.env.BROWSER_EXE ? { executablePath: process.env.BROWSER_EXE } : {}) });

// --sh '<script>': debugging -- run it in one kernel after the same setup, print what it printed
if (arg('sh')) {
  const page = await browser.newPage(); await page.goto(URL0);
  const m = runMsg([], PLACES[0]); m.argv = ['busybox', 'sh', '-c', script([], PLACES[0]).replace('echo CHUNKEND', '') + '\n' + arg('sh')];
  const r = await page.evaluate(([m]) => window.walRun(m, 120000), [m]);
  console.log(r.out, '\n[exit ' + r.code + ']');
  await browser.close(); server.close(); process.exit(0);
}

async function place(where) {
  const res = {}, queue = [];
  for (let i = 0; i < FILES.length; i += CHUNK) queue.push(FILES.slice(i, i + CHUNK));
  const lane = async (n) => {
    // a new context (its own renderer process) per chunk: a page frees a finished kernel's
    // wasm memories only when it collects garbage, and reserved shared memories pile up
    // until WebAssembly.Memory() fails (the 12-14 CI run: 58 files never started)
    let page = null, ctx = null;
    const fresh = async () => {
      if (ctx) await ctx.close().catch(() => {});
      ctx = await browser.newContext(); page = await ctx.newPage();
      page.on('crash', () => console.log(`  [lane ${n}] page crashed`));
      await page.goto(URL0);
      if (await page.evaluate(() => window.walEngine) !== 'coi') throw new Error('harness page is not cross-origin isolated');
    };
    await fresh();
    while (queue.length) {
      const files = queue.shift();
      let r;
      try { r = await page.evaluate(([m, ms]) => window.walRun(m, ms), [runMsg(files, where), CHUNK_MS]); }
      catch (e) { r = { out: '', code: -3, crash: String(e && e.message || e) }; }
      const before = Object.keys(res).length;
      parse(r.out || '', res);
      const left = files.filter((f) => !res[f]);
      if (left.length) {
        // the file that was running when the kernel ran out of time or the page died; the rest go back in the queue
        const why = r.timeout ? `the kernel did not finish within ${CHUNK_MS / 1000} s` : r.crash ? `the page crashed (${r.crash.slice(0, 120)})` : `the kernel exited ${r.code} early`;
        res[left[0]] = { ok: 0, nok: -1, secs: 0, rc: -1, plan: '', fails: [why + ': ' + String(r.out || '').slice(-300)], todo: 0 };
        console.log(`  ${where} ${left[0]}: DID NOT FINISH (${why})`);
        if (left.length > 1) queue.unshift(left.slice(1));
      }
      for (const f of files) if (res[f] && res[f].nok >= 0) console.log(`  ${where} ${f}: ${res[f].ok} ok ${res[f].nok} not ok (${res[f].secs} s)`);
      void before;
      if (queue.length) await fresh();
    }
    await ctx.close().catch(() => {});
  };
  await Promise.all(Array.from({ length: JOBS }, (_, i) => lane(i)));
  return res;
}

// Linux's own failures (the reference): "<file>:<n>" per place
function linuxFails(where) {
  if (!LINUX) return null;
  const f = path.join(LINUX, `linux-${where}.txt`); if (!fs.existsSync(f)) return null;
  const s = new Set();
  for (const l of fs.readFileSync(f, 'utf8').split('\n')) { const m = /^N (\S+) not ok (\d+)/.exec(l); if (m) s.add(m[1] + ':' + m[2]); }
  return s;
}

const all = {}; let regressions = 0;
for (const where of PLACES) {
  const t0 = Date.now(), r = await place(where), k = 'coi/' + where;
  all[k] = r;
  const ok = Object.values(r).reduce((s, x) => s + x.ok, 0), nok = Object.values(r).reduce((s, x) => s + Math.max(0, x.nok), 0);
  const dnf = Object.entries(r).filter(([, x]) => x.nok < 0).map(([f]) => f);
  console.log(`== ${k}: ${ok} ok, ${nok} not ok, ${Object.keys(r).length} files, ${dnf.length} did not finish (${Math.round((Date.now() - t0) / 1000)} s)`);
  const by = {};
  for (const [f, x] of Object.entries(r)) { const s = f.split('/')[0]; by[s] ??= [0, 0, 0]; by[s][0] += x.ok; by[s][1] += x.ok + Math.max(0, x.nok) + x.todo; by[s][2] += x.todo; }
  console.log(k + ': ' + Object.entries(by).map(([s, [o, n, t]]) => `${s} ${o}/${n}${t ? ` (+${t} TODO)` : ''}`).join(', '));
  const lx = linuxFails(where), extra = [];
  for (const [f, x] of Object.entries(r)) {
    if (x.nok < 0) { extra.push(`${f}: did not finish`); continue; }
    for (const l of x.fails) { const n = /^not ok (\d+)/.exec(l)?.[1]; if (!n) { extra.push(`${f}: ${l}`); continue; } if (!lx || !lx.has(f + ':' + n)) extra.push(`${f} ${l}`); }
  }
  console.log(`${k}: ${extra.length} failures ${where === 'opfs' ? '(opfs: not gated)' : lx ? 'Linux does not have' : '(no Linux reference given)'}`);
  for (const l of extra.slice(0, 80)) console.log('  ' + l.slice(0, 240));
  if (where !== 'opfs') regressions += extra.length;   // opfs: reported only (see the top)
}
fs.writeFileSync(OUT, JSON.stringify(all, null, 1));
console.log('results: ' + OUT);
await browser.close(); server.close();
process.exit(regressions ? 1 : 0);
