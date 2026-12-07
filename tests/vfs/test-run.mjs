// Node entry point: run the conformance suite against the reference provider.
import { runSuite } from './conformance.mjs';
import { MemoryProvider } from './memory.mjs';
const r = await runSuite(() => new MemoryProvider(), console);
process.exit(r.fail ? 1 : 0);
