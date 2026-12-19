// Penguin's desktop look: what goes into the desktop's image on top of walios's desktop packages (notes/look.md).
//   await fetchLook()   bin/penguin-look.tar.gz from Dropbox (look/look.json, sha256 checked); LOOK_TAR=<file> uses a local copy instead
//   lookEntries()       rootfs entries: the pack (themes, Papirus PNGs, fonts, wallpaper), look/config (xfconf, GTK CSS, fontconfig),
//                       the Penguin xfwm4 theme (drawn by xfwm4-theme.mjs, normal and xhdpi) and /etc/penguin-look.sh (look/guest.sh)
// The desktop's guest script sources /etc/penguin-look.sh before XFCE starts; without these entries the desktop looks as walios ships it.
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { fileURLToPath } from 'node:url';
import { untarAll } from '../rootfs.mjs'; import { xfwm4Theme } from './xfwm4-theme.mjs'; import { variantConfig } from './variants.mjs';
// LOOK_VARIANT=mint|xubuntu|yaru: one of the distribution looks of the comparison (look/variants.mjs), from a local pack
// (LOOK_TAR, or bin/penguin-look-<variant>.tar.gz from build-distro.sh's release); none is published.
const variant = () => (process.env.LOOK_VARIANT && process.env.LOOK_VARIANT !== 'current' ? process.env.LOOK_VARIANT : '');
const here = path.dirname(fileURLToPath(import.meta.url)), pen = path.dirname(here);
const meta = () => { try { return JSON.parse(fs.readFileSync(path.join(here, 'look.json'), 'utf8')); } catch { return null; } };
export const lookTar = () => process.env.LOOK_TAR || path.join(pen, 'bin', variant() ? 'penguin-look-' + variant() + '.tar.gz' : meta()?.file || 'penguin-look.tar.gz');

export async function fetchLook() {
  const m = meta(), f = lookTar(); if (process.env.LOOK_TAR || variant()) return f;
  if (!m) throw new Error('look/look.json: no published look pack');
  const ok = () => fs.existsSync(f) && crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') === m.sha256;
  if (ok()) return f;
  const b = Buffer.from(await (await fetch(m.dropbox)).arrayBuffer());
  if (crypto.createHash('sha256').update(b).digest('hex') !== m.sha256) throw new Error('penguin-look: sha256 differs (' + b.length + ' bytes)');
  fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b); console.log(b.length + ' bytes: ' + path.basename(f)); return f;
}

const walk = (d, rel = '') => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name), rel + e.name + '/') : [{ path: rel + e.name, data: fs.readFileSync(path.join(d, e.name)) }]);
export function lookEntries() {
  const tar = lookTar(); if (!fs.existsSync(tar)) throw new Error('no look pack: ' + tar + ' (await fetchLook() first)');
  const v = variant(); if (v) return [...untarAll(tar), ...variantConfig(v),
    { path: 'etc/penguin-look.sh', data: fs.readFileSync(path.join(here, 'guest.sh')) }];
  return [...untarAll(tar), ...walk(path.join(here, 'config')), ...xfwm4Theme(1), ...xfwm4Theme(2),
    { path: 'etc/penguin-look.sh', data: fs.readFileSync(path.join(here, 'guest.sh')) }];
}
