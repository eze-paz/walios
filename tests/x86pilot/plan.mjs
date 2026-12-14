// x86 pilot, build-machine half: for this shard's targets (targets.txt: catalog packages the
// farm did not build, or built but failing farm e2e), Alpine edge's own x86-64 build is
// installed into a root per target (install.sh, in an alpine:edge container: the package, what
// it depends on, and the busybox userland every Alpine system has), one test is picked from what
// the package installs, run natively here (chroot: the expected output), and the root is packed
// as <out>/x/<target>.tar.gz for walios to mount at /opt/x86_64.
//
//   node tests/x86pilot/plan.mjs --targets tests/x86pilot/targets.txt --shard i/n --out <dir>
//
// Cases (cases.json): exe  a program the package installs, `--version` (scripts through their
//                          #! interpreter); of up to 5 candidates, the first that works natively
//                     lang py3-/perl-/lua-/ruby-: the x86 interpreter imports the package's module
//                     lib  a shared library: musl's loader resolves it (ld-musl --list)
//                     data files only, or nothing that runs natively either: the files are there
//                     meta no files of its own: a program (or library) of a package it pulls in
// A package Alpine builds only for other architectures (Raspberry Pi firmware, kernels) is
// installed for aarch64/riscv64: its files can be checked as data, its programs cannot run.
import fs from 'node:fs';
import path from 'node:path';
import { execSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const OUT = path.resolve(arg('out', 'x86out'));
const [SHARD, NSHARD] = arg('shard', '0/1').split('/').map(Number);
// walios's own applet paths (busybox.links): where walios / has an applet marker the x86 root
// has no file, PATH finds the marker first and Blink cannot run it -> link the x86 busybox there
const WLINKS = arg('links') ? fs.readFileSync(arg('links'), 'utf8').split(/\s+/).filter((l) => l.startsWith('/')) : [];
const ONLY = arg('only') ? new Set(arg('only').split(',')) : null;
fs.mkdirSync(path.join(OUT, 'x'), { recursive: true });
const sh = (c, o = {}) => execSync(c, { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28, ...o }).toString();

// ---- Alpine edge indexes: arch -> { name -> {o, D}, origin -> [names] } ----
function loadIndex(arch) {
  const IDX = {}, BYORIGIN = {};
  for (const repo of ['main', 'community']) {
    const f = path.join(OUT, `APKINDEX-${arch}-${repo}.tar.gz`);
    if (!fs.existsSync(f)) sh(`curl -fsSL --retry 5 -o ${f} https://dl-cdn.alpinelinux.org/alpine/edge/${repo}/${arch}/APKINDEX.tar.gz`);
    for (const block of sh(`tar -xzOf ${f} APKINDEX`).split('\n\n')) {
      const e = {}; for (const l of block.split('\n')) if (l[1] === ':') e[l[0]] = l.slice(2);
      if (!e.P || IDX[e.P]) continue;
      IDX[e.P] = { o: e.o || e.P, D: (e.D || '').split(' ').filter(Boolean), I: Number(e.I || 0) };
      (BYORIGIN[e.o || e.P] = BYORIGIN[e.o || e.P] || []).push(e.P);
    }
  }
  return { IDX, BYORIGIN };
}
const X = loadIndex('x86_64');
const IDX = X.IDX;
const FOREIGN = ['aarch64', 'riscv64'];
const FIDX = {};
// names the catalog uses for packages Alpine calls something else
const ALIAS = { python: 'python3', ssh: 'openssh' };
const SKIPSUB = /-(doc|dev|dbg|static|lang|openrc|bash-completion|zsh-completion|fish-completion|pyc|tests?|vim|emacs|nftables|apparmor)$/;
function resolve(t, ix) {
  const { IDX, BYORIGIN } = ix; let pk;
  const n = ALIAS[t] || t;
  if (/^lua-/.test(n)) {   // lua-foo is built as lua5.N-foo: the newest Lua's
    const subs = (BYORIGIN[n] || []).filter((x) => !SKIPSUB.test(x));
    const best = subs.filter((x) => /^lua5\.4-/.test(x));
    pk = best.length ? best : subs;
    if (pk.length) pk = [...pk, (pk[0].match(/^lua5\.\d/) || ['lua5.4'])[0]];
  } else if (IDX[n]) pk = [n];
  else pk = (BYORIGIN[n] || []).filter((x) => !SKIPSUB.test(x));
  if (!pk || !pk.length) return null;
  if (/^py3-/.test(n)) pk.push('python3');
  if (/^perl-/.test(n)) pk.push('perl');
  if (/^ruby-/.test(n)) pk.push('ruby');
  if (pk.some((p) => IDX[p] && IDX[p].D.includes('luajit'))) pk.push('luajit');
  return [...new Set(pk)].filter((x) => IDX[x]);
}

const targets = fs.readFileSync(arg('targets'), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
  .filter((_, i) => i % NSHARD === SHARD).filter((t) => !ONLY || ONLY.has(t));
const cases = [], plan = [];
for (const t of targets) {
  let pk = resolve(t, X), arch = 'x86_64';
  // an x86-64 build with no files (firmware whose files only the ARM build carries): the ARM one
  const empty = (ix, k) => k.filter((x) => !['python3', 'perl', 'ruby', 'luajit'].includes(x) && !/^lua5.d$/.test(x)).every((x) => (ix.IDX[x] || {}).I <= 1);
  if (pk && empty(X, pk)) for (const a of FOREIGN) { FIDX[a] = FIDX[a] || loadIndex(a); const f = resolve(t, FIDX[a]); if (f && !empty(FIDX[a], f)) { pk = f; arch = a; break; } }
  if (!pk) for (const a of FOREIGN) { FIDX[a] = FIDX[a] || loadIndex(a); if ((pk = resolve(t, FIDX[a]))) { arch = a; break; } }
  if (!pk) { cases.push({ t, kind: 'none', fail: 'not in Alpine edge (x86_64, aarch64, riscv64)' }); continue; }
  plan.push(`${t} ${arch} ${pk.join(' ')}`);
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
const isReal = (R, f) => { try { return fs.lstatSync(path.join(R, f)).isFile(); } catch { return false; } };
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
  // the interpreter must be in the root (a docs package's bash script without bash: not a case)
  const has = (f) => { try { fs.lstatSync(path.join(R, f)); return true; } catch { return false; } };
  if (!has(interp)) return null;
  if (/\/env$/.test(interp) && rest[0] && !rest[0].startsWith('-') && !['usr/local/bin', 'usr/bin', 'bin', 'usr/sbin', 'sbin'].some((d) => has(d + '/' + rest[0]))) return null;
  return [interp, ...rest.slice(0, 1), '/' + bin, '--version'];
}
const BINRE = /^(usr\/(local\/)?)?s?bin\/[^/]+$/;
const binCands = (R, files, names) => {
  const bins = files.filter((f) => BINRE.test(f) && isReal(R, f));
  const order = [...bins.filter((f) => names.includes(path.posix.basename(f))), ...bins.filter((f) => isElf(R, f)), ...bins];
  const out = [];
  for (const f of [...new Set(order)]) { const a = exeArgv(R, f); if (a) out.push({ bin: f, argv: a }); if (out.length >= 5) break; }
  return out;
};
const libCand = (R, files) => {
  const so = files.find((f) => /^(usr\/)?lib\/[^/]+\.so(\.\d+)*$/.test(f) && isReal(R, f) && isElf(R, f)) || files.find((f) => /\.so(\.\d+)*$/.test(f) && isReal(R, f) && isElf(R, f));
  return so ? { kind: 'lib', argv: ['/lib/ld-musl-x86_64.so.1', '--list', '/' + so] } : null;
};
// a package whose first program has no --version (or whose --version needs a terminal or a
// config file): the same package's program with its own version flag
const PREFER = {
  expect: ['/usr/bin/expect', '-v'], gptfdisk: ['/usr/bin/gdisk', '--version'], edbrowse: ['/usr/bin/edbrowse', '-v'],
};
function native(R, argv) {
  for (const d of ['dev', 'proc', 'tmp']) fs.mkdirSync(path.join(R, d), { recursive: true });
  sh(`sudo mount --bind /dev ${R}/dev && sudo mount -t proc proc ${R}/proc`);
  // the environment run.mjs gives the Blink run (no runner TERM/locale/HOME leaking in)
  const r = spawnSync('sudo', ['env', '-i', 'HOME=/root', 'TERM=dumb', 'LC_ALL=C.UTF-8', 'NO_COLOR=1', 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'timeout', '-k', '5', '30', 'chroot', R, ...argv], { input: '', encoding: 'utf8', maxBuffer: 1 << 24 });
  sh(`sudo umount ${R}/proc; sudo umount ${R}/dev`);
  return { rc: r.status, out: ((r.stdout || '') + (r.stderr || '')).slice(0, 600) };
}
const works = (c, n) => {
  if ([124, 125, 126, 127, null].includes(n.rc)) return false;
  if (c.kind === 'lang') return /__ok/.test(n.out);
  if (c.kind === 'lib') return n.rc === 0;
  return !(n.rc !== 0 && NOSTART.test(n.out));
};

for (const line of plan) {
  const [t, arch, ...pk] = line.split(' ');
  const R = path.join(OUT, 'roots', t);
  const fb = filesByPkg(t);
  if (!fb) { cases.push({ t, pkgs: pk, kind: 'none', fail: 'apk add failed: ' + fs.readFileSync(R + '.apk.log', 'utf8').trim().split('\n').slice(-2).join(' ') }); continue; }
  const own = pk.filter((p) => p === (ALIAS[t] || t) || !(['python3', 'perl', 'ruby', 'luajit'].includes(p) || /^lua5\.\d$/.test(p)));
  const ownFiles = own.flatMap((p) => fb[p] || []);
  const dataCase = (from = ownFiles) => { const files = from.filter((f) => isReal(R, f)); return files.length ? { kind: 'data', probe: [files[0], files[Math.floor(files.length / 2)], files[files.length - 1]] } : null; };
  let c = null, cands = [];
  if (arch !== 'x86_64') {
    const progs = ownFiles.filter((f) => BINRE.test(f) && isReal(R, f) && isElf(R, f));
    c = progs.length ? { kind: 'none', fail: `${arch}-only programs (${progs.slice(0, 3).join(' ')}): no x86-64 build exists` } : dataCase();
    // a meta package (alpine-ipxe): the files of what it pulls in
    for (const q of Object.keys(fb).filter((q) => !own.includes(q) && !BASEPKG.test(q))) { if (c) break; c = dataCase(fb[q]); if (c) c.via = q; }
    if (c) c.arch = arch;
  } else {
    if (/^py3-/.test(t)) {
      const tops = new Set(); for (const f of ownFiles) { const m = /^usr\/lib\/python3\.\d+\/site-packages\/([A-Za-z_]\w*)(\/__init__\.py|\.py|\.[^/]*\.so)$/.exec(f); if (m && !/^(_|tests?$|test_|conftest)/.test(m[1])) tops.add(m[1]); }
      if (tops.size) cands = [{ kind: 'lang', argv: ['/usr/bin/python3', '-c', `import importlib\nfor n in ${JSON.stringify([...tops])}: importlib.import_module(n)\nprint("__ok")`] }];
    } else if (/^perl-/.test(t)) {
      const pms = ownFiles.map((f) => /^usr\/(?:share|lib)\/perl5\/(?:vendor_perl|core_perl|site_perl)\/(.+)\.pm$/.exec(f)).filter(Boolean).map((m) => m[1].replace(/^x86_64[^/]*\//, ''));
      if (pms.length) { const want = t.replace(/^perl-/, '').toLowerCase().replace(/-/g, '/');
        const main = pms.find((p) => p.toLowerCase() === want) || pms.sort((a, b) => a.split('/').length - b.split('/').length || a.length - b.length)[0];
        cands = [{ kind: 'lang', argv: ['/usr/bin/perl', '-e', `require ${main.replace(/\//g, '::')}; print "__ok\\n"`] }]; }
    } else if (/^lua-/.test(t)) {
      const lv = pk.includes('luajit') ? 'luajit' : (pk.find((p) => /^lua5\.\d$/.test(p)) || 'lua5.4');
      const mods = ownFiles.map((f) => /^usr\/(?:share|lib)\/lua\/(?:5\.\d|common)\/(.+?)(?:\/init)?\.(?:lua|so)$/.exec(f)).filter(Boolean).map((m) => m[1].replace(/\//g, '.'));
      if (mods.length) { const want = t.replace(/^lua-/, '').toLowerCase(); const main = mods.find((m) => m.toLowerCase() === want) || mods.sort((a, b) => a.length - b.length)[0];
        cands = [{ kind: 'lang', argv: ['/usr/bin/' + lv, '-e', `require("${main}") print("__ok")`] }]; }
    } else if (/^ruby-/.test(t)) {
      const rbs = ownFiles.map((f) => /^usr\/lib\/ruby\/gems\/[^/]+\/gems\/[^/]+\/lib\/([^/]+)\.rb$/.exec(f)).filter(Boolean).map((m) => m[1]);
      if (rbs.length) { const want = t.replace(/^ruby-/, ''); const main = rbs.find((m) => m === want) || rbs.sort((a, b) => a.length - b.length)[0];
        cands = [{ kind: 'lang', argv: ['/usr/bin/ruby', '-e', `require "${main}"; puts "__ok"`] }]; }
    }
    if (!cands.length && PREFER[t] && isReal(R, PREFER[t][0].slice(1))) cands = [{ kind: 'exe', bin: PREFER[t][0].slice(1), argv: PREFER[t] }];
    if (!cands.length) cands = binCands(R, ownFiles, [t, ...own]).map((b) => ({ kind: 'exe', ...b }));
    if (!cands.length) { const l = libCand(R, ownFiles); if (l) cands = [l]; }
    let others = [];
    if (!cands.length && !ownFiles.some((f) => isReal(R, f))) {   // meta: what it pulls in (its own deps first)
      const deps = own.flatMap((p) => IDX[p].D).map((d) => d.replace(/[<>=~].*$/, ''));
      others = Object.keys(fb).filter((p) => !own.includes(p) && !BASEPKG.test(p)).sort((a, b) => deps.includes(b) - deps.includes(a));
      for (const p of others) cands.push(...binCands(R, fb[p], [p]).map((b) => ({ kind: 'meta', via: p, ...b })));
      cands = cands.slice(0, 5);
      if (!cands.length) for (const p of others) { const l = libCand(R, fb[p]); if (l) { cands = [{ ...l, kind: 'meta-lib', via: p }]; break; } }
    }
    // the first candidate that works natively; if none does, the package's files as data (a
    // documentation package's helper script whose interpreter it does not pull in)
    for (const k of cands) {
      k.native = native(R, k.argv);
      // a first run that only set itself up (edbrowse writes its config file and exits 99): the second run's output
      if (k.native.rc && k.kind !== 'lang') { const n2 = native(R, k.argv); if (n2.rc === 0) k.native = n2; }
      if (works(k, k.native)) { c = k; break; }
    }
    const lang = cands.length && cands[0].kind === 'lang';
    if (!c && !lang) c = dataCase();
    // a meta package whose programs do not work natively either: what it pulls in, as data
    if (!lang) for (const p of others) { if (c) break; c = dataCase(fb[p]); if (c) c.via = p; }
    if (!c && cands.length) c = cands[0];
    if (c && c.native) c.native.broken = !works(c, c.native);
  }
  // Alpine ships it with no files at all (acf-lib in edge): it installs, there is nothing to run
  if (!c && !ownFiles.length && own.every((q) => ((arch === 'x86_64' ? IDX : FIDX[arch].IDX)[q] || {}).I <= 1)) { cases.push({ t, pkgs: pk, kind: 'empty' }); console.log(`${t.padEnd(28)} empty (no files in Alpine's package)`); continue; }
  if (!c) { console.log(`${t.padEnd(28)} none  own=${own.join(',')} files=${ownFiles.length} real=${ownFiles.filter((f) => isReal(R, f)).length} listed=${Object.keys(fb).join(',').slice(0, 200)} e.g. ${ownFiles.slice(0, 3).join(' ')}`);
    cases.push({ t, pkgs: pk, kind: 'none', fail: 'nothing to run or check in the package' }); continue; }
  if (c.fail) { cases.push({ t, pkgs: pk, ...c }); console.log(`${t.padEnd(28)} none  ${c.fail}`); continue; }
  if (arch === 'x86_64') {
    // applet links where walios / has an applet marker (see WLINKS)
    let have = new Set();
    try { have = new Set(sh(`sudo chroot ${R} /bin/busybox --list`).split('\n').filter(Boolean)); } catch {}
    for (const l of WLINKS) {
      const dst = path.join(R, l.slice(1));
      try { fs.lstatSync(dst); continue; } catch {}
      if (!have.has(path.posix.basename(l))) continue;
      sh(`sudo mkdir -p ${path.dirname(dst)} && sudo ln -s /bin/busybox ${dst}`);
    }
    // absolute symlinks -> relative: Blink's overlay hands /opt/x86_64/<path> to the kernel, which
    // follows an absolute target ("/bin/sh -> /bin/busybox") into walios's own / -- a walios applet
    // marker Blink cannot run ("unsupported executable"); a relative one stays in the x86 root
    sh(`sudo sh -c 'cd ${R} && find . -type l -lname "/*" | while IFS= read -r l; do t=$(readlink "$l"); ln -sfn "$(realpath -m --relative-to="$(dirname "$l")" ".$t")" "$l"; done'`);
    // a /proc/mounts that lists sysfs (dmraid looks for its mount point) and an empty /sys
    fs.writeFileSync(`${OUT}/mounts`, '/dev/root / ext4 rw 0 0\nproc /proc proc rw 0 0\nsysfs /sys sysfs rw 0 0\ndevtmpfs /dev devtmpfs rw 0 0\ntmpfs /tmp tmpfs rw 0 0\n');
    sh(`sudo mkdir -p ${R}/proc ${R}/sys/block ${R}/sys/class ${R}/sys/devices && sudo cp ${OUT}/mounts ${R}/proc/mounts`);
    // /proc files the kernel's /proc lacks (the overlay's x86 root is looked in first)
    sh(`sudo mkdir -p ${R}/proc/sys/net/ipv4 ${R}/proc/sys/net/ipv6/conf/all && echo 1 | sudo tee ${R}/proc/sys/net/ipv4/ip_forward >/dev/null && echo 0 | sudo tee ${R}/proc/sys/net/ipv6/conf/all/forwarding >/dev/null`);
  }
  const ex = c.kind === 'data' ? [] : ['./usr/share/man', './usr/share/doc', './usr/share/info', './usr/share/locale', './usr/include', '*.a', './lib/apk', './var/cache'];
  sh(`sudo tar --format=gnu -czf ${OUT}/x/${t}.tar.gz -C ${R} ${ex.map((e) => `--exclude='${e}'`).join(' ')} --exclude=./dev . && sudo chown $(id -u) ${OUT}/x/${t}.tar.gz`);
  c.mb = +(fs.statSync(`${OUT}/x/${t}.tar.gz`).size / 1048576).toFixed(1);
  cases.push({ t, pkgs: pk, ...c });
  console.log(`${t.padEnd(28)} ${c.kind.padEnd(5)} ${c.mb} MB  ${c.argv ? c.argv.join(' ').slice(0, 70) : c.probe[0]}  native rc=${c.native ? c.native.rc : '-'}${c.native && c.native.broken ? ' BROKEN' : ''}`);
}
fs.writeFileSync(path.join(OUT, 'cases.json'), JSON.stringify(cases, null, 1));
sh(`sudo rm -rf ${OUT}/roots ${OUT}/apkcache`);
console.log(`cases: ${cases.length} (${cases.filter((c) => c.fail).length} without one)`);
