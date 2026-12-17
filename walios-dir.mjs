// Where walios's source folder is: $WALIOS, or the first walios-layout next to this repo or a folder above it (a worktree sits deeper).
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
let d = path.dirname(fileURLToPath(import.meta.url)), w = process.env.WALIOS;
while (!w) { const t = path.join(d, '..', 'walios-layout'); if (fs.existsSync(t)) w = t; else if (path.dirname(d) === d) throw new Error('walios-layout not found; set WALIOS'); d = path.dirname(d); }
export const WALIOS = w.replace(/\\/g, '/');
