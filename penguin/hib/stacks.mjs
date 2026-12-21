// node hib/stacks.mjs <t-idlemem log>...: the stacks of blocked tasks the hib option recorded (PENGUIN_OPTS hibernate.stacks), wasm frames
// by name (JS frames marked "js:"), one line per distinct stack with the tasks that had it; FUNCS=<file> writes the kernel's functions seen.
import fs from 'node:fs';
const all = new Map();
for (const f of process.argv.slice(2)) for (const line of fs.readFileSync(f, 'utf8').split('\n')) { const i = line.indexOf('"hib":{'); if (i < 0) continue;
  const j = JSON.parse('{' + line.slice(i, line.lastIndexOf('}') + 1).replace(/^"hib":/, '"hib":')).hib; if (!j) continue;
  for (const s of j.stacks) { const [head, ...fr] = s.split('\n'); const comm = head.replace(/^\d+x /, '');
    const frames = fr.slice(1).map((l) => l.trim()).filter((l) => l && !/stackNow/.test(l)).map((l) => { let m = l.match(/^at (\S+) \(wasm:\/\/wasm\/([0-9a-f]+):wasm-function\[(\d+)\]/) || l.match(/^(\S*)@.*wasm-function\[(\d+)\]/);
      if (m && m.length === 4) return m[1] + '@' + m[2]; if (m) return m[1]; m = l.match(/^(?:at )?([^\s@(]*)/); return 'js:' + (m[1] || '?'); });
    const k = frames.join(' < '); if (!all.has(k)) all.set(k, new Set()); all.get(k).add(comm.replace(/\d+/g, 'N')); } }
const fn = new Set(); for (const [k, c] of all) { console.log('[' + [...c].join(',') + ']\n   ' + k + '\n'); for (const x of k.split(' < ')) if (!x.startsWith('js:')) fn.add(x); }
if (process.env.FUNCS) fs.writeFileSync(process.env.FUNCS, [...fn].sort().join('\n') + '\n');
