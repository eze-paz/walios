// ld-once.js in host/ (called by patch-host.mjs after patch-fast.mjs and patch-hib.mjs): programs that need the same library compile it once.
import fs from 'node:fs';
if (process.env.FAST !== '0') {
  const sub = (f, a, b) => { const s = fs.readFileSync(f, 'utf8'); if (s.split(a).length !== 2) throw new Error('once anchor (' + (s.split(a).length - 1) + '): ' + a); fs.writeFileSync(f, s.replace(a, () => b)); };
  const F = 'host/dist/fast.js', W = 'host/dist/worker.js';
  sub(F, 'export const createShared = () => ({ ', "import { claimsBuffer } from './ld-once.js';\nexport const createShared = () => ({ claims: claimsBuffer(), ");
  sub(W, 'import { hibWait,', 'import { Once } from "./ld-once.js";\nimport { hibWait,');
  sub(W, 'ended: false, worn: false, spare: null,', 'ended: false, once: (globalThis.__penguinOnce = new Once(m.shared.claims)), worn: false, spare: null,');
  sub(W, '    for (let next = { fn, arg }; next; next = user.take_exec()) {\n', `    // a library another worker compiled is on its way: the program begins when it is here, so the loop goes on some messages later
    const go = (from) => { for (let next = from; next; next = user.take_exec()) {
        const due = next === from ? null : fast.once.due(user.context?.module); if (due) { due.then(() => go(next)).catch((e) => setTimeout(() => { throw e; })); return; }
`);
  sub(W, '        catch (error) { if (error !== HALT_KERNEL) throw error; }\n    }\n    if (fast.ended) retire();\n}', '        catch (error) { if (error !== HALT_KERNEL) throw error; }\n        finally { fast.once.settle(); }\n    }\n    if (fast.ended) retire(); };\n    go({ fn, arg });\n}');
}
