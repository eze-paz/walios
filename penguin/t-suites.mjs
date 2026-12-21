import './queue.mjs';
// node -r ./pw-159.cjs t-suites.mjs farm|pjd [driver args]: walios's tests/farm/run.mjs or pjdfstest.mjs on Penguin's kernel folder, on the Mac.
// First, on the PC: node suites/prep-mac.mjs. KERNEL_DIR=bin/t/wkernel runs walios's own kernel instead (a copy of ../kernel there).
//   farm: --only a,b (default args: farm and runtimes from bin/t, --fetch from the farm release)    pjd: --place ram|opfs|fuse --suites chmod
import fs from 'node:fs';
// remote.mjs passes on the settings named in top-level files: process.env.EXTRA_TARS process.env.EXTRA_MANIFEST process.env.CONSOLE (suites/sh.mjs)
const [what, ...rest] = process.argv.slice(2);
if (what === 'node') { process.argv = [process.argv[0], 'node-run.mjs', '--kernel', process.env.KERNEL_DIR || 'bin/t/pkernel', '--rt', 'bin/t/rt', '--nt', 'bin/t/nt.tar.gz', '--harness', 'bin/t/wt', '--runner', 'bin/t/wt/run-full.sh', ...rest]; await import('./suites/node-run.mjs'); }
if (what === 'sh') { process.argv = [process.argv[0], 'sh.mjs', ...rest]; await import('./suites/sh.mjs'); process.exit(0); }
const K = process.env.KERNEL_DIR || 'bin/t/pkernel';
const R = JSON.parse(fs.readFileSync('bin/t/farm/index.json', 'utf8'));
process.argv = [process.argv[0], what === 'pjd' ? 'pjdfstest.mjs' : 'run.mjs', '--kernel', K, '--rt', 'bin/t/rt',
  ...(what === 'pjd' ? ['--fuse', 'bin/t/fuse', '--jobs', '2', '--out', 'bin/t/pjd.json']
    : ['--farm', 'bin/t/farm', '--catalog', 'bin/t/package-index.json', '--out', 'bin/t/e2e.json', '--fetch', 'https://github.com/eze-paz/walios/releases/download/' + R.tag]), ...rest];
process.env.E2E_VERBOSE ||= '1';
await import('./bin/t/wt/' + (what === 'pjd' ? 'pjdfstest.mjs' : 'run.mjs'));
