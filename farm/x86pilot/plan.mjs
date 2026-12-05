// x86 pilot, build-machine half: for this shard's targets (targets.txt: catalog packages the
// farm did not build, or built but failing farm e2e), Alpine edge's own x86-64 build is
// installed into a root per target (install.sh, in an alpine:edge container), one test is
// picked from what the package installs, run natively here (chroot: the expected output), and
// the root is packed as <out>/x/<target>.tar.gz for walios to mount at /opt/x86_64.
//
//   node farm/x86pilot/plan.mjs --targets farm/x86pilot/targets.txt --shard i/n --out <dir>
//
// Cases (cases.json): exe  a program the package installs, `--version` (scripts: their #!
//                          interpreter from the root runs them)
//                     lang py3-/perl-/lua-/ruby-: the x86 interpreter imports the package's module
//                     lib  a shared library: musl's loader resolves it (ld-musl --list)
//                     data files only: they are there after the mount
//                     meta no files of its own: a program of a package it pulls in, as exe
import fs from 'node:fs';
import path from 'node:path';
import { execSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const OUT = path.resolve(arg('out', 'x86out'));
const [SHARD, NSHARD] = arg('shard', '0/1').split('/').map(Number);
const ONLY = arg('only') ? new Set(arg('only').split(',')) : null;
fs.mkdirSync(path.join(OUT, 'x'), { recursive: true });
const sh = (c, o = {}) => execSync(c, { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28, ...o }).toString();

// ---- Alpine edge x86_64 index: name -> {o, D}, origin -> [names] ----
const IDX = {}, BYORIGIN = {};
for (const repo of ['main', 'community']) {
  const f = path.join(OUT, `APKINDEX-${repo}.tar.gz`);
  if (!fs.existsSync(f)) sh(`curl -fsSL --retry 5 -o ${f} https://dl-cdn.alpinelinux.org/alpine/edge/${repo}/x86_64/APKINDEX.tar.gz`);
  for (const block of sh(`tar -xzOf ${f} APKINDEX`).split('\n\n')) {
    const e = {}; for (const l of block.split('\n')) if (l[1] === ':') e[l[0]] = l.slice(2);
    if (!e.P || IDX[e.P]) continue;
    IDX[e.P] = { o: e.o || e.P, D: (e.D || '').split(' ').filter(Boolean) };
    (BYORIGIN[e.o || e.P] = BYORIGIN[e.o || e.P] || []).push(e.P);
  }
}
const SKIPSUB = /-(doc|dev|dbg|static|lang|openrc|bash-completion|zsh-completion|fish-completion|pyc|tests?|vim|emacs|nftables|apparmor)$/;
function resolve(t) {
  let pk;
  if (/^lua-/.test(t)) {   // lua-foo is built as lua5.N-foo: the newest Lua's
    const subs = (BYORIGIN[t] || []).filter((n) => !SKIPSUB.test(n));
    const best = subs.filter((n) => /^lua5\.4-/.test(n));
    pk = best.length ? best : subs;
    if (pk.length) pk = [...pk, (pk[0].match(/^lua5\.\d/) || ['lua5.4'])[0]];
  } else if (IDX[t]) pk = [t];
  else pk = (BYORIGIN[t] || []).filter((n) => !SKIPSUB.test(n));
  if (!pk || !pk.length) return null;
  if (/^py3-/.test(t)) pk.push('python3');
  if (/^perl-/.test(t)) pk.push('perl');
  if (/^ruby-/.test(t)) pk.push('ruby');
  return [...new Set(pk)].filter((n) => IDX[n]);
}

const targets = fs.readFileSync(arg('targets'), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
  .filter((_, i) => i % NSHARD === SHARD).filter((t) => !ONLY || ONLY.has(t));
const cases = [], plan = [];
for (const t of targets) {
  const pk = resolve(t);
  if (!pk) { cases.push({ t, kind: 'none', fail: 'not in Alpine edge x86_64' }); continue; }
  plan.push(t + ' ' + pk.join(' '));
}
fs.writeFileSync(path.join(OUT, 'plan.txt'), plan.join('\n') + '\n');
console.log(`shard ${SHARD}/${NSHARD}: ${targets.length} targets, ${plan.length} resolved`);

// ---- install (container) ----
const r0 = spawnSync('docker', ['run', '--rm', '-v', `${OUT}:/out`, '-v', `${HERE}:/p:ro`, 'alpine:edge', 'sh', '/p/install.sh'], { stdio: 'inherit' });
if (r0.status) console.log('install.sh exit', r0.status);
sh(`sudo chown -R $(id -u):$(id -g) ${OUT}/roots`);

// ---- cases ----
const NOSTART = /not found|No such file or directory|can't open|Can't locate|ModuleNotFoundError|ImportError|Exec format error|Permission denied|bad interpreter|cannot execute/i;
const BASEPKG = /^(musl|musl-utils|busybox|busybox-binsh|libc-utils|scanelf|ssl_client|ca-certificates-bundle|alpine-baselayout(-data)?|alpine-keys|apk-tools|zlib|libcrypto3|libssl3|libapk2?|skalibs-libs|utmps-libs|libgcc|libstdc\+\+)$/;
const readHead = (f, n) => { try { const fd = fs.openSync(f, 'r'); const b = Buffer.alloc(n); const k = fs.readSync(fd, b, 0, n, 0); fs.closeSync(fd); return b.subarray(0, k); } catch { return Buffer.alloc(0); } };
const isReal = (R, f) => { try { const s = fs.lstatSync(path.join(R, f)); return s.isFile(); } catch { return false; } };
const isElf = (R, f) => { const h = readHead(path.join(R, f), 4); return h.length === 4 && h[0] === 0x7f && h[1] === 0x45 && h[2] === 0x4c && h[3] === 0x46; };
function filesByPkg(t) {
  const out = {}; let cur = null;
  const f = path.join(OUT, 'roots', t + '.files');
  if (!fs.existsSync(f)) return null;
  for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
    const m = /^(.+)-[0-9][^-]*-r\d+ contains:$/.exec(l);
    if (m) { cur = out[m[1]] = []; continue; }
    if (cur && l.trim()) cur.push(l.trim());
  }
  return out;
}
function exeArgv(R, bin) {   // a program as argv: an ELF itself, a script through its #! line
  if (isElf(R, bin)) return ['/' + bin, '--version'];
  const h = readHead(path.join(R, bin), 200).toString('latin1');
  if (!h.startsWith('#!')) return null;
  const [interp, ...rest] = h.slice(2).split('\n')[0].trim().split(/\s+/);
  return [interp, ...rest.slice(0, 1), '/' + bin, '--version'];
}
const BINRE = /^(usr\/(local\/)?)?s?bin\/[^/]+$/;
const pickBin = (R, files, names) => {
  const bins = files.filter((f) => BINRE.test(f) && isReal(R, f));
  const named = bins.filter((f) => names.includes(path.posix.basename(f)));
  for (const f of [...named, ...bins.filter((f) => isElf(R, f)), ...bins]) { const a = exeArgv(R, f); if (a) return { bin: f, argv: a }; }
  return null;
};
for (const line of plan) {
  const [t, ...pk] = line.split(' ');
  const R = path.join(OUT, 'roots', t);
  const fb = filesByPkg(t);
  if (!fb) { cases.push({ t, pkgs: pk, kind: 'none', fail: 'apk add failed: ' + fs.readFileSync(R + '.apk.log', 'utf8').trim().split('\n').slice(-2).join(' ') }); continue; }
  const own = pk.filter((p) => !['python3', 'perl', 'ruby'].includes(p) && !/^lua5\.\d$/.test(p) || p === t);
  const ownFiles = own.flatMap((p) => fb[p] || []);
  let c = null;
  if (/^py3-/.test(t)) {
    const tops = new Set(); for (const f of ownFiles) { const m = /^usr\/lib\/python3\.\d+\/site-packages\/([A-Za-z_]\w*)(\/__init__\.py|\.py|\.[^/]*\.so)$/.exec(f); if (m && !/^(_|tests?$|test_|conftest)/.test(m[1])) tops.add(m[1]); }
    if (tops.size) c = { kind: 'lang', argv: ['/usr/bin/python3', '-c', `import importlib\nfor n in ${JSON.stringify([...tops])}: importlib.import_module(n)\nprint("__ok")`] };
  } else if (/^perl-/.test(t)) {
    const pms = ownFiles.map((f) => /^usr\/(?:share|lib)\/perl5\/(?:vendor_perl|core_perl|site_perl)\/(.+)\.pm$/.exec(f)).filter(Boolean).map((m) => m[1].replace(/^x86_64[^/]*\//, ''));
    if (pms.length) { const want = t.replace(/^perl-/, '').toLowerCase().replace(/-/g, '/');
      const main = pms.find((p) => p.toLowerCase() === want) || pms.sort((a, b) => a.split('/').length - b.split('/').length || a.length - b.length)[0];
      c = { kind: 'lang', argv: ['/usr/bin/perl', '-e', `require ${main.replace(/\//g, '::')}; print "__ok\\n"`] }; }
  } else if (/^lua-/.test(t)) {
    const lv = (pk.find((p) => /^lua5\.\d$/.test(p)) || 'lua5.4');
    const mods = ownFiles.map((f) => /^usr\/(?:share|lib)\/lua\/(?:5\.\d|common)\/(.+?)(?:\/init)?\.(?:lua|so)$/.exec(f)).filter(Boolean).map((m) => m[1].replace(/\//g, '.'));
    if (mods.length) { const want = t.replace(/^lua-/, '').toLowerCase(); const main = mods.find((m) => m.toLowerCase() === want) || mods.sort((a, b) => a.length - b.length)[0];
      c = { kind: 'lang', argv: ['/usr/bin/' + lv, '-e', `require("${main}") print("__ok")`] }; }
  } else if (/^ruby-/.test(t)) {
    const rbs = ownFiles.map((f) => /^usr\/lib\/ruby\/gems\/[^/]+\/gems\/[^/]+\/lib\/([^/]+)\.rb$/.exec(f)).filter(Boolean).map((m) => m[1]);
    if (rbs.length) { const want = t.replace(/^ruby-/, ''); const main = rbs.find((m) => m === want) || rbs.sort((a, b) => a.length - b.length)[0];
      c = { kind: 'lang', argv: ['/usr/bin/ruby', '-e', `require "${main}"; puts "__ok"`] }; }
  }
  if (!c) { const b = pickBin(R, ownFiles, [t, ...own]); if (b) c = { kind: 'exe', ...b }; }
  if (!c) {
    const so = ownFiles.find((f) => /^(usr\/)?lib\/[^/]+\.so(\.\d+)*$/.test(f) && isReal(R, f) && isElf(R, f))
      || ownFiles.find((f) => /\.so(\.\d+)*$/.test(f) && isReal(R, f) && isElf(R, f));
    if (so) c = { kind: 'lib', argv: ['/lib/ld-musl-x86_64.so.1', '--list', '/' + so] };
  }
  if (!c) {
    const files = ownFiles.filter((f) => isReal(R, f));
    if (files.length) c = { kind: 'data', probe: [files[0], files[Math.floor(files.length / 2)], files[files.length - 1]] };
  }
  if (!c) {   // meta: a program of what it pulls in (its own deps first)
    const deps = own.flatMap((p) => IDX[p].D).map((d) => d.replace(/[<>=~].*$/, ''));
    const others = Object.keys(fb).filter((p) => !own.includes(p) && !BASEPKG.test(p)).sort((a, b) => deps.includes(b) - deps.includes(a));
    for (const p of others) { const b = pickBin(R, fb[p], [p]); if (b) { c = { kind: 'meta', via: p, ...b }; break; } }
  }
  if (!c) { cases.push({ t, pkgs: pk, kind: 'none', fail: 'nothing to run or check in the package' }); continue; }
  // native run in the root (the expected output)
  if (c.argv) {
    for (const d of ['dev', 'proc', 'tmp']) fs.mkdirSync(path.join(R, d), { recursive: true });
    sh(`sudo mount --bind /dev ${R}/dev && sudo mount -t proc proc ${R}/proc`);
    const r = spawnSync('sudo', ['timeout', '-k', '5', '30', 'chroot', R, ...c.argv], { input: '', encoding: 'utf8', maxBuffer: 1 << 24 });
    sh(`sudo umount ${R}/proc; sudo umount ${R}/dev`);
    const out = ((r.stdout || '') + (r.stderr || '')).slice(0, 600);
    const rc = r.status;
    c.native = { rc, out, broken: [124, 125, 126, 127, null].includes(rc) || (rc !== 0 && NOSTART.test(out)) || (c.kind === 'lang' && !/__ok/.test(out)) || (c.kind === 'lib' && rc !== 0) };
  }
  const ex = c.kind === 'data' ? [] : ['./usr/share/man', './usr/share/doc', './usr/share/info', './usr/share/locale', './usr/include', '*.a', './lib/apk', './var/cache', './usr/share/gtk-doc'];
  sh(`sudo tar --format=gnu -czf ${OUT}/x/${t}.tar.gz -C ${R} ${ex.map((e) => `--exclude='${e}'`).join(' ')} --exclude=./dev --exclude=./proc . && sudo chown $(id -u) ${OUT}/x/${t}.tar.gz`);
  c.mb = +(fs.statSync(`${OUT}/x/${t}.tar.gz`).size / 1048576).toFixed(1);
  cases.push({ t, pkgs: pk, ...c });
  console.log(`${t.padEnd(28)} ${c.kind.padEnd(5)} ${c.mb} MB  ${c.argv ? c.argv.join(' ').slice(0, 70) : c.probe[0]}  native rc=${c.native ? c.native.rc : '-'}${c.native && c.native.broken ? ' BROKEN' : ''}`);
}
fs.writeFileSync(path.join(OUT, 'cases.json'), JSON.stringify(cases, null, 1));
sh(`sudo rm -rf ${OUT}/roots ${OUT}/apkcache`);
console.log(`cases: ${cases.length} (${cases.filter((c) => c.fail).length} without one)`);
