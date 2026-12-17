// node t-sys-cc.mjs in.c out.wasm [long64]: compiles one C test with walios's own clang.wasm (run in Node as a WASI program) and walios's
// sysroots: the 32-bit long of newer packages, or with long64 the 64-bit long of busybox, Python and most packages.
// Needs: node fetch-bin.mjs clang.wasm llvm-resources.tar.gz wali-sysroot.tar.gz wali32-sysroot.tar.gz, unpacked into bin/cc/<name>/ (done here).
import fs from 'node:fs'; import path from 'node:path'; import { WASI } from 'node:wasi'; import { execFileSync } from 'node:child_process';
const root = import.meta.dirname, [src, out, abi] = process.argv.slice(2);
process.on('uncaughtException', (e) => { console.error(String(e.message).split('\n')[0].slice(0, 200)); process.exit(1); });
if (src === '--step') { // one clang or wasm-ld process
  const args = JSON.parse(process.argv[3]), w = new WASI({ version: 'preview1', args, preopens: { '/': root }, returnOnExit: true });
  const mod = new WebAssembly.Module(fs.readFileSync(root + '/bin/clang.wasm')), memory = new WebAssembly.Memory({ initial: 278, maximum: 65536, shared: true });
  const inst = new WebAssembly.Instance(mod, { ...w.getImportObject(), env: { memory } }); w.finalizeBindings(inst, { memory });
  let rc = 0; try { inst.exports._start(); } catch (e) { if (typeof e === 'symbol' || /exit/i.test(String(e?.message))) rc = 0; else { rc = 1; console.error(e); } } process.exit(rc || (process.exitCode ?? 0));
} else {
  for (const a of ['llvm-resources', 'wali-sysroot', 'wali32-sysroot']) if (!fs.existsSync(root + '/bin/cc/' + a)) { fs.mkdirSync(root + '/bin/cc/' + a, { recursive: true }); execFileSync('tar', ['xzf', 'bin/' + a + '.tar.gz', '-C', 'bin/cc/' + a], { cwd: root }); }
  const sys = '/bin/cc/' + (abi ? 'wali-sysroot' : 'wali32-sysroot'), rel = (f) => '/' + path.relative(root, path.resolve(f)).replace(/\\/g, '/'), obj = out + '.o';
  const step = (a) => execFileSync(process.execPath, ['--no-warnings', process.argv[1], '--step', JSON.stringify(a)], { stdio: ['ignore', 'inherit', 'inherit'] });
  const feat = ['+atomics', '+bulk-memory', '+mutable-globals', '+sign-ext', '+exception-handling', '+nontrapping-fptoint'].flatMap((f) => ['-target-feature', f]);
  step(['clang', '-cc1', '-triple', abi ? 'wasm32-unknown-linux-muslwali' : 'wasm32-unknown-linux-musl', '-emit-obj', '-O1', '-pthread', ...feat, '-mllvm', '-wasm-enable-sjlj', '-exception-model=wasm',
    '-resource-dir', '/bin/cc/llvm-resources/lib/clang/22', '-internal-isystem', '/bin/cc/llvm-resources/lib/clang/22/include', '-internal-isystem', sys + '/include', '-D_GNU_SOURCE', '-w', '-o', rel(obj), '-x', 'c', rel(src)]);
  const l = fs.readdirSync(root + sys + '/lib'), crt = l.includes('crt1.o') ? [sys + '/lib/crt1.o'] : [], rt = l.find((f) => /clang_rt|builtins/.test(f));
  step(['wasm-ld', '--shared-memory', '--export-memory', '--import-memory', '--export-table', '--growable-table', '--max-memory=2147483648', '-z', 'stack-size=1048576', '--export=__stack_pointer', '--export-if-defined=__tls_base', '--export-if-defined=__wasm_thread_start_libc',
    ...crt, rel(obj), '-L' + sys + '/lib', '-lc', ...(rt ? [sys + '/lib/' + rt] : []), '-o', rel(out)]);
  fs.rmSync(obj); console.log(out, fs.statSync(out).size);
}
