// Farm e2e: every package a farm run built, run in the REAL walios kernel (wali-worker.js in
// headless Chromium) -- the farm's own check is one `--version` on the Node
// host, which says a program starts, not that walios runs it.
//
//   node tests/farm/run.mjs --farm <dir: index.json + its files> --rt <dir: runtimes> \
//        --kernel <dir: wali-worker.js wali-proc-worker.js opfs-worker.js> \
//        [--shard i/n] [--only a,b] [--catalog build/farm/catalog.txt] [--out res.json]
//
// --rt holds busybox.wasm python_cxx.wasm python-ext.tar.gz pylib.tar.gz perl.wasm perllib.tar.gz
// lua.wasm rootfs.tar.gz. A case per package:
//   exe  <prog> --version, prog named by the farm's smoke line ("prog: output"); pass = the same
//        output the Node host printed, "differs" = it ran but printed something else
//   mod  py3-*: import each top-level module; perl-*: require the module the package is named
//        after; lua-*: require it. The package's mod deps are mounted with it.
//   lib  the program libtest.sh linked against ALL of the library (every symbol it defines, each
//        of its references resolved against libc and the other packages' archives) prints __libok;
//        a library that did not link fails with the linker's error. Without libtest.json in
//        --farm (an older release), libraries have no case.
// Outcomes: pass, differs, fail (non-zero / import error), trap, timeout.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const FARM = path.resolve(arg('farm')), RT = path.resolve(arg('rt')), KERNEL = path.resolve(arg('kernel'));
const [SHARD, NSHARD] = (arg('shard', '0/1')).split('/').map(Number);
const ENGINES = ['coi'];   // SAB is the only engine; results keep the engine key (merge.mjs, older e2e.json)
const ONLY = arg('only') ? new Set(arg('only').split(',')) : null;
const CATALOG = arg('catalog') ? new Set(fs.readFileSync(arg('catalog'), 'utf8').split(/\s+/).filter(Boolean)) : null;
const OUT = arg('out', 'e2e-results.json');
// busybox.links in --rt (the runtime release ships it): applet names a bare command resolves to
const LINKS = fs.existsSync(path.join(RT, 'busybox.links')) ? fs.readFileSync(path.join(RT, 'busybox.links'), 'utf8').split(/\s+/).filter((l) => l.startsWith('/')) : [];
const APPLETS = new Set(LINKS.map((l) => path.posix.basename(l)));
const index = JSON.parse(fs.readFileSync(path.join(FARM, 'index.json'), 'utf8'));
const P = index.packages;
// libtest.sh's output beside the farm files: { lib: { ok, syms, archives, reason } }
const LIBTEST = fs.existsSync(path.join(FARM, 'libtest.json')) ? JSON.parse(fs.readFileSync(path.join(FARM, 'libtest.json'), 'utf8')) : null;

