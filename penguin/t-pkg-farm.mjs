// node t-pkg-farm.mjs   walios's farm e2e (tests/farm/run.mjs) in Penguin, on a sample of the packages walios's last farm e2e ran,
// so the two numbers are on the same packages. Each package is installed the walios way, `apk add <pkg>` (t-pkg-hook.mjs: walios's
// own walios-backend.js and its package index), then checked with run.mjs's case and judged by its rules:
//   exe/pkg  <prog> --version, its output compared with the farm's smoke line     mod  py: import every top-level module,
//   perl: require the main module, lua: require it, files-bin: the command starts, files-data: its files are there.   lib: not run (no libtest builds here).
// Many packages share one boot (a shard, one run-chrome.mjs run of at most TMO s); a case gets CASE s.
//   EVERY=5 (every 5th package)  START=0  ONLY=a,b  SHARD=14 (cases per run)  CASE=40  BROWSER= as run-chrome.mjs   WALIOS_E2E=<e2e.json of walios's run>
// Tar listings (mod and pkg cases need them) are read once from the mirrors and kept in bin/t/farm/names.json.
// Results: bin/t/farm/penguin-<browser>.json; prints X of N for Penguin and walios's result on the same N.
import './t-pkg-hook.mjs';   // copies this checkout's walios files to bin/t/walios (the page loads them from there)
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import { spawn } from 'node:child_process';
const E = process.env, DIR = 'bin/t/farm', BROWSER = E.BROWSER || 'chromium';
fs.mkdirSync(DIR, { recursive: true });
const IDX = JSON.parse(fs.readFileSync('../package-index.json', 'utf8')), P = IDX.packages, FILES = IDX.files;
const WE = JSON.parse(fs.readFileSync(E.WALIOS_E2E || path.join(DIR, 'e2e-futex-ship-98.e2e.json'), 'utf8')).results;
const EVERY = +(E.EVERY || 5), START = +(E.START || 0), SHARD = +(E.SHARD || 14), CASE = +(E.CASE || 40);
let pkgs = Object.keys(WE).filter((k) => P[k] && P[k].file && ['exe', 'mod', 'pkg'].includes(P[k].kind) && WE[k].kind === P[k].kind).sort();
pkgs = E.ONLY ? E.ONLY.split(',') : pkgs.filter((_, i) => i % EVERY === START);
// walios's apk installs Alpine's x86-64 build for these (X86_FIRST in walios-backend.js: their wasm build fails walios's own e2e); that needs the
// internet, which this test page has not: left out of both numbers (walios's e2e ran their wasm builds)
const X86 = new Set(JSON.parse(/const X86_FIRST = new Set\((\[[^\]]*\])\)/.exec(fs.readFileSync('../kernel/walios-backend.js', 'utf8'))[1]));
const x86 = pkgs.filter((k) => X86.has(k)); pkgs = pkgs.filter((k) => !X86.has(k));

