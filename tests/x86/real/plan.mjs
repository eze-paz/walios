// The real-software list, build-machine half (list.mjs): builds each entry's image, runs its
// command natively in it (the expected output), and packs the image's files as
// <out>/x/<id>.tar.gz, which ../run.mjs mounts at /opt/x86_64.
//   node plan.mjs --shard i/n --out <dir> [--only id,id]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import list from './list.mjs';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const OUT = path.resolve(arg('out', 'real'));
const [SHARD, N] = arg('shard', '0/1').split('/').map(Number);
const only = arg('only', '').split(',').filter(Boolean);
const ENV = { HOME: '/root', PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', TERM: 'dumb', LC_ALL: 'C.UTF-8', NO_COLOR: '1' };   // run.mjs's
const sh = (c) => execFileSync('bash', ['-c', c], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 }).toString();
fs.mkdirSync(OUT + '/x', { recursive: true });

const cases = [];
for (const c of (only.length ? list.filter((c) => only.includes(c.id)) : list.filter((c) => !c.probe)).filter((_, i) => i % N === SHARD)) {
  const base = { t: c.id, kind: 'exact', argv: c.argv, env: c.env };
  const D = `${OUT}/img`;
  fs.rmSync(D, { recursive: true, force: true }); fs.mkdirSync(D);
  // the command as a script file, so quoting is the shell's own
  if (c.run) fs.writeFileSync(D + '/setup.sh', 'set -e\n' + c.run + '\n');
  fs.writeFileSync(D + '/Dockerfile', c.dockerfile || `FROM ${c.from}\n${c.run ? 'USER root\nCOPY setup.sh /setup.sh\nRUN sh /setup.sh\n' : ''}`);
  const b = spawnSync('docker', ['build', '-q', '-t', 'real', D], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (b.status) { cases.push({ ...base, fail: 'image: ' + (b.stderr || '').trim().slice(-300) }); console.log(c.id, 'IMAGE FAILED', (b.stderr || '').slice(-1500)); continue; }
  const env = Object.entries({ ...ENV, ...c.env }).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  const native = () => { const r = spawnSync('docker', ['run', '--rm', '--network', 'none', '-u', '0', '-w', '/', ...env, '--entrypoint', c.argv[0], 'real', ...c.argv.slice(1)], { encoding: 'utf8', input: '', maxBuffer: 1 << 26, timeout: 120000 }); return { rc: r.status, out: r.stdout || '', err: r.stderr || '' }; };   // stderr: warnings may differ
  const n1 = native(), n2 = native();
  if (n1.rc !== n2.rc || n1.out !== n2.out) { cases.push({ ...base, fail: 'the native output changes from run to run: ' + n1.out.slice(0, 150) }); console.log(c.id, 'UNSTABLE', n1, n2); continue; }
  for (const n of [n1, n2]) for (const l of n.err.split('\n')) if (/^T /.test(l)) console.log('vtime native', c.id, l);
  if (n1.rc !== 0) { cases.push({ ...base, fail: 'fails natively: ' + (n1.out + n1.err).slice(-300) }); console.log(c.id, 'NATIVE FAILS', n1); continue; }
  const R = `${OUT}/root`;
  sh(`sudo rm -rf ${R}; mkdir ${R}; docker rm -f real1 >/dev/null 2>&1; docker create --name real1 real x >/dev/null; docker export real1 | sudo tar xf - -C ${R}; docker rm real1 >/dev/null`);
  // absolute links -> relative: they must stay inside /opt/x86_64 (see ../plan.mjs)
  sh(`sudo sh -c 'cd ${R} && find . -type l -lname "/*" | while IFS= read -r l; do t=$(readlink "$l"); ln -sfn "$(realpath -ms --relative-to="$(dirname "$l")" ".$t")" "$l"; done'`);
  sh(`sudo mkdir -p ${R}/proc && printf '/dev/root / ext4 rw 0 0\\nproc /proc proc rw 0 0\\ntmpfs /tmp tmpfs rw 0 0\\n' | sudo tee ${R}/proc/mounts >/dev/null`);
  // a boot tar is unpacked as root's, directories 0755: a script puts back the rest (postgres's
  // data directory), which run.mjs runs first
  const own = {}, X = '/opt/x86_64/';
  for (const l of sh(`cd ${R} && sudo find . -mindepth 1 -not -path './proc/*' -not -path './dev/*' \\( -not -user 0 -o -not -group 0 -o -type d -not -perm 755 \\) -printf '%U:%G %m %y %P\\n'`).split('\n').filter(Boolean)) {
    const [, o, m, y, p] = /^(\S+) (\d+) (.) (.*)$/.exec(l); const f = "'" + (X + p).replace(/'/g, "'\\''") + "'";
    if (o !== '0:0') (own['chown -h ' + o] ||= []).push(f);
    if (y === 'd' && m !== '755') (own['chmod ' + m] ||= []).push(f);
  }
  let osh = '';
  for (const k of Object.keys(own).sort().reverse()) for (let i = 0; i < own[k].length; i += 100) osh += k + ' ' + own[k].slice(i, i + 100).join(' ') + '\n';   // chown, then chmod
  fs.writeFileSync(OUT + '/own.sh', osh);
  sh(`sudo cp ${OUT}/own.sh ${R}/.own.sh && rm ${OUT}/own.sh`);
  sh(`sudo tar --format=gnu -czf ${OUT}/x/${c.id}.tar.gz --exclude=./dev --exclude=./usr/share/doc --exclude=./usr/share/man --exclude=./usr/share/locale --exclude=./var/lib/apt --exclude=./var/cache -C ${R} . && sudo chown $(id -u) ${OUT}/x/${c.id}.tar.gz; docker rmi -f real >/dev/null; docker system prune -af >/dev/null`);
  const mb = +(fs.statSync(`${OUT}/x/${c.id}.tar.gz`).size / 1048576).toFixed(1);
  cases.push({ ...base, mb, native: { rc: 0, out: n1.out } });
  console.log(c.id.padEnd(20), mb + ' MB', JSON.stringify(n1.out.slice(0, 120)));
}
sh(`sudo rm -rf ${OUT}/root ${OUT}/img`);
fs.writeFileSync(OUT + '/cases.json', JSON.stringify(cases, null, 1));
