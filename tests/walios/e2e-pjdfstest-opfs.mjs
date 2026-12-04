// walios repo copy of sandpie's tests/walios/e2e-pjdfstest.mjs (it has the opfs place: /root
// through the OPFS bridge); the only change: the app's walios/ assets are this repo's browser/.
// pjdfstest, all of it, on walios: every test file of every suite, on walios' own RAM fs
// (/tmp) and through libfuse passthrough over it (/mnt/p/tmp), in either engine. It keeps
// every failing check's text ("tried 'mkdir ...', expected 0, got EACCES") so the failures can
// be read by cause. pjdfstest and the FUSE programs come from the farm (release fuse-walios-N,
// as tests/walios/e2e-fuse.mjs).
//
//   node tests/walios/e2e-pjdfstest.mjs [coi|nocoi] [ram|fuse|both|opfs]
//     opfs: in /root, the workspace's OPFS mount (its file bridge; not POSIX-complete -- compare
//     two kernels with each other, not with Linux)
//     PJD_SUITES="mkdir rename/00 ..."   default: every suite
//     PJD_FILE_TIMEOUT=1800              seconds one test file may take (the worker engine runs the big ones at ~300 s alone, past 900 s side by side)
//     PJD_JOBS=4                         test files run in that many kernels at once (one conversation each)
//     PJD_OUT=<file.json>                the results (default tests/walios/.fuse-cache/pjd-<engine>.json)
//     PJD_EXPECT=<file.json>             fail unless every check passes that is not listed
//                                        there as an expected exception
//     FUSE_DIR / FUSE_RELEASE / KERNEL_DIR as e2e-fuse.mjs
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const engineArg = process.argv[2] || 'nocoi', placeArg = process.argv[3] || 'both';
const KDIR = process.env.KERNEL_DIR ? fs.realpathSync(process.env.KERNEL_DIR) : '';
const missing = ['wali-worker.js', 'wali-proc-worker.js', 'busybox.wasm', 'rootfs.tar.gz'].filter((a) => !fs.existsSync(path.join(root, 'browser', a)));
if (missing.length) { console.log('SKIP: walios assets missing - ' + missing.join(', ')); process.exit(0); }
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require(path.join(execSync('npm root -g').toString().trim(), 'playwright'))); }
catch (_) { try { ({ chromium } = require('playwright')); } catch (_) { console.log('SKIP: playwright not installed'); process.exit(0); } }

const FUSE_FILES = ['fuse-passthrough.wasm', 'pjdfstest.wasm', 'pjdfstest-tests.tar.gz'];
async function fuseDir() {
  if (process.env.FUSE_DIR) return fs.realpathSync(process.env.FUSE_DIR);
  let tag = process.env.FUSE_RELEASE || '';
  const base = 'https://github.com/eze-paz/walios/releases';
  if (!tag) {
    const feed = await (await fetch(base + '.atom')).text();
    const tags = [...feed.matchAll(/<title>(fuse-walios-(\d+))<\/title>/g)].sort((x, y) => +y[2] - +x[2]);
    if (!tags.length) return null; tag = tags[0][1];
  }
  const dir = path.join(here, '.fuse-cache', tag);
  for (const f of FUSE_FILES) {
    if (fs.existsSync(path.join(dir, f))) continue;
    fs.mkdirSync(dir, { recursive: true });
    const r = await fetch(`${base}/download/${tag}/${f}`); if (!r.ok) return null;
    fs.writeFileSync(path.join(dir, f), Buffer.from(await r.arrayBuffer()));
  }
  return dir;
}
const FDIR = await fuseDir();
if (!FDIR || FUSE_FILES.some((f) => !fs.existsSync(path.join(FDIR, f)))) { console.log('SKIP: no fuse-walios release with pjdfstest'); process.exit(0); }
const index = { packages: {} };
for (const f of FUSE_FILES) {
  const b = fs.readFileSync(path.join(FDIR, f)), sha256 = crypto.createHash('sha256').update(b).digest('hex');
  if (f.endsWith('.wasm')) index.packages[f.replace(/\.wasm$/, '')] = { ver: '1', kind: 'exe', file: f, size: b.length, sha256 };
  else index.packages['pjdfstest-tests'] = { ver: '1', kind: 'mod', file: f, size: b.length, sha256 };
}