// ---- tar listings, from the first mirror that answers
const NF = path.join(DIR, 'names.json'); const NAMES = fs.existsSync(NF) ? JSON.parse(fs.readFileSync(NF, 'utf8')) : {};
function tarNames(b) { const names = []; let p = 0, longName = null;
  while (p + 512 <= b.length) { const h = b.subarray(p, p + 512); if (h[0] === 0) break;
    const str = (o, n) => { const s = h.subarray(o, o + n); const z = s.indexOf(0); return s.subarray(0, z < 0 ? n : z).toString('utf8'); };
    const size = parseInt(str(124, 12).trim() || '0', 8), type = String.fromCharCode(h[156] || 48); let name = str(0, 100); const prefix = str(345, 155); if (prefix) name = prefix + '/' + name;
    if (type === 'L') longName = b.subarray(p + 512, p + 512 + size).toString('utf8').replace(/\0.*$/s, '');
    else { if (longName) { name = longName; longName = null; } if (type === '0' || type === '\0' || type === '5') names.push(name.replace(/^\.\//, '')); }
    p += 512 + Math.ceil(size / 512) * 512; }
  return names; }
async function names(pkg) { const f = P[pkg].file; if (NAMES[f]) return NAMES[f]; const e = FILES[f]; if (!e) throw new Error('no file entry ' + f);
  for (const m of ['dropbox', 'cloudflare']) { if (!e[m]) continue; try { const r = await fetch(e[m]); if (!r.ok) throw new Error('HTTP ' + r.status); let b = Buffer.from(await r.arrayBuffer()); if (b[0] === 0x1f && b[1] === 0x8b) b = zlib.gunzipSync(b);
    NAMES[f] = tarNames(b); return NAMES[f]; } catch (x) { console.log('[farm] ' + f + ' from ' + m + ': ' + x.message); } }
  throw new Error('no mirror had ' + f); }
const need = pkgs.filter((k) => P[k].kind !== 'exe' && !NAMES[P[k].file]);
if (need.length) { console.log(`[farm] listing ${need.length} tars`); let i = 0; await Promise.all(Array.from({ length: 4 }, async () => { while (i < need.length) { const k = need[i++]; try { await names(k); } catch (x) { console.log('[farm] ' + k + ': ' + x.message); } } }));
  fs.writeFileSync(NF, JSON.stringify(NAMES)); }

// ---- cases: tests/farm/run.mjs's buildCase, with `apk add` in place of its mounts
const smoke = (r, pkg) => { const m = /^([^:\s]+): ?([\s\S]*)$/.exec(r.smoke || ''); return m ? [m[1], m[2]] : [pkg, '']; };
const APK = (pkg) => `apk add ${pkg} >/tmp/apk.log 2>&1 || { echo "__apkfail $?"; tail -3 /tmp/apk.log; }\n`;
const VER = (p) => `${p} --version >/tmp/o 2>&1 </dev/null; echo "__rc=$?"; head -c 600 /tmp/o`;
function buildCase(pkg) {
  const r = P[pkg];
  if (r.kind === 'exe') { const [prog, expect] = smoke(r, pkg); return { pkg, kind: 'exe', prog, expect, cmd: APK(pkg) + VER('/bin/' + prog) }; }
  const n = NAMES[r.file]; if (!n) return { pkg, kind: r.kind, fail: 'no tar listing' };
  if (r.kind === 'pkg') { const [prog, expect] = smoke(r, pkg); const bin = n.find((x) => /^(usr\/(local\/)?)?s?bin\/[^/]+$/.test(x) && path.posix.basename(x) === prog);
    if (!bin) return { pkg, kind: 'pkg', fail: `no ${prog} in the package` }; return { pkg, kind: 'exe', prog, expect, cmd: APK(pkg) + VER('/' + bin) }; }
  const tops = new Set(); for (const x of n) { const m = /^site-packages\/([A-Za-z_][\w]*)(\/__init__\.py|\.py|\.[^/]*\.so|\.so)$/.exec(x); if (m && !/^(_|tests?$|test_|conftest)/.test(m[1])) tops.add(m[1]); }
  const pms = n.map((x) => /(?:^|\/)perl5\/(?:vendor_perl\/|site_perl\/)?(?:[\d.]+\/)?(.+)\.pm$/.exec(x)).filter(Boolean).map((m) => m[1].replace(/^(?:x86_64[^/]*|wasm32[^/]*)\//, ''));
  const luas = n.map((x) => /^usr\/(?:share|lib)\/lua\/(?:5\.4|common)\/(.+?)(?:\/init)?\.(?:lua|so)$/.exec(x)).filter(Boolean).map((m) => m[1].replace(/\//g, '.'));
  if (tops.size) { const list = JSON.stringify([...tops]);
    return { pkg, kind: 'py', cmd: APK(pkg) + `python3 -c 'import importlib, json\nok = []\nfor n in ${list}:\n    try:\n        importlib.import_module(n); ok.append(n)\n    except BaseException as e:\n        print("IMPORT-FAIL", n, type(e).__name__, str(e)[:300])\nprint("__imported", len(ok), "of", len(${list}))'` }; }
  if (pms.length) { const want = pkg.replace(/^perl-/, '').toLowerCase().replace(/-/g, '/');
    const main = pms.find((p) => p.toLowerCase() === want) || pms.sort((a, b) => a.split('/').length - b.split('/').length || a.length - b.length)[0]; const mod = main.replace(/\//g, '::');
    return { pkg, kind: 'perl', cmd: APK(pkg) + `perl -e 'require ${mod}; print "__ok ${mod}\\n"' 2>&1` }; }
  if (luas.length) { const want = pkg.replace(/^lua-/, '').toLowerCase(); const main = luas.find((m) => m.toLowerCase() === want) || luas.sort((a, b) => a.length - b.length)[0];
    return { pkg, kind: 'lua', cmd: APK(pkg) + `lua -e 'require("${main}") print("__ok ${main}")' 2>&1` }; }
  const files = n.filter((x) => !x.endsWith('/')); if (!files.length) return { pkg, kind: 'mod', skip: 'empty package' };
  const bins = files.filter((x) => /^(usr\/)?s?bin\/[^/]+$/.test(x));
  if (bins.length) { const bin = bins.find((b) => path.posix.basename(b) === pkg) || bins[0]; return { pkg, kind: 'files-bin', cmd: APK(pkg) + VER('/' + bin) }; }
  const probe = [files[0], files[Math.floor(files.length / 2)], files[files.length - 1]];
  return { pkg, kind: 'files-data', cmd: APK(pkg) + probe.map((f) => `test -e '/${f}' || echo "MISSING /${f}"`).join('; ') + '; echo __checked' };
}
// ---- run.mjs's judge (a Penguin trap is a guest crash line, a kernel panic or the host's own trap line)
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const NOSTART = /not found|No such file or directory|can't open|Can't locate|ModuleNotFoundError|ImportError|SyntaxError|syntax error|Traceback \(most recent|Exec format error|Permission denied|applet not found|bad interpreter|cannot execute/i;
function judge(c, out, timedOut) {
  if (/__apkfail/.test(out)) return ['fail', 'apk add: ' + norm(out.replace(/^[\s\S]*?__apkfail/, '')).slice(0, 250)];
  if (timedOut) return ['timeout', norm(out).slice(-300)];
  if (/\[host\] trap|RuntimeError|unreachable|memory access out of bounds|Kernel panic/.test(out)) return ['trap', (out.match(/(\[host\] trap|RuntimeError|Kernel panic)[^\n]*/) || [out.slice(0, 300)])[0]];
  if (c.kind === 'exe') { const body = out.replace(/^[\s\S]*?__rc=\d+\n?/, '');
    const words = (s) => norm(String(s || '').replace(/[^\x20-\x7e\n]+/g, ' ')).split(' ')   // package-index.json's smoke lines carry © twice-encoded
     .filter((w, i) => { const b = w.replace(/[:,.'"]+$/, '').replace(/^['"]/, ''); return i > 0 && !b.includes('/bin/') && b !== c.pkg && b !== c.prog; }).join(' ');
    const want = words(c.expect).slice(0, 60);
    if (!c.expect || (want ? words(body).includes(want) : norm(body).includes(norm(c.expect)))) return ['pass', ''];
    return ['differs', norm(body).slice(0, 200) + '  [node host: ' + norm(c.expect).slice(0, 120) + ']']; }
  if (c.kind === 'files-bin') { const rc = Number((/__rc=(\d+)/.exec(out) || [])[1]); const body = out.replace(/^[\s\S]*?__rc=\d+\n?/, '');
    if (rc === 126 || rc === 127 || NOSTART.test(body)) return ['fail', `rc=${rc} ` + norm(body).slice(0, 250)]; return ['pass', '']; }
  if (c.kind === 'files-data') return /__checked/.test(out) && !/MISSING/.test(out) ? ['pass', ''] : ['fail', norm(out).slice(0, 250)];
  if (c.kind === 'py') { const m = /__imported (\d+) of (\d+)/.exec(out); if (m && m[1] === m[2]) return ['pass', '']; return ['fail', (out.match(/IMPORT-FAIL[^\n]*/g) || [out.slice(0, 300)]).slice(0, 3).join(' | ')]; }
  return /__ok /.test(out) ? ['pass', ''] : ['fail', norm(out).slice(0, 300)];
}

// ---- shards
const OUTF = path.join(DIR, `penguin-${BROWSER}.json`); const res = fs.existsSync(OUTF) && !E.FRESH ? JSON.parse(fs.readFileSync(OUTF, 'utf8')) : {};
const cases = pkgs.map(buildCase); let todo = [];
for (const c of cases) { if (res[c.pkg] && !E.AGAIN) continue; if (c.fail) res[c.pkg] = { kind: c.kind, r: ['fail', c.fail] }; else if (c.skip) res[c.pkg] = { kind: c.kind, r: ['skip', c.skip] }; else todo.push(c); }
const retried = new Set(); let runs = 0; const t0 = Date.now();
while (todo.length) {
  const batch = todo.splice(0, SHARD); runs++;
  // every case starts with walios's own apk (a package like apk-tools installs Alpine's apk over it): one boot is shared by a shard's cases
  const script = 'A=$(command -v apk); cp "$A" /tmp/apk.w\n' + batch.map((c, i) => `for d in /bin /sbin /usr/bin /usr/sbin /usr/local/bin; do [ "$d/apk" = "$A" ] || rm -f $d/apk; done; cp /tmp/apk.w "$A"\ncat > /tmp/c${i}.sh <<'__CASE_END__'\n${c.cmd}\n__CASE_END__\necho "=== ${c.pkg}"; timeout ${CASE} sh /tmp/c${i}.sh </dev/null >/tmp/co 2>&1; x=$?; head -c 1500 /tmp/co; echo; echo "=== end $x"`).join('\n') + '\necho "=== shard done"';
  let out = ''; const t = Date.now();
  await new Promise((ok) => { const ch = spawn(process.execPath, ['-r', './pw-159.cjs', 'run-chrome.mjs', 'linux', script, '4'], { env: { ...E, HOOK: './t-pkg-hook.mjs', TMO: E.TMO || '110', OUT: '200000' } });
    ch.stdout.on('data', (d) => { out += d; }); ch.stderr.on('data', (d) => { out += d; }); ch.on('close', ok); });
  out = out.replace(/\r/g, ''); fs.writeFileSync(path.join(DIR, `run-${BROWSER}-${runs}.log`), out);
  let done = 0;
  for (const c of batch) {
    const s = out.indexOf(`=== ${c.pkg}\n`);
    if (s < 0) { if (!retried.has(c.pkg)) { retried.add(c.pkg); todo.push(c); } else res[c.pkg] = { kind: c.kind, r: ['timeout', 'not reached in two runs'] }; continue; }
    const e = out.indexOf('\n=== end', s); const body = out.slice(s + c.pkg.length + 5, e < 0 ? undefined : e);
    const timedOut = e < 0 || /=== end (124|14[23])\b/.test(out.slice(e, e + 14)); res[c.pkg] = { kind: c.kind, r: judge(c, body, timedOut) }; done++;
  }
  fs.writeFileSync(OUTF, JSON.stringify(res, null, 1));
  console.log(`[farm] run ${runs}: ${done} of ${batch.length} cases in ${Math.round((Date.now() - t) / 1000)} s, ${todo.length} to go` + (/__DONE__/.test(out) ? '' : ' (run did not finish: ' + norm(out.slice(-200)) + ')'));
}
// ---- the numbers
const tally = (get) => { const t = {}; for (const k of pkgs) { const s = get(k); t[s] = (t[s] || 0) + 1; } return t; };
const pen = (k) => (res[k] ? res[k].r[0] : 'none'), wal = (k) => ((WE[k] && WE[k].coi) ? WE[k].coi[0] : 'none');
console.log(`Penguin (${BROWSER}): ${pkgs.filter((k) => pen(k) === 'pass').length} of ${pkgs.length} pass ${JSON.stringify(tally(pen))}`);
console.log(`walios (its farm e2e, Chromium): ${pkgs.filter((k) => wal(k) === 'pass').length} of ${pkgs.length} pass ${JSON.stringify(tally(wal))}`);
for (const k of pkgs) if (pen(k) !== wal(k)) console.log(`  ${k} (${P[k].kind}): Penguin ${pen(k)}, walios ${wal(k)}  ${res[k] ? res[k].r[1] : ''}`.slice(0, 400));
console.log(`left out (apk installs Alpine's x86-64 build, no internet here): ${x86.length}: ${x86.join(' ')}; walios's e2e on them: ${x86.filter((k) => wal(k) === 'pass').length} pass`);
console.log(`${runs} runs, ${Math.round((Date.now() - t0) / 1000)} s`);
