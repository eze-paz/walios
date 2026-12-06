// Assemble the kernel's tiny hand-written wasm helpers and print each as the base64 string
// embedded in the kernel (kernel/wali-proc-worker.js: CLR_WASM <- clr.wat).
// Needs the binaryen npm package (npm i binaryen). Run: node tests/walios/kernel-wasm/build.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const binaryen = (await import('binaryen')).default;
const dir = path.dirname(fileURLToPath(import.meta.url));
for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.wat'))) {
  const m = binaryen.parseText(fs.readFileSync(path.join(dir, f), 'utf8'));
  m.setFeatures(binaryen.Features.SIMD128 | binaryen.Features.Atomics | binaryen.Features.BulkMemory
    | (binaryen.Features.BulkMemoryOpt || 0) | binaryen.Features.MultiMemory);
  if (!m.validate()) throw new Error(f + ': invalid');
  const bin = m.emitBinary();
  console.log(`${f} (${bin.length} bytes):\n${Buffer.from(bin).toString('base64')}\n`);
}