// The test files, read from the tarball here (a tiny tar reader: names only).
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
const ALL = tarNames(fs.readFileSync(path.join(FDIR, 'pjdfstest-tests.tar.gz')))
  .map((n) => n.replace(/^\.?\/?pjdfstest\//, '')).filter((n) => /^[a-z_]+\/\d+\.t$/.test(n)).sort();
const want = (process.env.PJD_SUITES || '').split(/\s+/).filter(Boolean);
const FILES = ALL.filter((f) => !want.length || want.some((w) => f === w + '.t' || f.startsWith(w + '/')));

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css',
  '.wasm': 'application/wasm', '.gz': 'application/gzip', '.pem': 'text/plain', '.py': 'text/x-python', '.svg': 'image/svg+xml' };
const prefix = 'self.WALIOS_FARM_INDEX = self.location.origin + "/__fuse/index.json";\n';
const serve = (coi) => http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'sandpie.html';
  const h = { 'cache-control': 'no-store' };
  if (coi) Object.assign(h, { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' });
  if (rel === '__fuse/index.json') { res.writeHead(200, { ...h, 'content-type': 'application/json' }); res.end(JSON.stringify(index)); return; }
  let file = rel.startsWith('__fuse/') ? path.join(FDIR, rel.slice(7)) : path.join(root, rel);
  if (KDIR && /^walios\/(wali-(proc-)?worker|opfs-worker|wisp-worker)\.js$/.test(rel) && fs.existsSync(path.join(KDIR, path.basename(rel)))) file = path.join(KDIR, path.basename(rel));
  else if (/^walios\/(.+)$/.test(rel)) file = path.join(root, 'browser', /^walios\/(.+)$/.exec(rel)[1]);   // this repo keeps the app's walios/ in browser/
  else if (!rel.startsWith('__fuse/') && !file.startsWith(root)) { res.writeHead(404); res.end('nf'); return; }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
  let body = fs.readFileSync(file);
  if (rel === 'modules/walios-backend.js') body = Buffer.concat([Buffer.from(prefix), body]);
  res.writeHead(200, { ...h, 'content-type': MIME[path.extname(file)] || 'application/octet-stream' }); res.end(body);
});

const WAITMNT = (dir) => `i=0; while ! grep -q " ${dir} fuse" /proc/mounts; do i=$((i+1)); [ $i -gt 100 ] && break; sleep 0.1; done`;
// One walios call runs files from the list until ~150 s have gone by; the driver calls again
// with the rest. Each file prints "F <file> <ok> <notok> <secs>" and its failing lines "N <file> <line>".
const BATCH = (files, where, lane) => `
apk add pjdfstest pjdfstest-tests fuse-passthrough >/dev/null 2>&1
[ -x /pjdfstest/pjdfstest ] || { printf '#!/bin/sh\\nexec pjdfstest "$@"\\n' > /pjdfstest/pjdfstest; chmod +x /pjdfstest/pjdfstest; }
grep -q 'openssl md5' /pjdfstest/misc.sh && sed -i "s/openssl md5 | awk '{print \\$NF}'/md5sum | awk '{print \\$1}'/" /pjdfstest/misc.sh
${where === 'fuse' ? `# the mount, (re)made when the daemon is gone: a daemon that dies costs the file it died in
# ("D <file>" says so), not every file after it
mnt() { ls /mnt/p/tmp >/dev/null 2>&1 && return 0
  umount /mnt/p 2>/dev/null; mkdir -p /mnt/p
  fuse-passthrough -f -s -o default_permissions,allow_other /mnt/p >>/tmp/pjpt.log 2>&1 &
  ${WAITMNT('/mnt/p')}; return 1; }
mnt
W=/mnt/p/tmp/pjw` : where === 'opfs' ? 'mnt() { return 0; }; W=/root/pjw-' + lane : 'mnt() { return 0; }; W=/tmp/pjw'}
t0=$(date +%s); mkdir -p /tmp/pjst
# Each file runs in the background (a big one -- chown/00 has 1280 checks -- outlasts a
# walios call); a call waits for it up to ~150 s, then says "P <file>" and the next call
# picks the same file up where it is.
for f in ${files.join(' ')}; do
  T=/tmp/pjst/$(echo $f | tr / _)
  if [ ! -f $T.start ]; then
    mnt || echo "D $f"
    rm -rf /tmp/pjw; mkdir -p /tmp/pjw; case "$W" in /root/*) rm -rf $W; mkdir -p $W;; esac; cd $W || { echo "F $f 0 -1 0 1"; echo "N $f cannot cd to $W"; cd /; continue; }
    date +%s > $T.start
    ( timeout ${process.env.PJD_FILE_TIMEOUT || 1800} sh /pjdfstest/$f > $T.out 2>&1; echo $? > $T.rc0; mv $T.rc0 $T.rc ) </dev/null >/dev/null 2>&1 &
    cd /
  fi
  while [ ! -f $T.rc ] && [ $(( $(date +%s) - t0 )) -lt 150 ]; do sleep 0.1; done   # 0.1 s: a 1 s poll cost up to a second per file
  [ -f $T.rc ] || { echo "P $f"; break; }
  echo "F $f $(grep -c '^ok' $T.out) $(grep -c '^not ok' $T.out) $(( $(date +%s) - $(cat $T.start) )) $(cat $T.rc) $(head -1 $T.out)"
  # (shortened: pjdfstest's names -> N, the hex runs of its NAME_MAX/PATH_MAX names -> H, so a
  # file with hundreds of failures still fits in one walios call's output)
  grep '^not ok' $T.out | sed -E 's/pjdfstest_[0-9a-f]{32}/N/g; s/[0-9a-f]{40,}/H/g; s,(H/)+H?,H,g' > $T.fails
  # more than fit one call's output: the first 150 now, the rest fetched by the driver ("R")
  head -150 $T.fails | sed "s|^|N $f |"
  n=$(wc -l < $T.fails); if [ $n -gt 150 ]; then mv $T.fails /tmp/pjst/rest; echo "R $f $n"; rm -f $T.start $T.rc $T.out; break; fi
  rm -f $T.start $T.rc $T.out $T.fails
  [ $(( $(date +%s) - t0 )) -gt 150 ] && break
done
echo "BATCHEND"
`;

async function run(coi, place) {
  const server = serve(coi); await new Promise((r) => server.listen(0, '127.0.0.1', r));
  // A throwaway profile ON DISK: a plain newPage() is an in-memory (incognito-like) profile with a
  // 3 GB storage quota, which walios' own files share -- open/25's 2 GB pwrite on /root failed
  // ENOSPC there. A disk profile gets the quota a real one has (10 GB on this PC).
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pjd-profile-'));
  const browser = await chromium.launchPersistentContext(profile, { headless: true });
  const engine = coi ? 'coi' : 'nocoi';
  const res = {};
  try {
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:' + server.address().port + '/sandpie.html');
    await page.waitForFunction(() => !!window._sandpieWorker, null, { timeout: 30000 });
    const sh = (script, agentId, budget) => page.evaluate(async ({ script, agentId, budget }) => {
      const id = 'p' + Math.random().toString(36).slice(2);
      return await new Promise((resolve) => {
        const t = setTimeout(() => resolve('TIMED OUT (driver)'), budget * 1000 + 30000);
        const h = (e) => { const d = e.data; if (d && d.type === 'tool_result' && d.id === id) { clearTimeout(t); resolve(String(d.result)); } };
        window._sandpieWorker.addEventListener('message', h);
        window._sandpieWorker.postMessage({ type: 'tool', id, name: 'walios', args: { script, timeout: budget }, agentId });
      });
    }, { script, agentId, budget });
    if (process.env.PJD_SH) {   // debugging: run these scripts (separated by a line "---") one walios call each
      for (const sc of process.env.PJD_SH.split(/^---$/m)) console.log('>>> ' + (await sh(sc, `conv-pjdsh-${engine}`, 120)));
      return res;
    }
    // PJD_JOBS lanes, each its own conversation = its own kernel (own worker threads, own /tmp),
    // pulling the next CHUNK test files from one queue; on /root each lane has its own directory.
    // Longest first (times from this engine/place's last results file): a 15-minute file that
    // starts last holds the whole run up at the end. A lane takes up to CHUNK files per call,
    // fewer when they are long (one call per file of 20 s or more).
    let prev = {}; try { prev = JSON.parse(fs.readFileSync(process.env.PJD_OUT || path.join(here, '.fuse-cache', `pjd-${engine}-${place}.json`), 'utf8'))[`${engine}/${place}`] || {}; } catch (_) {}
    const secsOf = (f) => (prev[f] && prev[f].secs) || 0;
    const queue = FILES.slice().sort((x, y) => secsOf(y) - secsOf(x)), JOBS = Math.max(1, +(process.env.PJD_JOBS || 4)), CHUNK = 4;
    const take = () => { const out = []; let t = 0; while (queue.length && out.length < CHUNK && (t < 20 || !out.length)) { const f = queue.shift(); out.push(f); t += secsOf(f) || 1; } return out; };
    const lane = async (ln) => {
    let left = [], stuck = 0;
    for (;;) {
      if (!left.length) { left = take(); if (!left.length) break; }
      const out = await sh(BATCH(left, place, ln), `conv-pjdall-${engine}-${place}-${ln}`, 290);
      let progressed = false;
      for (const l of out.split('\n')) {
        let m = /^F (\S+) (\d+) (-?\d+) (\d+) (\d+) ?(.*)$/.exec(l);
        if (m) { res[m[1]] = { ok: +m[2], nok: +m[3], secs: +m[4], rc: +m[5], plan: m[6], fails: [] }; left = left.filter((f) => f !== m[1]); progressed = true;
          // a file that stopped before its plan ("1..N") ran out: the missing checks count as failures
          { const pn = /^1\.\.(\d+)/.exec(m[6]); const got = +m[2] + Math.max(0, +m[3]); if (pn && got < +pn[1]) { res[m[1]].nok = +pn[1] - +m[2]; res[m[1]].fails.push(`only ${got} of ${pn[1]} checks ran (exit ${m[5]})`); } }
          console.log(`  ${engine} ${place} ${m[1]}: ${m[2]} ok ${m[3]} not ok (${m[4]} s)`); continue; }
        if (/^P \S+$/.test(l)) { progressed = true; continue; }
        { const d = /^D (\S+)$/.exec(l); if (d) { const prev = Object.keys(res).pop(); console.log(`  ${engine} ${place}: the FUSE daemon was gone before ${d[1]} (after ${prev}); remounted`);
          if (prev) res[prev].fails.push('the FUSE daemon died during this file'); continue; } }   // still running: the next call waits on
        // "not ok N # TODO ...": a failure pjdfstest itself expects on this OS (TAP: not a failure)
        m = /^N (\S+) (.*)$/.exec(l); if (m && res[m[1]]) { const x = res[m[1]]; if (/^not ok \d+ # TODO/.test(m[2])) { x.todo = (x.todo || 0) + 1; x.nok--; } else x.fails.push(m[2]); }
      }
      // the rest of a long failure list: 150 lines a call
      { const rm = /^R (\S+) (\d+)$/m.exec(out); if (rm && res[rm[1]]) {
        for (let from = 151; from <= +rm[2]; from += 150) {
          const part = await sh(`sed -n '${from},${from + 149}p' /tmp/pjst/rest`, `conv-pjdall-${engine}-${place}-${ln}`, 60);
          for (const l of part.split(String.fromCharCode(10))) if (/^not ok \d+/.test(l)) { const x = res[rm[1]]; if (/^not ok \d+ # TODO/.test(l)) { x.todo = (x.todo || 0) + 1; x.nok--; } else x.fails.push(l); }
        } } }
      if (!progressed) {   // a file that hangs the whole call: record it and move on
        if (++stuck > 1) { res[left[0]] = { ok: 0, nok: -1, secs: 0, fails: ['the walios call did not finish: ' + out.slice(-300)] }; console.log(`  ${engine} ${place} ${left[0]}: STUCK`); left.shift(); stuck = 0; }
      } else stuck = 0;
    }
    };
    await Promise.all(Array.from({ length: JOBS }, (_, i) => lane(i)));
  } finally { await browser.close(); server.close(); try { fs.rmSync(profile, { recursive: true, force: true }); } catch (_) {} }
  return res;
}

const engines = engineArg === 'both' ? [true, false] : [engineArg === 'coi'];
const places = placeArg === 'both' ? ['ram', 'fuse'] : [placeArg];
const all = {};
for (const coi of engines) for (const place of places) {
  const t0 = Date.now(), r = await run(coi, place), k = (coi ? 'coi' : 'nocoi') + '/' + place;
  all[k] = r;
  const ok = Object.values(r).reduce((s, x) => s + x.ok, 0), nok = Object.values(r).reduce((s, x) => s + Math.max(0, x.nok), 0);
  console.log(`== ${k}: ${ok} ok, ${nok} not ok, ${Object.keys(r).length} files (${Math.round((Date.now() - t0) / 1000)} s)`);
}
if (process.env.PJD_SH) process.exit(0);
const out = process.env.PJD_OUT || path.join(here, '.fuse-cache', `pjd-${engineArg}-${placeArg}.json`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(all, null, 1));
// per suite
for (const [k, r] of Object.entries(all)) {
  const by = {};
  for (const [f, x] of Object.entries(r)) { const s = f.split('/')[0]; by[s] ??= [0, 0, 0]; by[s][0] += x.ok; by[s][1] += x.ok + Math.max(0, x.nok) + (x.todo || 0); by[s][2] += x.todo || 0; }
  console.log(k + ': ' + Object.entries(by).map(([s, [o, n, t]]) => `${s} ${o}/${n}${t ? ` (+${t} TODO)` : ''}`).join(', '));
}
let bad = 0;
if (process.env.PJD_EXPECT) {
  const exp = JSON.parse(fs.readFileSync(process.env.PJD_EXPECT, 'utf8'));   // { "<file>:<n>": "reason", ... }
  for (const [k, r] of Object.entries(all)) for (const [f, x] of Object.entries(r)) {
    if (x.nok < 0) { bad++; console.log(`FAIL ${k} ${f}: did not run`); continue; }
    for (const l of x.fails) { const n = /^not ok (\d+)/.exec(l)?.[1]; if (!exp[`${f}:${n}`] && !exp[`${k.split('/')[1]}:${f}:${n}`]) { bad++; console.log(`FAIL ${k} ${f} ${l}`); } }
  }
  console.log(bad ? `${bad} unexpected failures` : 'no unexpected failures');
}
console.log('results: ' + out);
process.exit(bad ? 1 : 0);