// ---- tar listing (ustar + GNU long names) of a .tar.gz ----
function tarNames(file) {
  const b = zlib.gunzipSync(fs.readFileSync(file)); const names = []; let p = 0, longName = null;
  while (p + 512 <= b.length) {
    const h = b.subarray(p, p + 512); if (h[0] === 0) break;
    const str = (o, n) => { const s = h.subarray(o, o + n); const z = s.indexOf(0); return s.subarray(0, z < 0 ? n : z).toString('utf8'); };
    const size = parseInt(str(124, 12).trim() || '0', 8), type = String.fromCharCode(h[156] || 48);
    let name = str(0, 100); const prefix = str(345, 155); if (prefix) name = prefix + '/' + name;
    if (type === 'L') longName = b.subarray(p + 512, p + 512 + size).toString('utf8').replace(/\0.*$/s, '');
    else { if (longName) { name = longName; longName = null; } if (type === '0' || type === '\0' || type === '5') names.push(name.replace(/^\.\//, '')); }
    p += 512 + Math.ceil(size / 512) * 512;
  }
  return names;
}

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
// An index entry's file is a URL relative to the index: usually a name in the same release,
// sometimes another one's ("../farm-2026-11-04-42-b/tree.wasm", a re-built package patched
// in). Its local copy is that URL flattened into one name.
const loc = (f) => f.replace(/[\/\\]/g, '__');
// A dep as the recipe names it (its runtime depends=) -> the index entry that provides it:
// itself, a subpackage alias (index.aliases), or a Lua module subpackage (lua5.4-posix is the
// aport lua-posix, as plan.js maps it).
const ALIASES = index.aliases || {};
const provider = (d) => {
  for (const c of [d, ALIASES[d], d.replace(/^lua5\.\d-/, 'lua-'), d.replace(/-lua5\.\d$/, '')]) if (c && P[c]) return c;
  return null;
};
const modDeps = (pkg, seen = new Set()) => {
  for (const x of (P[pkg] && P[pkg].deps) || []) { const d = provider(x); if (d && P[d].kind === 'mod' && !seen.has(d)) { seen.add(d); modDeps(d, seen); } }
  return seen;
};
// The programs a package (or one of its mod deps) runs: `apk add` installs them with it
// (dns-root-hints and tpaste call curl, bats-core is a bash script; R70 e2e had them failing
// "curl: not found", "can't execute 'bash'"). Mounted at /bin/<prog>, the name the farm ran.
const progOf = (d) => { const m = /^([^:\s]+):/.exec(P[d].smoke || ''); return m ? m[1] : d; };
const exeDeps = (pkg) => {
  const out = new Set();
  for (const p of [pkg, ...modDeps(pkg)]) for (const x of P[p].deps || []) { const d = provider(x); if (d && P[d].kind === 'exe' && P[d].file) out.add(d); }
  return out;
};

function buildCase(pkg) {
  const r = P[pkg];
  if (r.kind === 'lib') {
    const t = LIBTEST[pkg];
    if (!t) return { pkg, kind: 'lib', fail: 'no libtest result' };
    if (!t.ok) return { pkg, kind: 'lib', fail: t.reason };
    return { pkg, kind: 'lib', manifest: { libtest: '/f/' + pkg + '.libtest.wasm' }, tars: [],
      cmd: `/bin/libtest >/tmp/o 2>&1 </dev/null; echo "__rc=$?"; head -c 600 /tmp/o` };
  }
  if (r.kind === 'exe') {
    const m = /^([^:\s]+): ?([\s\S]*)$/.exec(r.smoke || '');
    const prog = m ? m[1] : pkg, expect = m ? m[2] : '';
    // By path: a bare name that is also a busybox applet runs the applet (hush prefers its
    // own), which is reported separately as `shadowed`, not as the package failing.
    return { pkg, kind: 'exe', manifest: { [prog]: '/f/' + loc(r.file) }, tars: [], expect, prog,
      cmd: `/bin/${prog} --version >/tmp/o 2>&1 </dev/null; echo "__rc=$?"; head -c 600 /tmp/o` };
  }
  if (r.kind === 'pkg') {
    // A whole package (build/workarounds/pkg/<pkg>/): mounted at / as `apk add` does; the program the
    // farm smoke-tested runs from where the package installs it, judged like an exe.
    const m = /^([^:\s]+): ?([\s\S]*)$/.exec(r.smoke || '');
    const prog = m ? m[1] : pkg, expect = m ? m[2] : '';
    const bin = tarNames(path.join(FARM, loc(r.file))).find((n) => /^(usr\/(local\/)?)?s?bin\/[^/]+$/.test(n) && path.posix.basename(n) === prog);
    if (!bin) return { pkg, kind: 'pkg', fail: `no ${prog} in the package` };
    return { pkg, kind: 'exe', manifest: {}, tars: [['/f/' + loc(r.file), '/']], expect, prog,
      cmd: `/${bin} --version >/tmp/o 2>&1 </dev/null; echo "__rc=$?"; head -c 600 /tmp/o` };
  }
  if (r.kind !== 'mod') return null;
  const tars = [pkg, ...modDeps(pkg)].filter((d) => P[d].file).map((d) => ['/f/' + loc(P[d].file), '/']);
  const progs = Object.fromEntries([...exeDeps(pkg)].map((d) => [progOf(d), '/f/' + loc(P[d].file)]));
  const names = tarNames(path.join(FARM, loc(r.file)));
  // The language comes from what the package installs, not its name (meson, scons and cython
  // are Python; acf-* are Lua web apps; fonts are just files).
  const tops = new Set();
  for (const n of names) {
    const m = /^site-packages\/([A-Za-z_][\w]*)(\/__init__\.py|\.py|\.[^/]*\.so|\.so)$/.exec(n);
    if (m && !/^(_|tests?$|test_|conftest)/.test(m[1])) tops.add(m[1]);
  }
  const pms = names.map((n) => /(?:^|\/)perl5\/(?:vendor_perl\/|site_perl\/)?(?:[\d.]+\/)?(.+)\.pm$/.exec(n)).filter(Boolean).map((m) => m[1].replace(/^(?:x86_64[^/]*|wasm32[^/]*)\//, ''));
  const luas = names.map((n) => /^usr\/(?:share|lib)\/lua\/(?:5\.4|common)\/(.+?)(?:\/init)?\.(?:lua|so)$/.exec(n)).filter(Boolean).map((m) => m[1].replace(/\//g, '.'));
  if (tops.size) {
    const list = JSON.stringify([...tops]);
    return { pkg, kind: 'py', tars, manifest: progs, tops: [...tops],
      cmd: `python3 -c 'import importlib, json\nok = []\nfor n in ${list}:\n    try:\n        importlib.import_module(n); ok.append(n)\n    except BaseException as e:\n        print("IMPORT-FAIL", n, type(e).__name__, str(e)[:300])\nprint("__imported", len(ok), "of", len(${list}))'` };
  }
  if (pms.length) {
    const want = pkg.replace(/^perl-/, '').toLowerCase().replace(/-/g, '/');
    const main = pms.find((p) => p.toLowerCase() === want) || pms.sort((a, b) => a.split('/').length - b.split('/').length || a.length - b.length)[0];
    const mod = main.replace(/\//g, '::');
    return { pkg, kind: 'perl', tars, manifest: progs, mod, cmd: `perl -e 'require ${mod}; print "__ok ${mod}\\n"' 2>&1` };
  }
  if (luas.length) {
    const want = pkg.replace(/^lua-/, '').toLowerCase();
    const main = luas.find((m) => m.toLowerCase() === want) || luas.sort((a, b) => a.length - b.length)[0];
    return { pkg, kind: 'lua', tars, manifest: progs, mod: main, cmd: `lua -e 'require("${main}") print("__ok ${main}")' 2>&1` };
  }
  // Any other package of files (an architecture-independent one: scripts, data, fonts). One
  // that installs a command: it must start -- its interpreter found, its own imports resolved;
  // --version is a request, a usage message is fine. One without: its files must be there
  // after the mount `apk add` does.
  const files = names.filter((n) => !n.endsWith('/'));
  if (!files.length) return { pkg, kind: 'mod', skip: 'empty package' };
  const bins = files.filter((n) => /^(usr\/)?s?bin\/[^/]+$/.test(n));
  if (bins.length) {
    const bin = bins.find((b) => path.posix.basename(b) === pkg) || bins[0];
    return { pkg, kind: 'files-bin', tars, manifest: progs, bin,
      cmd: `/${bin} --version >/tmp/o 2>&1 </dev/null; echo "__rc=$?"; head -c 600 /tmp/o` };
  }
  const probe = [files[0], files[Math.floor(files.length / 2)], files[files.length - 1]];
  return { pkg, kind: 'files-data', tars, manifest: progs, cmd: probe.map((f) => `test -e '/${f}' || echo "MISSING /${f}"`).join('; ') + `; echo __checked` };
}
// A script that could not start: its interpreter or one of its own modules is missing.
const NOSTART = /not found|No such file or directory|can't open|Can't locate|ModuleNotFoundError|ImportError|SyntaxError|syntax error|Traceback \(most recent|Exec format error|Permission denied|applet not found|bad interpreter|cannot execute/i;

function judge(c, r) {
  const out = r.out || '';
  if (r.timeout) return ['timeout', out.slice(-400)];
  if (/\[host\] trap|RuntimeError|unreachable|memory access out of bounds/.test(out)) return ['trap', (out.match(/\[host\] trap[^\n]*/) || [out.slice(0, 300)])[0]];
  if (c.kind === 'exe') {
    const body = out.replace(/^[\s\S]*?__rc=\d+\n?/, '').replace(/\[host\][^\n]*\n?/g, '');
    // The program's own name is not the output: the Node host ran it as argv0 = the package
    // name ("expat using expat_2.9.0"), walios as the real binary ("xmlwf using ..."). Drop the
    // first word and every word naming the program, then compare what follows.
    const words = (s) => norm(s).split(' ').filter((w, i) => { const b = w.replace(/[:,.'"]+$/, '').replace(/^['"]/, '');
      return i > 0 && !b.includes('/bin/') && b !== c.pkg && b !== c.prog; }).join(' ');
    const want = words(c.expect).slice(0, 60);
    if (!c.expect || (want ? words(body).includes(want) : norm(body).includes(norm(c.expect)))) return ['pass', ''];
    return ['differs', norm(body).slice(0, 200) + '  [node host: ' + norm(c.expect).slice(0, 120) + ']'];
  }
  if (c.kind === 'lib') {
    const rc = Number((/__rc=(\d+)/.exec(out) || [])[1]);
    return rc === 0 && /__libok/.test(out) ? ['pass', ''] : ['fail', `rc=${rc} ` + norm(out.replace(/\[host\][^\n]*\n?/g, '')).slice(0, 250)];
  }
  if (c.kind === 'files-bin') {
    const rc = Number((/__rc=(\d+)/.exec(out) || [])[1]);
    const body = out.replace(/^[\s\S]*?__rc=\d+\n?/, '').replace(/\[host\][^\n]*\n?/g, '');
    if (rc === 126 || rc === 127 || NOSTART.test(body)) return ['fail', `rc=${rc} ` + norm(body).slice(0, 250)];
    return ['pass', ''];
  }
  if (c.kind === 'files-data') return /__checked/.test(out) && !/MISSING/.test(out) ? ['pass', ''] : ['fail', norm(out).slice(0, 250)];
  if (c.kind === 'py') {
    const m = /__imported (\d+) of (\d+)/.exec(out);
    if (m && m[1] === m[2]) return ['pass', ''];
    return ['fail', (out.match(/IMPORT-FAIL[^\n]*/g) || [out.slice(0, 300)]).slice(0, 3).join(' | ')];
  }
  return /__ok /.test(out) ? ['pass', ''] : ['fail', norm(out.replace(/\[host\][^\n]*\n?/g, '')).slice(0, 300)];
}

// ---- server: harness + kernel at /, runtimes at /rt/, farm files at /f/ ----
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.json': 'application/json' };
const serve = () => http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  let file = u === '/' || u === '/harness.html' ? path.join(HERE, 'harness.html')
    : u.startsWith('/rt/') ? path.join(RT, u.slice(4)) : u.startsWith('/f/') ? path.join(FARM, u.slice(3)) : path.join(KERNEL, u.slice(1));
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
  const h = { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'max-age=3600' };
  Object.assign(h, { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' });
  res.writeHead(200, h); fs.createReadStream(file).pipe(res);
});

const ENV = { HOME: '/root', PATH: '/bin:/usr/bin', TERM: 'dumb', LC_ALL: 'C.UTF-8', NO_COLOR: '1',
  PYTHONHOME: '/py', PYTHONPATH: '/py/Lib:/ext:/site-packages', PYTHONDONTWRITEBYTECODE: '1', MPLBACKEND: 'Agg',
  PERL5LIB: '/usr/share/perl5/vendor_perl:/usr/share/perl5:/usr/lib/perl5/vendor_perl',
  LUA_PATH: '/usr/share/lua/5.4/?.lua;/usr/share/lua/5.4/?/init.lua;/usr/share/lua/common/?.lua;/usr/share/lua/common/?/init.lua;;' };
const runMsg = (c) => ({
  t: 'run', wasm: '/rt/busybox.wasm',
  manifest: Object.assign({ busybox: '/rt/busybox.wasm', sh: '/rt/busybox.wasm', hush: '/rt/busybox.wasm',
    python3: '/rt/python_cxx.wasm', python: '/rt/python_cxx.wasm', perl: '/rt/perl.wasm', lua: '/rt/lua.wasm' }, c.manifest || {}),
  tars: [['/rt/rootfs.tar.gz', '/'], ...c.tars],
  lazyTars: { '/rt/python_cxx.wasm': [['/rt/pylib.tar.gz', '/py'], ['/rt/python-ext.tar.gz', '/ext']],
              '/rt/perl.wasm': [['/rt/perllib.tar.gz', '/usr/lib/perl5']] },
  env: ENV, cwd: '/', argv: ['busybox', 'hush', '-c', c.cmd], appletLinks: LINKS,
  // the ILP32 python's sysconfig data ships beside it, not in pylib (sysconfig/hypothesis need it)
  ...(fs.existsSync(path.join(RT, SYSCFG)) ? { blobUrls: { ['/py/Lib/' + SYSCFG]: '/rt/' + SYSCFG } } : {}),
});
const SYSCFG = '_sysconfigdata__linux_x86_64-linux-gnu.py';

let pkgs = Object.keys(P).filter((k) => ['exe', 'mod', 'pkg', ...(LIBTEST ? ['lib'] : [])].includes(P[k].kind) && (!CATALOG || CATALOG.has(k)) && (!ONLY || ONLY.has(k))).sort();
pkgs = pkgs.filter((_, i) => i % NSHARD === SHARD);
// --fetch <base url>: download only this shard's files (and its modules' deps) from the
// release's public download URLs -- the Releases API rate-limits a dozen shards pulling ~700 assets.
const FETCH = arg('fetch');
if (FETCH) {
  const need = new Set();
  for (const k of pkgs) for (const d of [k, ...(P[k].kind === 'mod' ? [...modDeps(k), ...exeDeps(k)] : [])]) if (P[d] && P[d].file) need.add(P[d].file);
  const todo = [...need].filter((f) => !fs.existsSync(path.join(FARM, loc(f))));
  let n = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (todo.length) {
      const f = todo.pop();
      for (let t = 0; t < 5; t++) {
        try { const r = await fetch(new URL(f, FETCH.replace(/\/?$/, '/')).href); if (!r.ok) throw new Error('HTTP ' + r.status);
          fs.writeFileSync(path.join(FARM, loc(f)), Buffer.from(await r.arrayBuffer())); n++; break; }
        catch (e) { if (t === 4) console.log('fetch failed', f, e.message); else await new Promise((r) => setTimeout(r, 3000 * (t + 1))); }
      }
    }
  }));
  console.log(`fetched ${n}/${need.size} files for ${pkgs.length} packages`);
}
const cases = pkgs.map(buildCase).filter(Boolean);
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require(path.join(execSync('npm root -g').toString().trim(), 'playwright'))); }

const results = {};
// A fresh browser every FRESH_EVERY cases, and a case whose process could not get its shared memory
// is run again once in a fresh one: the coi kernel loses address space over a long session (after
// ~100 programs in one page: "WebAssembly.Memory(): could not allocate memory"), a kernel bug of
// its own -- counted in `leakRetries`, not charged to the package that happened to run next.
const FRESH_EVERY = +(arg('fresh-every') || 20);
const OOM = /could not allocate memory|Out of memory/i;
let leakRetries = 0;
for (const eng of ENGINES) {
  const server = serve(); await new Promise((r) => server.listen(0, '127.0.0.1', r));
  let browser = null, page = null, used = 0;
  const fresh = async () => {
    if (browser) await browser.close().catch(() => {});
    browser = await chromium.launch({ headless: true }); page = await browser.newPage(); used = 0;
    await page.goto(`http://127.0.0.1:${server.address().port}/harness.html`);
    const got = await page.evaluate(() => window.walEngine);
    if (got !== eng) throw new Error(`harness came up as ${got}, wanted ${eng}`);
  };
  await fresh();
  const t0 = Date.now();
  for (const c of cases) {
    const row = (results[c.pkg] = results[c.pkg] || { kind: P[c.pkg].kind });
    if (c.prog && APPLETS.has(c.prog)) row.shadowed = c.prog;
    row.case = c.kind;
    if (c.skip) { row[eng] = ['skip', c.skip]; continue; }
    if (c.fail) { row[eng] = ['fail', c.fail, 0]; continue; }
    if (used >= FRESH_EVERY) await fresh();
    const t = Date.now();
    let r = await page.evaluate(([m]) => window.walRun(m, 45000), [runMsg(c)]); used++;
    let j = judge(c, r);
    if (j[0] !== 'pass' && OOM.test(JSON.stringify(r))) {
      leakRetries++; await fresh();
      r = await page.evaluate(([m]) => window.walRun(m, 45000), [runMsg(c)]); used++; j = judge(c, r);
    }
    row[eng] = [...j, Date.now() - t];
    if (process.env.E2E_VERBOSE) console.log(eng, c.pkg, row[eng][0], row[eng][1] || '');
  }
  console.log(`${eng}: ${cases.length} cases in ${((Date.now() - t0) / 1000).toFixed(0)}s, ${leakRetries} retried after an address-space failure`);
  await browser.close(); server.close();
}
fs.writeFileSync(OUT, JSON.stringify({ tag: index.tag, shard: `${SHARD}/${NSHARD}`, engines: ENGINES, leakRetries, results }, null, 1));
const both = Object.entries(results).filter(([, r]) => ENGINES.every((e) => r[e] && r[e][0] === 'pass'));
const tally = {}; for (const r of Object.values(results)) for (const e of ENGINES) { const s = r[e] ? r[e][0] : 'none'; tally[e + ':' + s] = (tally[e + ':' + s] || 0) + 1; }
const shadowed = Object.values(results).filter((r) => r.shadowed).length;
console.log(`works in ${ENGINES.join('+')}: ${both.length}/${cases.length}`, JSON.stringify(tally), `shadowed by a busybox applet: ${shadowed}`);
