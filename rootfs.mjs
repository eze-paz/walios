// The test system: walios's own busybox.wasm, unmodified, as every command, plus an /init script.
import fs from 'node:fs'; import { cpio } from './cpio.mjs'; import { WALIOS } from './walios-dir.mjs'; import { fewerLocals } from './fewer-locals.mjs';
const root = new URL('.', import.meta.url);
export function rootfs(script, extra = []) {
  const bb = process.env.BLOCKS ? fs.readFileSync(new URL('bin/busybox.blk.wasm', root)) : Buffer.from(fewerLocals(fs.readFileSync(new URL('bin/busybox.wasm', root)))), links = fs.readFileSync(WALIOS + '/kernel/busybox.links', 'utf8').split(/\s+/).filter(Boolean);
  const e = ['bin', 'sbin', 'usr', 'usr/bin', 'usr/sbin', 'proc', 'sys', 'tmp', 'dev', 'root', 'etc', 'usr/lib'].map((p) => ({ path: p, dir: true }));
  e.push({ path: 'dev/console', node: [5, 1] }, { path: 'dev/null', node: [1, 3] }, { path: 'bin/busybox', data: bb });
  const seen = new Set(['/bin/busybox']); for (const l of [...links, '/bin/sh', '/bin/ash']) if (!seen.has(l)) { seen.add(l); e.push({ path: l.slice(1), link: '/bin/busybox' }); }
  e.push({ path: 'init', data: '#!/bin/sh\nexport PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root\nmount -t proc proc /proc; mount -t sysfs sys /sys; mount -t devtmpfs dev /dev 2>/dev/null\n' + script + '\necho __DONE__\npoweroff -f\n' });
  return cpio([...e, ...extra]);
}
