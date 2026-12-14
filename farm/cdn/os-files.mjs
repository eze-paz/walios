// farm/cdn/os-files.mjs -- write the OS_FILES block of kernel/walios-backend.js from the output
// of farm/cdn/dropbox-os.js.
//
//   node farm/cdn/os-files.mjs <os-files.json>      write the block
//   node farm/cdn/os-files.mjs --url <name>          print one file's link (CI, rigs)
//
// The block sits between the "// <os-files>" and "// </os-files>" lines. One line per file,
// sorted, so a diff shows exactly which builds changed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const target = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../kernel/walios-backend.js');
const js = fs.readFileSync(target, 'utf8').replace(/\r\n/g, '\n');
const a = js.indexOf('  // <os-files>\n'), b = js.indexOf('  // </os-files>\n');
if (a < 0 || b < a) { console.error('no // <os-files> block in ' + target); process.exit(1); }
if (process.argv[2] === '--url') {
  const name = process.argv[3], m = new RegExp('^    ' + JSON.stringify(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ': (".*"),$', 'm').exec(js.slice(a, b));
  if (!m) { console.error(`${name}: not in OS_FILES`); process.exit(1); }
  console.log(JSON.parse(m[1])); process.exit(0);
}
const src = process.argv[2];
if (!src) { console.error('usage: node farm/cdn/os-files.mjs <os-files.json> | --url <name>'); process.exit(2); }
const files = JSON.parse(fs.readFileSync(src, 'utf8'));
const rows = Object.keys(files).sort().map((k) => {
  const u = files[k].url;
  if (!/^https:\/\/dl\.dropboxusercontent\.com\//.test(u)) { console.error(`${k}: not a Dropbox link: ${u}`); process.exit(1); }
  return `    ${JSON.stringify(k)}: ${JSON.stringify(u)},`;
});
const block = '  // <os-files>\n  const OS_FILES = {\n' + rows.join('\n') + '\n  };\n';
fs.writeFileSync(target, js.slice(0, a) + block + js.slice(b));
console.log(`OS_FILES: ${rows.length} files written into kernel/walios-backend.js`);
